import "./lock";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { availableParallelism, cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chunkExport, chunkSsim, type ChunkVariant } from "./chunk-export";

const reportPath = resolve(process.argv[2] ?? "artifacts/av1-chunks.json");
await mkdir(dirname(reportPath), { recursive: true });
const work = await mkdtemp(join(dirname(reportPath), ".av1-chunks-"));
const input = "examples/intro.tsx";
const config = { width: 1280, height: 720, fps: 30, frames: 150, encoderThreadsPerProcess: 2, crf: 30, gop: 50, preset: "draft" };
const flags = ["--muted", "--av1-preset", config.preset, "--crf", String(config.crf), "--gop", String(config.gop)];
const modes = ["single", "rendrix-serial-chunks", "rendrix-parallel-2"] as const;
type Mode = typeof modes[number];

async function command(argv: string[]) {
  const child = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`${argv[0]} exited ${code}: ${err.trim()}`);
  return out;
}

async function render(mode: Mode, output: string) {
  const start = performance.now();
  let detail: Awaited<ReturnType<typeof chunkExport>> | undefined;
  if (mode === "single") {
    await command([process.execPath, "packages/rendrix/src/cli.ts", "render", input,
      "--renderer", "cpu", "--codec", "av1", "--out", output, ...flags]);
  } else {
    detail = await chunkExport(mode as ChunkVariant, input, output, config.fps, config.frames, flags, "av1");
  }
  const elapsedMs = performance.now() - start;
  const probe = JSON.parse(await command([process.env.RENDRIX_FFPROBE ?? "ffprobe", "-v", "error", "-count_frames",
    "-show_entries", "stream=codec_name,codec_tag_string,width,height,r_frame_rate,nb_read_frames", "-of", "json", output]));
  const video = probe.streams[0];
  if (probe.streams.length !== 1 || video.codec_name !== "av1" || video.codec_tag_string !== "av01" ||
      video.width !== config.width || video.height !== config.height || video.r_frame_rate !== config.fps + "/1" ||
      Number(video.nb_read_frames) !== config.frames) throw new Error("Unexpected AV1 export metadata");
  return { mode, elapsedMs, bytes: (await stat(output)).size, joinMs: detail?.join_wall_ms };
}

try {
  const reference = join(work, "single-warmup.mp4");
  for (const mode of modes) await render(mode, join(work, mode + "-warmup.mp4"));
  const runs: Array<Awaited<ReturnType<typeof render>> & { trial: number; ssim: Awaited<ReturnType<typeof chunkSsim>> }> = [];
  for (let trial = 0; trial < 3; trial++) {
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[(trial + i) % modes.length]!;
      const out = join(work, mode + "-" + trial + ".mp4");
      const result = await render(mode, out);
      const ssim = await chunkSsim(reference, out, config.frames, true);
      runs.push({ trial, ...result, ssim });
      await rm(out);
    }
  }
  const summary = Object.fromEntries(modes.map(mode => {
    const rows = runs.filter(row => row.mode === mode);
    return [mode, {
      medianMs: rows.map(row => row.elapsedMs).sort((a, b) => a - b)[1],
      medianBytes: rows.map(row => row.bytes).sort((a, b) => a - b)[1],
      minSsim: Math.min(...rows.map(row => row.ssim.min)),
    }];
  }));
  const git = await command(["git", "rev-parse", "HEAD"]);
  const ffmpeg = (await command([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-version"])).split("\n")[0];
  const report = { git: git.trim(), bun: Bun.version, ffmpeg, cpu: cpus()[0]?.model,
    availableParallelism: availableParallelism(), config, summary, runs,
    notes: "One warm-up per mode; three rotating rounds. Elapsed time includes the verified join but excludes post-render decoding and SSIM. Parallel chunks use up to two encoder processes, each with two threads. Same CRF does not imply identical pixels between split and single exports." };
  await Bun.write(reportPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await rm(work, { recursive: true, force: true });
}
