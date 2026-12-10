import "./lock";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { combineChunks } from "../packages/rendrix/src/combine-chunks";

const baselinePath = process.env.RENDRIX_JOIN_BASE_MODULE;
if (!baselinePath) throw new Error("Set RENDRIX_JOIN_BASE_MODULE to the baseline combineChunks module");
const baseline: typeof combineChunks = (await import(pathToFileURL(resolve(baselinePath)).href)).combineChunks;
const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
const out = resolve(process.env.RENDRIX_BENCH_DIR ?? "artifacts/ci-join");
await mkdir(out, { recursive: true });
const dir = await mkdtemp(join(tmpdir(), "rendrix-join-verify-"));
const median = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
const result = [];
try {
  const inputs = Array.from({ length: 12 }, (_, i) => join(dir, `clip-${i}.mp4`));
  for (const [i, filename] of inputs.entries()) {
    // All clips share encoding settings, but have different source frame patterns.
    const args = ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30",
      "-vf", `hue=h=${i * 24}`, "-frames:v", "50", "-an", "-c:v", "libx264",
      "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-threads", "2", filename];
    const child = Bun.spawnSync([ffmpeg, ...args]);
    if (child.exitCode !== 0) throw new Error(child.stderr.toString());
  }
  for (const chunks of [3, 12]) {
    const samples: Record<"baseline" | "candidate", number[]> = { baseline: [], candidate: [] };
    let expectedHash: string | undefined;
    for (let pair = -1; pair < 7; pair++) {
      const order = pair % 2 === 0 ? ["baseline", "candidate"] as const : ["candidate", "baseline"] as const;
      for (const variant of order) {
        const outputLocation = join(dir, `${chunks}-${pair}-${variant}.mp4`);
        const t = performance.now();
        await (variant === "baseline" ? baseline : combineChunks)({
          videoFiles: inputs.slice(0, chunks), outputLocation, codec: "h264", fps: 30,
          compositionDurationInFrames: chunks * 50, framesPerChunk: 50,
        });
        const wall = performance.now() - t;
        const hash = new Bun.CryptoHasher("sha256").update(await Bun.file(outputLocation).arrayBuffer()).digest("hex");
        expectedHash ??= hash;
        if (expectedHash !== hash) throw new Error(`Joined MP4 was not byte-identical for ${chunks} chunks`);
        if (pair >= 0) samples[variant].push(wall);
        await rm(outputLocation);
      }
    }
    const baseMs = median(samples.baseline), candidateMs = median(samples.candidate);
    result.push({ chunks, fps: 30, frames: chunks * 50, samples, baseMs, candidateMs, speedRatio: baseMs / candidateMs, sha256: expectedHash });
    console.log(`- ${chunks} × 50-frame H.264 MP4s: ${baseMs.toFixed(1)} ms → ${candidateMs.toFixed(1)} ms (${(baseMs / candidateMs).toFixed(2)}×), median of seven paired trials; MP4s byte-identical.`);
  }
  await Bun.write(join(out, "join-results.json"), JSON.stringify({
    baselineCommit: process.env.RENDRIX_JOIN_BASE_COMMIT, candidateCommit: process.env.GITHUB_SHA,
    cpu: cpus()[0]?.model, bun: Bun.version, result,
  }, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
