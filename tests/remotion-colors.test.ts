import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Easing as ReferenceEasing, interpolateColors as reference } from "remotion";
import { interpolateColors } from "../packages/rendrix/src/interpolation";
import { render } from "../packages/rendrix/src/render";
import { remotionEasing } from "../packages/rendrix/src/remotion-spring";

const fixture = fileURLToPath(new URL("fixtures/remotion-scope/colors.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
function run(...args: string[]) {
  const child = Bun.spawnSync([process.execPath, cli, ...args]);
  return { code: child.exitCode, out: child.stdout.toString(), err: child.stderr.toString() };
}

test("Remotion migration preflight accepts the same source used by the scoped compositor", () => {
  const result = run("check-compatibility", fixture);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toEqual({ scannedFiles: 1, issues: [] });
});

test("scoped color interpolation matches the pinned reference", () => {
  const ranges = [
    { input: [0], colors: ["#1234"] },
    { input: [-3, 20], colors: ["rebeccapurple", "transparent"] },
    { input: [-3, 20], colors: ["rgba(14,1,5,.13)", "hsl(60,100%,50%)"] },
    { input: [-3, 0, 8, 20], colors: ["red", "#123", "rgb(10, 20, 30)", "#eeeeffaa"] },
  ];
  const frames = [-40, -4, -3, -2.5, 0, 0.1, 1, 4, 7.9, 8, 8.1, 10, 15, 19.9, 20, 80];
  for (const { input, colors } of ranges) {
    const easing = input.slice(1).map((_, i) => i === 0 ? (t: number) => t * t : (t: number) => 0.1 + t * 0.9);
    for (const options of [{}, { posterize: 3.5 }, { easing: (t: number) => 1.5 * t }, { easing, posterize: 2 }]) {
      for (const frame of frames) expect(interpolateColors(frame, input, colors, options)).toBe(
        reference(frame, input, colors, options));
    }
  }
});

test("marked spring tails match reference RGBA across later stops and the final clamp", () => {
  const spring = { damping: 9, stiffness: 92, mass: 1, durationRestThreshold: 0.08, allowTail: true };
  const tested = remotionEasing.spring(spring);
  const expected = ReferenceEasing.spring(spring);
  for (const {clock, palette} of [
    {clock: [0, 20], palette: ["#23649845", "#fe7296fe"]},
    {clock: [0, 20, 38], palette: ["#23649845", "#fe7296fe", "#31dd3180"]},
  ]) {
    for (const frame of [-6, 0, 3, 19, 20, 21, 27, 37, 40, 58]) {
      for (const posterize of [undefined, 2.5]) {
        const separate = clock.length > 2;
        const actual = interpolateColors(frame, clock, palette, {
          easing: separate ? [tested, remotionEasing.linear] : tested, posterize,
        });
        expect(actual).toBe(reference(frame, clock, palette, {
          easing: separate ? [expected, ReferenceEasing.linear] : expected, posterize,
        }));
      }
    }
  }
});

test("scoped OKLab and OKLCH colors match Remotion clipping, alpha and mixed palettes", () => {
  const colors = [
    "oklch(62.3% .214 259.815)", "oklch(0.74 0.17 40 / .5)",
    "oklch(70% .4 130)", "oklab(.7 .06 .07)",
    "oklch(100% 0 none / none)", "oklch(.6 -0.15 30)",
    "oklch(70% 50% 180deg / 40%)", "oklch(70% 0.3 -0.5turn / 0.25)",
    "oklch(65% 35% 1.8rad / .25)", "oklch(65% 35% 80grad / .25)",
    "oklab(none none none / none)", "oklab(.6 -25% 12% / 100%)",
  ];
  expect(interpolateColors(0, [0], ["oklch(.7 .4 130)"])).toBe("rgba(49, 194, 0, 1)");
  for (const color of colors) {
    expect(interpolateColors(0, [0], [color])).toBe(reference(0, [0], [color]));
    for (const frame of [-1, 0, 1.5, 4, 7, 9]) {
      const palette = [color, "#23649845", "oklch(74% .17 40 / .5)"];
      const easing = [remotionEasing.spring({ allowTail: true }), remotionEasing.linear];
      const refEasing = [ReferenceEasing.spring({ allowTail: true }), ReferenceEasing.linear];
      expect(interpolateColors(frame, [0, 4, 8], palette, {easing, posterize: .5}))
        .toBe(reference(frame, [0, 4, 8], palette, {easing: refEasing, posterize: .5}));
    }
  }
  for (const color of ["oklch(50% 0)", "oklab(60% 0 0/ junk)", "oklch(40% 0 4ms)", "oklch(50% 0 30) junk"]) {
    expect(() => interpolateColors(0, [0], [color])).toThrow("Invalid OKLab/OKLCH");
  }
});

test("pinned Tailwind palette and an OKLCH gamut grid match Remotion endpoints", async () => {
  const css = await Bun.file(new URL("../node_modules/tailwindcss/theme.css", import.meta.url)).text();
  const palette = [...css.matchAll(/--color-[\w-]+:\s*(oklch\([^)]*\))/g)].map(match => match[1]!);
  expect(palette.length).toBeGreaterThan(200);
  const assertEqual = (color: string) => expect(interpolateColors(0, [0], [color])).toBe(reference(0, [0], [color]));
  for (const color of palette) assertEqual(color);
  for (const lightness of [0, .17, .5, .74, 1])
    for (const chroma of [0, .03, .17, .4])
      for (const hue of [-360, -33, 0, 29, 95, 130, 180, 258, 320, 400])
        for (const alpha of [0, .05, .5, .95, 1])
          assertEqual(`oklch(${lightness} ${chroma} ${hue} / ${alpha})`);
});

test("cached color parsing respects palette edits and retains validation outside the active segment", () => {
  const input = [0, 10, 20];
  const colors = ["red", "blue", "white"];
  const check = () => expect(interpolateColors(5, input, colors)).toBe(reference(5, input, colors));
  check();
  check();
  colors[0] = "rgba(30, 200, 10, .3)";
  check();
  colors[2] = "var(--untouched-stop)";
  expect(() => interpolateColors(5, input, colors)).toThrow("var(--untouched-stop)");
  colors[2] = "white";
  for (let i = 0; i < 4500; i++) {
    const unique = `#${i.toString(16).padStart(6, "0")}`;
    expect(interpolateColors(5, [0, 10], [unique, "blue"]))
      .toBe(reference(5, [0, 10], [unique, "blue"]));
  }
  check();
});

test("two-stop fast path sees palette edits without changing easing or custom mapping", () => {
  const clock = [0, 10], colors = ["red", "blue"];
  expect(interpolateColors(5, clock, colors, {easing(t) {
    colors[0] = "white";
    return t;
  }})).toBe(reference(5, clock, ["red", "blue"]));
  expect(interpolateColors(5, clock, colors)).toBe(reference(5, clock, ["white", "blue"]));
  const custom = Object.assign(["red", "blue"], {map: Array.prototype.map.bind(["black", "white"])});
  expect(interpolateColors(5, clock, custom)).toBe(reference(5, clock, ["black", "white"]));
});

test("scoped colors reject unsupported colors and invalid keyframes explicitly", () => {
  expect(() => interpolateColors(0, [0, 1], ["black", "var(--accent)"])).toThrow("var(--accent)");
  expect(() => interpolateColors(0, [2, 1], ["black", "white"])).toThrow("increasing");
  expect(() => interpolateColors(0, [0, 1], ["black"])).toThrow("matching");
  expect(() => interpolateColors(0, [0, 1], ["black", "white"], { easing: [] })).toThrow("one easing");
  expect(() => interpolateColors(0, [0, 1], ["black", "white"], { posterize: 0 })).toThrow("positive");
});

test.skipIf(process.platform === "win32")("unchanged Remotion color animation reaches the CLI render worker", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-colors-"));
  try {
    const worker = join(dir, "still-worker");
    const out = join(dir, "captured.png");
    // Capture exactly the markup sent by the CLI to the native still protocol.
    await writeFile(worker, `#!${process.execPath}
const request = JSON.parse(await new Response(Bun.stdin.stream()).text());
await Bun.write(request.out, request.html);
console.log(JSON.stringify({complete:true, format:"png", frame:request.frame,
  width:request.width, height:request.height}));
`, {mode: 0o700});
    const still = run("still", fixture, "--engine", worker, "--composition", "Palette", "--frame", "3",
      "--out", out, "--remotion-entry", "--renderer", "cpu");
    if (still.code !== 0) throw new Error(still.err);
    expect(await Bun.file(out).text()).toContain("background-color:rgba(0, 128, 128, 1)");
    const springOut = join(dir, "spring.png");
    const tail = run("still", fixture, "--engine", worker, "--composition", "SpringPalette", "--frame", "3",
      "--out", springOut, "--remotion-entry", "--renderer", "cpu");
    if (tail.code !== 0) throw new Error(tail.err);
    expect(await Bun.file(springOut).text()).toContain("background-color:" + springPaletteReference(3));
    const okOut = join(dir, "ok.png");
    const ok = run("still", fixture, "--engine", worker, "--composition", "OkPalette", "--frame", "2",
      "--out", okOut, "--remotion-entry", "--renderer", "cpu");
    if (ok.code !== 0) throw new Error(ok.err);
    expect(await Bun.file(okOut).text()).toContain("background-color:" + okPaletteReference(2));


  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

function springPaletteReference(frame: number) {
  return reference(frame, [0, 2, 4], ["#236498", "#977296", "#31dd31"], {
    easing: [ReferenceEasing.spring({ damping: 9, stiffness: 92, mass: 1,
      durationRestThreshold: 0.08, allowTail: true }), ReferenceEasing.linear],
  });
}

function okPaletteReference(frame: number) {
  return reference(frame, [0, 2, 4], ["oklch(.7 .4 130)", "oklab(.7 .06 .07)", "oklch(62.3% .214 259.815)"]);
}

test.skipIf(!process.env.RENDRIX_ENGINE)("CPU export paints the scoped color ramp", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-color-pixels-"));
  try {
    const raw = join(dir, "palette.rgba");
    await render({ input: fixture, out: join(dir, "palette.mp4"), rawFrames: raw, renderer: "cpu",
      composition: "Palette", remotionEntry: true });
    const pixels = new Uint8Array(await Bun.file(raw).arrayBuffer());
    expect(pixels.length).toBe(16 * 16 * 4 * 5);
    const colors = Array.from({length: 5}, (_, i) => Array.from(pixels.slice(i * 1024, i * 1024 + 4)));
    expect(colors).toEqual([[255,0,0,255], [128,128,0,255], [0,255,0,255], [0,128,128,255], [0,0,255,255]]);
    const rawPair = join(dir, "pair.rgba");
    await render({ input: fixture, out: join(dir, "pair.mp4"), rawFrames: rawPair, renderer: "cpu",
      composition: "Pair", remotionEntry: true });
    const pair = new Uint8Array(await Bun.file(rawPair).arrayBuffer());
    expect(pair.length).toBe(16 * 16 * 4 * 5);
    const pairColors = Array.from({length: 5}, (_, i) => Array.from(pair.slice(i * 1024, i * 1024 + 4)));
    expect(pairColors).toEqual([[255,0,0,255], [239,0,16,255], [191,0,64,255], [112,0,143,255], [0,0,255,255]]);
    const rawSpring = join(dir, "spring.rgba");
    await render({ input: fixture, out: join(dir, "spring.mp4"), rawFrames: rawSpring, renderer: "cpu",
      composition: "SpringPalette", remotionEntry: true });
    const spring = new Uint8Array(await Bun.file(rawSpring).arrayBuffer());
    expect(spring.length).toBe(16 * 16 * 4 * 7);
    const expected = Array.from({length: 7}, (_, i) => {
      const rgba = springPaletteReference(i);
      return [...rgba.slice(5, -1).split(",").slice(0, 3).map(Number), 255];
    });
    expect(Array.from({length: 7}, (_, i) => Array.from(spring.slice(i * 1024, i * 1024 + 4)))).toEqual(expected);
    const rawOk = join(dir, "ok.rgba");
    await render({ input: fixture, out: join(dir, "ok.mp4"), rawFrames: rawOk, renderer: "cpu",
      composition: "OkPalette", remotionEntry: true });
    const ok = new Uint8Array(await Bun.file(rawOk).arrayBuffer());
    expect(ok.length).toBe(16 * 16 * 4 * 5);
    const okExpected = Array.from({length: 5}, (_, i) => {
      const rgba = okPaletteReference(i);
      return [...rgba.slice(5, -1).split(",").slice(0, 3).map(Number), 255];
    });
    expect(Array.from({length: 5}, (_, i) => Array.from(ok.slice(i * 1024, i * 1024 + 4)))).toEqual(okExpected);


  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 30000);
