import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listCompositions } from "../packages/rendrix/src/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const engine = process.env.RENDRIX_ENGINE ? resolve(process.env.RENDRIX_ENGINE) : undefined;
async function fixture(dir: string) {
  const input = join(dir, "entry.jsx");
  await Bun.write(input, `
    import {Composition,registerRoot} from "remotion";
    let metadataCalls = 0;
    const Scene = () => <div style={{width:32,height:32,backgroundColor:"rgba(12,96,184,.5)"}} />;
    registerRoot(() => <>
      <Composition id="Demo" component={Scene} width={96} height={64} durationInFrames={3} fps={24}
        defaultProps={{name:"章 一",codec:"vp8"}}
        calculateMetadata={async ({props,isRendering})=>{
          if (++metadataCalls !== 1) throw new Error("metadata evaluated twice");
          if (props.renderOnly && !isRendering) throw new Error("metadata resolved outside render mode");
          return {defaultOutName:props.name,defaultCodec:props.codec};
        }} />
      <Composition id="Fallback" component={Scene} width={96} height={64} durationInFrames={3} fps={24} />
    </>);
  `);
  return input;
}
async function invoke(cwd: string, input: string, props: object, ...flags: string[]) {
  const child = Bun.spawn([process.execPath, cli, "render", input, "--remotion-entry", "--renderer", "cpu",
    "--props", JSON.stringify(props), ...flags],
  { cwd, env: { ...process.env, ...(engine ? { RENDRIX_ENGINE: engine } : {}) }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { stdout, stderr, code };
}

test("default output name is present in the scoped catalog and matches pinned Remotion", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-out-catalog-"));
  try {
    const input = await fixture(dir);
    const require = createRequire(import.meta.url);
    const { resolveVideoConfig } = require(join(dirname(require.resolve("remotion")), "resolve-video-config.js"));
    for (const name of ["章 一", "title.v2", null]) {
      const reference = await resolveVideoConfig({
        inputProps: {name}, defaultProps: {name: "章 一"}, calculateMetadata: async () => ({defaultOutName:name}),
        signal: new AbortController().signal, compositionId: "Demo",
        compositionWidth: 96, compositionHeight: 64, compositionFps: 24, compositionDurationInFrames: 3,
      });
      const catalog = await listCompositions(input, { remotionEntry:true, inputProps:{name} });
      expect(catalog[0]?.defaultOutName ?? null).toBe(reference.defaultOutName);
      expect(catalog[1]?.defaultOutName).toBeUndefined();
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test("implicit destinations reject paths, Windows special names, ambiguous selection and linked out directories", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-out-validate-"));
  try {
    const input = await fixture(dir);
    const ambiguous = await invoke(dir, input, {});
    expect(ambiguous.code).toBe(1);
    expect(ambiguous.stderr).toContain("Choose a composition");
    for (const name of ["", ".", "../outside", "sub/f", "sub\\f", "C:fish", "NUL.jpg", "COM¹", "ends.", " trailing", "x".repeat(241)]) {
      const invalid = await invoke(dir, input, {name}, "--composition", "Demo");
      expect(invalid.code).toBe(1);
      expect(invalid.stderr).toContain("must be a filename stem");
    }
    expect(await readdir(dir)).toEqual(["entry.jsx"]);
    const elsewhere = join(dir, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, join(dir, "out"), process.platform === "win32" ? "junction" : "dir");
    const linked = await invoke(dir, input, {}, "--composition", "Demo");
    expect(linked.code).toBe(1);
    expect(linked.stderr).toContain("out directory must be a real directory");
    expect(await readdir(elsewhere)).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!engine)("single-pass CLI output names choose real codecs, preserve existing files, and yield to explicit output paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-out-render-"));
  try {
    const input = await fixture(dir);
    const go = async (props: object, path: string, ...flags: string[]) => {
      const r = await invoke(dir, input, { ...props, renderOnly:true }, ...flags, "--progress");
      if (r.code !== 0) throw new Error(r.stderr);
      expect(r.stderr.split(/\r?\n/).filter(line => line.startsWith("Rendrix status ")))
        .toEqual(['Rendrix status {"phase":"finalizing"}', 'Rendrix status {"phase":"complete"}']);
      const expected = join(dir, path);
      expect((await Bun.file(expected).stat()).size).toBeGreaterThan(0);
      const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error", "-show_streams", "-of", "json", expected]);
      if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
      return JSON.parse(probe.stdout.toString()).streams[0];
    };
    expect(await go({}, join("out", "章 一.webm"), "--composition", "Demo")).toMatchObject({ codec_name:"vp8" });
    expect(await go({}, join("out", "Fallback.mp4"), "--composition", "Fallback")).toMatchObject({ codec_name:"h264" });
    expect(await go({ name:"profile", codec:"h265" }, join("out", "profile.mov"), "--composition", "Demo", "--codec", "prores")).toMatchObject({ codec_name:"prores" });
    expect(await go({ name:"explicit-encoder" }, join("out", "explicit-encoder.mp4"), "--composition", "Demo", "--encoder", "libx264")).toMatchObject({ codec_name:"h264" });
    expect(await go({ name:"ten bit", codec:"h265" }, join("out", "ten bit.mp4"), "--composition", "Demo", "--pixel-format", "yuv420p10le"))
      .toMatchObject({ codec_name:"hevc", pix_fmt:"yuv420p10le" });
    expect(await go({ name:"../ignored" }, "chosen.mp4", "--composition", "Demo", "--out", "chosen.mp4")).toMatchObject({ codec_name:"h264" });
    expect(await go({ name:"sound", codec:"wav" }, join("out", "sound.wav"), "--composition", "Demo")).toMatchObject({ codec_name:"pcm_s16le" });

    const existing = join(dir, "out", "keep.webm");
    await Bun.write(existing, "KEEP");
    const blocked = await invoke(dir, input, {name:"keep"}, "--composition", "Demo");
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain("Output already exists");
    expect(await Bun.file(existing).text()).toBe("KEEP");
    expect(await go({ name:"keep" }, join("out", "keep.webm"), "--composition", "Demo", "--overwrite=true")).toMatchObject({ codec_name:"vp8" });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
