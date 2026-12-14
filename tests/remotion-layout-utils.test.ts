import { expect, test } from "bun:test";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalTextMeasurer, japaneseFitParts } from "../packages/rendrix/src/remotion-layout-utils";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { resolveEngineSync } from "../packages/rendrix/src/engine-path";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const font = fileURLToPath(new URL("../assets/Roboto.ttf", import.meta.url));
const options = { text: "AVATAR", fontFamily: "Roboto", fontSize: 28 };

test("scoped text measurement, fitting and text boxes are recognized", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-check-layout-"));
  try {
    const input = join(dir, "check.ts");
    await writeFile(input, 'import { measureText, fitText, fillTextBox, fitTextOnNLines } from "@remotion/layout-utils";');
    expect((await checkCompatibility(input)).issues).toEqual([]);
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
  for (const fontVariantNumeric of ["ordinal", "tabular-nums proportional-nums", "tabular-nums;color:red", null, 1]) {
    expect(() => measureText({ ...options, fontVariantNumeric })).toThrow("fontVariantNumeric");
  }
  expect(() => measureText({ ...options, additionalStyles: { backgroundImage: "url(file:///etc/hosts)" } }))
    .toThrow("unsupported additional style");
  for (const lineHeight of [NaN, Infinity, -1, "0x12", "1.2em", "125%", "1;color:red", null, 100]) {
    expect(() => measureText({ ...options, additionalStyles: { lineHeight } })).toThrow("lineHeight");
  }
  expect(measureText({ ...options, text: "", fontVariantNumeric: "normal", additionalStyles: { lineHeight: 1.2 } }))
    .toEqual({ width: 0, height: 0 });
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

test.skipIf(!process.env.RENDRIX_ENGINE)("unitless line height scales at the measured size and leaves widths unchanged", () => {
  const { measureText, fitText, fillTextBox, fitTextOnNLines } = createLocalTextMeasurer(() => undefined);
  const numeric = { fontVariantNumeric: "normal", additionalStyles: { lineHeight: 1.25 } };
  for (const fontSize of [12, 24, 40, 83.5]) {
    const args = { ...options, text: "Caption 123\nSecond line 456", fontSize };
    const measured = measureText({ ...args, ...numeric });
    expect(measured).toEqual(measureText({ ...args, additionalStyles: { lineHeight: `${fontSize * 1.25}px` } }));
    expect(measured).toEqual(measureText({ ...args, additionalStyles: { lineHeight: " 1.25 " } }));
    expect(Math.abs(measured.height - 2 * fontSize * 1.25)).toBeLessThanOrEqual(0.1);
    expect(measured.width).toBe(measureText(args).width);
  }
  expect(measureText({ ...options, fontVariantNumeric: "normal" })).toEqual(measureText(options));
  const fit = { text: "a caption with digits 123", fontFamily: "Roboto", withinWidth: 180 };
  expect(fitText({ ...fit, ...numeric })).toEqual(fitText(fit));
  const box = { maxBoxWidth: 90, maxLines: 2 };
  const multiline = { text: "a caption with digits 123", fontFamily: "Roboto", ...box };
  expect(fitTextOnNLines({ ...multiline, ...numeric })).toEqual(fitTextOnNLines(multiline));
  const styled = fillTextBox(box), plain = fillTextBox(box);
  for (const text of ["first", " line", " second line", " 123"]) {
    expect(styled.add({ ...options, text, ...numeric })).toEqual(plain.add({ ...options, text }));
  }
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

test("fitTextOnNLines validates bounds and local styles before spawning", () => {
  const { fitTextOnNLines } = createLocalTextMeasurer(() => undefined, "never-open-this");
  const args = { text: "short caption", fontFamily: "Roboto", maxBoxWidth: 100, maxLines: 2 };
  for (const maxLines of [undefined, 0, 1.5, 4097]) {
    expect(() => fitTextOnNLines({ ...args, maxLines })).toThrow("maxLines");
  }
  for (const maxBoxWidth of [undefined, -1, NaN, Infinity, "100"]) {
    expect(() => fitTextOnNLines({ ...args, maxBoxWidth })).toThrow("maxBoxWidth");
  }
  for (const maxFontSize of [0, 2001, NaN, "12px"]) {
    expect(() => fitTextOnNLines({ ...args, maxFontSize })).toThrow("maxFontSize");
  }
  expect(() => fitTextOnNLines({ ...args, fontSize: 12 })).toThrow("not fontSize");
  expect(() => fitTextOnNLines({ ...args, fontFamily: "Unregistered" })).toThrow("register");
  expect(() => fitTextOnNLines({ ...args, text: " ".repeat(96) })).toThrow("96 space-separated");
  expect(() => fitTextOnNLines({ ...args, additionalStyles: { padding: "10px" } })).toThrow("unsupported additional style");
  expect(() => fitTextOnNLines({ ...args, additionalStyles: { lineHeight: -1 } })).toThrow("lineHeight");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native fitting matches scoped public API reference for the same Roboto face", () => {
  const { fitTextOnNLines } = createLocalTextMeasurer(() => undefined);
  // Observed Remotion 4.0.547 + Chromium 158 (no hinting).
  const reference = [
    {"text":"AVATAR","maxBoxWidth":100,"maxLines":1,"maxFontSize":80,"fontSize":27.59,"lines":["AVATAR"]},
    {"text":"Hello World and more","maxBoxWidth":100,"maxLines":2,"maxFontSize":80,"fontSize":19.48,"lines":["Hello World","and more"]},
    {"text":"Hello World and more","maxBoxWidth":100,"maxLines":3,"maxFontSize":80,"fontSize":23.73,"lines":["Hello","World","and more"]},
    {"text":"A   B C","maxBoxWidth":100,"maxLines":2,"maxFontSize":80,"fontSize":65.74,"lines":["A","B C"]},
    {"text":"  A B  ","maxBoxWidth":100,"maxLines":1,"maxFontSize":80,"fontSize":39.78,"lines":["  A B"]},
    {"text":"  A B  ","maxBoxWidth":100,"maxLines":3,"maxFontSize":80,"fontSize":80,"lines":["  A","B"]},
    {"text":"A\nB C","maxBoxWidth":100,"maxLines":1,"maxFontSize":80,"fontSize":64.48,"lines":["A\nB C"]},
    {"text":"A\nB C","maxBoxWidth":100,"maxLines":3,"maxFontSize":80,"fontSize":80,"lines":["A\nB","C"]},
    {"text":"WWWWW W W WWW","maxBoxWidth":100,"maxLines":2,"maxFontSize":80,"fontSize":20.28,"lines":["WWWWW","W W WWW"]},
    {"text":"A B","maxBoxWidth":100,"maxLines":2,"maxFontSize":1,"fontSize":1,"lines":["A B"]},
    {"text":"narrow caption with TRACKING","maxBoxWidth":116,"maxLines":2,"maxFontSize":72,"letterSpacing":"1.5px","fontSize":13.98,"lines":["narrow caption","with TRACKING"]},
    {"text":"narrow caption with TRACKING","maxBoxWidth":119,"maxLines":3,"maxFontSize":72,"letterSpacing":"-0.5px","fontSize":22.98,"lines":["narrow","caption with","TRACKING"]},
    {"text":"fi O'Neil straße and text","maxBoxWidth":98,"maxLines":2,"maxFontSize":60,"textTransform":"uppercase","fontSize":11.54,"lines":["fi O'Neil straße","and text"]},
    {"text":"A mix of Case and Flags","maxBoxWidth":90,"maxLines":3,"maxFontSize":65,"textTransform":"capitalize","letterSpacing":"0.75px","fontSize":19.74,"lines":["A mix of","Case and","Flags"]},
    {"text":"& <br> B and a\nline","maxBoxWidth":110,"maxLines":3,"maxFontSize":50,"additionalStyles":{"lineHeight":"35px"},"fontSize":39.29,"lines":["& <br>","B and","a\nline"]},
    {"text":"  A B  \r\n  C  ","maxBoxWidth":75,"maxLines":2,"maxFontSize":53,"textTransform":"lowercase","letterSpacing":"1.25px","additionalStyles":{"lineHeight":"32px"},"fontSize":37.2,"lines":["  A B"," \r\n  C"]},
  ];
  for (const { fontSize, lines, ...args } of reference) {
    const fit = fitTextOnNLines({ ...args, fontFamily: "Roboto" });
    expect(fit.lines).toEqual(lines);
    expect(Math.abs(fit.fontSize - fontSize)).toBeLessThanOrEqual(0.09);
  }
  const zero = { text: "", fontFamily: "Roboto", maxBoxWidth: 0, maxLines: 2 };
  expect(fitTextOnNLines(zero)).toEqual({ fontSize: 2000, lines: [""] });
  expect(fitTextOnNLines({ ...zero, maxFontSize: 1.13 })).toEqual({ fontSize: 1.13, lines: [""] });
  expect(fitTextOnNLines({ ...zero, maxFontSize: 1.139 })).toEqual({ fontSize: 1.13, lines: [""] });
  expect(fitTextOnNLines({ ...zero, text: " " })).toEqual({ fontSize: 2000, lines: ["", ""] });
  expect(fitTextOnNLines({ ...zero, text: "W" })).toEqual({ fontSize: 0.1, lines: [] });
  const first = fitTextOnNLines(zero);
  first.fontSize = -1;
  first.lines.push("mutated");
  expect(fitTextOnNLines(zero)).toEqual({ fontSize: 2000, lines: [""] });
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("native worker rejects unexpected JSON options and oversized buffers", () => {
  const engine = resolveEngineSync();
  for (const data of [
    JSON.stringify({ text: "hello", fontSize: 28, letterSpacing: 0, rawHTML: "<img>" }),
    JSON.stringify({ text: "1111", fontSize: 28, letterSpacing: 0, fontVariantNumeric: "tabular-nums;color:red" }),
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
import { measureText, fitText, fillTextBox, fitTextOnNLines } from "@remotion/layout-utils";
import titleFont from "./ロボト font.ttf";
await loadFont({family:"Local Measure Font", url:titleFont});
const options={text:"AVATAR",fontSize:"28px",fontFamily:"Local Measure Font",validateFontIsLoaded:true,
  fontVariantNumeric:"normal",additionalStyles:{lineHeight:1.25}};
function Frame() {
  if (Math.abs(measureText({...options,text:"A\\nB"}).height-70)>0.1) throw new Error("Unexpected relative line height");
  const {fontSize, ...fitOptions}=options;
  const width=fitText({...fitOptions,withinWidth:100}).fontSize;
  const fit=fitTextOnNLines({...fitOptions,text:"Hello World and more",maxLines:2,maxBoxWidth:100,maxFontSize:80});
  if (fit.lines.join("|") !== "Hello World|and more" || Math.abs(fit.fontSize-19.48)>0.09) throw new Error("Unexpected fitted lines");
  const box=fillTextBox({maxBoxWidth:102,maxLines:2});
  if (box.add(options).newLine || !box.add(options).newLine || !box.add(options).exceedsBox) throw new Error("Unexpected text box");
  return <AbsoluteFill style={{backgroundColor:"white"}}><div style={{position:"absolute",left:Math.ceil(width),width:5,height:8,backgroundColor:"red"}} /></AbsoluteFill>;
}
registerRoot(()=><Composition id="Measured" component={Frame} width={480} height={100} fps={30} durationInFrames={1}
    calculateMetadata={() => ({width:Math.ceil(measureText(options).width)+fitTextOnNLines({text:"A B",maxBoxWidth:200,maxFontSize:10,maxLines:2,fontFamily:options.fontFamily}).fontSize, height:Math.ceil(fitText({text:"AVATAR",withinWidth:100,fontFamily:options.fontFamily}).fontSize)})} />);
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

test.skipIf(!process.env.RENDRIX_ENGINE)("numeric spacing affects all four local text layout APIs", () => {
  const { measureText, fitText, fillTextBox, fitTextOnNLines } = createLocalTextMeasurer(() => undefined);
  const base = { text: "1111", fontFamily: "Roboto", fontSize: 64 };
  const tabular = { fontVariantNumeric: "tabular-nums" };
  const proportional = { fontVariantNumeric: "proportional-nums" };
  const tab = measureText({ ...base, ...tabular });
  const prop = measureText({ ...base, ...proportional });
  // Advance widths come from the selected face, not from a monospaced
  // fallback or a hardcoded width. Bundled Roboto's tnum is 1150/2048 em
  // for 1 (8 differs by one design unit), pnum is 889/2048 em for 1.
  expect(Math.abs(tab.width - 143.75)).toBeLessThanOrEqual(0.125);
  expect(Math.abs(prop.width - 111.125)).toBeLessThanOrEqual(0.125);
  expect(Math.abs(measureText({ ...base, ...tabular, text: "8888" }).width - tab.width)).toBeLessThanOrEqual(0.125);
  expect(measureText({ ...base, ...proportional, text: "8888" }).width).toBeGreaterThan(140);
  expect(measureText({ ...base, fontVariantNumeric: " TABULAR-NUMS " })).toEqual(tab);
  expect(measureText({ ...base, ...proportional })).toEqual(prop);
  const fit = { text: base.text, fontFamily: base.fontFamily, withinWidth: 120 };
  expect(fitText({ ...fit, ...tabular }).fontSize).toBeLessThan(64);
  expect(fitText({ ...fit, ...proportional }).fontSize).toBeGreaterThan(64);
  const box = { maxLines: 1, maxBoxWidth: 120 };
  expect(fillTextBox(box).add({ ...base, ...tabular }).exceedsBox).toBe(true);
  expect(fillTextBox(box).add({ ...base, ...proportional }).exceedsBox).toBe(false);
  const multiline = { ...box, text: "1111", fontFamily: "Roboto", maxFontSize: 64 };
  expect(fitTextOnNLines({ ...multiline, ...tabular })).toMatchObject({ lines: ["1111"] });
  expect(fitTextOnNLines({ ...multiline, ...tabular }).fontSize).toBeLessThan(64);
  expect(fitTextOnNLines({ ...multiline, ...proportional })).toEqual({ fontSize: 64, lines: ["1111"] });
  const wrap = { ...multiline, text: "111 111", maxLines: 2, maxBoxWidth: 190 };
  expect(fitTextOnNLines({ ...wrap, ...tabular })).toEqual({ fontSize: 64, lines: ["111", "111"] });
  expect(fitTextOnNLines({ ...wrap, ...proportional })).toEqual({ fontSize: 64, lines: ["111 111"] });
});

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped digit measurements track the rendered native CSS advance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-layout-numeric-"));
  const width = 200, height = 82;
  try {
    await copyFile(font, join(dir, "digits.ttf"));
    const input = join(dir, "digits.jsx");
    await writeFile(input, `
import React from "react";
import { Composition, registerRoot, useCurrentFrame } from "remotion";
import { loadFont } from "@remotion/fonts";
import { measureText } from "@remotion/layout-utils";
import font from "./digits.ttf";
const fontFamily = "Counter Font", fontSize = 64;
await loadFont({family: fontFamily, url: font});
function Counter() {
 const fontVariantNumeric = useCurrentFrame() === 0 ? "tabular-nums" : "proportional-nums";
 const text = "1111";
 const measured = measureText({fontFamily,fontSize,text,fontVariantNumeric}).width;
 return <div style={{width:"100%",height:"100%",background:"white"}}>
   <div style={{display:"flex", alignItems:"flex-start", fontFamily, fontSize, fontVariantNumeric}}>
     <span>{text}</span><div style={{width:4,height:4,backgroundColor:"red"}} />
   </div>
   <div style={{position:"absolute",left:Math.round(measured),top:75,width:4,height:4,backgroundColor:"blue"}} />
 </div>;
}
registerRoot(() => <Composition id="Counter" component={Counter} width={${width}} height={${height}}
 fps={10} durationInFrames={2}/>);`);
    const frames = join(dir, "counter.rgba");
    const result = Bun.spawnSync([process.execPath, cli, "render", input, "Counter", join(dir, "counter.mp4"),
      "--remotion-entry", "--renderer", "cpu", "--muted", "--raw-frames", frames]);
    if (!result.success) throw new Error(result.stderr.toString());
    const bytes = await readFile(frames);
    const stride = width * height * 4;
    expect(bytes.length).toBe(2 * stride);
    const firstMatch = (frame: number, row: number, color: number[]) => {
      for (let x = 0; x < width; x++) {
        const i = frame * stride + 4 * (row * width + x);
        if (color.every((c, n) => bytes[i + n] === c)) return x;
      }
      return -1;
    };
    const advances = [0, 1].map(f => {
      const red = firstMatch(f, 2, [255, 0, 0, 255]);
      const blue = firstMatch(f, 77, [0, 0, 255, 255]);
      expect(red).toBeGreaterThan(0);
      expect(blue).toBeGreaterThan(0);
      expect(Math.abs(red - blue)).toBeLessThanOrEqual(1);
      return red;
    });
    expect(advances[0]! - advances[1]!).toBeGreaterThan(29);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("Japanese parts keep punctuation, spacing, mixed words and explicit paragraphs", () => {
  const text = "  白鳳文化は（飛鳥時代後期）、仏教美術が発展した。\r\n\r\nQuiz 2027：猫・犬。";
  const parts = japaneseFitParts(text);
  expect(parts.map((line) => line.join("")).join("\n")).toBe(text.replaceAll("\r\n", "\n"));
  expect(parts[0].length).toBeGreaterThan(5);
  expect(parts[1]).toEqual([""]);
  const startsWrong = /^[、。，・：？！）］」』】]/u;
  const endsWrong = /[（［「『【]$/u;
  for (const line of parts) {
    expect(line.slice(1).some((part) => startsWrong.test(part.trimStart()))).toBe(false);
    expect(line.slice(0, -1).some((part) => endsWrong.test(part.trimEnd()))).toBe(false);
  }
  expect(parts[2].some((p) => p.includes("猫・犬。"))).toBe(true);
  expect(parts[2].some((p) => p.includes("2027："))).toBe(true);
  expect(japaneseFitParts("😀 e\u0301\r次").map((line) => line.join(""))).toEqual(["😀 e\u0301", "次"]);
});

test("Japanese character wrapping allows kanji and kana breaks without tearing mixed text or graphemes", () => {
  const t = "  「日本書紀」、カ\u3099ーとノンフィクション。\r\n\r\nQuiz 2027：猫・犬。 葛\u{E0100} 👩‍👩‍👧‍👧 e\u0301";
  const parts = japaneseFitParts(t, true);
  expect(parts.map(line => line.join(""))).toEqual(t.split("\r\n"));
  expect(parts[0].slice(0, 4)).toEqual(["  「日", "本", "書", "紀」、"]);
  expect(parts[0]).toContain("カ\u3099ー");
  // These spans contain no break between a base and its extra code points.
  for (const piece of ["Quiz", "2027：", "猫・犬。", "葛\u{E0100}", "👩‍👩‍👧‍👧", "e\u0301"]) {
    expect(parts[2].some(part => part.includes(piece))).toBe(true);
  }
  expect(parts[1]).toEqual([""]);
  expect(japaneseFitParts("「日本書紀」。")).toEqual([["「日本書紀」。"]]);
});

test("Japanese fit validates the selected mode and combined budget before spawning", () => {
  const { fitTextOnNLines } = createLocalTextMeasurer(() => undefined, "never-open-this");
  const args = { text: "日本語。", fontFamily: "Roboto", maxBoxWidth: 300, maxLines: 4 };
  expect(() => fitTextOnNLines({ ...args, wrap: "random" })).toThrow('wrap must be "japanese"');
  expect(() => fitTextOnNLines({ ...args, wrap: "japanese", text: "日本語。".repeat(97) })).toThrow("96 parts");
  expect(() => fitTextOnNLines({ ...args, wrap: "japanese-character", text: "語".repeat(97) })).toThrow("96 parts");
});

test.skipIf(!process.env.RENDRIX_ENGINE)("native Japanese mode preserves empty hard lines and bounds", () => {
  const { fitTextOnNLines } = createLocalTextMeasurer(() => undefined);
  const args = { text: "Quiz A\r\n\r\nQuiz B (2027).", fontFamily: "Roboto", wrap: "japanese",
    maxFontSize: 24, maxBoxWidth: 300, maxLines: 3 };
  expect(fitTextOnNLines(args)).toEqual({ fontSize: 24, lines: ["Quiz A", "", "Quiz B (2027)."] });
  expect(fitTextOnNLines({ ...args, maxLines: 2 })).toEqual({ fontSize: .1, lines: [] });
  expect(fitTextOnNLines({ ...args, text: "  Word.", maxBoxWidth: 32 })).toMatchObject({ lines: ["  Word."] });
});

test.skipIf(!process.env.RENDRIX_ENGINE || !process.env.RENDRIX_JAPANESE_TEST_FONT)(
  "local IPA Gothic fits Japanese words and renders the result through the CLI", async () => {
    const source = process.env.RENDRIX_JAPANESE_TEST_FONT!;
    const { measureText, fitTextOnNLines } = createLocalTextMeasurer(() => source);
    const text = "日本書紀は、白鳳文化。";
    const options = { text, fontFamily: "IPA Gothic", maxFontSize: 30, maxBoxWidth: 184, maxLines: 2 };
    const fit = fitTextOnNLines({ ...options, wrap: "japanese" });
    expect(fit).toEqual({ fontSize: 30, lines: ["日本書紀は、", "白鳳文化。"] });
    expect(fit.lines.every((line) => measureText({ text: line, fontFamily: options.fontFamily, fontSize: fit.fontSize }).width <= 184)).toBe(true);
    expect(fitTextOnNLines(options).fontSize).toBeLessThan(fit.fontSize);
    const narrow = { ...options, text: "「日本書紀」", maxBoxWidth: 94 };
    const compact = fitTextOnNLines({ ...narrow, wrap: "japanese-character" });
    expect(compact).toEqual({ fontSize: 30, lines: ["「日本", "書紀」"] });
    const wordsOnly = fitTextOnNLines({ ...narrow, wrap: "japanese" });
    expect(wordsOnly.fontSize).toBeLessThan(20);
    const repeat = fitTextOnNLines({ ...narrow, wrap: "japanese-character" });
    expect(repeat).toEqual(compact);
    repeat.lines[0] = "caller edit";
    expect(fitTextOnNLines({ ...narrow, wrap: "japanese-character" })).toEqual(compact);
    expect(fitTextOnNLines({ ...narrow, wrap: "japanese" })).toEqual(wordsOnly);
    expect(fitTextOnNLines({ ...narrow, maxBoxWidth:200, wrap: "japanese-character" }))
      .toEqual({ fontSize: 30, lines: ["「日本書紀」"] });
    expect(compact.lines.every((line) => measureText({ text: line, fontFamily: options.fontFamily,
      fontSize: compact.fontSize }).width <= 94)).toBe(true);
    const dir = await mkdtemp(join(tmpdir(), "rendrix-japanese-fit-"));
    try {
      const input = join(dir, "entry.jsx"), output = join(dir, "question.png");
      await copyFile(source, join(dir, "ipag.ttf"));
      await writeFile(input, `
import { AbsoluteFill, Composition, registerRoot } from "remotion";
import { loadFont } from "@remotion/fonts";
import { fitTextOnNLines } from "@remotion/layout-utils";
import font from "./ipag.ttf";
const fontFamily = "Question IPA", text = "日本書紀は、白鳳文化。";
await loadFont({family: fontFamily, url: font});
function Question() {
  const fit = fitTextOnNLines({text, fontFamily, maxFontSize:30, maxBoxWidth:184, maxLines:2, wrap:"japanese"});
  if (fit.lines.join("|") !== "日本書紀は、|白鳳文化。" || fit.fontSize !== 30) throw new Error("Unexpected Japanese fit");
  return <AbsoluteFill style={{backgroundColor:"white", color:"black", fontFamily, fontSize:fit.fontSize}}>
    {fit.lines.map((line, index) => <div key={index} style={{height:40, lineHeight:"40px", whiteSpace:"pre"}}>{line}</div>)}
  </AbsoluteFill>;
}
function NarrowQuestion() {
  const fit = fitTextOnNLines({text:"「日本書紀」", fontFamily, maxFontSize:30, maxBoxWidth:94,
    maxLines:2, wrap:"japanese-character"});
  if (fit.lines.join("|") !== "「日本|書紀」" || fit.fontSize !== 30) throw new Error("Unexpected narrow Japanese fit");
  return <AbsoluteFill style={{backgroundColor:"white", color:"black", fontFamily, fontSize:fit.fontSize}}>
    {fit.lines.map((line, index) => <div key={index} style={{height:40, lineHeight:"40px", whiteSpace:"pre"}}>{line}</div>)}
  </AbsoluteFill>;
}
const timeline = {height:80, fps:25, durationInFrames:1};
registerRoot(() => <>
  <Composition id="Question" component={Question} width={200} {...timeline}/>
  <Composition id="Narrow" component={NarrowQuestion} width={100} {...timeline}/>
</>);

`);
      for (const [name, width] of [["Question", 200], ["Narrow", 100]] as const) {
        const file = name === "Question" ? output : join(dir, "narrow.png");
        const result = Bun.spawnSync([process.execPath, cli, "still", input, name, file, "--remotion-entry", "--renderer", "cpu"]);
        if (!result.success) throw new Error(result.stderr.toString());
        expect(JSON.parse(result.stdout.toString())).toMatchObject({ backend: "cpu", width, height: 80 });
        const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", file,
          "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
        expect(decoded.success).toBe(true);
        expect(decoded.stdout).toHaveLength(width * 80);
        for (let row = 0; row < 2; row++) {
          const ink = decoded.stdout.subarray(row * width * 40, (row + 1) * width * 40);
          expect(ink.filter(x => x < 128).length).toBeGreaterThan(100);
        }
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30_000,
);

test("text metrics validate fallback lists before opening a native worker", () => {
  const { measureText } = createLocalTextMeasurer(name => name === "Local, JP" ? font : undefined, "never-open-this");
  expect(measureText({ ...options, text: "", fontFamily: 'Roboto, "Local, JP"' })).toEqual({ width: 0, height: 0 });
  for (const family of ["Roboto,", ",Roboto", "Roboto,,local", "Roboto, 'unterminated", "Roboto, rObOtO",
    "Roboto, a, b, c, d", "Roboto,\nserif"]) {
    expect(() => measureText({ ...options, fontFamily: family })).toThrow("fontFamily");
  }
  expect(() => measureText({ ...options, fontFamily: "Roboto, sans-serif" })).toThrow("register");
});

test.skipIf(!process.env.RENDRIX_ENGINE || !process.env.RENDRIX_JAPANESE_TEST_FONT)(
  "native mixed Japanese and Latin text follows the local font stack in measurement and drawing", async () => {
    const jp = process.env.RENDRIX_JAPANESE_TEST_FONT!;
    const { measureText, fitTextOnNLines } = createLocalTextMeasurer(name => name === "IPA Gothic" ? jp : undefined);
    const fontSize = 32, latin = "WWW", japanese = "飛鳥文化", stack = 'Roboto, "IPA Gothic"';
    const width = (text: string, fontFamily: string) => measureText({ text, fontFamily, fontSize }).width;
    const sum = width(latin, "Roboto") + width(japanese, "IPA Gothic");
    expect(width(latin, stack)).toBe(width(latin, "Roboto"));
    expect(width(japanese, stack)).toBe(width(japanese, "IPA Gothic"));
    expect(width(latin + japanese, stack)).toBeCloseTo(sum, 1);
    expect(width(latin, stack)).toBeGreaterThan(width(latin, '"IPA Gothic", Roboto') + 10);
    const fit = fitTextOnNLines({ text: latin + "\n" + japanese, fontFamily: stack, maxFontSize: 32,
      maxBoxWidth: 130, maxLines: 2, wrap: "japanese-character" });
    expect(fit).toEqual({ fontSize: 32, lines: [latin, japanese] });

    const dir = await mkdtemp(join(tmpdir(), "rendrix-mixed-font-stack-"));
    try {
      const input = join(dir, "entry.jsx"), raw = join(dir, "quiz.rgba");
      await copyFile(font, join(dir, "latin.ttf"));
      await copyFile(jp, join(dir, "japanese.ttf"));
      await writeFile(input, `
import { Composition, registerRoot, useCurrentFrame } from "remotion";
import { loadFont } from "@remotion/fonts";
import { measureText } from "@remotion/layout-utils";
import latin from "./latin.ttf";
import japanese from "./japanese.ttf";
await loadFont({family: "Quiz Latin", url: latin});
await loadFont({family: "Quiz Japanese", url: japanese});
function Card() {
  const fontFamily = useCurrentFrame() === 0 ? '"Quiz Latin", "Quiz Japanese"' : '"Quiz Japanese", "Quiz Latin"';
  const text = "WWW飛鳥文化", fontSize = 32;
  const measured = measureText({text, fontFamily, fontSize}).width;
  return <div style={{width:320,height:72,background:"white",color:"black"}}>
    <div style={{display:"flex",alignItems:"flex-start",fontFamily,fontSize,whiteSpace:"pre"}}>
      <span>{text}</span><div style={{width:4,height:5,background:"red"}}/>
    </div>
    <div style={{position:"absolute",left:Math.round(measured),top:64,width:4,height:4,background:"blue"}}/>
  </div>;
}
registerRoot(() => <Composition id="Mixed" component={Card} width={320} height={72} fps={30} durationInFrames={2}/>);
`);
      const result = Bun.spawnSync([process.execPath, cli, "render", input, "Mixed", join(dir, "quiz.mp4"),
        "--remotion-entry", "--renderer", "cpu", "--muted", "--raw-frames", raw]);
      if (!result.success) throw new Error(result.stderr.toString());
      const pixels = await readFile(raw), stride = 320 * 72 * 4;
      expect(pixels.length).toBe(stride * 2);
      const marker = (frame: number, row: number, color: number[]) => {
        for (let x = 0; x < 320; x++) {
          const base = frame * stride + (row * 320 + x) * 4;
          if (color.every((level, i) => pixels[base + i] === level)) return x;
        }
        return -1;
      };
      const red = [0, 1].map(frame => {
        const painted = marker(frame, 2, [255, 0, 0, 255]);
        const measured = marker(frame, 65, [0, 0, 255, 255]);
        expect(painted).toBeGreaterThan(100);
        expect(Math.abs(painted - measured)).toBeLessThanOrEqual(1);
        return painted;
      });
      expect(red[0]! - red[1]!).toBeGreaterThan(10);
      console.log("Mixed subtitle advances match the real native CPU frames in both fallback orders");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000,
);
