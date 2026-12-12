import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { createLocalFontRegistry } from "../packages/rendrix/src/remotion-fonts";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { renderStill } from "../packages/rendrix/src/render";
import { createLocalTextMeasurer } from "../packages/rendrix/src/remotion-layout-utils";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const font = fileURLToPath(new URL("../assets/Roboto.ttf", import.meta.url));
const woff2Fixture = fileURLToPath(new URL("./fixtures/woff2/roboto-title-subset.woff2", import.meta.url));

// Pack the repository's existing Roboto face. No second copy of the font or
// executable test dependency is needed on Windows or macOS.
function wrapWoff(fontBytes: Buffer) {
  const count = fontBytes.readUInt16BE(4);
  const header = Buffer.alloc(44 + count * 20);
  header.write("wOFF", 0);
  header.writeUInt32BE(fontBytes.readUInt32BE(0), 4);
  header.writeUInt16BE(count, 12);
  let offset = header.length;
  let sfntLength = 12 + count * 16;
  const chunks = [header];
  for (let i = 0; i < count; i++) {
    const src = 12 + i * 16;
    const dest = 44 + i * 20;
    const start = fontBytes.readUInt32BE(src + 8);
    const length = fontBytes.readUInt32BE(src + 12);
    const raw = fontBytes.subarray(start, start + length);
    const zipped = deflateSync(raw);
    const payload = zipped.length < raw.length ? zipped : raw;
    const padded = Buffer.alloc(Math.ceil(payload.length / 4) * 4);
    payload.copy(padded);
    fontBytes.copy(header, dest, src, src + 4);
    header.writeUInt32BE(offset, dest + 4);
    header.writeUInt32BE(payload.length, dest + 8);
    header.writeUInt32BE(raw.length, dest + 12);
    header.writeUInt32BE(fontBytes.readUInt32BE(src + 4), dest + 16);
    chunks.push(padded);
    offset += padded.length;
    sfntLength += Math.ceil(raw.length / 4) * 4;
  }
  header.writeUInt32BE(offset, 8);
  header.writeUInt32BE(sfntLength, 16);
  return Buffer.concat(chunks);
}

test("WOFF registration validates input and keeps one temporary native face per source", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-woff-validation-"));
  try {
    const packed = wrapWoff(await readFile(font));
    expect(packed.length).toBeLessThan((await readFile(font)).length);
    const woff = join(dir, "local.woff");
    await writeFile(woff, packed);
    const fonts = createLocalFontRegistry(dir, src => src, dir);
    const load = { family: "Wrapped", url: woff, format: "woff" };
    await fonts.loadFont(load);
    await fonts.loadFont({ ...load, format: undefined });
    await fonts.loadFont({ ...load, family: "Same source" });
    const native = fonts.measureFace("Wrapped", 400)!;
    expect(native).not.toBe(woff);
    expect(native).toBe(fonts.measureFace("Same source", 400)!);
    expect((await readFile(native)).readUInt32BE(0)).toBe(0x00010000);
    expect(() => fonts.loadFont({ ...load, format: "truetype" })).toThrow("does not match");
    expect(() => fonts.loadFont({ ...load, format: "woff2" })).toThrow("does not match");
    const oversized = Buffer.from(packed);
    oversized.writeUInt32BE(32 * 1024 * 1024 + 4, 16);
    const overlapping = Buffer.from(packed);
    overlapping.writeUInt32BE(packed.readUInt32BE(48), 68);
    const wrongChecksum = Buffer.from(packed);
    wrongChecksum[63] = wrongChecksum[63]! ^ 1;
    const inflatedSize = Buffer.from(packed);
    // Shift 4 sfnt bytes between two compressed tables without changing totalSfntSize.
    const compressedRows = [];
    for (let i = 0; i < packed.readUInt16BE(12); i++) {
      const row = 44 + 20 * i;
      if (packed.readUInt32BE(row + 8) + 4 < packed.readUInt32BE(row + 12)) compressedRows.push(row);
    }
    const [smaller, larger] = compressedRows as [number, number];
    inflatedSize.writeUInt32BE(packed.readUInt32BE(smaller + 12) - 4, smaller + 12);
    inflatedSize.writeUInt32BE(packed.readUInt32BE(larger + 12) + 4, larger + 12);
    for (const [index, bytes, message] of [
      [0, oversized, "unpacked WOFF font exceeds"],
      [1, overlapping, "invalid WOFF"],
      [2, wrongChecksum, "invalid WOFF"],
      [3, inflatedSize, "invalid WOFF"],
    ] as const) {
      const broken = join(dir, `broken-${index}.woff`);
      await writeFile(broken, bytes);
      expect(() => fonts.loadFont({ ...load, family: "Broken", url: broken })).toThrow(message);
    }
    expect(fonts.seal().split("@font-face").length - 1).toBe(2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("local font registry validates descriptors and files, encodes CSS safely and seals per entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-font-validation-"));
  try {
    const remote = "https://example.invalid/local-mapped";
    const mapped = "Renamed face.bin";
    const url = join(dir, mapped);
    const other = join(dir, "other.ttf");
    const bad = join(dir, "bad.ttf");
    await Promise.all([copyFile(font, url), copyFile(font, other),
      writeFile(bad, Buffer.from("00010000000a000000000000", "hex"))]);
    const fonts = createLocalFontRegistry(dir, src => src === remote ? mapped : src);
    const settings = { family: 'タイトル"</sTyLe>\\(', url: remote, weight: "bold", style: "italic" };
    await fonts.loadFont(settings);
    await fonts.loadFont({ ...settings, url, format: "truetype", weight: 700 });
    expect(() => fonts.loadFont({ ...settings, url: other })).toThrow("already uses");
    expect(() => fonts.loadFont({ ...settings, family: "Wrong", format: "opentype" })).toThrow("does not match");
    expect(() => fonts.loadFont({ ...settings, weight: "100 900" })).toThrow("weight");
    expect(() => fonts.loadFont({ ...settings, style: "oblique" })).toThrow("style");
    expect(() => fonts.loadFont({ ...settings, stretch: "condensed" })).toThrow("unsupported option stretch");
    expect(() => fonts.loadFont({ ...settings, url: "https://example.invalid/no-map" })).toThrow("local");
    expect(() => fonts.loadFont({ ...settings, url: "file://example.invalid/remote.ttf" })).toThrow("local");
    expect(() => fonts.loadFont({ ...settings, url: "bad.ttf" })).toThrow("invalid font table directory");
    for (const signature of ["wOFF", "wOF2"]) {
      await writeFile(bad, signature.padEnd(12, "0"));
      expect(() => fonts.loadFont({ ...settings, url: "bad.ttf" })).toThrow("WOFF");
    }
    const css = fonts.seal();
    expect(css).not.toMatch(/<\/style/i);
    expect(css).toContain("タイトル");
    expect(css).toContain("\\22 \\3c /sTyLe\\3e \\5c ");
    expect(css).toContain("Renamed%20face.bin");
    expect(css).toContain('format("truetype");font-style:italic;font-weight:700');
    expect(css.split("@font-face").length - 1).toBe(1);
    expect(() => fonts.loadFont(settings)).toThrow("before registerRoot");
    expect(createLocalFontRegistry(dir, src => src).seal()).toBe("");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

const scene = `
import { AbsoluteFill, Composition, registerRoot } from "remotion";
function Scene({family}) {
  return <AbsoluteFill style={{backgroundColor:"#fff", color:"#000", fontFamily:family}}>
    <span className="text" style={{fontSize:44}}>WiiiiMMMM 173px</span>
  </AbsoluteFill>;
}
registerRoot(() => <>
  <Composition id="Alias" component={Scene} fps={1} durationInFrames={2} width={400} height={72}
    defaultProps={{family:'"Probe Alias", monospace'}} />
  <Composition id="Named" component={Scene} fps={1} durationInFrames={2} width={400} height={72}
    defaultProps={{family:"Roboto, monospace"}} />
</>);`;

test.skipIf(!process.env.RENDRIX_ENGINE)("scoped loadFont paints the selected file in native stills, not an installed fallback", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-fonts-"));
  try {
    const assets = join(dir, "non-default-public");
    const input = join(dir, "with-font.jsx");
    const fallback = join(dir, "without-font.jsx");
    const bundled = join(dir, "bundled.jsx");
    const mapped = join(dir, "mapped.jsx");
    const woffEntry = join(dir, "woff.jsx");
    const mappedWoff = join(dir, "mapped-woff.jsx");
    const woff2Entry = join(dir, "woff2.jsx");
    const late = join(dir, "late.jsx");
    await mkdir(assets);
    await copyFile(font, join(assets, "字体 Roboto.ttf"));
    await copyFile(font, join(dir, "bundled-copy.ttf"));
    await writeFile(join(dir, "bundled.woff"), wrapWoff(await readFile(font)));
    await copyFile(woff2Fixture, join(dir, "bundled.woff2"));
    await writeFile(join(dir, "title.css"), ".text{color:#123456}");
    const css = 'import "./title.css";\n';
    const add = 'import {loadFont} from "@remotion/fonts";\n';
    const body = css + scene;
    await Promise.all([
      writeFile(input, add + 'import {staticFile} from "remotion"; await loadFont({family:"Probe Alias", url:staticFile("字体 Roboto.ttf")});\n' + body),
      writeFile(fallback, body),
      writeFile(bundled, add + 'import ttf from "./bundled-copy.ttf"; loadFont({family:"Probe Alias", url:ttf, format:"truetype"});\n' + body),
      writeFile(woffEntry, add + 'import woff from "./bundled.woff"; loadFont({family:"Probe Alias", url:woff, format:"woff"});\n' + body),
      writeFile(woff2Entry, add + 'import woff2 from "./bundled.woff2"; loadFont({family:"Probe Alias", url:woff2, format:"woff2"});\n' + body),
      writeFile(mappedWoff, add + 'loadFont({family:"Probe Alias", url:"https://example.invalid/fonts/wrapped"});\n' + body),
      writeFile(mapped, add + 'loadFont({family:"Probe Alias", url:"https://example.invalid/fonts/title", format:"truetype"});\n' + body),
      writeFile(late, add + body.replace("function Scene({family}) {",
        'function Scene({family}) { loadFont({family:"Probe Alias", url:"./bundled-copy.ttf"});')),
    ]);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const fonts = createLocalFontRegistry(dir, src => src, dir);
    await fonts.loadFont({ family: "Woff Face", url: "bundled.woff" });
    await fonts.loadFont({ family: "TTF Face", url: "bundled-copy.ttf" });
    await fonts.loadFont({ family: "WOFF2 Face", url: "bundled.woff2", format: "woff2" });
    await fonts.loadFont({ family: "Same WOFF2", url: "bundled.woff2" });
    expect(fonts.measureFace("Same WOFF2", 400)!).toBe(fonts.measureFace("WOFF2 Face", 400)!);
    const changed = await readFile(woff2Fixture);
    changed.write("ttcf", 4);
    const collection = join(dir, "collection.woff2");
    await writeFile(collection, changed);
    expect(() => fonts.loadFont({ family: "Collection", url: collection })).toThrow("single TrueType or OpenType");
    changed.writeUInt32BE(0x00010000, 4);
    changed.writeUInt32BE(32 * 1024 * 1024 + 4, 16);
    const oversized = join(dir, "oversized.woff2");
    await writeFile(oversized, changed);
    expect(() => fonts.loadFont({ family: "Oversized", url: oversized })).toThrow("declared font size");
    const { measureText } = createLocalTextMeasurer(fonts.measureFace);
    const size = { text: "WiiiiMMMM 173px", fontSize: 44 };
    const ttfSize = measureText({ ...size, fontFamily: "TTF Face" });
    expect(ttfSize.width).toBeGreaterThan(0);
    expect(measureText({ ...size, fontFamily: "Woff Face" })).toEqual(ttfSize);
    expect(measureText({ ...size, fontFamily: "WOFF2 Face" })).toEqual(ttfSize);
    const mapping = join(dir, "map.json");
    await writeFile(mapping, JSON.stringify({
      "https://example.invalid/fonts/title": join(dir, "bundled-copy.ttf"),
      "https://example.invalid/fonts/wrapped": join(dir, "bundled.woff"),
    }));
    const run = async (path: string, id: string, file: string, env?: Record<string, string>) => {
      const p = Bun.spawn([process.execPath, cli, "still", path, id, file, "--remotion-entry",
        "--renderer", "cpu", "--public-dir", assets, "--frame", "1"],
        { env: { ...process.env, RENDRIX_ASSET_MAP: "", ...env }, stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { stdout, stderr, status };
    };
    const viaCli = join(dir, "cli.png");
    const result = await run(input, "Alias", viaCli);
    if (result.status) throw new Error(result.stderr);
    expect(JSON.parse(result.stdout)).toMatchObject({ backend: "cpu", frame: 1, width: 400, height: 72 });
    const named = join(dir, "named.png"), missing = join(dir, "missing.png");
    const opt = { out: named, remotionEntry: true, renderer: "cpu", publicDir: assets } as const;
    await renderStill({ ...opt, input: fallback, composition: "Named" });
    await renderStill({ ...opt, input: fallback, composition: "Alias", out: missing });
    const expected = await readFile(named), actual = await readFile(viaCli);
    expect(actual.equals(expected)).toBe(true);
    expect((await readFile(missing)).equals(expected)).toBe(false);
    for (const [entry, env] of [
      [bundled, {}], [mapped, { RENDRIX_ASSET_MAP: mapping }],
      [woffEntry, {}], [mappedWoff, { RENDRIX_ASSET_MAP: mapping }], [woff2Entry, {}],
    ] as const) {
      const out = entry + ".png";
      const r = await run(entry, "Alias", out, env);
      if (r.status) throw new Error(r.stderr);
      expect((await readFile(out)).equals(expected)).toBe(true);
    }
    expect((await run(mapped, "Alias", viaCli)).stderr).toContain("requires a local mapping");
    expect((await run(late, "Alias", viaCli)).stderr).toContain("before registerRoot");
    expect((await readFile(viaCli)).equals(actual)).toBe(true);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);
