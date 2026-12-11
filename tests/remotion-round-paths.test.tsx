import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { makeCircle, makeEllipse } from "../packages/rendrix/src/remotion-shapes";
import { renderStill } from "rendrix/render";

// These reference data were checked against the pinned 4.0.547 package.
test("round path helpers match the reference dimensions, winding, pivot and relative instructions", () => {
  const arc = (rx: number, ry: number, sweepFlag: boolean, dx: number, dy: number) =>
    ({ type: "a", rx, ry, xAxisRotation: 0, largeArcFlag: true, sweepFlag, dx, dy } as const);
  expect(makeCircle({ radius: 7.25 })).toEqual({
    width: 14.5, height: 14.5, transformOrigin: "7.25 7.25",
    path: "M 7.25 0 a 7.25 7.25 0 1 1 0 14.5 a 7.25 7.25 0 1 1 0 -14.5 Z",
    instructions: [{ type: "M", x: 7.25, y: 0 }, arc(7.25, 7.25, true, 0, 14.5),
      arc(7.25, 7.25, true, 0, -14.5), { type: "Z" }],
  });
  expect(makeEllipse({ rx: 7.25, ry: 11.125 })).toEqual({
    width: 14.5, height: 22.25, transformOrigin: "7.25 11.125",
    path: "M 7.25 0 a 7.25 11.125 0 1 0 1 0 Z",
    instructions: [{ type: "M", x: 7.25, y: 0 }, arc(7.25, 11.125, false, 1, 0), { type: "Z" }],
  });
  expect(makeEllipse({ rx: 0.25, ry: 0.5 }).instructions).toEqual([
    { type: "M", x: 0.25, y: 0 }, arc(0.25, 0.5, false, 1, 0), { type: "Z" },
  ]);
  for (const radius of [0, -1, NaN, Infinity, 1_000_001]) {
    expect(() => makeCircle({ radius })).toThrow("Circle radius must be");
    expect(() => makeEllipse({ rx: radius, ry: 1 })).toThrow("Ellipse rx must be");
    expect(() => makeEllipse({ rx: 1, ry: radius })).toThrow("Ellipse ry must be");
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped round paths draw a native ellipse and animate the circle outline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-round-paths-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, `
      import { Composition, registerRoot, useCurrentFrame } from "remotion";
      import { evolvePath } from "@remotion/paths";
      import { makeCircle, makeEllipse } from "@remotion/shapes";
      const circle = makeCircle({radius:20});
      const ellipse = makeEllipse({rx:16, ry:12});
      function Scene() {
        const progress = useCurrentFrame() === 0 ? 0.25 : 0.75;
        return <svg width="96" height="56" viewBox="0 0 96 56">
          <path transform="translate(4 4)" d={circle.path} fill="none" stroke="red" strokeWidth="4"
            {...evolvePath(progress, circle.path)} />
          <path transform="translate(52 8)" d={ellipse.path} fill="lime" />
        </svg>;
      }
      registerRoot(() => <Composition id="Round" component={Scene} width={96} height={56} fps={10} durationInFrames={2}/>);
    `);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const pixel = (buf: Buffer, x: number, y: number) => [...buf.subarray((y * 96 + x) * 4, (y * 96 + x) * 4 + 4)];
    for (const frame of [0, 1]) {
      const out = join(dir, "frame-" + frame + ".png");
      const result = await renderStill({ input, out, renderer: "cpu", remotionEntry: true,
        composition: "Round", frame, transparent: true });
      expect(result).toMatchObject({ backend: "cpu", width: 96, height: 56, frame });
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
        "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"]);
      if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
      expect(decoded.stdout.length).toBe(96 * 56 * 4);
      expect(pixel(decoded.stdout, 68, 20)).toEqual([0, 255, 0, 255]);
      expect(pixel(decoded.stdout, 55, 10)[3]).toBe(0);
      expect(pixel(decoded.stdout, 38, 10)).toEqual([255, 0, 0, 255]);
      expect(pixel(decoded.stdout, 24, 43)[3]).toBe(frame === 0 ? 0 : 255);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
