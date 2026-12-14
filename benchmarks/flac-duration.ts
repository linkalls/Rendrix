import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { probeLocalAudioDuration } from "../packages/rendrix/src/remotion-audio-metadata";

const root = await mkdtemp(join(tmpdir(), "rendrix-flac-duration-"));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const prior = process.env.RENDRIX_DIRECT_FLAC_DURATION;
const count = 24, measuredPairs = 5;
function run(args: string[]) {
  const p = Bun.spawnSync(args, { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 15_000 });
  if (!p.success) throw Error(p.stderr.toString());
  return p.stdout.toString();
}
try {
  const files = Array.from({ length: count }, (_, i) => {
    const rate = [16_000, 44_100, 48_000, 96_000][i % 4]!;
    const file = join(root, "cue-" + i + ".flac");
    run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=f=" + (440 + i) + ":r=" + rate,
      "-af", "atrim=end_sample=" + (Math.round(rate * (0.4 + i / 20)) + 7),
      "-ac", String(1 + i % 2), "-c:a", "flac", file]);
    return file;
  });
  const stats: Record<"ffprobe" | "direct", number[]> = { ffprobe: [], direct: [] };
  let reference: number[] | undefined;
  for (let n = 0; n <= measuredPairs; n++) {
    for (const mode of n % 2 === 0 ? ["ffprobe", "direct"] as const : ["direct", "ffprobe"] as const) {
      process.env.RENDRIX_DIRECT_FLAC_DURATION = mode === "direct" ? "1" : "0";
      const durations: number[] = [], start = performance.now();
      for (const file of files) durations.push(await probeLocalAudioDuration(file, root));
      const ms = performance.now() - start;
      assert.deepEqual(durations, reference ?? durations);
      reference ??= durations;
      if (n > 0) stats[mode].push(ms);
    }
  }
  const median = (results: number[]) => +results.toSorted((a, b) => a - b)[results.length >> 1]!.toFixed(2);
  console.log(JSON.stringify({ cpu: cpus()[0]?.model, platform: process.platform, bun: Bun.version,
    ffprobe: run([ffprobe, "-version"]).split("\n")[0], count, measuredPairs, warmupPairs: 1,
    identicalDurations: reference, medianMs: { ffprobe: median(stats.ffprobe), direct: median(stats.direct) }, samplesMs: stats }, null, 2));
} finally {
  if (prior === undefined) delete process.env.RENDRIX_DIRECT_FLAC_DURATION;
  else process.env.RENDRIX_DIRECT_FLAC_DURATION = prior;
  await rm(root, { recursive: true, force: true });
}
