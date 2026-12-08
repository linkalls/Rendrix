import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as reference from "@remotion/paths";
import { getBoundingBox, getLength, getTangentAtLength } from "../packages/rendrix/src/remotion-paths";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/path-orientation.tsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

test("path tangents agree with Remotion for valid finite directions at endpoints and corners", () => {
  for (const path of [
    "M20 22H80V62",
    "M5 5L11 13 M40 60h20v-10",
    "m10 20h20v30h-10z",
    "M35 20 a18 24 33 1 1 10 12",
    "M0 0 C10 20 30 -10 50 20 S60 30 70 25 Q78 31 85 20 T93 18",
    "M3 7",
  ]) {
    const length = getLength(path);
    for (const f of [0, .08, .3, .5, .6, .9, 1]) {
      const a = getTangentAtLength(path, f * length)!;
      const b = reference.getTangentAtLength(path, f * length)!;
      expect(a.x).toBeCloseTo(b.x, 9);
      expect(a.y).toBeCloseTo(b.y, 9);
    }
    expect(getTangentAtLength(path, length + 1)).toBeNull();
  }
  expect(getTangentAtLength("M0 0H60V100", 60)).toEqual({ x: 1, y: 0 });
  expect(getTangentAtLength("M0 0H60V100", 60.5)).toEqual({ x: 0, y: 1 });
  expect(getTangentAtLength("M3 7L3 7", 0)).toEqual({ x: 0, y: 0 });
  const zeroArc = getTangentAtLength("M0 0a0 9 0 0 1 10 12", 4)!;
  expect(zeroArc.x).toBeCloseTo(10 / Math.hypot(10, 12), 10);
  expect(zeroArc.y).toBeCloseTo(12 / Math.hypot(10, 12), 10);
  expect(() => getTangentAtLength("M1 2L4 5", -1)).toThrow("nonnegative");
  expect(() => getTangentAtLength("M1 2L4 5", Infinity)).toThrow("finite");
});

test("path bounding boxes include curve extrema, disconnected moves and SVG viewBox units", () => {
  for (const [path, tolerance] of [
    ["M20 22H80V62", 1e-10],
    ["m10 20h20v30h-10z", 1e-10],
    ["M0 0 C10 20 30 -10 50 20 S60 30 70 25 Q78 31 85 20 T93 18", 1e-9],
    ["M3 7 M20 40", 1e-10],
    ["M100 100 L10 10 M500 500", 1e-10],
    ["M 35,50 a 25,25,0,1,1,50,0 a 25,25,0,1,1,-50,0", .001],
    ["M35 20 a18 24 33 1 1 10 12", .005],
    ["M0 0 A10 10 0 0120 8", .005],
    ["M0 0a0 9 0 0 1 10 12", 1e-10],
  ] as const) {
    const a = getBoundingBox(path);
    const b = reference.getBoundingBox(path);
    for (const key of ["x1", "y1", "x2", "y2", "width", "height"] as const) {
      expect(Math.abs(a[key] - b[key])).toBeLessThan(tolerance);
    }
    expect(a.viewBox.split(" ").map(Number)).toEqual([a.x1, a.y1, a.width, a.height]);
  }
  expect(getBoundingBox("M3 7").viewBox).toBe("3 7 0 0");
  const path = "M20 22H80V62";
  expect(getBoundingBox(path).viewBox).toBe("20 22 60 40");
  const modified = getBoundingBox(path);
  modified.y1 = 999;
  expect(getBoundingBox(path).y1).toBe(22);
  expect(() => getBoundingBox("M1e99 L20")).toThrow();
});

test("preflight recognizes the SVG bounds and tangent imports", async () => {
  expect((await checkCompatibility(fixture)).issues).toEqual([]);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native SVG paths size their viewBox and rotate a moving arrow in decoded video", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-path-orientation-"));
  try {
    const output = join(dir, "path.mp4");
    const child = Bun.spawnSync([process.execPath, cli, "render", fixture, "PathOrientation", output,
      "--remotion-entry", "--renderer", "cpu", "--muted"], { stderr: "pipe" });
    if (child.exitCode !== 0) throw new Error(child.stderr.toString());
    const report = JSON.parse(child.stdout.toString());
    expect(report.probe.streams).toMatchObject([{ codec_name: "h264", width: 120, height: 100, nb_read_frames: "5" }]);
    const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", output,
      "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "pipe:1"]);
    if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
    expect(decoded.stdout).toHaveLength(5 * 120 * 100 * 3);
    const blue = (frame: number, x: number, y: number) => {
      const i = ((frame * 100 + y) * 120 + x) * 3;
      const [r, g, b] = decoded.stdout.subarray(i, i + 3);
      return b! > 150 && r! < 100 && g! < 130;
    };
    for (const [f, x, y] of [[0, 20, 20], [1, 55, 20], [2, 90, 20], [3, 100, 45], [4, 100, 80]]) {
      const down = f! >= 3;
      expect(blue(f!, x! + (down ? 0 : 7), y! + (down ? 7 : 0))).toBe(true);
      expect(blue(f!, x! + (down ? 10 : 0), y! + (down ? 0 : 10))).toBe(false);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
