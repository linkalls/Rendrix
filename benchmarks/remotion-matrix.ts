import "./lock";
import { mkdir, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { bundle } from "@remotion/bundler";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { generateAssets } from "./generate-assets";
const browser = process.env.REMOTION_BROWSER;
if (!browser) throw new Error("Set REMOTION_BROWSER to an installed compatible Chrome executable");
const root = resolve(process.env.RENDRIX_BENCH_DIR ?? "artifacts/remotion-matrix");
const workload = process.env.RENDRIX_WORKLOAD || "Intro";
const runs = Number(process.env.RENDRIX_BENCH_RUNS ?? 3);
if (!Number.isSafeInteger(runs) || runs < 3) throw new Error("At least three measured runs required");
await mkdir(`${root}/public`, { recursive: true });
await generateAssets(`${root}/public`);
await copyFile("assets/Roboto.ttf", `${root}/public/Roboto.ttf`);
await copyFile("examples/mark.png", `${root}/public/mark.png`);
const bundleStart = performance.now();
const serveUrl = await bundle({ entryPoint: resolve("benchmarks/remotion-matrix-root.tsx"), publicDir: `${root}/public` });
const bundle_ms = performance.now() - bundleStart;
const chromiumOptions = { gl: "swangle" as const };
const selected = await selectComposition({ serveUrl, id: workload, browserExecutable: browser, chromiumOptions });
const results: Record<string, unknown>[] = [];
const report = { date: new Date().toISOString(), remotion: "4.0.547", bun: Bun.version, browser, bundle_ms,
  workload, concurrency: 3, encoder_threads: 2, crf: 18, preset: "veryfast", pixel_format: "yuv420p", gl: "swangle", results,
  boundary: "renderMedia wall time; excludes bundling, previews, warmup and final ffprobe" };
for (const [width, height, fps] of (process.env.RENDRIX_BENCH_QUICK === "1" ? [[1280, 720, 30]] : [[1280, 720, 30], [1920, 1080, 30], [1920, 1080, 60], [3840, 2160, 30]])) {
  const frames = fps * (workload === "dashboard" ? 15 : 5);
  const composition = { ...selected, width, height, fps, durationInFrames: frames };
  await renderStill({ serveUrl, composition, output: `${root}/${width}-${height}-${fps}-first.png`, frame: 0,
    browserExecutable: browser, chromiumOptions });
  for (let run = -1; run < runs; run++) {
    const out = `${root}/${width}-${height}-${fps}-${run < 0 ? "warmup" : run}.mp4`;
    const errors: string[] = [];
    const ffmpegCommands: { type: string; args: string[] }[] = [];
    const cpu = process.cpuUsage();
    const start = performance.now();
    await renderMedia({ serveUrl, composition, codec: "h264", outputLocation: out,
      browserExecutable: browser, chromiumOptions, concurrency: 3,
      imageFormat: "png", crf: 18, x264Preset: "veryfast", pixelFormat: "yuv420p",
      // The pinned renderer places the output last. Override output encoder
      // threading to match native; retain exact commands for reproducibility.
      ffmpegOverride: ({ type, args }) => {
        const adjusted = [...args.slice(0, -1), "-threads", "2", args.at(-1)!];
        ffmpegCommands.push({ type, args: adjusted });
        return adjusted;
      },
      onBrowserLog: log => { if (log.type === "error") errors.push(log.text); } });
    const wall_ms = performance.now() - start;
    const driverCpu = process.cpuUsage(cpu);
    if (errors.length) throw new Error(`Browser errors: ${errors.join("; ")}`);
    const probe = Bun.spawn([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0",
      "-show_entries", "stream=codec_name,width,height,nb_read_frames,r_frame_rate,duration", "-of", "json", out], { stdout: "pipe", stderr: "inherit" });
    const metadata = JSON.parse(await new Response(probe.stdout).text());
    const stream = metadata.streams[0];
    if (await probe.exited !== 0 || stream.codec_name !== "h264" || stream.width !== width || stream.height !== height ||
      stream.nb_read_frames !== String(frames) || stream.r_frame_rate !== `${fps}/1` || Math.abs(Number(stream.duration) - frames / fps) > 0.001) throw new Error("Invalid Remotion output");
    results.push({ width, height, fps, frames, run, warmup: run < 0, wall_ms, output_fps: frames / (wall_ms / 1000), out, probe: metadata, ffmpeg_commands: ffmpegCommands,
      driver_cpu_percent_one_core: (driverCpu.user + driverCpu.system) / (wall_ms * 10),
      driver_peak_rss_bytes: process.resourceUsage().maxRSS * 1024,
      resource_boundary: "Bun driver only; excludes Chrome and FFmpeg; peak RSS is process-lifetime high-water mark" });
    await Bun.write(`${root}/results.json`, JSON.stringify(report, null, 2));
    console.error(`Remotion ${width}x${height}@${fps} ${run < 0 ? "warmup" : run}: ${wall_ms.toFixed(1)} ms`);
  }
}
console.log(`${root}/results.json`);
