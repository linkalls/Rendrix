import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { frameHtml } from "../packages/rendrix/src/index";
import { selectRoot } from "../packages/rendrix/src/compositions";
import { withRemotionRoot } from "../packages/rendrix/src/remotion-entry";
import { makePolygon, makeStar } from "../packages/rendrix/src/remotion-shapes";
import { renderStill } from "rendrix/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/radial-shapes.jsx", import.meta.url));
const composition = "RadialShapes";

test("radial path builders return exact bounds and a translated pivot without rounding", () => {
  for (const points of [3, 4, 5, 6, 7, 12, 51, 256]) {
    for (const [geometry, innerRadius] of [
      [makePolygon({ points, radius: 27.75 }), undefined],
      [makeStar({ points, innerRadius: 13.5, outerRadius: 27.75 }), 13.5],
      [makeStar({ points, innerRadius: 54, outerRadius: 27.75 }), 54],
    ] as const) {
      const isStar = innerRadius !== undefined;
      const vertices = geometry.instructions.filter(i => i.type !== "Z");
      expect(vertices).toHaveLength(points * (isStar ? 2 : 1) + 1);
      const first = vertices[0]!, last = vertices.at(-1)!;
      expect(first).toMatchObject({ type: "M" });
      expect(last).toEqual({ ...first, type: "L" });
      expect(geometry.path.endsWith(" Z")).toBe(isStar);
      expect(Math.min(...vertices.map(v => v.x))).toBe(0);
      expect(Math.min(...vertices.map(v => v.y))).toBe(0);
      expect(Math.max(...vertices.map(v => v.x))).toBe(geometry.width);
      expect(Math.max(...vertices.map(v => v.y))).toBe(geometry.height);
      const [cx, cy] = geometry.transformOrigin.split(" ").map(Number);
      for (const [i, vertex] of vertices.slice(0, -1).entries()) {
        const r = Math.hypot(vertex.x - cx!, vertex.y - cy!);
        const expectedRadius = i % 2 === 0 ? 27.75 : (innerRadius ?? 27.75);
        expect(Math.abs(r - expectedRadius)).toBeLessThan(1e-10);
      }
    }
  }
  expect(makePolygon({ points: 4, radius: 2 })).toMatchObject({ width: 4, height: 4, transformOrigin: "2 2" });
  for (const points of [NaN, Infinity, 2, 3.5, 257]) expect(() => makePolygon({ points, radius: 5 })).toThrow("3 to 256");
  expect(() => makeStar({ points: 5, innerRadius: 0, outerRadius: 4 })).toThrow("Star innerRadius");
  expect(() => makeStar({ points: 5, innerRadius: 2, outerRadius: Infinity })).toThrow("Star outerRadius");
});

test("Remotion entry migrates both radial components and path builders with typed scope errors", async () => {
  expect((await checkCompatibility(input)).issues).toEqual([]);
  await withRemotionRoot(input, async root => {
    const { info, component, props } = await selectRoot(root, composition, {});
    for (const frame of [0, 1, 2]) {
      const html = frameHtml(component, info, frame, props);
      expect(html.includes('fill="#f00"')).toBe(frame === 1);
      expect(html).toContain('fill="#0f0"');
      expect(html).toContain('fill="#ff0"');
      expect(html).toContain('fill="#f0f"');
      expect(html).not.toContain('fill="#fff"');
    }
    expect(() => frameHtml(component, info, 1, { ...props, cornerRadius: 2 })).toThrow("sharp corners only");
    expect(() => frameHtml(component, info, 1, { ...props, edgeRoundness: 0.2 })).toThrow("sharp corners only");
    expect(() => frameHtml(component, info, 1, { ...props, effects: [{}] })).toThrow("do not support canvas effects");
  }, { isRendering: true });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native CPU still renders radial paths and a timed polygon from unchanged imports", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-radial-shapes-"));
  try {
    for (const frame of [0, 1, 2]) {
      const out = join(dir, `radial-${frame}.png`);
      await renderStill({ input, out, composition, remotionEntry: true, renderer: "cpu", frame, transparent: true });
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
        "-i", out, "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
      if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
      expect(decoded.stdout.length).toBe(112 * 72 * 4);
      const pixel = (x: number, y: number) => [...decoded.stdout.subarray((y * 112 + x) * 4, (y * 112 + x) * 4 + 4)];
      expect(pixel(67, 24)).toEqual([0, 255, 0, 255]);
      expect(pixel(29, 50)).toEqual([255, 255, 0, 255]);
      expect(pixel(63, 50)).toEqual([255, 0, 255, 255]);
      expect(pixel(97, 24)[3]).toBe(0);
      expect(pixel(20, 20)).toEqual(frame === 1 ? [255, 0, 0, 255] : [0, 0, 0, 0]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
