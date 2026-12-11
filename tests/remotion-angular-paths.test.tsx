import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { makeRect, makeTriangle } from "../packages/rendrix/src/remotion-shapes";
import { getLength } from "../packages/rendrix/src/remotion-paths";
import { renderStill } from "rendrix/render";

test("rectangles expose a closed path and a center pivot for a stroke reveal", () => {
  const sharp = makeRect({ width: 17.5, height: 9.25, cornerRadius: 0 });
  expect(sharp).toEqual({
    path: "M 0 0 L 17.5 0 L 17.5 9.25 L 0 9.25 L 0 0 Z",
    width: 17.5, height: 9.25, transformOrigin: "8.75 4.625",
    instructions: [{ type: "M", x: 0, y: 0 }, { type: "L", x: 17.5, y: 0 },
      { type: "L", x: 17.5, y: 9.25 }, { type: "L", x: 0, y: 9.25 },
      { type: "L", x: 0, y: 0 }, { type: "Z" }],
  });
  expect(getLength(sharp.path)).toBeCloseTo(53.5, 9);
  const rounded = makeRect({ width: 17.5, height: 9.25, cornerRadius: 20 });
  expect(rounded.path).toBe("M 12.875 0 L 12.875 0 a 4.625 4.625 0 0 1 4.625 4.625 L 17.5 4.625 " +
    "a 4.625 4.625 0 0 1 -4.625 4.625 L 4.625 9.25 a 4.625 4.625 0 0 1 -4.625 -4.625 " +
    "L 0 4.625 a 4.625 4.625 0 0 1 4.625 -4.625 Z");
  expect(rounded.instructions[2]).toEqual({ type: "a", rx: 4.625, ry: 4.625, xAxisRotation: 0,
    largeArcFlag: false, sweepFlag: true, dx: 4.625, dy: 4.625 });
  expect(getLength(rounded.path)).toBeCloseTo(2 * (17.5 - 9.25) + Math.PI * 9.25, 4);
  expect(makeRect({ width: 0.3, height: 0.4, cornerRadius: 0.08 }).instructions.at(-1)).toEqual({ type: "Z" });
  for (const value of [NaN, Infinity, -1]) {
    expect(() => makeRect({ width: 32, height: 16, cornerRadius: value })).toThrow("Rect cornerRadius");
  }
  expect(() => makeRect({ width: 0, height: 16 })).toThrow("Rect width");
  expect(() => makeRect({ width: 20, height: Infinity })).toThrow("Rect height");
  expect(() => makeRect({ width: 20, height: 16, edgeRoundness: 0 })).toThrow("not edgeRoundness");
});

test("triangle paths preserve the reference winding, orientation, and centroid", () => {
  const altitude = Math.sqrt(75);
  const pivot = altitude / 3;
  const twice = altitude * 2 / 3;
  const reference = {
    up: { path: `M 5 0 L 0 ${altitude} L 10 ${altitude} L 5 0 Z`, pivot: `5 ${twice}` },
    down: { path: `M 0 0 L 10 0 L 5 ${altitude} L 0 0 Z`, pivot: `5 ${pivot}` },
    left: { path: `M ${altitude} 0 L ${altitude} 10 L 0 5 L ${altitude} 0 Z`, pivot: `${twice} 5` },
    right: { path: `M 0 0 L 0 10 L ${altitude} 5 L 0 0 Z`, pivot: `${pivot} 5` },
  };
  for (const direction of ["up", "down", "left", "right"] as const) {
    const shape = makeTriangle({ length: 10, direction });
    const horizontal = direction === "left" || direction === "right";
    expect(shape).toMatchObject({
      path: reference[direction].path,
      transformOrigin: reference[direction].pivot,
      width: horizontal ? altitude : 10, height: horizontal ? 10 : altitude,
    });
    expect(shape.instructions.map(i => i.type)).toEqual(["M", "L", "L", "L", "Z"]);
    expect(getLength(shape.path)).toBeCloseTo(30, 9);
  }
  expect(makeTriangle({ length: 10 })).toEqual(makeTriangle({ length: 10, direction: "right", edgeRoundness: null }));
  expect(() => makeTriangle({ length: 12, direction: "up", cornerRadius: 1 })).toThrow("sharp corners");
  expect(() => makeTriangle({ length: 12, direction: "up", edgeRoundness: 0 })).toThrow("sharp corners");
  expect(() => makeTriangle({ length: -1 })).toThrow("Triangle length");
  expect(() => makeTriangle({ length: 4, direction: "horizontal" as "right" })).toThrow("Triangle direction");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped rectangular and triangular paths render in an actual composition", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-angular-paths-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `
      import { Composition, registerRoot, useCurrentFrame } from "remotion";
      import { evolvePath } from "@remotion/paths";
      import { makeRect, makeTriangle } from "@remotion/shapes";
      const square = makeRect({width:32,height:30,cornerRadius:7});
      const triangle = makeTriangle({length:36,direction:"right"});
      function Scene() {
        const progress=useCurrentFrame() === 0 ? .25 : 1;
        return <svg width="96" height="48" viewBox="0 0 96 48">
          <path transform="translate(4 6)" d={square.path} fill="lime"/>
          <path transform="translate(50 6)" d={triangle.path} fill="none" stroke="red" strokeWidth="3"
            {...evolvePath(progress, triangle.path)} />
        </svg>;
      }
      registerRoot(() => <Composition id="Angular" component={Scene} width={96} height={48}
        fps={10} durationInFrames={2}/>);
    `);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const pixel = (buf: Buffer, x: number, y: number) => [...buf.subarray((y * 96 + x) * 4, (y * 96 + x) * 4 + 4)];
    for (const frame of [0, 1]) {
      const out = join(dir, "frame-" + frame + ".png");
      const result = await renderStill({ input, out, renderer: "cpu", remotionEntry: true,
        composition: "Angular", frame, transparent: true });
      expect(result).toMatchObject({ backend: "cpu", width: 96, height: 48, frame });
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
        "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
      if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
      expect(decoded.stdout.length).toBe(96 * 48 * 4);
      expect(pixel(decoded.stdout, 20, 18)).toEqual([0, 255, 0, 255]);
      expect(pixel(decoded.stdout, 5, 7)[3]).toBe(0);
      expect(pixel(decoded.stdout, 50, 16)).toEqual([255, 0, 0, 255]);
      expect(pixel(decoded.stdout, 72, 29)[3]).toBe(frame === 0 ? 0 : 255);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
