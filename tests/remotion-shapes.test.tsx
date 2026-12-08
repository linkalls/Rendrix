import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { frameHtml } from "../packages/rendrix/src/index";
import { selectRoot } from "../packages/rendrix/src/compositions";
import { withRemotionRoot } from "../packages/rendrix/src/remotion-entry";
import { renderStill } from "rendrix/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/shapes.jsx", import.meta.url));
const id = "NativeShapes";

test("scoped shape imports draw geometric SVG with nominal bounds and finite visibility", async () => {
  expect((await checkCompatibility(input)).issues).toEqual([]);
  await withRemotionRoot(input, async root => {
    const { info, component, props } = await selectRoot(root, id, {});
    const frame = (n: number) => frameHtml(component, info, n, props);
    expect(frame(0)).not.toContain("<circle");
    expect(frame(1)).toContain('<svg width="24" height="24" viewBox="0 0 24 24"');
    expect(frame(1)).toContain('<circle cx="12" cy="12" r="12" fill="#f00" stroke="#00f" stroke-width="4"');
    expect(frame(1)).toContain('<ellipse cx="18" cy="6" rx="18" ry="6" fill="#00f"');
    expect(frame(1)).toContain('<rect width="32" height="24" rx="6" fill="#0f0"');
    expect(frame(1)).not.toContain('width="12" height="12"');
    expect(frame(2)).not.toContain("<circle");
    const h = 20 * Math.sqrt(3) / 2;
    expect(frame(0)).toContain(`points="10,0 20,${h} 0,${h}"`);
    for (const [direction, points] of [
      ["down", `10,${h} 0,0 20,0`],
      ["left", `0,10 ${h},0 ${h},20`],
      ["right", `${h},10 0,20 0,0`],
    ]) {
      const html = frameHtml(component, info, 1, { ...props, direction });
      expect(html).toContain(`points="${points}"`);
      if (direction !== "down") expect(html).toContain(`viewBox="0 0 ${h} 20"`);
    }
    expect(() => frameHtml(component, info, 1, { ...props, direction: "constructor" })).toThrow("Triangle direction");
    expect(() => frameHtml(component, info, 1, { ...props, cornerRadius: 2 })).toThrow("sharp corners only");
    expect(() => frameHtml(component, info, 1, { ...props, effect: true })).toThrow("do not support canvas effects");
  }, { isRendering: true });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native CPU still renders four imported shapes with stroke, transparency and timed clipping", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-shapes-"));
  try {
    for (const frame of [0, 1, 2]) {
      const out = join(dir, `shape-${frame}.png`);
      await renderStill({ input, out, composition: id, remotionEntry: true, renderer: "cpu", frame, transparent: true });
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
        "-i", out, "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
      if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
      expect(decoded.stdout.length).toBe(96 * 64 * 4);
      const pixel = (x: number, y: number) => [...decoded.stdout.subarray((y * 96 + x) * 4, (y * 96 + x) * 4 + 4)];
      expect(pixel(64, 20)).toEqual([0,255,0,255]);
      expect(pixel(48, 8)[3]).toBe(0);
      expect(pixel(26, 48)).toEqual([0,0,255,255]);
      expect(pixel(58, 43)[3]).toBe(0);
      expect(pixel(66, 52)).toEqual([255,255,0,255]);
      expect(pixel(20, 20)[3]).toBe(frame === 1 ? 255 : 0);
      if (frame === 1) {
        expect(pixel(20, 20)).toEqual([255,0,0,255]);
        expect(pixel(8, 20)).toEqual([0,0,255,255]);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
