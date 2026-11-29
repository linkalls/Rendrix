import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ffmpeg = process.env.RENDRIX_FFMPEG ?? "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE ?? "ffprobe";
const script = fileURLToPath(new URL("../benchmarks/compare-visuals.ts", import.meta.url));

test.skipIf(!Bun.which(ffmpeg) || !Bun.which(ffprobe))("visual comparison checks decoded PTS across different MP4 timescales", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-visuals-"));
  try {
    for (const [name, timescale, offset] of [
      ["native", "90000", "0"], ["reference", "30000", "0"], ["shifted", "30000", "1"],
    ]) {
      const generated = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=32x32:r=30:d=0.1",
        "-output_ts_offset", offset, "-video_track_timescale", timescale, `${name}.mp4`], { cwd: dir });
      if (generated.exitCode !== 0) throw new Error(generated.stderr.toString());
    }
    const matching = Bun.spawnSync([process.execPath, script, "native.mp4", "reference.mp4"], { cwd: dir });
    if (matching.exitCode !== 0) throw new Error(matching.stderr.toString());
    const report = await Bun.file(join(dir, "artifacts/performance/visual/comparison/metrics.json")).json();
    expect(report.matched_video_pts).toBe(3);
    expect(report.native_bytes).toBeGreaterThan(0);
    expect(report.ssim).toContain("All:1.000000");

    const shifted = Bun.spawnSync([process.execPath, script, "native.mp4", "shifted.mp4"], { cwd: dir });
    expect(shifted.exitCode).not.toBe(0);
    expect(shifted.stderr.toString()).toContain("Decoded video PTS differ at frame 0");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);
