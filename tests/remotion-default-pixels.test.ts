import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getCompositions, renderMedia, selectComposition } from "../packages/rendrix/src/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
function probeFile(out: string) {
  const ffprobe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error", "-show_streams", "-of", "json", out]);
  if (ffprobe.exitCode !== 0) throw new Error(ffprobe.stderr.toString());
  const stream = JSON.parse(ffprobe.stdout.toString()).streams[0];
  if (stream.tags) stream.tags = Object.fromEntries(Object.entries(stream.tags).map(([key, value]) => [key.toLowerCase(), value]));
  return stream;
}
async function fixture(dir: string) {
  const input = join(dir, "entry.jsx");
  await Bun.write(input, `
    import {Composition,registerRoot} from "remotion";
    const Scene = () => <div style={{width:32,height:32,backgroundColor:"rgba(12,96,184,.5)"}} />;
    registerRoot(() => <Composition id="Demo" component={Scene} width={96} height={64}
      durationInFrames={3} fps={24} defaultProps={{format:"yuv422p"}}
      calculateMetadata={async ({props,isRendering})=>{
        if (props.renderOnly && !isRendering) throw new Error("metadata resolved outside render mode");
        return {defaultCodec:props.codec,defaultPixelFormat:props.format,defaultProResProfile:props.profile};
      }} />);
  `);
  return input;
}

test("calculated pixel formats match the pinned Remotion catalog", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-pixels-meta-"));
  try {
    const input = await fixture(dir);
    const require = createRequire(import.meta.url);
    const { resolveVideoConfig } = require(join(dirname(require.resolve("remotion")), "resolve-video-config.js"));
    for (const format of ["yuv420p", "yuva420p", "yuv422p", "yuv444p", "yuv420p10le", "yuv422p10le", "yuv444p10le", "yuva444p10le", null]) {
      const inputProps = { format };
      const reference = await resolveVideoConfig({
        inputProps, defaultProps: { format: "yuv422p" }, calculateMetadata: async () => ({defaultPixelFormat: format}),
        signal: new AbortController().signal, compositionId: "Demo",
        compositionWidth: 96, compositionHeight: 64, compositionFps: 24, compositionDurationInFrames: 3,
      });
      const opts = { input, id: "Demo", remotionEntry: true, inputProps };
      expect((await selectComposition(opts)).defaultPixelFormat ?? null).toBe(reference.defaultPixelFormat);
      expect((await getCompositions(opts))[0]?.defaultPixelFormat ?? null).toBe(reference.defaultPixelFormat);
    }
    for (const format of ["rgba", "unknown", 0, false]) {
      await expect(selectComposition({ input, id: "Demo", remotionEntry: true, inputProps: { format } }))
        .rejects.toThrow("calculateMetadata defaultPixelFormat must be one of");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test("an incompatible calculated pixel format fails without starting the engine or replacing a destination", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-pixels-invalid-"));
  try {
    const input = await fixture(dir);
    const outputLocation = join(dir, "untouched.mp4");
    await Bun.write(outputLocation, "KEEP");
    const engine = join(dir, "missing-engine");
    await expect(renderMedia({ input, outputLocation, engine, composition: {id: "Demo"}, codec: "h264",
      inputProps: { format: "yuva420p" } })).rejects.toThrow("defaultPixelFormat yuva420p is incompatible");
    expect(await Bun.file(outputLocation).text()).toBe("KEEP");
    expect((await readdir(dir)).sort()).toEqual(["entry.jsx", "untouched.mp4"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("CLI and renderMedia export real chroma, depth and alpha with default and explicit pixel formats", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-pixels-export-"));
  try {
    const input = await fixture(dir);
    const go = async (name: string, props: object, ...flags: string[]) => {
      const out = join(dir, name);
      const child = Bun.spawn([process.execPath, cli, "render", input, "Demo", out, "--remotion-entry",
        "--renderer", "cpu", "--props", JSON.stringify({ ...props, renderOnly: true }), ...flags],
      { stdout: "pipe", stderr: "pipe" });
      const [outtext, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      if (code !== 0) throw new Error(stderr);
      const { probe } = JSON.parse(outtext);
      expect(probe.streams).toHaveLength(1);
      expect(probe.streams[0]).toMatchObject({ width: 96, height: 64, nb_read_frames: "3" });
      expect((await Bun.file(out).stat()).size).toBeGreaterThan(0);
      return probeFile(out);
    };
    expect(await go("chroma.mp4", {format:"yuv444p"})).toMatchObject({ codec_name:"h264", pix_fmt:"yuv444p" });
    expect(await go("fallback.mp4", {format:null})).toMatchObject({ codec_name:"h264", pix_fmt:"yuv420p" });
    expect(await go("override.mp4", {format:"yuva420p"}, "--pixel-format", "yuv420p"))
      .toMatchObject({ codec_name:"h264", pix_fmt:"yuv420p" });
    expect(await go("tenbit.mp4", {codec:"h265",format:"yuv420p10le"}))
      .toMatchObject({ codec_name:"hevc", pix_fmt:"yuv420p10le" });
    expect(await go("alpha.webm", {codec:"vp8",format:"yuva420p"}))
      .toMatchObject({ codec_name:"vp8", tags:{alpha_mode:"1"} });
    const decode = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-c:v", "libvpx", "-i", join(dir, "alpha.webm"),
      "-an", "-frames:v", "1", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
    if (decode.exitCode !== 0) throw new Error(decode.stderr.toString());
    expect(decode.stdout.length).toBe(96 * 64 * 4);
    expect(decode.stdout[(8 * 96 + 8) * 4 + 3]).toBeGreaterThan(100);
    expect(decode.stdout[(8 * 96 + 8) * 4 + 3]).toBeLessThan(150);
    expect(decode.stdout[(40 * 96 + 40) * 4 + 3]).toBeLessThan(5);

    const base = { input, composition: {id: "Demo"}, renderer: "cpu" } as const;
    const mov = await renderMedia({ ...base, codec:"prores", outputLocation:join(dir,"api.mov"),
      inputProps:{ format:"yuva444p10le", profile:"4444" } });
    expect(mov.probe.streams[0]).toMatchObject({ codec_tag_string:"ap4h", pix_fmt:expect.stringMatching(/^yuva444p/) });
    const opaque = join(dir, "api.webm");
    await renderMedia({ ...base, codec:"vp9", outputLocation:opaque,
      inputProps:{ format:"yuva420p" }, pixelFormat:"yuv420p" });
    expect(probeFile(opaque)).toMatchObject({ codec_name:"vp9", pix_fmt:"yuv420p" });
    expect(probeFile(opaque).tags?.alpha_mode).toBeUndefined();
    const wav = join(dir, "api.wav");
    await renderMedia({ ...base, codec:"wav", outputLocation:wav, inputProps:{ format:"yuva444p10le" } });
    expect(probeFile(wav)).toMatchObject({ codec_name:"pcm_s16le", sample_rate:"48000" });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
