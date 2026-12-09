import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as reference from "@remotion/paths";
import { centerPath, getBoundingBox, getLength, getPointAtLength, resetPath, scalePath, translatePath } from "../packages/rendrix/src/remotion-paths";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/path-transforms.tsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const paths = [
  "m15 25h25v15h-10l-15 12z m8 5 10 0 0 7z",
  "M15 38C15 18 45 18 45 38S75 56 75 38Q75 25 90 25T109 45L103 57Z",
  "M10 20L34 16 42 48 10 37Z M45 25h28v12h-28z",
];

function compareGeometry(a: string, b: string) {
  const actualBounds = getBoundingBox(a);
  const expectedBounds = getBoundingBox(b);
  for (const key of ["x1", "y1", "x2", "y2", "width", "height"] as const) {
    expect(actualBounds[key]).toBeCloseTo(expectedBounds[key], 7);
  }
  const aLength = getLength(a), bLength = getLength(b);
  // The geometry libraries may sample quadratics and cubic equivalents
  // differently. Check positions, not text or a command rewrite.
  expect(aLength).toBeCloseTo(bLength, 3);
  if (aLength === 0 && bLength === 0) return;
  for (const part of [.13, .27, .4, .54, .63, .76, .86, .97]) {
    const p = getPointAtLength(a, aLength * part)!;
    const q = getPointAtLength(b, bLength * part)!;
    expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeLessThan(.075);
  }
}

test("path transforms agree geometrically with the pinned Remotion release", () => {
  for (const path of [...paths, "M20 40l-10-20 M3 7", "M5.1 -19.681L-30.333 42.4", "m-10 12 15 40 35 -3", "M17 -9"]) {
    for (const [x, y] of [[0, 0], [10, -20], [-2.5, .25], [-40, -0.125], [1e-5, -1e-5]] as const) {
      compareGeometry(translatePath(path, x, y), reference.translatePath(path, x, y));
      compareGeometry(centerPath(path, { x, y }), reference.centerPath(path, { x, y }));
    }
    for (const [x, y] of [[1, 1], [2, 3], [.5, .8], [-1, 2], [-2, -1], [0, 3], [2, 0], [0, 0]] as const) {
      compareGeometry(scalePath(path, x, y), reference.scalePath(path, x, y));
    }
    compareGeometry(resetPath(path), reference.resetPath(path));
    compareGeometry(centerPath(path), reference.centerPath(path));
  }
});

test("arc transforms preserve reflections, tight bounds, and singular projections", () => {
  for (const path of ["M35 20a18 24 33 1 1 10 12", "M0 0A10 10 0 0120 8", "M35 50a25 25 0 1 1 50 0a25 25 0 1 1 -50 0", "M2 4A0 20 30 0 1 60 70"]) {
    const original = getBoundingBox(path);
    const reset = getBoundingBox(resetPath(path));
    expect(reset.x1).toBeCloseTo(0, 8);
    expect(reset.y1).toBeCloseTo(0, 8);
    const centered = getBoundingBox(centerPath(path, { x: 93, y: 110 }));
    expect(centered.x1 + centered.width / 2).toBeCloseTo(93, 8);
    expect(centered.y1 + centered.height / 2).toBeCloseTo(110, 8);
    for (const [x, y] of [[2, 3], [-1, 2], [-2, -1], [0, 3], [2, 0], [0, 0]] as const) {
      const a = getBoundingBox(scalePath(path, x, y));
      const b = reference.getBoundingBox(reference.scalePath(path, x, y));
      // A preserved ellipse and Remotion's cubic approximation can
      // differ by a fraction of a pixel.
      for (const key of ["x1", "y1", "x2", "y2"] as const) expect(Math.abs(a[key] - b[key])).toBeLessThan(.012);
      expect(Math.abs(a.width - Math.abs(x) * original.width)).toBeLessThan(.012);
      expect(Math.abs(a.height - Math.abs(y) * original.height)).toBeLessThan(.012);
    }
  }
  expect(scalePath("M2 4A60 20 30 0 1 2 4", 0, 2)).toBe("M2 4");
  expect(() => scalePath("M0 0L10 20", Infinity, 1)).toThrow("finite");
  expect(() => centerPath("M0 0L10 20", { x: 1, y: NaN })).toThrow("finite");
  expect(() => translatePath("M1e308 0", 1e308, 0)).toThrow("finite");
  expect(() => translatePath("L10 20", 1, 1)).toThrow();
});

test("preflight recognizes all four path transforms", async () => {
  expect((await checkCompatibility(fixture)).issues).toEqual([]);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU export stays within the reference pixel tolerance for all 36 frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-path-transforms-"));
  try {
    const referencePaths = Array.from({ length: 36 }, (_, i) => [
      reference.translatePath(reference.resetPath(paths[0]!), 25 + i * 2.5, 20 + i * .75),
      reference.centerPath(reference.scalePath(paths[1]!, .5 + i / 36, .75 + i / 36), { x: 146, y: 107 }),
      reference.translatePath(reference.scalePath(paths[2]!, -1 - i / 72, 1), 241 + i / 2, 161),
    ]);
    const native = join(dir, "native.mp4"), upstream = join(dir, "reference.mp4"), props = join(dir, "reference.json");
    await Bun.write(props, JSON.stringify({ reference: referencePaths }));
    const nativeFrames = join(dir, "native-frames"), referenceFrames = join(dir, "reference-frames");
    for (const [out, stills, args] of [[native, nativeFrames, []], [upstream, referenceFrames, ["--props", props]]] as const) {
      const child = Bun.spawnSync([process.execPath, cli, "render", fixture, "PathTransforms", out, "--remotion-entry", "--renderer", "cpu", "--muted", "--stills", stills, ...args], { stderr: "pipe" });
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      const report = JSON.parse(child.stdout.toString());
      expect(report.probe.streams).toMatchObject([{ codec_name: "h264", width: 320, height: 216, nb_read_frames: "36" }]);
    }
    function pixels(stills: string) {
      const child = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-threads", "1",
        "-start_number", "0", "-i", join(stills, "%05d.png"), "-threads", "1", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"], { stderr: "pipe" });
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      return child.stdout;
    }
    const actual = pixels(nativeFrames), expected = pixels(referenceFrames);
    const frameBytes = 320 * 216 * 4;
    expect(actual.length).toBe(36 * frameBytes);
    expect(expected.length).toBe(actual.length);
    expect(actual.subarray(0, frameBytes).equals(actual.subarray(35 * frameBytes))).toBe(false);
    for (let f = 0; f < 36; f++) {
      let affected = 0, maxError = 0;
      for (let i = f * frameBytes; i < (f + 1) * frameBytes; i += 4) {
        let error = 0;
        for (let offset = 0; offset < 4; offset++) {
          error = Math.max(error, Math.abs(actual[i + offset]! - expected[i + offset]!));
        }
        if (error) affected++;
        maxError = Math.max(maxError, error);
      }
      // The native rasterizer samples quadratic and cubic data slightly
      // differently. Compare the uncompressed frames, not lossy H.264.
      expect(affected).toBeLessThanOrEqual(64);
      expect(maxError).toBeLessThanOrEqual(4);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
