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
  await expect(renderMedia({ ...options, frameRange: [3, 5] })).rejects.toThrow("inside the composition");
  await expect(renderMedia({ ...options, composition: { id: "Missing" } })).rejects.toThrow("Unknown composition");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native renderMedia selects local props and inclusive frames with zero-based MP4 timing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-render-media-"));
  try {
    const composition = await selectComposition({ input, id: "Native", remotionEntry: true, inputProps });
    for (const [frameRange, luminance] of [
      [[1, 3], [255, 0, 255]], [2, [0]], [[3, null], [255, 0]], [null, [0, 255, 0, 255, 0]],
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
