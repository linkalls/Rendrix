import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stitchFramesToVideo, type StitchFramesOptions } from "../packages/rendrix/src/stitch-frames";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
function run(exe: string, ...args: string[]) {
  const p = Bun.spawnSync([exe, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  if (!p.success) throw new Error(exe + ": " + p.stderr.toString());
  return p.stdout.toString();
}
const basePath = process.argv[2];
if (!basePath) throw new Error("Usage: bun benchmarks/stitch-holds.ts BASELINE_MODULE.ts [RESULT.json]");
const base = await import(pathToFileURL(resolve(basePath)).href) as {
  stitchFramesToVideo: typeof stitchFramesToVideo;
};
const resultPath = resolve(process.argv[3] ?? "artifacts/stitch-holds-results.json");
const dir = await mkdtemp(join(tmpdir(), "rendrix-hold-pairs-"));
const width = 1280, height = 720, fps = 29;
const sourceFormat = process.env.RENDRIX_STITCH_FORMAT ?? "rgba";
if (sourceFormat !== "rgb24" && sourceFormat !== "rgba") throw new Error("Use rgb24 or rgba for RENDRIX_STITCH_FORMAT");
const holds = [57, 1, 120, 103, 154];
const frameCount = holds.reduce((a, b) => a + b, 0);
const crypt = (data: Buffer) => createHash("sha256").update(data).digest("hex");
try {
  // Generated media only. All setup and inspection run outside timed exports.
  run(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=1",
    "-frames:v", String(holds.length), "-vf", sourceFormat === "rgb24" ? "format=rgb24" : "format=rgba,colorchannelmixer=aa=0.72",
    "-filter_threads", "1", "-threads", "1", join(dir, "card-%d.png"));
  const frames = holds.map((holdFrames, i) => ({ path: join(dir, "card-" + (i + 1) + ".png"), holdFrames }));
  const audioWav = join(dir, "tone.wav");
  run(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=24000:duration=14",
    "-c:a", "pcm_s16le", audioWav);
  const options: StitchFramesOptions = {
    frames, width, height, fps, audioWav, crf: 18,
    chapters: [{ startFrame: 0, title: "開始" }, { startFrame: 178, title: "確認" }],
  };
  const paths = { baseline: join(dir, "baseline.mp4"), candidate: join(dir, "candidate.mp4") };
  const exporters = { baseline: base.stitchFramesToVideo, candidate: stitchFramesToVideo };
  type Mode = keyof typeof exporters;
  let reference: string | undefined;
  async function measure(mode: Mode) {
    const outputLocation = paths[mode];
    const start = performance.now();
    await exporters[mode]({ ...options, outputLocation, force: true });
    const elapsed = (performance.now() - start) / 1000;
    const sha = crypt(await readFile(outputLocation));
    if (reference && sha !== reference) throw new Error("Timed MP4 differs from baseline");
    reference = sha;
    return elapsed;
  }
  await measure("baseline");
  await measure("candidate");
  const pairs: { order: Mode[]; baseline: number; candidate: number }[] = [];
  for (let i = 0; i < 5; i++) {
    const order: Mode[] = i % 2 === 0 ? ["baseline", "candidate"] : ["candidate", "baseline"];
    const pair = { order, baseline: 0, candidate: 0 };
    for (const mode of order) pair[mode] = await measure(mode);
    pairs.push(pair);
  }
  const media = JSON.parse(run(ffprobe, "-v", "error", "-show_streams", "-show_chapters", "-of", "json", paths.candidate));
  if (media.streams[0]?.codec_name !== "h264" || media.streams[0]?.nb_frames !== String(frameCount) ||
      media.streams[0]?.width !== width || media.streams[0]?.height !== height ||
      media.streams[1]?.codec_name !== "aac" || media.chapters?.length !== 2) {
    throw new Error("Unexpected benchmark picture, sound or chapters");
  }
  const median = (mode: Mode) => pairs.map(pair => pair[mode]).sort((a, b) => a - b)[2]!;
  const baselineMedian = median("baseline"), candidateMedian = median("candidate");
  const result = {
    baselineSha: process.env.RENDRIX_STITCH_BASE ?? null, candidateSha: process.env.GITHUB_SHA ?? null,
    cpu: cpus()[0]?.model, logicalCpuCount: cpus().length, kernel: release(),
    bun: Bun.version, ffmpeg: run(ffmpeg, "-version").split("\n")[0],
    workload: { width, height, fps, frameCount, holds, sourceFormat, crf: options.crf, audio: "24 kHz mono to 48 kHz AAC" },
    sha256: reference, pairs, baselineMedian, candidateMedian, speedup: baselineMedian / candidateMedian,
  };
  const report = JSON.stringify(result, null, 2) + "\n";
  await mkdir(dirname(resultPath), { recursive: true });
  await writeFile(resultPath, report);
  console.log(report);
} finally { await rm(dir, { force: true, recursive: true }); }
