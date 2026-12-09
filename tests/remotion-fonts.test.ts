import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalFontRegistry } from "../packages/rendrix/src/remotion-fonts";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { renderStill } from "../packages/rendrix/src/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const font = fileURLToPath(new URL("../assets/Roboto.ttf", import.meta.url));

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
    const late = join(dir, "late.jsx");
    await mkdir(assets);
    await copyFile(font, join(assets, "字体 Roboto.ttf"));
    await copyFile(font, join(dir, "bundled-copy.ttf"));
    await writeFile(join(dir, "title.css"), ".text{color:#123456}");
    const css = 'import "./title.css";\n';
    const add = 'import {loadFont} from "@remotion/fonts";\n';
    const body = css + scene;
    await Promise.all([
      writeFile(input, add + 'import {staticFile} from "remotion"; await loadFont({family:"Probe Alias", url:staticFile("字体 Roboto.ttf")});\n' + body),
      writeFile(fallback, body),
      writeFile(bundled, add + 'import ttf from "./bundled-copy.ttf"; loadFont({family:"Probe Alias", url:ttf, format:"truetype"});\n' + body),
      writeFile(mapped, add + 'loadFont({family:"Probe Alias", url:"https://example.invalid/fonts/title", format:"truetype"});\n' + body),
      writeFile(late, add + body.replace("function Scene({family}) {",
        'function Scene({family}) { loadFont({family:"Probe Alias", url:"./bundled-copy.ttf"});')),
    ]);
    expect((await checkCompatibility(input)).issues).toEqual([]);
    const mapping = join(dir, "map.json");
    await writeFile(mapping, JSON.stringify({ "https://example.invalid/fonts/title": join(dir, "bundled-copy.ttf") }));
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
    for (const [entry, env] of [[bundled, {}], [mapped, { RENDRIX_ASSET_MAP: mapping }]] as const) {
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
