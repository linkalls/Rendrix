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

const input = fileURLToPath(new URL("./fixtures/remotion-scope/shape-strokes.jsx", import.meta.url));
const composition = "StrokeDemo";

test("scoped shapes accept SVG dash lengths and offsets with evolvePath and reject out-of-scope values", async () => {
  expect((await checkCompatibility(input)).issues).toEqual([]);
  await withRemotionRoot(input, async root => {
    const { info, component, props } = await selectRoot(root, composition, {});
    const html = (args = {}) => frameHtml(component, info, 2, { ...props, ...args });
    expect(html().match(/stroke-dasharray="6 4 2"/g)).toHaveLength(6);
    expect(html().match(/stroke-dashoffset="-2"/g)).toHaveLength(6);
    expect(html().match(/stroke-linecap="square"/g)).toHaveLength(6);
    expect(html().match(/stroke-linejoin="round"/g)).toHaveLength(6);
    expect(html({ dasharray: "none" })).toContain('stroke-dasharray="none"');
    expect(html({ dasharray: 19, dashoffset: 0 })).toContain('stroke-dasharray="19" stroke-dashoffset="0"');
    expect(html({ dasharray: "1e-1px, 2", dashoffset: "-.5PX" })).toContain('stroke-dasharray="0.1 2" stroke-dashoffset="-0.5"');
    for (const dasharray of ["", "-1 2", "1,,2", "20%", "calc(1px + 2px)", "1 NaN", null, Infinity]) {
      expect(() => html({ dasharray })).toThrow("strokeDasharray");
    }
    expect(() => html({ dasharray: Array(129).fill(1).join(" ") })).toThrow("at most 128");
    for (const dashoffset of ["10%", "Infinity", "", null]) expect(() => html({ dashoffset })).toThrow("strokeDashoffset");
    expect(() => html({ cap: "triangle" })).toThrow("strokeLinecap");
    expect(() => html({ join: "miter-clip" })).toThrow("strokeLinejoin");
  }, { isRendering: true });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU outline reveal matches a raw SVG at every frame and visibly grows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-shape-stroke-"));
  try {
    let previous = -1;
    for (const frame of [0, 1, 2, 3, 4]) {
      const frames = [];
      for (const mode of ["shape", "raw"]) {
        const out = join(dir, `${mode}-${frame}.png`);
        await renderStill({ input, out, composition, remotionEntry: true, renderer: "cpu", frame,
          transparent: true, inputProps: { mode } });
        const result = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
          "-i", out, "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
        if (result.exitCode !== 0) throw new Error(result.stderr.toString());
        expect(result.stdout.length).toBe(120 * 84 * 4);
        frames.push(result.stdout);
      }
      expect(frames[0]!.equals(frames[1]!)).toBe(true);
      let ink = 0;
      for (let i = 0; i < frames[0]!.length; i += 4) {
        const d = frames[0]!;
        if (d[i]! > 220 && d[i + 1]! < 100 && d[i + 3]! > 200) ink++;
      }
      if (frame === 0) expect(ink).toBeLessThan(20);
      if (frame > 0) expect(ink).toBeGreaterThan(previous + 80);
      previous = ink;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
