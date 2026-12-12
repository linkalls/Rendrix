import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getCompositions, listCompositions, renderMedia, selectComposition } from "../packages/rendrix/src/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
async function fixture(dir: string) {
  const entry = join(dir, "entry.jsx");
  await Bun.write(entry, `
    import {AbsoluteFill,Composition,registerRoot} from "remotion";
    const Scene = () => <AbsoluteFill style={{backgroundColor: "#184858"}}/>;
    registerRoot(() => <Composition id="Demo" component={Scene} width={96} height={64}
      durationInFrames={3} fps={24} defaultProps={{preferred:"vp8"}}
      calculateMetadata={async ({props,isRendering})=>{
        if (props.onlyRendering && !isRendering) throw new Error("export metadata requires render mode");
        return props.preferred === null && !props.rejectNull ? {} : {defaultCodec:props.preferred};
      }} />);
  `);
  return entry;
}
test("calculated codecs match the pinned Remotion catalog and accept an unset default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-codec-catalog-"));
  try {
    const input = await fixture(dir);
    const require = createRequire(import.meta.url);
    const { resolveVideoConfig } = require(join(dirname(require.resolve("remotion")), "resolve-video-config.js"));
    expect((await listCompositions(input, { remotionEntry: true }))[0]?.defaultCodec).toBe("vp8");
    for (const preferred of ["vp8", "h264", "av1", "prores", "aac", null]) {
      const inputProps = { preferred };
      const reference = await resolveVideoConfig({
        inputProps, defaultProps: { preferred: "vp8" }, calculateMetadata: async () => preferred === null ? {} : { defaultCodec: preferred },
        signal: new AbortController().signal, compositionId: "Demo",
        compositionWidth: 96, compositionHeight: 64, compositionFps: 24, compositionDurationInFrames: 3,
      });
      const opts = { input, id: "Demo", remotionEntry: true, inputProps };
      const [resolved, all] = await Promise.all([selectComposition(opts), getCompositions(opts)]);
      expect(resolved.defaultCodec ?? null).toBe(reference.defaultCodec);
      expect(all[0]?.defaultCodec ?? null).toBe(reference.defaultCodec);
    }
    for (const preferred of ["libx264", "unknown", false, 0, null]) {
      await expect(selectComposition({ input, id: "Demo", remotionEntry: true, inputProps: { preferred, rejectNull: true } }))
        .rejects.toThrow("calculateMetadata defaultCodec must be one of");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25000);

test.skipIf(!process.env.RENDRIX_ENGINE)("native CLI uses the authored codec only when compatible and not overridden", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-codec-export-"));
  try {
    const input = await fixture(dir);
    const go = async (name: string, preferred: string | null, ...flags: string[]) => {
      const out = join(dir, name);
      const child = Bun.spawn([process.execPath, cli, "render", input, "Demo", out,
        "--remotion-entry", "--renderer", "cpu", "--props", JSON.stringify({ preferred, onlyRendering: true }), ...flags],
      { stdout: "pipe", stderr: "pipe" });
      const [outtext, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      if (code !== 0) throw new Error(stderr);
      const { probe } = JSON.parse(outtext);
      expect(probe.streams).toHaveLength(1);
      expect(probe.streams[0]).toMatchObject({ width: 96, height: 64, nb_read_frames: "3" });
      expect((await Bun.file(out).stat()).size).toBeGreaterThan(0);
      return probe.streams[0].codec_name;
    };
    expect(await go("authored.webm", "vp8")).toBe("vp8");
    expect(await go("authored-av1.webm", "av1", "--av1-preset", "draft")).toBe("av1");
    expect(await go("override.webm", "vp8", "--encoder", "libvpx-vp9")).toBe("vp9");
    expect(await go("suffix-only.webm", null)).toBe("vp9"); // existing Rendrix default
    expect(await go("suffix-wins.mp4", "vp8")).toBe("h264");
    expect(await go("authored.mp4", "av1", "--av1-preset", "draft")).toBe("av1");
    expect(await go("explicit.mp4", "av1", "--codec", "h264")).toBe("h264");
    const requested = await renderMedia({
      input, composition: { id: "Demo" }, outputLocation: join(dir, "api.mp4"),
      codec: "h264", renderer: "cpu", inputProps: { preferred: "av1", onlyRendering: true },
    });
    expect(requested.probe.streams[0].codec_name).toBe("h264");
    expect((await readdir(dir)).sort()).toEqual([
      "api.mp4", "authored-av1.webm", "authored.mp4", "authored.webm", "entry.jsx", "explicit.mp4", "override.webm",
      "suffix-only.webm", "suffix-wins.mp4",
    ]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60000);
