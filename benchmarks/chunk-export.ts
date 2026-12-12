import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

export const chunkVariants = ["rendrix-serial-chunks", "rendrix-parallel-2"] as const;
export type ChunkVariant = typeof chunkVariants[number];
const cli = "packages/rendrix/src/cli.ts";

async function run(args: string[]) {
  const child = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`Rendrix ${args[0]} exited ${code}: ${err.trim()}`);
  return JSON.parse(out);
}

// Exactly three contiguous chunks; the final chunk may be shorter. Use the
// production CLI for both the render and the verified packet-copy join.
export async function chunkExport(kind: ChunkVariant, input: string, out: string, fps: number, frames: number,
  flags: string[], codec: "h264" | "av1" = "h264") {
  const framesPerChunk = Math.ceil(frames / 3);
  const workers = kind === "rendrix-serial-chunks" ? 1 : 2;
  const dir = await mkdtemp(join(dirname(out), ".split-"));
  const paths = Array.from({ length: Math.ceil(frames / framesPerChunk) }, (_, i) => join(dir, `chunk-${i}.mp4`));
  let next = 0;
  let failure: unknown;
  const start = performance.now();
  const perChunk: { wall_ms: number; metrics: unknown }[] = [];
  try {
    await Promise.all(Array.from({ length: workers }, async () => {
      while (!failure) {
        const i = next++;
        if (i >= paths.length) return;
        const first = i * framesPerChunk, last = Math.min(first + framesPerChunk, frames) - 1;
        const t = performance.now();
        try {
          const metrics = await run(["render", input, "--renderer", "cpu", "--codec", codec,
            ...flags, "--out", paths[i]!, "--frames", `${first}-${last}`]);
          perChunk[i] = { wall_ms: performance.now() - t, metrics };
        } catch (error) { failure ??= error; }
      }
    }));
    if (failure) throw failure;
    const split_wall_ms = performance.now() - start;
    const t = performance.now();
    await run(["combine-chunks", "--out", out, "--codec", codec, "--fps", String(fps), "--duration", String(frames),
      "--frames-per-chunk", String(framesPerChunk), "--", ...paths]);
    return { workers, frames_per_chunk: framesPerChunk, split_wall_ms, join_wall_ms: performance.now() - t, chunks: perChunk };
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

export async function chunkSsim(reference: string, actual: string, frames: number, enforce: boolean) {
  const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
  const child = Bun.spawn([ffmpeg, "-v", "error", "-filter_complex_threads", "2", "-i", reference, "-i", actual,
    "-lavfi", "[0:v]setpts=PTS-STARTPTS[a];[1:v]setpts=PTS-STARTPTS[b];[a][b]ssim=stats_file=-",
    "-an", "-f", "null", "-"], { stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`SSIM verification failed: ${err.trim()}`);
  const scores = [...out.matchAll(/\bAll:(\d+(?:\.\d+)?)/gu)].map(x => Number(x[1]));
  if (scores.length !== frames || scores.some(v => v < 0 || v > 1 || !Number.isFinite(v))) {
    throw new Error(`SSIM verified ${scores.length} frames, expected ${frames}`);
  }
  const min = Math.min(...scores);
  if (enforce && min < 0.96) throw new Error(`Chunk export has an unexpected frame (minimum SSIM ${min})`);
  return { mean: scores.reduce((a, b) => a + b, 0) / frames, min, frames };
}
