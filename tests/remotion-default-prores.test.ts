import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getCompositions, listCompositions, renderMedia, selectComposition } from "../packages/rendrix/src/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
async function fixture(dir: string) {
  const input = join(dir, "entry.jsx");
  await Bun.write(input, `
    import {Composition,registerRoot} from "remotion";
    const Scene = () => <div style={{width:32,height:32,backgroundColor:"rgba(12,96,184,.5)"}} />;
    registerRoot(() => <Composition id="Demo" component={Scene} width={96} height={64}
      durationInFrames={3} fps={24} defaultProps={{profile:"light"}}
      calculateMetadata={async ({props,isRendering})=>{
        if (props.onlyRendering && !isRendering) throw new Error("metadata resolved outside render mode");
        return props.profile === undefined ? {} : {defaultProResProfile:props.profile};
      }} />);
  `);
  return input;
}

test("calculated ProRes profiles match the pinned catalog for all profiles and null", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-prores-catalog-"));
  try {
    const input = await fixture(dir);
    const require = createRequire(import.meta.url);
    const { resolveVideoConfig } = require(join(dirname(require.resolve("remotion")), "resolve-video-config.js"));
    expect((await listCompositions(input, { remotionEntry: true }))[0]?.defaultProResProfile).toBe("light");
    for (const profile of ["proxy", "light", "standard", "hq", "4444", "4444-xq", null]) {
      const inputProps = { profile };
      const reference = await resolveVideoConfig({
        inputProps, defaultProps: { profile: "light" }, calculateMetadata: async () => ({defaultProResProfile: profile}),
        signal: new AbortController().signal, compositionId: "Demo",
        compositionWidth: 96, compositionHeight: 64, compositionFps: 24, compositionDurationInFrames: 3,
      });
      const opts = { input, id: "Demo", remotionEntry: true, inputProps };
      const resolved = await selectComposition(opts);
      const all = await getCompositions(opts);
      expect(resolved.defaultProResProfile ?? null).toBe(reference.defaultProResProfile);
      expect(all[0]?.defaultProResProfile ?? null).toBe(reference.defaultProResProfile);
    }
    for (const profile of ["prores_ks", "HQ", 3, false]) {
      await expect(selectComposition({ input, id: "Demo", remotionEntry: true, inputProps: { profile } }))
        .rejects.toThrow("calculateMetadata defaultProResProfile must be one of");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test("ProRes alpha and pixel-format conflicts fail before engine launch and do not publish output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-prores-profile-validate-"));
  try {
    const input = await fixture(dir);
    const base = { input, composition: {id: "Demo"}, codec: "prores",
      outputLocation: join(dir, "invalid.mov"), engine: join(dir, "unavailable-engine") } as const;
    await expect(renderMedia({ ...base, inputProps: { profile: "proxy" }, pixelFormat: "yuva444p10le" }))
      .rejects.toThrow("needs the 4444 or 4444-xq profile");
    await expect(renderMedia({ ...base, inputProps: { profile: "4444" }, pixelFormat: "yuv422p10le" }))
      .rejects.toThrow("requires pixelFormat yuv444p10le");
    expect(await readdir(dir)).toEqual(["entry.jsx"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 25_000);

test.skipIf(!process.env.RENDRIX_ENGINE)("real CLI and renderMedia exports honor scoped, overridden and unset ProRes profiles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-prores-profile-export-"));
  try {
    const input = await fixture(dir);
    const go = async (name: string, profile: string | null, ...flags: string[]) => {
      const out = join(dir, name);
      const child = Bun.spawn([process.execPath, cli, "render", input, "Demo", out, "--remotion-entry",
        "--renderer", "cpu", "--props", JSON.stringify({ profile, onlyRendering: true }), ...flags],
      { stdout: "pipe", stderr: "pipe" });
      const [outtext, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      if (code !== 0) throw new Error(stderr);
      const { probe } = JSON.parse(outtext);
      expect(probe.streams).toHaveLength(1);
      expect(probe.streams[0]).toMatchObject({ width: 96, height: 64, nb_read_frames: "3" });
      expect((await Bun.file(out).stat()).size).toBeGreaterThan(0);
      return probe.streams[0];
    };
    expect(await go("proxy.mov", "proxy")).toMatchObject({ codec_name: "prores", codec_tag_string: "apco" });
    expect(await go("standard.mov", "proxy", "--prores-profile", "standard"))
      .toMatchObject({ codec_tag_string: "apcn" });
    expect(await go("hq.mov", null)).toMatchObject({ codec_tag_string: "apch" });
    expect(await go("alpha.mov", "4444-xq", "--pixel-format", "yuva444p10le"))
      .toMatchObject({ codec_tag_string: "ap4x", pix_fmt: expect.stringMatching(/^yuva444p/) });
    expect(await go("ignored.mp4", "4444")).toMatchObject({ codec_name: "h264" });

    const options = { input, composition: {id: "Demo"}, codec: "prores", renderer: "cpu" } as const;
    const inherited = await renderMedia({ ...options, outputLocation: join(dir, "api.mov"), inputProps: { profile: "4444", onlyRendering: true },
      pixelFormat: "yuva444p10le" });
    expect(inherited.probe.streams[0]).toMatchObject({ codec_tag_string: "ap4h", pix_fmt: expect.stringMatching(/^yuva444p/) });
    const override = await renderMedia({ ...options, outputLocation: join(dir, "api-override.mov"), inputProps: { profile: "4444" },
      proResProfile: "light", pixelFormat: "yuv422p10le" });
    expect(override.probe.streams[0]).toMatchObject({ codec_tag_string: "apcs", pix_fmt: "yuv422p10le" });
    const { buffer } = await renderMedia({ ...options, inputProps: { profile: "proxy" } });
    const bufferOut = join(dir, "buffer.mov");
    await Bun.write(bufferOut, buffer);
    const r = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error", "-show_entries", "stream=codec_tag_string", "-of", "default=nw=1", bufferOut]);
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    expect(r.stdout.toString()).toContain("codec_tag_string=apco");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
