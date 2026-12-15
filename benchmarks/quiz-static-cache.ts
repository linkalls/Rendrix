import "./lock";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { quizRunSpec } from "./quiz-workload";

const font = process.env.RENDRIX_QUIZ_FONT;
if (!font || !(await Bun.file(font).exists())) throw new Error("Set RENDRIX_QUIZ_FONT to IPA Gothic ipag.ttf");
const illustrated = process.env.RENDRIX_QUIZ_DIAGRAM === "1" ||
  process.env.GITHUB_REF_NAME?.startsWith("bench/japanese-quiz-static-svg-") === true;
const inlinePhoto = process.env.RENDRIX_QUIZ_INLINE_PHOTO === "1" ||
  process.env.GITHUB_REF_NAME?.startsWith("bench/japanese-quiz-static-photo-") === true;
const { config, cueSeconds } = quizRunSpec(3);
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const cli = resolve("packages/rendrix/src/cli.ts");
const env = { ...process.env, RENDRIX_STATIC_CACHE: "0" };
async function run(args: string[]) {
  const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", env, signal: AbortSignal.timeout(120_000) });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${args[0]} exited ${code}: ${err.trim()}`);
  return out;
}

await mkdir("artifacts", { recursive: true });
const work = await mkdtemp(resolve("artifacts/quiz-static-cache-"));
try {
  const entry = join(work, "entry.tsx");
  const audio = join(work, "cues.wav");
  let photo: string | undefined;
  if (inlinePhoto) {
    const jpeg = join(work, "diagram.jpg");
    await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=256x224:r=1",
      "-frames:v", "1", "-c:v", "mjpeg", "-threads:v", "1", "-q:v", "3", jpeg]);
    photo = "data:image/jpeg;base64," + Buffer.from(await Bun.file(jpeg).arrayBuffer()).toString("base64");
  }
  await Bun.write(entry, `import { QuizVisual } from ${JSON.stringify(resolve("benchmarks/quiz-workload.tsx"))};
import { useCurrentFrame } from "rendrix";
export const config = ${JSON.stringify(config)};
export default function Scene(){return <QuizVisual frame={useCurrentFrame()} illustrated={${illustrated}}${photo ? " photo={" + JSON.stringify(photo) + "}" : ""}/>;}
`);
  const envelope = cueSeconds.map(at => `between(t,${at},${at + 0.18})`).join("+");
  await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i",
    `aevalsrc='0.36*sin(2*PI*620*t)*(${envelope})':s=48000:d=${config.durationInFrames / config.fps}`,
    "-ac", "2", "-c:a", "pcm_s16le", audio]);
  const samples: { pair: number; cached: boolean; elapsedMs: number; reused: number;
    rasterMs: number; layoutMs: number; encodeWriteMs: number }[] = [];
  let reference: string | undefined;
  for (let pair = -1; pair < 3; pair++) {
    for (const cached of pair % 2 === 0 ? [false, true] : [true, false]) {
      const out = join(work, `${pair}-${cached}.mp4`);
      const args = [process.execPath, cli, "render", entry, "--renderer", "cpu",
        "--out", out, "--encoder", "libx264", "--crf", "18", "--x264-preset", "veryfast", "--gop", "60",
        "--font", resolve(font), "--audio-wav", audio, "--audio-bitrate", "160k"];
      const begin = performance.now();
      const profile = JSON.parse(await run([...args, ...(cached ? ["--reuse-static-frames"] : [])]));
      const elapsedMs = performance.now() - begin;
      if (profile.backend !== "cpu" || profile.frames !== config.durationInFrames || profile.static_cache.enabled !== cached ||
          (cached ? profile.static_cache.reuses <= 0 : profile.static_cache.reuses !== 0)) {
        throw new Error("Unexpected renderer, frame or reuse count");
      }
      const hash = (await run([ffmpeg, "-v", "error", "-i", out, "-map", "0:v:0", "-map", "0:a:0",
        "-c:v", "rawvideo", "-threads:v", "1", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le",
        "-f", "streamhash", "-hash", "sha256", "pipe:1"])).trim();
      if (hash.split("\n").length !== 2 || (reference && reference !== hash)) throw new Error("Decoded image or sound changed");
      reference = hash;
      if (pair >= 0) samples.push({ pair, cached, elapsedMs, reused: profile.static_cache.reuses,
        rasterMs: profile.raster_ms, layoutMs: profile.layout_ms, encodeWriteMs: profile.encode_write_ms });
      await rm(out);
    }
  }
  const median = (on: boolean) => samples.filter(x => x.cached === on).map(x => x.elapsedMs).sort((a,b) => a-b)[1]!;
  const data = { commit: (await run(["git", "rev-parse", "HEAD"])).trim(), cpu: cpus()[0]?.model, bun: Bun.version,
    config, illustrated, inlinePhoto, beforeMs: median(false), afterMs: median(true), speedup: median(false)/median(true),
    decodedHashes: reference, samples,
    condition: "Same native release and FFmpeg configuration, CPU only, 3 repetitions of the 21 s quiz. One warmup per mode, 3 alternating pairs. Decoding and test-asset generation not timed." };
  const json = JSON.stringify(data, null, 2);
  await Bun.write("artifacts/quiz-static-cache.json", json + "\n");
  console.log(json);
} finally {
  await rm(work, { recursive: true, force: true });
}
