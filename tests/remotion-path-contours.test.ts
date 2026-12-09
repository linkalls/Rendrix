import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as reference from "@remotion/paths";
import {
  getLength, getPointAtLength, getSubpaths, normalizePath, reversePath,
} from "../packages/rendrix/src/remotion-paths";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/path-contours.tsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const authored = [
  "M10 20 L35 28 40 -5Z",
  "m1 2l4 5m6 7 h2 v3",
  "m1 2 3 4 5 6",
  "M0 0H5V6s10 20 20 30t45 60 z M5 7 Z",
  "M1 2Q4 5 14 5 T20 9 A10 4 43 0 1 25 30",
  "M0 0a10 10 0 0120 8",
  "M.5 -.34h1e3v2e-4",
  "M1 2 m3 4 z l1 3 m2 3",
  "M2 4Zl6 7z",
  "M1 2M3 4m4 5",
];
const points = [.07, .15, .23, .35, .42, .58, .63, .79, .87, .91];

test("normalization and independent contour starts match pinned Remotion output", () => {
  const generated = Array.from({ length: 64 }, (_, i) =>
    `M${i * 2.25} ${(i - 20) / 3}l-8 10 q10 2 22 28 Z m${i % 7} 2 s5 4 16 18 a7 18 30 0 ${i % 2} 9 6`);
  for (const path of [...authored, ...generated]) {
    expect(normalizePath(path)).toBe(reference.normalizePath(path));
    expect(getSubpaths(path)).toEqual(reference.getSubpaths(path));
  }
  expect(getSubpaths("M0 0C3 6 9 2 10 10m1 2 3 4z")).toEqual(["M 0 0 C 3 6 9 2 10 10", "M 11 12 l 3 4 Z"]);
});

test("reversal preserves contour order, moves, and the closing edges", () => {
  expect(reversePath("m1 2l4 5m6 7 h2 v3")).toBe("M 5 7 L 1 2 M 13 17 L 13 14 L 11 14");
  expect(reversePath("M2 4Zl6 7z")).toBe("M 2 4 Z M 8 11 L 2 4 Z");
  expect(reversePath("M1 2L2 3ZZL8 10")).toBe("M 2 3 L 1 2 Z M 1 2 Z M 8 10 L 1 2");
  expect(reversePath("M1 2M3 4m4 5")).toBe("M 1 2 M 3 4 M 7 9");
  expect(reversePath("M5 6C8 9 10 12 14 17Q6 7 4 3")).toBe("M 4 3 Q 6 7 14 17 C 10 12 8 9 5 6");
  expect(reversePath("M0 0A10 20 30 1 0 4 5")).toBe("M 4 5 A 10 20 30 1 1 0 0");
  expect(reversePath("M2 4A0 20 30 0 1 60 70")).toBe("M 60 70 L 2 4");
  expect(reversePath("M2 4A10 20 30 0 1 2 4")).toBe("M 2 4");
});

test("reversal agrees geometrically with pinned Remotion for lines, closed outlines and cubic curves", () => {
  for (const path of [
    "m5 8 h37v26 h-12 z m-1 -10 v-4 h40",
    "M10 20C9 34 28 40 29 50S100 72 80 100",
    "M6 19 L29 8 41 30 69 24 Z M12 18 L24 14 L26 20 Z",
  ]) {
    const actual = reversePath(path), expected = reference.reversePath(path);
    const l = getLength(actual), r = getLength(expected);
    expect(l).toBeCloseTo(r, 7);
    for (const ratio of points) {
      const a = getPointAtLength(actual, l * ratio)!, b = getPointAtLength(expected, r * ratio)!;
      expect(a.x).toBeCloseTo(b.x, 7);
      expect(a.y).toBeCloseTo(b.y, 7);
    }
  }
  // The pinned reference approximates these as cubic segments. Verify the
  // retained native curves against the same authored geometry in reverse.
  for (const path of ["M35 20A18 24 33 1 1 45 32", "M0 20Q20 65 47 33T80 40", "M6 4h8v12"]) {
    const actual = reversePath(path);
    const aLen = getLength(actual), bLen = getLength(path);
    expect(aLen).toBeCloseTo(bLen, 3);
    for (const ratio of points) {
      const a = getPointAtLength(actual, aLen * ratio)!, b = getPointAtLength(path, bLen * (1 - ratio))!;
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(.22);
    }
  }
});

test("helpers give bounded finite coordinates and reject malformed input", () => {
  for (const fn of [normalizePath, getSubpaths, reversePath]) {
    for (const bad of ["", "L1 2", "M1e309 0", "M0 0L3", "M1e308 0l1e308 0"]) expect(() => fn(bad)).toThrow();
  }
});
test("scoped preflight recognizes the contour helpers", async () => {
  expect((await checkCompatibility(fixture)).issues).toEqual([]);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU scoped render matches directional stroke and compound outline for 18 frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-contours-"));
  try {
    const props = join(dir, "reference.json");
    await Bun.write(props, JSON.stringify({ comparison: true }));
    const seqs = [];
    for (const name of ["native", "reference"]) {
      const stills = join(dir, name), out = join(dir, name + ".mp4");
      const p = Bun.spawnSync([process.execPath, cli, "render", fixture, "PathContours", out, "--remotion-entry",
        "--renderer", "cpu", "--muted", "--stills", stills, ...(name === "native" ? [] : ["--props", props])],
        { stdout: "pipe", stderr: "pipe" });
      if (p.exitCode !== 0) throw new Error(p.stderr.toString());
      expect(JSON.parse(p.stdout.toString()).probe.streams).toMatchObject([
        { codec_name: "h264", height: 120, width: 240, nb_read_frames: "18" },
      ]);
      const frames = (await readdir(stills)).sort();
      expect(frames).toHaveLength(18);
      seqs.push(await Promise.all(frames.map(async file => new Uint8Array(await Bun.file(join(stills, file)).arrayBuffer()))));
    }
    expect(seqs[0]![0]).not.toEqual(seqs[0]![17]);
    for (let i = 0; i < 18; i++) expect(seqs[0]![i]).toEqual(seqs[1]![i]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
