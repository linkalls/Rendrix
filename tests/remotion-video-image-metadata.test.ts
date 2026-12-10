import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getCompositions, render, renderMedia, selectComposition } from "../packages/rendrix/src/render";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const fixture = `
  import {Composition, registerRoot} from "remotion";
  const Scene = () => <div style={{width:64,height:48,backgroundColor:"#146dba"}}/>;
  registerRoot(() => <Composition id="Demo" width={64} height={48} fps={24}
    durationInFrames={3} component={Scene} defaultProps={{}}
    calculateMetadata={async ({props}) => ({defaultVideoImageFormat:props.format})}/>);
`;
async function withFixture(run: (dir: string, input: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-video-image-meta-"));
  try {
    const input = join(dir, "entry.jsx");
    await Bun.write(input, fixture);
    await run(dir, input);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test("calculated capture format is cataloged like pinned Remotion and validates unknown values", () =>
  withFixture(async (_dir, input) => {
    const require = createRequire(import.meta.url);
    const { resolveVideoConfig } = require(join(dirname(require.resolve("remotion")), "resolve-video-config.js"));
    for (const format of ["png", "jpeg", "none", null, undefined]) {
      const inputProps = format === undefined ? {} : { format };
      const reference = await resolveVideoConfig({
        inputProps, defaultProps: {}, calculateMetadata: async () => ({ defaultVideoImageFormat: format }),
        signal: new AbortController().signal, compositionId: "Demo",
        compositionWidth: 64, compositionHeight: 48, compositionFps: 24, compositionDurationInFrames: 3,
      });
      const args = { input, id: "Demo", remotionEntry: true, inputProps };
      for (const comp of [await selectComposition(args), (await getCompositions(args))[0]!]) {
        expect(comp.defaultVideoImageFormat ?? null).toBe(reference.defaultVideoImageFormat);
        expect(Object.hasOwn(comp, "defaultVideoImageFormat")).toBe(format != null);
      }
    }
    for (const format of ["jpg", "webp", "", 1, false, {}]) {
      await expect(selectComposition({ input, id: "Demo", remotionEntry: true, inputProps: { format } }))
        .rejects.toThrow("calculateMetadata defaultVideoImageFormat must be png, jpeg or none");
    }
  }));

test("an incompatible inherited video capture format fails before touching the destination", () =>
  withFixture(async (dir, input) => {
    const out = join(dir, "existing.mp4");
    await Bun.write(out, "original");
    for (const format of ["jpeg", "none"]) {
      const inputProps = { format };
      await expect(render({ input, out, remotionEntry: true, inputProps }))
        .rejects.toThrow(`defaultVideoImageFormat ${format} is not supported`);
      await expect(renderMedia({ input, outputLocation: out, codec: "h264", composition: { id: "Demo" }, inputProps }))
        .rejects.toThrow("specify imageFormat");
      expect(await Bun.file(out).text()).toBe("original");
    }
    await expect(render({ input, out, remotionEntry: true, imageFormat: "png", inputProps: { format: "webp" } }))
      .rejects.toThrow("defaultVideoImageFormat must be png, jpeg or none");
  }));

test.skipIf(!process.env.RENDRIX_ENGINE)("MP4 output preserves pixels; explicit overrides work and WAV bypasses video capture", () =>
  withFixture(async (dir, input) => {
    const base = { input, remotionEntry: true, renderer: "cpu" } as const;
    // The CLI intentionally runs from the fixture directory to test its default output path.
    const engine = resolve(process.env.RENDRIX_ENGINE!);
    function cliExport(...args: string[]) {
      const child = Bun.spawnSync([process.execPath, cli, "render", input, "--composition", "Demo", "--remotion-entry",
        "--renderer", "cpu", ...args], { cwd: dir, env: { ...process.env, RENDRIX_ENGINE: engine } });
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
    }
    function pixels(file: string) {
      const child = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", file, "-map", "0:v:0",
        "-threads", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
      if (child.exitCode !== 0) throw new Error(child.stderr.toString());
      return child.stdout;
    }
    const plain = join(dir, "base.mp4"), png = join(dir, "png.mp4"), explicit = join(dir, "explicit.mp4");
    await render({ ...base, out: plain });
    await render({ ...base, out: png, inputProps: { format: "png" } });
    await renderMedia({ input, renderer: "cpu", composition: { id: "Demo" }, outputLocation: explicit, codec: "h264",
      inputProps: { format: "jpeg" }, imageFormat: "png" });
    cliExport("--props", '{"format":"none"}', "--image-format", "png");
    const expected = pixels(plain);
    expect(expected.byteLength).toBe(64 * 48 * 4 * 3);
    for (const file of [png, explicit, join(dir, "out", "Demo.mp4")]) {
      expect(pixels(file).equals(expected)).toBe(true);
    }
    for (const format of ["png", "jpeg", "none"]) {
      const wav = join(dir, `${format}.wav`);
      await render({ ...base, out: wav, inputProps: { format } });
      expect((await Bun.file(wav).bytes()).subarray(0,4)).toEqual(Uint8Array.of(82,73,70,70));
    }
  }), 25_000);
