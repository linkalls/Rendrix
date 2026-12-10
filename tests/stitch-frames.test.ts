import { expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeCancelSignal, renderFrames, stitchFramesToVideo } from "rendrix/render";

const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const ffmpegAvailable = !!Bun.which(ffmpeg) && !!Bun.which(ffprobe);
const size = { width: 64, height: 48, fps: 24 } as const;
const frameBytes = size.width * size.height * 3;

function command(...args: string[]) {
  const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
}

function makeFrame(path: string, color: string, dimensions = "64x48", rgba = false) {
  command(ffmpeg, "-v", "error", "-f", "lavfi", "-i",
    `color=${color}:s=${dimensions}${rgba ? ",format=rgba" : ""}`,
    "-frames:v", "1", "-threads", "1", path);
}

function readVideo(path: string) {
  return command(ffmpeg, "-v", "error", "-i", path, "-an", "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "pipe:1");
}

test("stitch rejects remote paths, ambiguous cancellation, foreign assets and invalid settings", async () => {
  const base = { ...size, frames: ["not-needed.png"] };
  await expect(stitchFramesToVideo({ ...base, frames: [] })).rejects.toThrow("1 to 100,000");
  await expect(stitchFramesToVideo({ ...base, frames: ["https://example.test/img.png"] })).rejects.toThrow("local frame");
  await expect(stitchFramesToVideo({ ...base, width: 63 })).rejects.toThrow("even dimensions");
  await expect(stitchFramesToVideo({ ...base, fps: 240.1 })).rejects.toThrow("integer fps");
  await expect(stitchFramesToVideo({ ...base, outputLocation: "unused.webm" })).rejects.toThrow("local .mp4");
  await expect(stitchFramesToVideo({ ...base, cancelSignal: new AbortController().signal,
    signal: new AbortController().signal })).rejects.toThrow("not both");
  const unsupported = { ...base, assetsInfo: {} };
  await expect(stitchFramesToVideo(unsupported)).rejects.toThrow("option: assetsInfo");
  const cancelled = makeCancelSignal();
  cancelled.cancel();
  await expect(stitchFramesToVideo({ ...base, cancelSignal: cancelled.cancelSignal })).rejects.toThrow("cancelled");
});

test.skipIf(!ffmpegAvailable)("PNG stitch respects explicit order, retains constant timestamps and composites alpha onto black", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-test-"));
  try {
    const red = join(dir, "b 赤 [1] %.png");
    const blue = join(dir, "a 青 [2].png");
    makeFrame(red, "red@0.5", undefined, true);
    makeFrame(blue, "blue", undefined, true);
    const frames = [red, blue, red] as const;
    const mp4 = join(dir, "movie.mp4");
    expect(await stitchFramesToVideo({ ...size, frames, outputLocation: mp4 })).toBeNull();
    const inMemory = await stitchFramesToVideo({ ...size, frames, outputLocation: null });
    expect(inMemory.equals(await readFile(mp4))).toBe(true);
    const decoded = readVideo(mp4);
    expect(decoded.length).toBe(frameBytes * 3);
    for (const index of [0, 2]) {
      const [r, g, b] = decoded.subarray(frameBytes * index, frameBytes * index + 3);
      expect(r).toBeGreaterThan(115);
      expect(r).toBeLessThan(140);
      expect(g! + b!).toBeLessThan(10);
    }
    expect(decoded[frameBytes + 2]).toBeGreaterThan(240);
    const timeline = JSON.parse(command(ffprobe, "-v", "error", "-select_streams", "v:0", "-show_frames",
      "-show_entries", "frame=best_effort_timestamp_time", "-of", "json", mp4).toString());
    const timestamps = timeline.frames.map((f: { best_effort_timestamp_time: string }) => Number(f.best_effort_timestamp_time));
    expect(timestamps).toHaveLength(3);
    for (const [index, pts] of timestamps.entries()) expect(pts).toBeCloseTo(index / size.fps, 5);
    expect((await readdir(dir)).sort()).toEqual(["a 青 [2].png", "b 赤 [1] %.png", "movie.mp4"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable)("single images larger than the stdin pipe are not truncated", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-pipe-"));
  try {
    const width = 384, height = 256;
    const bytes = Buffer.allocUnsafe(width * height * 3);
    let random = 0x3257facd;
    for (let i = 0; i < bytes.length; i++) {
      random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
      bytes[i] = random & 255;
    }
    const frame = join(dir, "noise.png");
    const encoded = Bun.spawnSync([ffmpeg, "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", `${width}x${height}`, "-i", "pipe:0", "-frames:v", "1", "-threads", "1", frame],
    { stdin: bytes, stderr: "pipe", timeout: 10_000 });
    if (encoded.exitCode !== 0) throw new Error(encoded.stderr.toString());
    expect((await readFile(frame)).length).toBeGreaterThan(128 * 1024);
    const out = join(dir, "movie.mp4");
    await stitchFramesToVideo({ width, height, fps: 30, frames: [frame, frame, frame], outputLocation: out });
    expect(readVideo(out).length).toBe(bytes.length * 3);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable || !process.env.RENDRIX_ENGINE)(
  "JPEG renderFrames output can be stitched without re-running the composition",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-jpeg-"));
    try {
      const input = fileURLToPath(new URL("./fixtures/remotion-scope/color-bars.tsx", import.meta.url));
      const outputDir = join(dir, "frames");
      const seq = await renderFrames({ input, composition: { id: "ColorBars" }, renderer: "cpu", outputDir });
      const frames = (await readdir(outputDir)).sort().map(file => join(outputDir, file));
      expect(seq.frameCount).toBe(3);
      const outputLocation = join(dir, "preview.mp4");
      await stitchFramesToVideo({ width: 160, height: 64, fps: seq.fps, frames, imageFormat: "jpeg", outputLocation });
      const raw = readVideo(outputLocation);
      expect(raw.length).toBe(160 * 64 * 3 * 3);
      expect(raw.some(v => v > 230)).toBe(true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 20_000,
);

test.skipIf(!ffmpegAvailable)("invalid/missing frames and no-clobber preserve an actual earlier MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-retry-"));
  try {
    const red = join(dir, "red.png");
    const wrong = join(dir, "wrong.png");
    const cut = join(dir, "cut.png");
    const out = join(dir, "output.mp4");
    makeFrame(red, "red");
    makeFrame(wrong, "blue", "32x32");
    await Bun.write(cut, (await readFile(red)).subarray(0, -6));
    await stitchFramesToVideo({ ...size, frames: [red], outputLocation: out });
    const before = await readFile(out);
    await expect(stitchFramesToVideo({ ...size, frames: [red], outputLocation: out })).rejects.toThrow("Output already exists");
    for (const [bad, detail] of [[wrong, "expected 64x48, got 32x32"], [cut, "complete PNG"], [join(dir, "missing"), "ENOENT"]]) {
      await expect(stitchFramesToVideo({ ...size, frames: [red, bad], outputLocation: out, force: true })).rejects.toThrow(detail);
      expect(await readFile(out)).toEqual(before);
    }
    expect((await readdir(dir)).sort()).toEqual(["cut.png", "output.mp4", "red.png", "wrong.png"]);
    await stitchFramesToVideo({ ...size, frames: [red, red], outputLocation: out, force: true });
    expect(readVideo(out).length).toBe(frameBytes * 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!ffmpegAvailable || process.platform !== "linux")(
  "cancelling final verification kills the probe and does not replace the destination",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-stitch-cancel-"));
    const previous = process.env.RENDRIX_FFPROBE;
    const control = makeCancelSignal();
    let operation: Promise<unknown> | undefined;
    try {
      const frame = join(dir, "image.png");
      const outputLocation = join(dir, "out.mp4");
      const marker = join(dir, "probe.pid");
      makeFrame(frame, "red");
      await stitchFramesToVideo({ ...size, frames: [frame], outputLocation });
      const original = await readFile(outputLocation);
      const shim = join(dir, "ffprobe");
      await Bun.write(shim, `#!/bin/sh
printf '%s\\n' "$$" > "${marker}"
exec sleep 90
`);
      await chmod(shim, 0o755);
      process.env.RENDRIX_FFPROBE = shim;
      operation = stitchFramesToVideo({ ...size, frames: [frame, frame], outputLocation, force: true,
        cancelSignal: control.cancelSignal, timeoutMs: 8_000 }).then(() => null, error => error);
      const start = performance.now();
      while (!await Bun.file(marker).exists() && performance.now() - start < 5_000) await Bun.sleep(20);
      const pid = Number(await Bun.file(marker).text());
      expect(pid).toBeGreaterThan(1);
      control.cancel();
      expect(await operation).toBe(control.cancelSignal.reason);
      expect(() => process.kill(pid, 0)).toThrow();
      expect(await readFile(outputLocation)).toEqual(original);
      expect((await readdir(dir)).some(file => file.startsWith(".rendrix-stitch-"))).toBe(false);
    } finally {
      control.cancel();
      await operation;
      if (previous === undefined) delete process.env.RENDRIX_FFPROBE;
      else process.env.RENDRIX_FFPROBE = previous;
      await rm(dir, { recursive: true, force: true });
    }
  }, 20_000,
);
