import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { interpolatePath as reference, interpolatePaths as referenceKeyframes } from "@remotion/paths";
import { interpolatePath, interpolatePaths, normalizePath } from "../packages/rendrix/src/remotion-paths";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

import { times, shapes, keyframeOptions } from "./fixtures/remotion-scope/path-keyframes-data";

const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/path-morph.tsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const paths = [
  ["m18 25 h80 v80 h-80 z m22 22 h35 v36 h-35 z", "M28 14L117 34 101 107 13 92Z M46 37 L83 46 79 81 37 73 Z"],
  ["M128 32 Q139 2 158 27 T200 20 C218 14 235 24 244 49", "m130 40 q16 29 31 5 t41 6 c15 10 28 -10 43 -15"],
  ["M126 96C139 37 154 127 170 102 S207 47 231 107 Z", "M126 70 C142 43 155 72 175 108 S213 84 234 70 Z"],
] as const;

test("path interpolation retains exact authored endpoints and line/cubic geometry", () => {
  const a = "M 0 0l10 5Z", b = "m0 2 L12 7z";
  expect(interpolatePath(0, a, b)).toBe(a);
  expect(interpolatePath(1, a, b)).toBe(b);
  expect(interpolatePath(.5, a, b)).toBe("M 0 1 L 11 6 Z");
  expect(interpolatePath(1.5, a, b)).toBe("M 0 3 L 13 8 Z");
  expect(interpolatePath(.5, "M0 0 Q3 6 9 9", "M0 0 C1 2 9 3 12 3")).toBe("M 0 0 C 1.5 3 7 5 10.5 6");
});

test("coordinate-wise differential against Remotion 4.0.547 for compound and curved paths", () => {
  const cases: readonly (readonly [string, string])[] = [...paths, ...Array.from({ length: 64 }, (_, i) =>
    [`M${i} ${i / 3} h10 v14 z m6 2 c8 10 23 -19 25 7s4 10 29 20`,
      `M${14 - i} ${i * 2.2} L${24 - i} 0 30 30 z m2 2 c12 -4 4 15 21 0s-4 -5 18 12`] as const)];
  for (const pair of cases) {
    for (const t of [-.5, 0, .05, .2, .37, .5, .8, .95, 1, 1.25]) {
      const actual = interpolatePath(t, ...pair);
      const expected = reference(t, ...pair);
      if (t === 0 || t === 1) {
        expect(actual).toBe(expected);
        continue;
      }
      const aa = normalizePath(actual).split(" "), bb = normalizePath(expected).split(" ");
      expect(aa).toHaveLength(bb.length);
      for (let k = 0; k < aa.length; k++) {
        if (/^[MLCQHVTASZ]$/.test(bb[k]!)) expect(aa[k]).toBe(bb[k]!);
        else expect(Number(aa[k])).toBeCloseTo(Number(bb[k]), 8);
      }
    }
  }
});

test("multi-keyframe path timing and line/curve morphs match the pinned reference", () => {
  const extrapolations = ["extend", "clamp", "wrap"] as const;
  let cases = 0;
  for (const extrapolateLeft of extrapolations) for (const extrapolateRight of extrapolations) {
    for (const posterize of [undefined, 2, 2.5]) {
      for (const easing of [undefined, (t: number) => t * t, [(t: number) => .2 + t / 2, (t: number) => .1 + t / 2]]) {
        const opts = { extrapolateLeft, extrapolateRight, posterize, easing };
        for (const t of [-41, -20, -2.5, -1, 0, 2.5, 7.9, 8, 8.01, 14, 19.9, 20, 29, 40, 53]) {
          const actual = interpolatePaths(t, times, shapes, opts);
          const expected = referenceKeyframes(t, times, shapes, opts);
          const aa = normalizePath(actual).split(" "), bb = normalizePath(expected).split(" ");
          expect(aa).toHaveLength(bb.length);
          for (let k = 0; k < aa.length; k++) {
            if (/^[MLCQHVTASZ]$/.test(bb[k]!)) expect(aa[k]).toBe(bb[k]!);
            else expect(Number(aa[k])).toBeCloseTo(Number(bb[k]), 8);
          }
          cases++;
        }
      }
    }
  }
  expect(cases).toBe(1215);
  expect(interpolatePaths(9, [4], [shapes[1]])).toBe(shapes[1]);
  expect(interpolatePaths(8, times, shapes)).toBe(shapes[1]);
  expect(interpolatePaths(40, times, shapes, { extrapolateRight: "wrap" })).toBe(shapes[0]);
});

test("keyframe interpolation rejects bad ranges and unsupported silhouettes", () => {
  expect(() => interpolatePaths(0, [], [])).toThrow("nonempty ranges");
  expect(() => interpolatePaths(NaN, times, shapes)).toThrow("finite input");
  expect(() => interpolatePaths(0, [0, 8], shapes)).toThrow("equally sized");
  expect(() => interpolatePaths(0, [0, 8, 8], shapes)).toThrow("strictly increasing");
  expect(() => interpolatePaths(0, new Array(3), shapes)).toThrow("strictly increasing");
  expect(() => interpolatePaths(0, times, shapes, { posterize: -1 })).toThrow("positive finite");
  expect(() => interpolatePaths(0, times, shapes, { easing: [t => t] })).toThrow("one easing");
  expect(() => interpolatePaths(0, times, shapes, { easing: new Array(2) })).toThrow("one easing");
  expect(() => interpolatePaths(0, times, shapes, { easing: () => Infinity })).toThrow("must be finite");
  expect(() => interpolatePaths(1, [0, 2], ["M0 0 L3 4", "M0 0 L3 4 L6 8"])).toThrow("matching contours");
  expect(() => interpolatePaths(1, [0, 2], ["M0 0 A4 4 0 0 1 4 4", "M0 0 L4 4"])).toThrow("does not support arcs");
});

test("unsupported geometry fails without emitting an invalid SVG path", () => {
  expect(() => interpolatePath(NaN, ...paths[0])).toThrow("progress must be finite");
  expect(() => interpolatePath(.5, "M0 0 L6 9 Z", "M0 0 L9 6")).toThrow("matching contours");
  expect(() => interpolatePath(.5, "M0 0 L5 6", "M0 0 C1 2 3 4 5 6")).toThrow("line/curve commands");
  const arc = "M0 0 A10 10 0 0 1 15 15";
  expect(() => interpolatePath(.5, arc, arc)).toThrow("convert them to cubic curves");
  expect(interpolatePath(0, arc, arc)).toBe(arc);
  expect(() => interpolatePath(.5, "M0 0 L3", "M1 3L4 9")).toThrow();
  expect(() => interpolatePath(2, "M0 0 L-1e308 0", "M0 0 L1e308 0")).toThrow("exceeded finite coordinates");
});

test("migration preflight recognizes the scoped morph import", async () => {
  expect((await checkCompatibility(fixture)).issues).toEqual([]);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native morph exports 24 frames matching pinned Remotion paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-morph-"));
  try {
    const props = join(dir, "reference.json");
    await Bun.write(props, JSON.stringify({ referencePaths: Array.from({ length: 24 }, (_, i) =>
      paths.map(([from, to]) => reference(i / 23, from, to))) }));
    const sequences = [];
    for (const kind of ["morph", "reference"]) {
      const stills = join(dir, kind);
      const run = Bun.spawnSync([process.execPath, cli, "render", fixture, "PathMorph", join(dir, kind + ".mp4"),
        "--remotion-entry", "--renderer", "cpu", "--muted", "--stills", stills,
        ...(kind === "reference" ? ["--props", props] : [])], { stdout: "pipe", stderr: "pipe" });
      if (run.exitCode !== 0) throw new Error(run.stderr.toString());
      expect(JSON.parse(run.stdout.toString()).probe.streams).toMatchObject([
        { codec_name: "h264", width: 256, height: 128, nb_read_frames: "24" },
      ]);
      const files = (await readdir(stills)).sort();
      expect(files).toHaveLength(24);
      sequences.push(await Promise.all(files.map(async file => new Uint8Array(await Bun.file(join(stills, file)).arrayBuffer()))));
    }
    expect(sequences[0]![0]).not.toEqual(sequences[0]![12]);
    expect(sequences[0]![12]).not.toEqual(sequences[0]![23]);
    for (let i = 0; i < 24; i++) expect(sequences[0]![i]).toEqual(sequences[1]![i]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("28 native keyframes match pinned Remotion geometry across clamp, easing and wrap", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-path-keyframes-"));
  try {
    const props = join(dir, "reference.json");
    await Bun.write(props, JSON.stringify({ referencePaths: Array.from({ length: 28 }, (_, i) =>
      referenceKeyframes(i - 2, times, shapes, keyframeOptions)) }));
    const render = async (name: string, args: string[]) => {
      const stills = join(dir, name);
      const run = Bun.spawnSync([process.execPath, cli, "render", fixture, "PathKeyframes", join(dir, name + ".mp4"),
        "--remotion-entry", "--renderer", "cpu", "--muted", "--stills", stills, ...args],
        { stdout: "pipe", stderr: "pipe" });
      if (run.exitCode !== 0) throw new Error(run.stderr.toString());
      expect(JSON.parse(run.stdout.toString()).probe.streams).toMatchObject([
        { codec_name: "h264", width: 128, height: 96, nb_read_frames: "28" },
      ]);
      const files = (await readdir(stills)).sort();
      expect(files).toHaveLength(28);
      return Promise.all(files.map(async file => new Uint8Array(await Bun.file(join(stills, file)).arrayBuffer())));
    };
    const a = await render("keyframes", []), b = await render("reference", ["--props", props]);
    expect(a[0]).toEqual(a[2]);
    expect(a[0]).not.toEqual(a[10]);
    expect(a[10]).not.toEqual(a[22]);
    expect(a[2]).not.toEqual(a[26]);
    for (let i = 0; i < 28; i++) expect(a[i]).toEqual(b[i]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);
