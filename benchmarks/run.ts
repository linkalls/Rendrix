import "./lock";
import { mkdir, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
import { cpus, totalmem, platform, arch, availableParallelism } from "node:os";
import { bundle } from "@remotion/bundler";
import { ensureBrowser, renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { generateAssets } from "./generate-assets";
import { generateMediaWorkload } from "./generate-media-workload";
import { sampleProcessTreeMemory } from "./process-tree-memory";
const encoderThreads = 2;
const codecChoice = process.env.RENDRIX_BENCH_CODEC ?? "h264";
if (codecChoice !== "h264" && codecChoice !== "av1") throw new Error("Use RENDRIX_BENCH_CODEC=h264 or av1");
const codec = codecChoice;
const encoder = codec === "av1" ? "libaom-av1" : "libx264";
const crf = codec === "av1" ? 30 : 18;
const ffmpegOptions = codec === "av1"
  ? ["-threads", String(encoderThreads), "-cpu-used", "6", "-row-mt", "1", "-b:v", "0"]
  : ["-threads", String(encoderThreads)];
const appliedEncodingArgs: string[][] = [];
const ffmpegOverride: Parameters<typeof renderMedia>[0]["ffmpegOverride"] = ({ args }) => {
  if (!args.includes(encoder)) return args;
  const patched = [...args.slice(0, -1), ...ffmpegOptions, args.at(-1)!];
  appliedEncodingArgs.push(patched);
  return patched;
};
const binariesDirectory = process.env.REMOTION_BINARIES_DIRECTORY ?? null;
const concurrency = Math.min(3, availableParallelism());
const workload = process.env.RENDRIX_WORKLOAD ?? "Intro";
if (!["Intro", "typography", "gallery", "dashboard", "media"].includes(workload)) throw new Error("Unknown workload");
const size = process.env.RENDRIX_BENCH_SIZE ?? "1280x720@30";
const match = /^(1280x720|1920x1080|3840x2160)@(30|60)$/.exec(size);
if (!match) throw new Error("Use RENDRIX_BENCH_SIZE=1280x720@30, 1920x1080@60, etc.");
const [width, height] = match[1].split("x").map(Number);
const fps = Number(match[2]);
const media = workload === "media";
if (codec === "av1" && !media) throw new Error("The AV1 benchmark requires RENDRIX_WORKLOAD=media");
const compareRaw = media && process.env.RENDRIX_COMPARE_RAW_VIDEO === "1";
// Ordinary exports measure the configured renderer, not the legacy PNG opt-out.
const nativeEnv = (raw: boolean) => compareRaw
  ? {...process.env, RENDRIX_EXPERIMENT_RAW_VIDEO: raw ? "1" : "0"}
  : process.env;
const mediaRepeat = media && process.env.RENDRIX_BENCH_MEDIA_REPEAT === "1";
const mediaSegments = mediaRepeat ? 6 : 2;
const defaultFrames = fps * (workload === "dashboard" ? 15 : media ? mediaSegments * 3 : 5);
const frames = Number(process.env.RENDRIX_BENCH_FRAMES ?? defaultFrames);
if (!Number.isSafeInteger(frames) || frames < 1) throw new Error("Invalid RENDRIX_BENCH_FRAMES");
if (media && (fps !== 30 || frames !== defaultFrames)) {
  throw new Error("Media workload requires 30 fps and its fixed cut count");
}
const legacyIntro = workload === "Intro" && size === "1280x720@30" && frames === defaultFrames;
const output = resolve(process.env.RENDRIX_BENCH_DIR ?? (legacyIntro
  ? "artifacts/benchmark" : `artifacts/benchmark/${workload}-${size}${frames === defaultFrames ? "" : `-${frames}f`}`));
await mkdir(`${output}/public`, {recursive:true});
await copyFile("assets/Roboto.ttf",`${output}/public/Roboto.ttf`);
await copyFile("examples/mark.png",`${output}/public/mark.png`);
if (workload === "gallery") await generateAssets(`${output}/public`);
if (media) await generateMediaWorkload(`${output}/public`, width, height, mediaRepeat ? 6 : 4);
const nativeEntry = legacyIntro ? "examples/intro.tsx" : `${output}/native-entry.tsx`;
if (media) {
  const modulePath = JSON.stringify(resolve("benchmarks/media-workload.tsx"));
  await Bun.write(nativeEntry, `import { registerRoot } from "remotion";
    import { createMediaBenchmark } from ${modulePath};
    registerRoot(createMediaBenchmark(${JSON.stringify({width,height,fps,durationInFrames:frames,repeat:mediaRepeat})}));
  `);
}
const nativeFlags = media
  ? ["--remotion-entry", "--composition", "media", "--public-dir", `${output}/public`,
    "--crf", String(crf), ...(codec === "h264" ? ["--x264-preset", "veryfast"] : []),
    ...(binariesDirectory ? ["--audio-codec", "aac", "--audio-bitrate", "192k"] : [])]
  : [];
if (!legacyIntro && !media) {
  const importPath = (path: string) => JSON.stringify(resolve(path));
  const importLine = workload === "Intro"
    ? `import Intro from ${importPath("examples/intro.tsx")};`
    : `import { WorkloadVideo } from ${importPath("benchmarks/workloads.tsx")};`;
  const scene = workload === "Intro"
    ? `<Intro markSrc="./public/mark.png"/>`
    : `<WorkloadVideo kind=${JSON.stringify(workload)} asset={i => "./public/photo-" + i + ".png"}/> `;
  await Bun.write(nativeEntry, `${importLine}
    export const config = ${JSON.stringify({ width, height, fps, durationInFrames: frames })};
    export default function Scene() {
      return <div style={{ transform: "scale(${width / 1280})", transformOrigin: "top left", width: 1280, height: 720 }}>${scene}</div>;
    }`);
}
const runs = Number(process.env.RENDRIX_BENCH_RUNS ?? 3);
if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("Invalid RENDRIX_BENCH_RUNS");
const browser = await ensureBrowser({browserExecutable:process.env.REMOTION_BROWSER}); // download/setup excluded from timings
if (!("path" in browser)) throw new Error("Remotion browser unavailable");
const bundleStart = performance.now();
const serveUrl = await bundle({ entryPoint:resolve(media ? nativeEntry : legacyIntro ? "benchmarks/remotion.tsx" : "benchmarks/remotion-matrix-root.tsx"), publicDir:`${output}/public` });
const bundleMs = performance.now()-bundleStart;
const chromiumOptions = { gl:"swangle" as const };
const selected = await selectComposition({serveUrl,id:workload,browserExecutable:browser.path,chromiumOptions,binariesDirectory});
const composition = { ...selected, width, height, fps, durationInFrames: frames };
if (!media) await renderStill({serveUrl,composition,output: `${output}/remotion-first.png`,frame:0,
  browserExecutable:browser.path,chromiumOptions,binariesDirectory});
const results: Record<string, unknown>[] = [];
const warmupMetrics: Record<string, unknown> = {};
for (const name of compareRaw ? ["rendrix", "rendrix-rgba"] : ["rendrix"]) {
  const warmupChild = Bun.spawn([process.execPath,"packages/rendrix/src/cli.ts","render",nativeEntry,
    "--out",`${output}/${name}-warmup.mp4`,"--renderer","cpu","--encoder",encoder, ...nativeFlags],
    { env:nativeEnv(name === "rendrix-rgba"), stdout:"pipe",stderr:"inherit" });
  warmupMetrics[name] = JSON.parse(await new Response(warmupChild.stdout).text());
  if (await warmupChild.exited !== 0) throw new Error(`${name} warmup failed`);
}
const remotionEncoding = {codec, browserExecutable:browser.path, chromiumOptions, concurrency,
  imageFormat:"png" as const, crf, pixelFormat:"yuv420p" as const, binariesDirectory,
  ...(codec === "h264" ? {x264Preset: "veryfast" as const} : {}),
  ffmpegOverride, ...(media ? {audioCodec: "aac" as const, sampleRate: 48000 as const,
    ...(binariesDirectory ? {audioBitrate: "192k" as const} : {}) } : {})} as const;
const warmupErrors: string[] = [];
await renderMedia({serveUrl,composition,outputLocation:`${output}/remotion-warmup.mp4`, ...remotionEncoding,
  onBrowserLog:log => { if(log.type === "error") warmupErrors.push(log.text); }});
if (!appliedEncodingArgs.length) throw new Error("The reference did not apply the chosen encoder arguments");
if(warmupErrors.length) throw new Error(`Remotion warmup errors: ${warmupErrors.join("; ")}`);
const report = {date:new Date().toISOString(),bun:Bun.version,remotion:"4.0.547",browser:browser.path,
  hardware:{cpu:cpus()[0]?.model,logical_cpus:cpus().length,available_parallelism:availableParallelism(),mem_bytes:totalmem(),cpu_quota:await Bun.file("/sys/fs/cgroup/cpu.max").text().catch(()=>"unknown"),platform:platform(),arch:arch()},
  config:{workload,width,height,fps,frames,media_segments:media ? mediaSegments : undefined,media_repeat:mediaRepeat,
    codec,encoder,crf,preset:codec === "h264" ? "veryfast" : undefined,pixel_format:"yuv420p",
    remotion_concurrency:concurrency,encoder_threads:encoderThreads,remotion_encoder_overrides:ffmpegOptions,
    common_ffmpeg:binariesDirectory !== null, media_aac_bitrate:media && binariesDirectory ? "192k" : undefined},
  memory_boundary:"Linux sampled sum of RSS for the Bun benchmark process and its live descendants. Shared pages may be counted more than once and short-lived peaks can fall between samples.",
  bundle_ms:bundleMs,warmups:{...warmupMetrics, remotion:"one full export excluded"},results};
const saveReport = () => Bun.write(`${output}/results.json`,JSON.stringify(report,null,2));
await saveReport();
const variants = ["rendrix", "rendrix-rgba", "remotion"];
const order = compareRaw
  ? Array.from({length:runs}, (_,i) => variants.map((_, j) => variants[(i+j)%3])).flat()
  : Array.from({length:runs}, (_,i) => i % 2 ? ["remotion","rendrix"] : ["rendrix","remotion"]).flat();
for (const [index, name] of order.entries()) {
  const out = `${output}/${name}-${index}.mp4`;
  const finishMemory = sampleProcessTreeMemory();
  const t = performance.now();
  if (name === "rendrix" || name === "rendrix-rgba") {
    // New Bun and Rust process each run, matching the public CLI boundary.
    const child = Bun.spawn([process.execPath,"packages/rendrix/src/cli.ts","render",nativeEntry,"--out",out,"--renderer","cpu","--encoder",encoder, ...nativeFlags], {env:nativeEnv(name === "rendrix-rgba"),stdout:"pipe",stderr:"inherit"});
    const data = await new Response(child.stdout).text();
    const status = await child.exited;
    const wall_ms = performance.now()-t;
    const process_tree_memory = await finishMemory();
    if (status !== 0) throw new Error("Rendrix benchmark failed");
    results.push({name,wall_ms,output_fps:frames/(wall_ms/1000),output_bytes:Bun.file(out).size,
      process_tree_memory,metrics:JSON.parse(data)});
  } else {
    const browserErrors:string[]=[];
    const driverStart = process.cpuUsage();
    const priorEncodingCount = appliedEncodingArgs.length;
    const result = await renderMedia({serveUrl,composition,outputLocation:out, ...remotionEncoding,
      onBrowserLog: log => { if (log.type === "error") browserErrors.push(log.text); }
    }).catch(async error => {
      await finishMemory();
      throw error;
    });
    const wall_ms = performance.now()-t;
    const driverCpu = process.cpuUsage(driverStart);
    const process_tree_memory = await finishMemory();
    if(browserErrors.length) throw new Error(`Remotion browser errors: ${browserErrors.join("; ")}`);
    if (appliedEncodingArgs.length === priorEncodingCount) throw new Error("No verified Remotion encoder options for timed export");
    const probe = Bun.spawn([process.env.RENDRIX_FFPROBE ?? "ffprobe","-v","error","-count_frames","-select_streams","v:0","-show_entries","stream=codec_name,width,height,nb_read_frames,r_frame_rate,duration","-of","json",out],{stdout:"pipe",stderr:"inherit"});
    const metadata=JSON.parse(await new Response(probe.stdout).text());
    const stream = metadata.streams?.[0];
    if (await probe.exited !== 0 || !stream || stream.codec_name !== codec || stream.nb_read_frames !== String(frames)
      || stream.width !== width || stream.height !== height || stream.r_frame_rate !== `${fps}/1`
      || Math.abs(Number(stream.duration) - frames / fps) > 0.001) throw new Error("Invalid Remotion output");
    results.push({
      name,wall_ms,output_fps:frames/(wall_ms/1000),output_bytes:Bun.file(out).size,
      process_tree_memory,render_result:result,probe:metadata,
      driver_cpu_user_us:driverCpu.user,driver_cpu_system_us:driverCpu.system,
      driver_peak_rss_bytes:process.resourceUsage().maxRSS * 1024,
      resource_boundary:"Bun driver only, excludes Chrome and FFmpeg. RSS is a process-lifetime high-water mark.",
    });
  }
  await saveReport();
  console.error(`${name} run completed: ${(performance.now()-t).toFixed(1)} ms`);
}
console.log(JSON.stringify(report,null,2));
