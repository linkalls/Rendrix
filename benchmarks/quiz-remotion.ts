import "./lock";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readdir, realpath, rm, stat, symlink } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { bundle } from "@remotion/bundler";
import { ensureBrowser, renderMedia, RenderInternals, selectComposition } from "@remotion/renderer";
import { chunkSsim } from "./chunk-export";
import { quizRunSpec } from "./quiz-workload";

if (process.platform !== "linux") throw new Error("Use a Linux CPU runner");
const font = process.env.RENDRIX_QUIZ_FONT;
if (!font) throw new Error("Set RENDRIX_QUIZ_FONT to IPA Gothic ipag.ttf");
const repeats = Number(process.env.RENDRIX_QUIZ_REPEATS ?? "1");
const { config: quizConfig, cueSeconds: quizCueSeconds } = quizRunSpec(repeats);
const inputProps = { repeats };
const reportPath = resolve(process.argv[2] ?? "artifacts/quiz-remotion.json");
await mkdir(dirname(reportPath), { recursive: true });
const work = await mkdtemp(join(dirname(reportPath), ".quiz-remotion-"));
const publicDir = join(work, "public");
const config = { ...quizConfig, crf: 18, preset: "veryfast" as const, gopSize: 60, sampleRate: 48000 as const,
  audioBitrate: "160k" as const, encoderThreads: 2, concurrency: Math.min(3, availableParallelism()) };
const { width, height, fps, durationInFrames: frames, sampleRate } = config;
const modes = ["rendrix", "remotion"] as const;
type Mode = typeof modes[number];
const chromiumOptions = { gl: "swangle" as const };
const executable = (type: "ffmpeg" | "ffprobe" | "compositor", binariesDirectory: string | null) =>
  RenderInternals.getExecutablePath({ type, logLevel: "error", indent: false, binariesDirectory });

async function command(args: string[], env = process.env): Promise<Buffer> {
  const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", env, signal: AbortSignal.timeout(120_000) });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${args[0]} exited ${code}: ${err.trim()}`);
  return Buffer.from(out);
}

try {
  const ffmpegPath = Bun.which("ffmpeg"), ffprobePath = Bun.which("ffprobe");
  if (!ffmpegPath || !ffprobePath) throw new Error("Install system FFmpeg and FFprobe");
  const ffmpeg: string = ffmpegPath, ffprobe: string = ffprobePath;
  const dir = dirname(executable("compositor", null));
  const binariesDirectory = join(work, "binaries");
  await mkdir(publicDir);
  await mkdir(binariesDirectory);
  for (const name of await readdir(dir)) {
    if (name !== "ffmpeg" && name !== "ffprobe") await symlink(join(dir, name), join(binariesDirectory, name));
  }
  await symlink(ffprobe, join(binariesDirectory, "ffprobe"));
  const remotionFfmpeg = join(binariesDirectory, "ffmpeg");
  // Some Remotion audio preprocessing calls do not pass through ffmpegOverride
  // and request the bundled libfdk_aac. Ubuntu FFmpeg uses its native AAC encoder.
  // This adapter preserves all unrelated argv and invokes the same system binary.
  await Bun.write(remotionFfmpeg, `#!/usr/bin/python3
import os, sys
binary = ${JSON.stringify(ffmpeg)}
args = sys.argv[1:]
for i in range(len(args) - 1):
    if args[i:i + 2] == ["-c:a", "libfdk_aac"]:
        args[i + 1] = "aac"
        if "-cutoff" in args:
            j = args.index("-cutoff")
            del args[j:j+2]
        break
os.execv(binary, [binary, *args])
`);
  await chmod(remotionFfmpeg, 0o755);
  if (await realpath(executable("ffmpeg", binariesDirectory)) !== await realpath(remotionFfmpeg) ||
      await realpath(executable("ffprobe", binariesDirectory)) !== await realpath(ffprobe) ||
      !(await command([ffmpeg, "-version"])).equals(await command([remotionFfmpeg, "-version"]))) {
    throw new Error("Shared FFmpeg or FFprobe mismatch");
  }
  const localFont = join(publicDir, "ipag.ttf");
  const cues = join(publicDir, "cues.wav");
  const native = join(work, "entry.tsx");
  await copyFile(font, localFont);
  const envelope = quizCueSeconds.map(at => `between(t,${at},${at + 0.18})`).join("+");
  await command([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
    `aevalsrc='0.36*sin(2*PI*620*t)*(${envelope})':s=${sampleRate}:d=${frames / fps}`,
    "-ac", "2", "-c:a", "pcm_s16le", cues]);
  await Bun.write(native, `import { QuizVisual } from ${JSON.stringify(resolve("benchmarks/quiz-workload.tsx"))};
import { useCurrentFrame } from "rendrix";
export const config = ${JSON.stringify(quizConfig)};
export default function Scene() { return <QuizVisual frame={useCurrentFrame()}/>; }`);
  const browser = await ensureBrowser({ browserExecutable: process.env.REMOTION_BROWSER });
  if (!("path" in browser)) throw new Error("Remotion browser unavailable");
  const browserPath = browser.path;
  const startedBundle = performance.now();
  const serveUrl = await bundle({ entryPoint: resolve("benchmarks/quiz-remotion-root.tsx"), publicDir });
  const bundleMs = performance.now() - startedBundle;
  const composition = await selectComposition({ serveUrl, id: "Quiz", inputProps, browserExecutable: browserPath, chromiumOptions, binariesDirectory });
  if (composition.width !== width || composition.height !== height || composition.fps !== fps || composition.durationInFrames !== frames) {
    throw new Error("Mismatched quiz composition");
  }
  async function render(mode: Mode, out: string) {
    const begin = performance.now();
    const encoderArgs: string[][] = [];
    const errors: string[] = [];
    let nativeProfile: unknown;
    if (mode === "rendrix") {
      nativeProfile = JSON.parse((await command([process.execPath, "packages/rendrix/src/cli.ts", "render", native, "--out", out,
        "--renderer", "cpu", "--encoder", "libx264", "--font", localFont, "--crf", String(config.crf), "--x264-preset", config.preset,
        "--gop", String(config.gopSize), "--audio-wav", cues, "--sample-rate", String(sampleRate), "--audio-bitrate", config.audioBitrate],
        { ...process.env, RENDRIX_FFMPEG: ffmpeg, RENDRIX_FFPROBE: ffprobe })).toString());
    } else {
      await renderMedia({ serveUrl, composition, inputProps, codec: "h264", outputLocation: out, binariesDirectory, chromiumOptions,
        browserExecutable: browserPath, hardwareAcceleration: "disable", imageFormat: "png", pixelFormat: "yuv420p",
        concurrency: config.concurrency, audioCodec: "aac", audioBitrate: config.audioBitrate, sampleRate, crf: config.crf,
        x264Preset: config.preset, gopSize: config.gopSize,
        ffmpegOverride: ({ args }) => {
          if (!args.includes("libx264")) return args;
          const result = [...args.slice(0, -1), "-threads", String(config.encoderThreads), args.at(-1)!];
          encoderArgs.push(result);
          return result;
        },
        onBrowserLog: log => { if (log.type === "error") errors.push(log.text); },
      });
    }
    const elapsedMs = performance.now() - begin;
    if (mode === "remotion" && (errors.length || encoderArgs.length !== 1)) {
      throw new Error("Unexpected Remotion encode or browser errors: " + errors.join("; "));
    }
    return { elapsedMs, bytes: (await stat(out)).size, nativeProfile, encoderArgs: encoderArgs[0] };
  }
  async function verify(path: string) {
    const data = JSON.parse((await command([ffprobe, "-v", "error", "-count_frames", "-show_entries",
      "stream=codec_name,width,height,pix_fmt,nb_read_frames,r_frame_rate,duration,sample_rate,channels", "-of", "json", path])).toString());
    const [video, audio] = data.streams;
    if (data.streams.length !== 2 || video.codec_name !== "h264" || video.width !== width || video.height !== height ||
      video.pix_fmt !== "yuv420p" || Number(video.nb_read_frames) !== frames || video.r_frame_rate !== fps + "/1" ||
      Math.abs(Number(video.duration) - frames / fps) > 0.001 || audio.codec_name !== "aac" ||
      audio.channels !== 2 || Number(audio.sample_rate) !== sampleRate || Math.abs(Number(audio.duration) - frames / fps) > 0.04) {
      throw new Error("Unexpected video/audio streams: " + JSON.stringify(data));
    }
    const pcm = await command([ffmpeg, "-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-f", "s16le", "pipe:1"]);
    function rms(from: number, to: number) {
      const start = Math.round(from * sampleRate), stop = Math.round(to * sampleRate);
      let energy = 0;
      for (let i = start; i < stop; i++) energy += (pcm.readInt16LE(i * 2) / 32768) ** 2;
      return Math.sqrt(energy / (stop - start));
    }
    const audioCues = quizCueSeconds.map(at => ({
      inside: rms(at + 0.045, at + 0.135), before: rms(at - 0.12, at - 0.045), after: rms(at + 0.23, at + 0.30),
    }));
    if (audioCues.some(cue => cue.inside < 0.12 || cue.before > 0.015 || cue.after > 0.015)) {
      throw new Error("Cue missing or outside the expected clock: " + JSON.stringify(audioCues));
    }
    return { audioCues };
  }

  const reference = join(work, "native-warmup.mp4");
  const browserWarmup = join(work, "browser-warmup.mp4");
  await render("rendrix", reference);
  await render("remotion", browserWarmup);
  await verify(reference);
  await verify(browserWarmup);
  const runs: Array<Awaited<ReturnType<typeof render>> & Awaited<ReturnType<typeof verify>> &
    { mode: Mode; pair: number; visual: Awaited<ReturnType<typeof chunkSsim>> }> = [];
  for (let pair = 0; pair < 3; pair++) {
    for (const mode of pair % 2 ? [...modes].reverse() : modes) {
      const out = join(work, mode + "-" + pair + ".mp4");
      const result = await render(mode, out);
      const audio = await verify(out);
      const visual = await chunkSsim(reference, out, frames, false);
      if (visual.min < 0.95) throw new Error("Visual mismatch: " + JSON.stringify(visual));
      runs.push({ mode, pair, ...result, ...audio, visual });
      await rm(out);
    }
  }
  const median = (n: number[]) => [...n].sort((a, b) => a - b)[1]!;
  const summary = Object.fromEntries(modes.map(mode => {
    const samples = runs.filter(run => run.mode === mode);
    return [mode, { elapsedMs: median(samples.map(x => x.elapsedMs)), bytes: median(samples.map(x => x.bytes)),
      minFrameSsim: Math.min(...samples.map(x => x.visual.min)), pairs: samples.map(x => x.elapsedMs) }];
  }));
  const report = { commit: (await command(["git", "rev-parse", "HEAD"])).toString().trim(),
    bun: Bun.version, remotion: "4.0.547", ffmpeg: (await command([ffmpeg, "-version"])).toString().split("\n")[0],
    fontSha256: createHash("sha256").update(await Bun.file(localFont).bytes()).digest("hex"), cpu: cpus()[0]?.model, bundleMs, repeats, config, summary, runs,
    boundary: "Same Linux host and system FFmpeg (the Remotion adapter replaces its bundled libfdk_aac request with native AAC), 720p30 with a 21-second authored segment repeated on one continuous timeline. One full warm-up each; three alternating pairs. Render/encode/mux only; setup, bundle and verification excluded. Synthetic cues, no speech generation. Browser concurrency differs from native scheduling. SSIM is not pixel equality." };
  await Bun.write(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(report.boundary);
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await rm(work, { recursive: true, force: true });
}
