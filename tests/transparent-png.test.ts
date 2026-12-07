import { expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderFrames, renderStill } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));

async function rawRgba(file: string) {
  const child = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg",
    "-v", "error", "-i", file, "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
    { stdout: "pipe", stderr: "pipe" });
  const [bits, error, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited,
  ]);
  if (code !== 0) throw new Error(error);
  return new Uint8Array(bits);
}

test.skipIf(!engine)("still and PNG sequence preserve straight alpha and reset the canvas between frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-transparent-"));
  try {
    const base = { input, remotionEntry: true, composition: "Overlay", renderer: "cpu" as const };
    const single = join(dir, "overlay.png");
    await renderStill({ ...base, out: single, transparent: true });
    const sequence = join(dir, "sequence");
    const child = Bun.spawn([process.execPath, cli, "render-frames", input, "--out", sequence, "--transparent",
      "--remotion-entry", "--composition", "Overlay", "--renderer", "cpu"], {
      stdout: "pipe", stderr: "pipe", env: { ...process.env, RENDRIX_FFMPEG: join(dir, "not-installed"), RENDRIX_FFPROBE: join(dir, "not-installed") },
    });
    const [, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(err);
    const f0 = join(sequence, "frame-000000.png");
    const f1 = join(sequence, "frame-000001.png");
    expect((await readFile(single)).equals(await readFile(f0))).toBe(true);
    const opaque = join(dir, "legacy.png");
    await renderStill({ ...base, out: opaque });
    const [first, next, legacy] = await Promise.all([rawRgba(f0), rawRgba(f1), rawRgba(opaque)]);
    for (const bits of [first, next, legacy]) expect(bits).toHaveLength(48 * 24 * 4);
    const at = (bits: Uint8Array, x: number, y: number) => [...bits.slice((y * 48 + x) * 4, (y * 48 + x) * 4 + 4)];
    expect(at(first, 20, 5)).toEqual([0, 0, 0, 0]);
    expect(at(next, 5, 5)).toEqual([0, 0, 0, 0]);
    expect(at(first, 40, 5)).toEqual([0, 255, 0, 255]);
    expect(at(next, 40, 20)).toEqual([0, 0, 0, 0]);
    const red = at(first, 5, 5), blue = at(next, 20, 5);
    expect(red.slice(0, 3)).toEqual([255, 0, 0]);
    expect(blue.slice(0, 3)).toEqual([0, 0, 255]);
    expect([127, 128]).toContain(red[3]);
    expect([127, 128]).toContain(blue[3]);
    expect(at(legacy, 20, 5)).toEqual([255, 255, 255, 255]);

    await expect(renderStill({ ...base, out: join(dir, "rejected.jpg"), imageFormat: "jpeg", transparent: true })).rejects.toThrow("requires PNG");
    await expect(renderFrames({ ...base, out: join(dir, "rejected-sequence"), transparent: "yes" as unknown as boolean })).rejects.toThrow("must be a boolean");
    expect((await readdir(dir)).sort()).toEqual(["legacy.png", "overlay.png", "sequence"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!engine)("inline SVG root opacity is composited once, independently of descendant opacity", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-svg-opacity-"));
  try {
    const out = join(dir, "opacity.png");
    const entry = fileURLToPath(new URL("./fixtures/remotion-scope/svg-opacity.jsx", import.meta.url));
    await renderStill({ input: entry, remotionEntry: true, composition: "SvgOpacity", renderer: "cpu", out, transparent: true });
    const rgba = await rawRgba(out);
    expect(rgba).toHaveLength(80 * 16 * 4);
    for (const [i, expected] of [128, 128, 128, 128, 255, 64, 128, 0].entries()) {
      const offset = (5 * 80 + i * 10 + 5) * 4;
      const pixel = [...rgba.slice(offset, offset + 4)];
      expect(pixel.slice(0, 3)).toEqual(expected ? [0, 0, 255] : [0, 0, 0]);
      expect(Math.abs(pixel[3]! - expected)).toBeLessThanOrEqual(1);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
