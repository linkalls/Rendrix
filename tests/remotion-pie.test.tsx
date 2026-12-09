import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { frameHtml } from "../packages/rendrix/src/index";
import { selectRoot } from "../packages/rendrix/src/compositions";
import { withRemotionRoot } from "../packages/rendrix/src/remotion-entry";
import { makePie } from "../packages/rendrix/src/remotion-shapes";
import { renderStill } from "rendrix/render";

const input = fileURLToPath(new URL("./fixtures/remotion-scope/pie.jsx", import.meta.url));
const composition = "PieShapes";

test("pie geometry has bounded sweeps with correct SVG closure and a fixed square canvas", () => {
  for (const progress of [-4, 0, 0.25, 0.5, 0.75, 1, 3]) {
    for (const counterClockwise of [false, true]) for (const closePath of [false, true]) {
      const { width, height, path, transformOrigin, instructions } = makePie({
        radius: 12, progress, counterClockwise, closePath, rotation: Math.PI / 2,
      });
      expect({ width, height, transformOrigin }).toEqual({ width: 24, height: 24, transformOrigin: "12 12" });
      expect(instructions[0]).toEqual({ type: "M", x: 24, y: 12 });
      const arcs = instructions.filter(i => i.type === "A");
      expect(arcs).toHaveLength(progress > 0.5 ? 2 : 1);
      for (const arc of arcs) expect(arc).toMatchObject({
        rx: 12, ry: 12, xAxisRotation: 0, largeArcFlag: false, sweepFlag: !counterClockwise,
      });
      expect(instructions.some(i => i.type === "L")).toBe(closePath && progress > 0 && progress < 1);
      expect(path.endsWith(" Z")).toBe(closePath);
      if (progress <= 0 || progress >= 1) expect(arcs.at(-1)).toMatchObject({ x: 24, y: 12 });
      if (progress === 0.25) expect(arcs[0]).toMatchObject({ x: 12, y: counterClockwise ? 0 : 24 });
    }
  }
  for (const progress of [NaN, Infinity, -Infinity]) expect(() => makePie({ radius: 1, progress })).toThrow("finite numbers");
  expect(() => makePie({ radius: 1, progress: 0.3, rotation: Infinity })).toThrow("finite numbers");
  expect(() => makePie({ radius: 0, progress: 0.3 })).toThrow("Pie radius");
  expect(() => makePie({ radius: 1, progress: 0.3, closePath: 0 as any })).toThrow("must be booleans");
  expect(makePie({ radius: 12, progress: 0.5 }).path).toBe("M 12 0 A 12 12 0 0 1 12 24 L 12 12 Z");
});

test("unchanged Remotion entry imports Pie and makePie, retains timing, and rejects unsupported effects", async () => {
  expect((await checkCompatibility(input)).issues).toEqual([]);
  await withRemotionRoot(input, async root => {
    const { info, component, props } = await selectRoot(root, composition, {});
    for (const f of [0, 1, 2]) {
      const html = frameHtml(component, info, f, props);
      expect(html.includes('fill="#3f3"')).toBe(f === 1);
      expect(html).toContain('stroke="#08f"');
    }
    expect(() => frameHtml(component, info, 1, { ...props, effects: [{}] })).toThrow("do not support canvas effects");
  }, { isRendering: true });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native CPU paints empty, half, and full pie, a timing-bound reverse wedge, and a stroke-only arc", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-pie-"));
  try {
    for (const frame of [0, 1, 2]) {
      const out = join(dir, `pie-${frame}.png`);
      await renderStill({ input, out, composition, remotionEntry: true, renderer: "cpu", frame, transparent: true });
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
        "-i", out, "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
      if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
      expect(decoded.stdout.length).toBe(80 * 64 * 4);
      const px = (x: number, y: number) => [...decoded.stdout.subarray((y * 80 + x) * 4, (y * 80 + x) * 4 + 4)];
      expect(px(25, 18)).toEqual(frame > 0 ? [238,34,34,255] : [0,0,0,0]);
      expect(px(10, 18)).toEqual(frame === 2 ? [238,34,34,255] : [0,0,0,0]);
      expect(px(48, 13)).toEqual(frame === 1 ? [51,255,51,255] : [0,0,0,0]);
      expect(px(58, 13)[3]).toBe(0);
      expect(px(37,57)).toEqual([0,136,255,255]);
      expect(px(30,50)[3]).toBe(0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
