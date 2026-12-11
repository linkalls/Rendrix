import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
const run = (args: string[]) => Bun.spawnSync(args, {stdout: "pipe", stderr: "pipe", timeout: 20_000});
function checked(args: string[]) {
  const result = run(args);
  if (!result.success) throw new Error(result.stderr.toString());
  return result.stdout;
}

test.skipIf(!process.env.RENDRIX_ENGINE)(
  "native still and export reject changes of resolution and pixel aspect ratio without publishing",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-sampling-grid-"));
    try {
      const make = (name: string, size: string, sar: string, color: string) => checked([
        ffmpeg, "-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=${size}:r=10:d=0.5`,
        "-vf", `setsar=${sar}`, "-c:v", "mpeg2video", "-g", "1", "-threads", "1",
        "-f", "mpeg2video", join(dir, `${name}.m2v`),
      ]);
      make("start", "64x48", "1", "red");
      make("dimension", "96x64", "1", "blue");
      make("aspect", "64x48", "4/3", "blue");
      make("same", "64x48", "1", "blue");
      const first = await readFile(join(dir, "start.m2v"));
      for (const variant of ["dimension", "aspect", "same"]) {
        const joined = join(dir, `${variant}-joined.m2v`);
        await Bun.write(joined, Buffer.concat([first, await readFile(join(dir, `${variant}.m2v`))]));
        checked([ffmpeg, "-v", "error", "-fflags", "+genpts", "-r", "10", "-i", joined,
          "-map", "0:v:0", "-c:v", "copy", join(dir, `${variant}.ts`)]);
      }
      const frames = (variant: string) =>
        JSON.parse(checked([ffprobe, "-v", "error", "-select_streams", "V:0", "-show_frames",
          "-show_entries", "frame=width,height,sample_aspect_ratio", "-of", "json",
          join(dir, `${variant}.ts`)]).toString()).frames;
      expect(frames("dimension")).toContainEqual(expect.objectContaining({width: 96, height: 64}));
      expect(frames("aspect")).toContainEqual(expect.objectContaining({sample_aspect_ratio: "4:3"}));
      expect(frames("aspect")[0]).toMatchObject({sample_aspect_ratio: "1:1"});

      const entry = join(dir, "scene.jsx");
      await Bun.write(entry, `
        import { Composition, OffthreadVideo, registerRoot, staticFile } from "remotion";
        registerRoot(() => <Composition id="Clip" component={({file}) =>
          <OffthreadVideo src={staticFile(file)} muted style={{width:"100%",height:"100%"}} /> }
          fps={10} width={64} height={48} durationInFrames={9} defaultProps={{file:"same.ts"}} />);
      `);
      const invoke = (kind: "still" | "render", out: string, file: string) =>
        [process.execPath, cli, kind, entry, "Clip", "--renderer", "cpu", "--remotion-entry",
          "--public-dir", dir, "--props", JSON.stringify({file}), out, "--overwrite=true"];
      const still = join(dir, "first.png"), out = join(dir, "result.mp4");
      checked([...invoke("still", still, "same.ts"), "--frame", "0"]);
      checked(invoke("render", out, "same.ts"));
      const oldStill = await readFile(still), oldVideo = await readFile(out);
      const decoded = checked([ffmpeg, "-v", "error", "-i", out, "-an", "-pix_fmt", "rgb24",
        "-threads", "1", "-f", "rawvideo", "pipe:1"]);
      const stride = 64 * 48 * 3;
      expect(decoded.length).toBe(9 * stride);
      expect(decoded[0]).toBeGreaterThan(225);
      expect(decoded[8 * stride + 2]).toBeGreaterThan(225);
      for (const [variant, message] of [
        ["dimension", "different or unknown coded size"],
        ["aspect", "changes pixel aspect ratio"],
      ]) {
        for (const command of [
          [...invoke("still", still, `${variant}.ts`), "--frame", "0"],
          invoke("render", out, `${variant}.ts`),
        ]) {
          const result = run(command);
          expect(result.success).toBe(false);
          expect(result.stderr.toString()).toContain(message);
          expect(result.stderr.toString()).toContain("normalize the clip");
        }
        expect(await readFile(still)).toEqual(oldStill);
        expect(await readFile(out)).toEqual(oldVideo);
      }
    } finally {
      await rm(dir, {recursive: true, force: true});
    }
  }, 60_000,
);
