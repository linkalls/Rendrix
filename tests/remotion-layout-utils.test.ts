import { expect, test } from "bun:test";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalTextMeasurer } from "../packages/rendrix/src/remotion-layout-utils";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { resolveEngineSync } from "../packages/rendrix/src/engine-path";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const font = fileURLToPath(new URL("../assets/Roboto.ttf", import.meta.url));
const options = { text: "AVATAR", fontFamily: "Roboto", fontSize: 28 };

test("scoped text measurement, fitting and text boxes are annotated, while fitTextOnNLines remains unsupported", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-check-layout-"));
  try {
    const input = join(dir, "check.ts");
    await writeFile(input, 'import { measureText, fitText, fillTextBox, fitTextOnNLines } from "@remotion/layout-utils";');
    expect((await checkCompatibility(input)).issues.map(issue => issue.api)).toEqual([
      "@remotion/layout-utils:fitTextOnNLines",
    ]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("text measurement rejects unsupported styles, fonts and malformed inputs before spawning", () => {
  const { measureText } = createLocalTextMeasurer(() => undefined, "never-open-this");
  expect(measureText({ ...options, text: "" })).toEqual({ width: 0, height: 0 });
  expect(() => measureText({ ...options, fontFamily: "System, serif" })).toThrow("register");
  expect(() => measureText({ ...options, fontWeight: "bold" })).toThrow("register");
  expect(() => measureText({ ...options, text: "a\0b" })).toThrow("NUL");
  expect(() => measureText({ ...options, text: "a\tb" })).toThrow("tabs");
  expect(() => measureText({ ...options, text: "a".repeat(4097) })).toThrow("4096");
  expect(() => measureText({ ...options, text: "\n".repeat(129) })).toThrow("128");
  expect(() => measureText({ ...options, fontSize: "1em" })).toThrow("CSS pixels");
  expect(() => measureText({ ...options, fontVariantNumeric: "tabular-nums" })).toThrow("unsupported option");
  expect(() => measureText({ ...options, additionalStyles: { backgroundImage: "url(file:///etc/hosts)" } }))
    .toThrow("unsupported additional style");
  expect(() => measureText({ ...options, additionalStyles: { lineHeight: 1.2 } }))
    .toThrow("lineHeight");
  expect(() => measureText({ ...options, textTransform: "unset" })).toThrow("textTransform");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native dimensions match pinned reference for axis-aligned local Roboto samples", () => {
  const { measureText } = createLocalTextMeasurer(() => undefined);
  // Source measurements: Remotion 4.0.547 on Chromium 158, the same Roboto.ttf file.
  const reference = [
    { text: "Hello, world", size: 12, spacing: "normal", width: 62.515625, height: 14 },
    { text: "AVATAR", size: 28, spacing: "0px", width: 101.5, height: 33 },
    { text: "almost le<b>", size: 28, spacing: "0px", width: 159.25, height: 33 },
    { text: "AVATAR", size: 28, spacing: "1.5px", width: 110.5, height: 33 },
    { text: "AVATAR", size: 28, spacing: "-0.4px", width: 99.109375, height: 33 },
    { text: "  spaces  ", size: 28, spacing: "1.5px", width: 132.03125, height: 33 },
    { text: "  ", size: 28, spacing: "normal", width: 13.875, height: 33 },
    { text: "Hello, world", size: 12.5, spacing: "0px", width: 65.125, height: 15 },
    { text: "first\nsecond", size: 28, spacing: "0px", width: 91.140625, height: 74, lineHeight: "37px" },
  ];
  for (const { text, size, spacing, width, height, lineHeight } of reference) {
    const actual = measureText({ ...options, text, fontSize: size, letterSpacing: spacing,
      additionalStyles: lineHeight ? { lineHeight } : undefined });
    expect(Math.abs(actual.width - width)).toBeLessThanOrEqual(2 / 64);
    expect(Math.abs(actual.height - height)).toBeLessThanOrEqual(1);
  }
  const a = measureText(options); a.width = -1;
  expect(measureText(options).width).toBeGreaterThan(0);
  expect(measureText({ ...options, text: "avatar", textTransform: "uppercase" })).toEqual(measureText(options));
});

test("fitText validates target widths and retains the reference zero-advance results", () => {
  const { fitText } = createLocalTextMeasurer(() => undefined, "never-open-this");
  const empty = { text: "", fontFamily: "Roboto" };
  expect(fitText({ ...empty, withinWidth: 100 }).fontSize).toBe(Infinity);
  expect(Number.isNaN(fitText({ ...empty, withinWidth: 0 }).fontSize)).toBe(true);
  for (const withinWidth of [undefined, -1, NaN, Infinity, "100", null]) {
    expect(() => fitText({ ...empty, withinWidth })).toThrow("withinWidth");
  }
  expect(() => fitText({ ...empty, withinWidth: 100, fontSize: 18 })).toThrow("not fontSize");
  expect(() => fitText({ ...empty, withinWidth: 100, textTransform: "invalid" })).toThrow("textTransform");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native fitText matches pinned browser measurements for local Roboto", () => {
  const { fitText } = createLocalTextMeasurer(() => undefined);
  // Actual Remotion 4.0.547 + Chromium 158 public API, using the same Roboto file.
  const reference = [
    { text: "AVATAR", withinWidth: 40, letterSpacing: "0px", size: 11.03448275862069 },
    { text: "AVATAR", withinWidth: 100, letterSpacing: "1.25px", size: 27.027027027027028 },
    { text: "AVATAR", withinWidth: 300, letterSpacing: "1.25px", size: 81.08108108108108 },
    { text: "Hello, world", withinWidth: 300, letterSpacing: "-0.5px", size: 58.26303331917217 },
    { text: "A fi fl W", withinWidth: 100, letterSpacing: "-0.5px", size: 29.265169875165757 },
    { text: " spaces ", withinWidth: 100, letterSpacing: "1.25px", size: 26.422260754685823 },
    { text: "first\nsecond", withinWidth: 300, letterSpacing: "0px", size: 92.16589861751152 },
  ];
  for (const { size, ...params } of reference) {
    expect(Math.abs(fitText({ ...params, fontFamily: "Roboto" }).fontSize - size)).toBeLessThan(0.006);
  }
  expect(fitText({ text: "AVATAR", fontFamily: "Roboto", withinWidth: 0 }).fontSize).toBe(0);
});

test("fillTextBox validates its limits without spawning a native worker", () => {
  const { fillTextBox } = createLocalTextMeasurer(() => undefined, "never-open-this");
  for (const maxBoxWidth of [undefined, -1, NaN, Infinity, "100", null]) {
    expect(() => fillTextBox({ maxBoxWidth, maxLines: 1 })).toThrow("maxBoxWidth");
  }
  for (const maxLines of [undefined, 0, 1.25, NaN, Infinity, "2", null]) {
    expect(() => fillTextBox({ maxBoxWidth: 100, maxLines })).toThrow("maxLines");
  }
  const zero = fillTextBox({ maxBoxWidth: 0, maxLines: 1 });
  expect(zero.add({ ...options, text: "" })).toEqual({ exceedsBox: false, newLine: false });
  expect(() => zero.add({ ...options, fontSize: "1em" })).toThrow("CSS pixels");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("fillTextBox preserves fractional advances and rejects without consuming lines", () => {
  const { fillTextBox } = createLocalTextMeasurer(() => undefined);
  const same = { exceedsBox: false, newLine: false };
  const wrap = { exceedsBox: false, newLine: true };
  const overflow = { exceedsBox: true, newLine: false };
  // Public API probes on Remotion 4.0.547 + Chromium 158 with local Roboto.ttf.
  const edge = fillTextBox({ maxBoxWidth: 101.99, maxLines: 2 });
  expect(edge.add(options)).toEqual(overflow);
  expect(edge.add({ ...options, text: "a" })).toEqual(same);
  const box = fillTextBox({ maxBoxWidth: 102, maxLines: 2 });
  expect(box.add(options)).toEqual(same);
  expect(box.add({ ...options, text: "AVATARAVATAR" })).toEqual(overflow);
  expect(box.add(options)).toEqual(wrap);
  expect(box.add(options)).toEqual(overflow);
  expect(box.add({ ...options, text: "" })).toEqual(same);
  expect(fillTextBox({ maxBoxWidth: 102, maxLines: 2 }).add(options)).toEqual(same);
  for (const [maxBoxWidth, second] of [[30.96, overflow], [31, same]] as const) {
    const narrow = fillTextBox({ maxBoxWidth, maxLines: 1 });
    expect(narrow.add({ ...options, text: "a" })).toEqual(same);
    expect(narrow.add({ ...options, text: "b" })).toEqual(second);
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("fillTextBox drops indentation from the first span's stored advance", () => {
  const { fillTextBox } = createLocalTextMeasurer(() => undefined);
  const same = { exceedsBox: false, newLine: false };
  const wrap = { exceedsBox: false, newLine: true };
  const overflow = { exceedsBox: true, newLine: false };
  const run = (maxBoxWidth: number, maxLines: number, parts: string[]) => {
    const box = fillTextBox({ maxBoxWidth, maxLines });
    return parts.map(text => box.add({ ...options, text, letterSpacing: "0px" }));
  };
  // Same-line fit measures full text, including trailing spaces. After a
  // leading span fits, its indentation does not use up the next span's space.
  expect(run(36, 1, [" a  ", " "])).toEqual([overflow, same]);
  expect(run(37, 1, [" a  ", " "])).toEqual([same, same]);
  expect(run(29, 2, [" a  "])).toEqual([overflow]);
  expect(run(30, 3, [" a  ", " b", " ", " a b  ", "  "])).toEqual([wrap, wrap, same, overflow, overflow]);
  expect(run(61, 2, [" a  ", " b", " ", " a b  ", "  "])).toEqual([same, same, same, wrap, overflow]);
  expect(run(79, 1, [" a  ", " b", " ", " a b  ", "  "])).toEqual([same, same, same, overflow, same]);
  expect(run(0, 2, [" ", "", " "])).toEqual([wrap, same, overflow]);
  expect(run(7, 1, [" ", " "])).toEqual([same, same]);
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native worker rejects unexpected JSON options and oversized buffers", () => {
  const engine = resolveEngineSync();
  for (const data of [
    JSON.stringify({ text: "hello", fontSize: 28, letterSpacing: 0, rawHTML: "<img>" }),
    JSON.stringify({ text: "a", fontSize: 28, letterSpacing: 0, font: "relative.ttf" }),
    Buffer.alloc(32769, 32),
  ]) {
    const result = Bun.spawnSync([engine, "measure-text"], { stdin: Buffer.from(data), stderr: "pipe", stdout: "pipe" });
    expect(result.success).toBe(false);
    expect(result.stdout.toString()).toBe("");
  }
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped Remotion still measures and fits a registered font in metadata and rendering", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-layout-still-"));
  try {
    const entry = join(dir, "entry.jsx"), output = join(dir, "measured.png");
    await copyFile(font, join(dir, "ロボト font.ttf"));
    await writeFile(entry, `
import { AbsoluteFill, Composition, registerRoot } from "remotion";
import { loadFont } from "@remotion/fonts";
import { measureText, fitText, fillTextBox } from "@remotion/layout-utils";
import titleFont from "./ロボト font.ttf";
await loadFont({family:"Local Measure Font", url:titleFont});
const options={text:"AVATAR",fontSize:"28px",fontFamily:"Local Measure Font",validateFontIsLoaded:true};
function Frame() {
  const {fontSize, ...fitOptions}=options;
  const width=fitText({...fitOptions,withinWidth:100}).fontSize;
  const box=fillTextBox({maxBoxWidth:102,maxLines:2});
  if (box.add(options).newLine || !box.add(options).newLine || !box.add(options).exceedsBox) throw new Error("Unexpected text box");
  return <AbsoluteFill style={{backgroundColor:"white"}}><div style={{position:"absolute",left:Math.ceil(width),width:5,height:8,backgroundColor:"red"}} /></AbsoluteFill>;
}
registerRoot(()=><Composition id="Measured" component={Frame} width={480} height={100} fps={30} durationInFrames={1}
    calculateMetadata={() => ({width:Math.ceil(measureText(options).width)+10, height:Math.ceil(fitText({text:"AVATAR",withinWidth:100,fontFamily:options.fontFamily}).fontSize)})} />);
`);
    const proc = Bun.spawn([process.execPath, cli, "still", entry, "Measured", output, "--remotion-entry", "--renderer", "cpu"],
      { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (exitCode !== 0) throw new Error(stderr);
    expect(JSON.parse(stdout)).toMatchObject({ backend: "cpu", frame: 0, width: 112, height: 28 });
    const png = await readFile(output);
    expect(png.readUInt32BE(16)).toBe(112);
    expect(png.readUInt32BE(20)).toBe(28);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
