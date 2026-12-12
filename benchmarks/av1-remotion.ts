import "./lock";
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat, symlink } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { bundle } from "@remotion/bundler";
import { ensureBrowser, renderMedia, RenderInternals, selectComposition } from "@remotion/renderer";
import { chunkSsim } from "./chunk-export";

if (process.platform !== "linux") throw new Error("This paired benchmark uses the Linux render runner");
const reportPath = resolve(process.argv[2] ?? "artifacts/av1-remotion.json");
const pairs = Number(process.env.RENDRIX_AV1_PAIRS ?? 3);
if (!Number.isInteger(pairs) || pairs < 1 || pairs > 7) throw new Error("RENDRIX_AV1_PAIRS must be 1–7");
await mkdir(dirname(reportPath), { recursive: true });
const work = await mkdtemp(join(dirname(reportPath), ".av1-remotion-"));
const publicDir = join(work, "public");
const config = { width: 1280, height: 720, fps: 30, frames: 150, preset: "balanced", crf: 30,
  gopSize: 50, encoderThreads: 2, cpuUsed: 6, pixelFormat: "yuv420p" as const,
  concurrency: Math.min(3, availableParallelism()) };
const modes = ["rendrix", "remotion"] as const;
type Mode = typeof modes[number];
const chromeOpts = { gl: "swangle" as const };
const executable = (type: "ffmpeg" | "ffprobe" | "compositor", binariesDirectory: string | null) =>
  RenderInternals.getExecutablePath({ type, logLevel: "error", indent: false, binariesDirectory });

async function prepareSharedBinaries() {
  const ffmpeg = Bun.which("ffmpeg"), ffprobe = Bun.which("ffprobe");
  if (!ffmpeg || !ffprobe) throw new Error("Install system FFmpeg and FFprobe");
  // Remotion's bundled FFmpeg lacks the lavfi color source used by Rendrix's
  // startup probe. Keep the packaged compositor and libraries, but give both
  // products the same complete system FFmpeg via documented binariesDirectory.
  const bundled = dirname(executable("compositor", null));
  const binariesDirectory = join(work, "shared-binaries");
  await mkdir(binariesDirectory);
  for (const filename of await readdir(bundled)) {
    if (filename === "ffmpeg" || filename === "ffprobe") continue;
    await symlink(join(bundled, filename), join(binariesDirectory, filename));
  }
  await symlink(ffmpeg, join(binariesDirectory, "ffmpeg"));
  await symlink(ffprobe, join(binariesDirectory, "ffprobe"));
  for (const [name, path] of [["ffmpeg", ffmpeg], ["ffprobe", ffprobe]] as const) {
    if (await realpath(executable(name, binariesDirectory)) !== await realpath(path)) {
      throw new Error("Remotion did not resolve the shared system " + name);
    }
  }
  return { ffmpeg, ffprobe, binariesDirectory };
}

async function command(argv: string[], env = process.env) {
  const child = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", env });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${argv[0]} exited ${code}: ${err.trim()}`);
  return out;
}

try {
  const { ffmpeg, ffprobe, binariesDirectory } = await prepareSharedBinaries();
  await mkdir(publicDir);
  await copyFile("assets/Roboto.ttf", join(publicDir, "Roboto.ttf"));
  await copyFile("examples/mark.png", join(publicDir, "mark.png"));
  const browser = await ensureBrowser({ browserExecutable: process.env.REMOTION_BROWSER });
  if (!("path" in browser)) throw new Error("Remotion browser unavailable");
  const browserPath = browser.path;
  const t0 = performance.now();
  const serveUrl = await bundle({ entryPoint: resolve("benchmarks/remotion.tsx"), publicDir });
  const bundleMs = performance.now() - t0;
  const composition = await selectComposition({ serveUrl, id: "Intro", browserExecutable: browserPath, chromiumOptions: chromeOpts, binariesDirectory });
  if (composition.width !== config.width || composition.height !== config.height ||
      composition.fps !== config.fps || composition.durationInFrames !== config.frames) throw new Error("Unexpected Intro config");
  async function measure(mode: Mode, out: string) {
    const start = performance.now();
    const mediaArgs: string[][] = [];
    if (mode === "rendrix") {
      await command([process.execPath, "packages/rendrix/src/cli.ts", "render", "examples/intro.tsx", "--renderer", "cpu",
        "--codec", "av1", "--av1-preset", config.preset, "--crf", String(config.crf), "--gop", String(config.gopSize),
        "--muted", "--out", out], { ...process.env, RENDRIX_FFMPEG: ffmpeg, RENDRIX_FFPROBE: ffprobe });
    } else {
      const errors: string[] = [];
      await renderMedia({ serveUrl, composition, outputLocation: out, codec: "av1", muted: true,
        browserExecutable: browserPath, chromiumOptions: chromeOpts, binariesDirectory, hardwareAcceleration: "disable",
        imageFormat: "png", pixelFormat: config.pixelFormat, concurrency: config.concurrency,
        crf: config.crf, gopSize: config.gopSize, onBrowserLog: log => { if (log.type === "error") errors.push(log.text); },
        ffmpegOverride: ({ args }) => {
          if (!args.includes("libaom-av1")) return args;
          const patch = ["-threads", String(config.encoderThreads), "-cpu-used", String(config.cpuUsed),
            "-row-mt", "1", "-b:v", "0", "-tag:v", "av01"];
          const result = [...args.slice(0, -1), ...patch, args.at(-1)!];
          mediaArgs.push(result);
          return result;
        },
      });
      if (mediaArgs.length !== 1 || errors.length) throw new Error("Unexpected Remotion AV1 encode or browser error: " + errors.join("; "));
    }
    const elapsedMs = performance.now() - start;
    const meta = JSON.parse(await command([ffprobe, "-v", "error", "-count_frames", "-show_entries",
      "stream=codec_name,codec_tag_string,pix_fmt,width,height,r_frame_rate,nb_read_frames", "-of", "json", out]));
    const s = meta.streams[0];
    if (meta.streams.length !== 1 || s.codec_name !== "av1" || s.codec_tag_string !== "av01" ||
        s.pix_fmt !== config.pixelFormat || s.width !== config.width || s.height !== config.height ||
        s.r_frame_rate !== config.fps + "/1" || Number(s.nb_read_frames) !== config.frames) {
      throw new Error("Unexpected AV1 export metadata: " + JSON.stringify(meta));
    }
    return { elapsedMs, bytes: (await stat(out)).size, encoderArgs: mediaArgs[0] };
  }

  const reference = join(work, "rendrix-warmup.mp4");
  await measure("rendrix", reference);
  await measure("remotion", join(work, "remotion-warmup.mp4"));
  const runs: Array<Awaited<ReturnType<typeof measure>> & { trial: number; mode: Mode;
    ssim: Awaited<ReturnType<typeof chunkSsim>> }> = [];
  for (let trial = 0; trial < pairs; trial++) {
    for (const mode of trial % 2 ? [...modes].reverse() : modes) {
      const out = join(work, mode + "-" + trial + ".mp4");
      const result = await measure(mode, out);
      const ssim = await chunkSsim(reference, out, config.frames, false);
      if (ssim.min < 0.86) throw new Error("Rendered workload is too dissimilar: " + JSON.stringify(ssim));
      runs.push({ trial, mode, ...result, ssim });
      await rm(out);
    }
  }
  const median = (xs: number[]) => {
    const sorted = [...xs].sort((a, b) => a - b), n = sorted.length;
    return (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2;
  };
  const summary = Object.fromEntries(modes.map(mode => {
    const rows = runs.filter(row => row.mode === mode);
    return [mode, { medianMs: median(rows.map(row => row.elapsedMs)), medianBytes: median(rows.map(row => row.bytes)),
      minSsim: Math.min(...rows.map(row => row.ssim.min)) }];
  }));
  const git = (await command(["git", "rev-parse", "HEAD"])).trim();
  const ffmpegVersion = (await command([ffmpeg, "-version"])).split("\n")[0];
  const chromeVersion = (await command([browserPath, "--version"])).trim();
  const report = { git, bun: Bun.version, remotion: "4.0.547", ffmpegVersion, chromeVersion,
    cpu: cpus()[0]?.model, availableParallelism: availableParallelism(), bundleMs, config, summary, runs,
    notes: "The same system FFmpeg encodes both outputs. Remotion browser setup, bundle, composition selection, warm-ups and post-render verification are excluded. Timings include capture, encode and publication. The pipeline budgets differ: Remotion captures with the stated browser concurrency; both encoders use two threads. Output pixels are not asserted to be identical." };
  await Bun.write(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await rm(work, { recursive: true, force: true });
}
