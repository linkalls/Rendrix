import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as reference from "@remotion/paths";
import { evolvePath, getLength, getPointAtLength } from "../packages/rendrix/src/remotion-paths";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/paths.tsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

test("scoped path metrics agree with pinned Remotion on lines, curves, arcs and subpaths", () => {
  const cases = [
    "M20 22 H80 V62",
    "m10 20h20v30h-10z",
    "M0 0 C10 20 30 -10 50 20 S60 30 70 25 Q78 31 85 20 T93 18",
    "M0 0 A 10 10 0 1 0 20 0",
    "M35 20 a18 24 33 1 1 10 12",
    "M5 5L11 13 M40 60h20v-10",
    "M3 7",
    "M0 0L3 4L3 4",
  ];
  for (const path of cases) {
    const length = getLength(path);
    expect(length).toBeCloseTo(reference.getLength(path), 10);
    for (const portion of [0, .1, .21, .36, .5, .68, .83, .95, 1]) {
      const distance = portion * length;
      const point = getPointAtLength(path, distance);
      const expected = reference.getPointAtLength(path, distance);
      expect(point).not.toBeNull();
      expect(expected).not.toBeNull();
      expect(point!.x).toBeCloseTo(expected!.x, 8);
      expect(point!.y).toBeCloseTo(expected!.y, 8);
    }
    expect(getPointAtLength(path, length + 1)).toBe(reference.getPointAtLength(path, length + 1));
    expect(getPointAtLength(path, length + 1)).toBeNull();
  }
});

test("SVG compact arc flags, radius correction and zero-radius arcs keep points and lengths", () => {
  const zero = "M0 0a0 9 0 0 1 10 12";
  expect(getLength(zero)).toBeCloseTo(reference.getLength(zero), 10);
  expect(getPointAtLength(zero, getLength(zero) * .5)).toEqual({ x: 5, y: 6 });
  const compact = "M0 0A12 12 0 0120 8";
  expect(getLength(compact)).toBeCloseTo(reference.getLength(compact), 10);
  const resized = "M0 0A10 10 0 0120 8";
  const expected = reference.getLength(resized);
  expect(Math.abs(getLength(resized) - expected)).toBeLessThan(.02);
  for (const f of [0, .25, .5, .75, 1]) {
    const a = getPointAtLength(resized, getLength(resized) * f)!;
    const b = reference.getPointAtLength(resized, expected * f)!;
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(.15);
  }
});

test("path evolution matches reference start, end and finite extrapolation", () => {
  const path = "M20 22 H80 V62";
  for (const progress of [-.2, 0, .01, .25, .8, 1, 1.2]) {
    expect(evolvePath(progress, path)).toEqual(reference.evolvePath(progress, path));
  }
  for (const malformed of ["", "   ", "L20 20", "M0 0L", "M0 0L20 20 unexpected", "M0 0L1e999 10"]) {
    expect(() => getLength(malformed)).toThrow();
  }
  expect(() => getPointAtLength(path, -1)).toThrow("nonnegative");
  expect(() => getPointAtLength(path, Number.NaN)).toThrow("finite");
  expect(() => evolvePath(Infinity, path)).toThrow("finite");
});

test("preflight accepts two-path interpolation but reports unimplemented multi-keyframe morphs", async () => {
  expect((await checkCompatibility(fixture)).issues).toEqual([]);
  const dir = await mkdtemp(join(tmpdir(), "rendrix-paths-preflight-"));
  try {
    const file = join(dir, "entry.ts");
    await Bun.write(file, 'import { interpolatePath, interpolatePaths, getLength } from "@remotion/paths";');
    expect((await checkCompatibility(file)).issues.map(issue => issue.api)).toEqual(["@remotion/paths:interpolatePaths"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native scoped paths draw the stroke in order and move the marker in the exported video", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-paths-render-"));
  try {
    const output = join(dir, "path.mp4");
    const child = Bun.spawnSync([process.execPath, cli, "render", fixture, "PathMotion", output,
      "--remotion-entry", "--renderer", "cpu", "--muted"], { stderr: "pipe" });
    if (child.exitCode !== 0) throw new Error(child.stderr.toString());
    const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", output,
      "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "pipe:1"]);
    if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
    expect(decoded.stdout).toHaveLength(5 * 128 * 96 * 3);
    const pixel = (frame: number, x: number, y: number) => {
      const i = ((frame * 96 + y) * 128 + x) * 3;
      const [r, g, b] = decoded.stdout.subarray(i, i + 3);
      if (r! >= 210 && g! >= 210 && b! >= 210) return "white";
      if (r! >= 160 && g! <= 85 && b! <= 85) return "red";
      if (b! >= 150 && r! <= 85 && g! <= 115) return "blue";
      return [r, g, b].join(",");
    };
    // At zero there is no round-cap dot at the untraversed end.
    expect([pixel(0, 20, 22), pixel(0, 45, 22), pixel(0, 80, 62)]).toEqual(["blue", "white", "white"]);
    expect([pixel(2, 36, 22), pixel(2, 70, 22), pixel(2, 80, 40)]).toEqual(["red", "blue", "white"]);
    expect([pixel(4, 36, 22), pixel(4, 80, 40), pixel(4, 80, 62)]).toEqual(["red", "red", "blue"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
