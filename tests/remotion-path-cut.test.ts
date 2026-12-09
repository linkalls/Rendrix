import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutPath as upstreamCut, getLength as referenceLength, getPointAtLength as referencePoint } from "@remotion/paths";
import { cutPath, getLength, getPointAtLength } from "../packages/rendrix/src/remotion-paths";

test("cuts lines and partial closure by distance without crossing empty space", () => {
  const path = "m5 5 h20 v20 h-20 z m40 0 h20";
  for (const length of [-10, 0, 1, 20, 37, 65, 80, 82, 100, Infinity]) {
    expect(cutPath(path, length)).toBe(upstreamCut(path, length));
  }
  expect(cutPath(path, 65)).toBe("M 5 5 L 25 5 L 25 25 L 5 25 L 5 20");
  expect(cutPath(path, 82)).toBe("M 5 5 L 25 5 L 25 25 L 5 25 Z M 45 5 L 47 5");
  expect(cutPath("M0 0 M8 7", 0)).toBe("M 0 0");
  expect(cutPath("M0 0 M8 7", 1)).toBe("M 0 0 M 8 7");
  expect(cutPath("M3 5 a0 8 0 0 1 8 10 a5 5 0 0 1 0 0 h5", 100)).toBe("M 3 5 L 11 15 L 16 15");
  expect(() => cutPath("M0 0 L12", 5)).toThrow();
  expect(() => cutPath("M0 0 L6 8", NaN)).toThrow("must be a number");
});

test("cut Béziers and arcs match reference geometry within a fraction of a path unit", () => {
  const paths = [
    "M0 0 Q50 100 100 0",
    "M0 0 C10 20 30 -10 50 20 S60 30 70 25 Q78 31 85 20 T93 18",
    "M5 7 L27 18 C38 53 72 24 82 57",
    "M0 0 A40 50 10 1 0 46 36",
    "M30 20 A12 12 0 1 0 60 20",
    "M12 18 C24 16 45 48 90 61 m5 5 q0 30 15 33",
  ];
  for (const path of paths) {
    const total = referenceLength(path);
    for (let i = 1; i <= 100; i++) {
      const goal = total * i / 100;
      const native = cutPath(path, goal), baseline = upstreamCut(path, goal);
      const size = getLength(native);
      expect(Math.abs(size - goal)).toBeLessThan(.006);
      const a = getPointAtLength(native, size)!;
      const b = referencePoint(baseline, referenceLength(baseline))!;
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(.15);
    }
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("cutPath draws only the traveled contour in real CPU MP4", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cut-path-"));
  try {
    const input = join(dir, "entry.jsx"), output = join(dir, "cut.mp4");
    const files = `
      import { registerRoot, Composition, useCurrentFrame } from "remotion";
      import { cutPath } from "@remotion/paths";
      const distances = [0, 40, 75, 115, 160, 210];
      function Scene() {
        const d = cutPath("M10 10 H70 V40 M15 65 H100", distances[useCurrentFrame()]);
        return <svg width="112" height="80" style={{background:"white"}}>
          <path d={d} stroke="#ff0000" strokeWidth="4" fill="none"/>
        </svg>
      };
      registerRoot(() => <Composition id="Cut" component={Scene} fps={30}
        durationInFrames={6} width={112} height={80}/>);
    `;
    await Bun.write(input, files);
    const run = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "Cut", output,
      "--renderer", "cpu", "--remotion-entry"]);
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    const decode = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", output,
      "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "-"]);
    if (decode.exitCode !== 0) throw new Error(decode.stderr.toString());
    expect(decode.stdout.length).toBe(6 * 112 * 80 * 3);
    const red = (frame: number, x: number, y: number) => {
      const at = ((frame * 80 + y) * 112 + x) * 3;
      return decode.stdout[at]! > 175 && decode.stdout[at + 1]! < 100 && decode.stdout[at + 2]! < 100;
    };
    const samples = [[30, 10], [57, 10], [70, 20], [33, 65], [80, 65], [37, 53]] as const;
    expect(Array.from({ length: 6 }, (_, frame) => samples.map(([x,y]) => red(frame,x,y)))).toEqual([
      [false,false,false,false,false,false],
      [true,false,false,false,false,false],
      [true,true,true,false,false,false],
      [true,true,true,true,false,false],
      [true,true,true,true,true,false],
      [true,true,true,true,true,false],
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
