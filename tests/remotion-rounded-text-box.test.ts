import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { createRoundedTextBox } from "../packages/rendrix/src/remotion-rounded-text-box";

const options = {
  textMeasurements: [{ width: 80, height: 20 }, { width: 40, height: 16 }],
  textAlign: "center",
  horizontalPadding: 5,
  borderRadius: 6,
};

test("zero-radius path follows each aligned band's boundaries", () => {
  const cases = [
    ["left", "M 0 0 L 90 0 L 90 20 L 50 20 L 50 36 L 0 36 L 0 20 L 0 20 L 0 0 Z"],
    ["center", "M 0 0 L 90 0 L 90 20 L 70 20 L 70 36 L 20 36 L 20 20 L 0 20 L 0 0 Z"],
    ["right", "M 0 0 L 90 0 L 90 20 L 90 20 L 90 36 L 40 36 L 40 20 L 0 20 L 0 0 Z"],
  ] as const;
  for (const [textAlign, d] of cases) {
    const actual = createRoundedTextBox({ ...options, textAlign, borderRadius: 0 });
    // Observed public API geometry of Remotion 4.0.547.
    expect(actual.d).toBe(d);
    expect(actual.boundingBox).toEqual({ x1: 0, y1: 0, x2: 90, y2: 36, width: 90, height: 36, viewBox: "0 0 90 36" });
  }
});

test("rounded text background curves follow straight edges and inset corners", () => {
  const { instructions, d, boundingBox } = createRoundedTextBox(options);
  expect(boundingBox.viewBox).toBe("0 0 90 36");
  expect(instructions[0]).toEqual({ type: "M", x: 6, y: 0 });
  expect(instructions.at(-1)).toEqual({ type: "Z" });
  const turns = instructions.filter(command => command.type === "C");
  expect(turns.map(({ x, y }) => [x, y])).toEqual([
    [90, 6], [84, 20], [70, 26], [64, 36], [20, 30], [14, 20], [0, 14], [6, 0],
  ]);
  expect(turns[0]!.cp1x).toBeCloseTo(87.31370849898477, 10);
  expect(turns[0]!.cp2y).toBeCloseTo(2.68629150101524, 10);
  expect(d.endsWith(" Z")).toBe(true);
});

test("tiny steps and narrow boxes clamp radii without retracing an edge", () => {
  const box = createRoundedTextBox({
    ...options, borderRadius: 100, textMeasurements: [{ width: 80, height: 20 }, { width: 81, height: 16 }],
  });
  expect(box.instructions.filter(c => c.type === "C").slice(1, 3).map(({ x, y }) => [x, y]))
    .toEqual([[90.75, 20], [91, 20.25]]);
  const tiny = createRoundedTextBox({
    ...options, horizontalPadding: 0, borderRadius: 100, textMeasurements: [{ width: 4, height: 20 }],
  });
  expect(tiny.instructions.slice(0, 2)).toEqual([{ type: "M", x: 2, y: 0 }, { type: "L", x: 2, y: 0 }]);
});

test("empty or collapsed lines produce finite bounds; malformed input is rejected", () => {
  for (const textMeasurements of [[], [{ width: 100, height: 0 }]]) {
    expect(createRoundedTextBox({ ...options, textMeasurements })).toEqual({
      d: "", instructions: [], boundingBox: { x1: 0, y1: 0, x2: 0, y2: 0, width: 0, height: 0, viewBox: "0 0 0 0" },
    });
  }
  expect(() => createRoundedTextBox({ ...options, textAlign: "justify" })).toThrow("textAlign");
  expect(() => createRoundedTextBox({ ...options, borderRadius: -1 })).toThrow("borderRadius");
  expect(() => createRoundedTextBox({ ...options, horizontalPadding: Infinity })).toThrow("horizontalPadding");
  expect(() => createRoundedTextBox({ ...options, textMeasurements: [{ width: "40", height: 20 }] })).toThrow("width");
  expect(() => createRoundedTextBox({ ...options, textMeasurements: [{ width: 40, height: -1 }] })).toThrow("height");
  expect(() => createRoundedTextBox({ ...options, textMeasurements: Array(257).fill({ width: 1, height: 1 }) }))
    .toThrow("up to 256");
});

test("compatibility checker recognizes scoped rounded text boxes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-rounded-migrate-"));
  try {
    const input = join(dir, "check.ts");
    await writeFile(input, 'import {createRoundedTextBox} from "@remotion/rounded-text-box";');
    expect((await checkCompatibility(input)).issues).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped layout and rounded text boxes render into a real native PNG", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-rounded-render-"));
  try {
    const entry = join(dir, "entry.jsx"), output = join(dir, "caption.png");
    await writeFile(entry, `
import { AbsoluteFill, Composition, registerRoot } from "remotion";
import { fitTextOnNLines, measureText } from "@remotion/layout-utils";
import { createRoundedTextBox } from "@remotion/rounded-text-box";
const fontFamily = "Roboto";
const fit = fitTextOnNLines({text:"Hello World and more",fontFamily,maxBoxWidth:100,maxLines:2,maxFontSize:80});
const measurements = fit.lines.map(text=>measureText({text,fontFamily,fontSize:fit.fontSize}));
const box = createRoundedTextBox({textMeasurements:measurements,textAlign:"center",horizontalPadding:8,borderRadius:6});
function Caption() {
  return <AbsoluteFill style={{backgroundColor:"white"}}>
    <svg viewBox={box.boundingBox.viewBox} width={box.boundingBox.width} height={box.boundingBox.height}
      style={{position:"absolute",left:4,top:4}}><path d={box.d} fill="red" /></svg>
  </AbsoluteFill>;
}
registerRoot(() => <Composition id="Caption" component={Caption} width={128} height={64} durationInFrames={1} fps={30} />);
`);
    const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
    const proc = Bun.spawn([process.execPath, cli, "still", entry, "Caption", output, "--remotion-entry", "--renderer", "cpu"],
      { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(),
      new Response(proc.stderr).text(), proc.exited]);
    if (exitCode !== 0) throw new Error(stderr);
    expect(JSON.parse(stdout)).toMatchObject({ backend: "cpu", frame: 0, width: 128, height: 64 });
    const png = await readFile(output);
    expect(png.readUInt32BE(16)).toBe(128);
    expect(png.readUInt32BE(20)).toBe(64);
    const decoded = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", output, "-frames:v", "1", "-pix_fmt", "rgba",
      "-f", "rawvideo", "-threads", "1", "pipe:1"]);
    expect(decoded.exitCode).toBe(0);
    const sample = (x: number, y: number) => [...decoded.stdout.subarray((128 * y + x) * 4, (128 * y + x) * 4 + 4)];
    expect(sample(4, 4)).toEqual([255, 255, 255, 255]); // Rounded away.
    expect(sample(50, 10)).toEqual([255, 0, 0, 255]); // Filled first band.
    expect(sample(5, 41)).toEqual([255, 255, 255, 255]); // Shorter second band.
    expect(sample(50, 41)).toEqual([255, 0, 0, 255]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
