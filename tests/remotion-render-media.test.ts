import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderMedia, selectComposition } from "rendrix/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/render-media.jsx", import.meta.url));
const inputProps = { colors: ["#000000", "#ffffff", "#000000", "#ffffff", "#000000"] };
const options = { input, inputProps, composition: { id: "Native" }, codec: "h264",
  outputLocation: "unused.mp4", renderer: "cpu" } as const;

test("native renderMedia rejects unsupported migration options before evaluating input", async () => {
  await expect(renderMedia({ ...options, ...{ concurrency: 2 } })).rejects.toThrow("Unsupported native renderMedia option");
  await expect(renderMedia({ ...options, input: "https://example.com/bundle.js" })).rejects.toThrow("trusted local");
  await expect(renderMedia({ ...options, outputLocation: "unused.webm" })).rejects.toThrow("local .mp4");
  await expect(renderMedia({ ...options, frameRange: [3, 1] })).rejects.toThrow("inclusive range");
  await expect(renderMedia({ ...options, frameRange: [] })).rejects.toThrow("nonempty");
  await expect(renderMedia({ ...options, frameRange: [[0, 2], [2, 3]] })).rejects.toThrow("must not overlap");
  await expect(renderMedia({ ...options, frameRange: [[3, 4], [0, 1]] })).rejects.toThrow("must be ordered");
  await expect(renderMedia({ ...options, frameRange: [[0, null], [3, 4]] })).rejects.toThrow("must be last");
  await expect(renderMedia({ ...options, frameRange: [[0, 0], [5, null]] })).rejects.toThrow("inside the composition");
  await expect(renderMedia({ ...options, frameRange: [3, 5] })).rejects.toThrow("inside the composition");
  await expect(renderMedia({ ...options, composition: { id: "Missing" } })).rejects.toThrow("Unknown composition");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia selects local props and inclusive frames with zero-based MP4 timing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-"));
  try {
    const composition = await selectComposition({ input, id: "Native", remotionEntry: true, inputProps });
    for (const [frameRange, luminance] of [
      [[1, 3], [255, 0, 255]], [2, [0]], [[3, null], [255, 0]], [null, [0, 255, 0, 255, 0]],
      [[[1, 1], [3, null]], [255, 255, 0]], [[[1, 1]], [255]],
    ] as const) {
      const outputLocation = join(dir, "native.mp4");
      const result = await renderMedia({ ...options, composition, outputLocation, frameRange, overwrite: true });
      expect(result.out).toBe(outputLocation);
      expect(result.probe.streams[0]).toMatchObject({ codec_name: "h264", width: 64, height: 48,
        nb_read_frames: String(luminance.length), start_time: "0.000000" });
      const ffmpeg = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", outputLocation,
        "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      if (ffmpeg.exitCode) throw new Error(ffmpeg.stderr.toString());
      expect(ffmpeg.stdout.length).toBe(64 * 48 * 3 * luminance.length);
      expect(luminance.map((_, i) => ffmpeg.stdout[i * 64 * 48 * 3])).toEqual([...luminance]);
      const before = await readFile(outputLocation);
      await expect(renderMedia({ ...options, outputLocation, overwrite: false })).rejects.toThrow();
      expect((await readFile(outputLocation)).equals(before)).toBe(true);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!process.env.RENDRIX_ENGINE)("disjoint renderMedia keeps only the matching source video and audio spans", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-cuts-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  function run(...args: string[]) {
    const result = Bun.spawnSync([ffmpeg, "-v", "error", ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout;
  }
  function crossings(pcm: Buffer, offset: number, count: number) {
    let crossings = 0;
    for (let i = offset + 1; i < offset + count; i++) {
      if (pcm.readInt16LE((i - 1) * 2) <= 0 && pcm.readInt16LE(i * 2) > 0) crossings++;
    }
    return crossings;
  }
  try {
    const cutEntry = fileURLToPath(new URL("./fixtures/remotion-scope/render-media-cuts.jsx", import.meta.url));
    const outputLocation = join(dir, "cut.mp4");
    const tones = [440, 1300, 880].flatMap(frequency =>
      ["-f", "lavfi", "-i", `sine=frequency=${frequency}:sample_rate=48000:duration=0.6`]);
    run(...tones, "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]",
      "-map", "[a]", "-ac", "2", join(dir, "tones.wav"));
    const result = await renderMedia({ input: cutEntry, composition: { id: "Cuts" }, codec: "h264",
      outputLocation, publicDir: dir, frameRange: [[2, 5], [12, null]], renderer: "cpu" });
    expect(result.probe.streams[0]).toMatchObject({ codec_name: "h264", nb_read_frames: "10",
      duration: "1.000000", start_time: "0.000000" });
    expect(result.probe.streams[1]).toMatchObject({ codec_name: "aac", sample_rate: "48000", duration: "1.000000" });
    const pixels = run("-i", outputLocation, "-an", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1");
    expect(pixels.length).toBe(10 * 64 * 48 * 3);
    expect(Array.from({length: 10}, (_, i) => pixels[i * 64 * 48 * 3]))
      .toEqual([255, 255, 255, 255, 0, 0, 0, 0, 0, 0]);
    const pcm = run("-i", outputLocation, "-vn", "-ac", "1", "-f", "s16le", "pipe:1");
    for (const [offset, expected] of [[4800, 44], [24000, 88]] as const) {
      expect(Math.abs(crossings(pcm, offset, 4800) - expected)).toBeLessThanOrEqual(1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
