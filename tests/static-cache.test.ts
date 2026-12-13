import { test, expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const engine = process.env.RENDRIX_ENGINE;

test("static frame reuse rejects unsupported outputs and display modes before spawning a worker", () => {
  const cli = resolve("packages/rendrix/src/cli.ts");
  for (const [args, message] of [
    [["render", "missing.tsx", "--out", "none.wav"], "requires MP4 output"],
    [["render", "missing.tsx", "--out", "none.mp4", "--renderer", "gpu"], "requires MP4 output"],
    [["render", "missing.tsx", "--out", "none", "--sequence"], "only applies to video render"],
    [["preview", "missing.tsx"], "only applies to video render"],
  ] as const) {
    const r = Bun.spawnSync([process.execPath, cli, ...args, "--reuse-static-frames"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain(message);
  }
});

test.skipIf(!engine)("CPU static cache preserves RGBA, decoded audio and video PTS across scene changes", async () => {
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts/static-cache-test-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  async function run(args: string[], env = process.env) {
    const child = Bun.spawn(args, { env, stdout: "pipe", stderr: "inherit" });
    const output = await new Response(child.stdout).arrayBuffer();
    expect(await child.exited).toBe(0);
    return output;
  }
  try {
    const wav = join(dir, "bed.wav");
    await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=sample_rate=48000:duration=1",
      "-ac", "2", "-c:a", "pcm_s16le", wav]);
    const input = join(dir, "scene.tsx");
    const image = JSON.stringify(pathToFileURL(resolve("examples/mark.png")).href);
    await Bun.write(input, `import {useCurrentFrame} from "rendrix";
      export const config={width:64,height:48,fps:29,durationInFrames:12};
      export default function Scene(){
        const frame=useCurrentFrame();
        if(frame>=9) return <img src={${image}} width={24}/>;
        return <div style={{width:64,height:48,background:frame>=3&&frame<6?"blue":"red"}}/>;
      }`);
    const samples = [];
    for (const [enabled, useFlag] of [["0", false], ["1", false], ["1", true]] as const) {
      const suffix = useFlag ? "flag" : enabled;
      const video = join(dir, suffix + ".mp4");
      const raw = join(dir, suffix + ".rgba");
      const result = JSON.parse(new TextDecoder().decode(await run([
        process.execPath, "packages/rendrix/src/cli.ts", "render", input, "--out", video, "--engine", engine!,
        "--renderer", "cpu", "--raw-frames", raw, "--audio-wav", wav, ...(useFlag ? ["--reuse-static-frames"] : []),
      ], { ...process.env, RENDRIX_STATIC_CACHE: useFlag ? "0" : enabled })));
      expect(result.static_cache).toEqual({ enabled: enabled === "1", reuses: enabled === "1" ? 6 : 0 });
      const decoded = await run([ffmpeg, "-v", "error", "-i", video, "-map", "0", "-c:v", "rawvideo",
        "-threads:v", "1", "-c:a", "pcm_f32le", "-f", "framemd5", "pipe:1"]);
      samples.push({ decoded, rgba: await Bun.file(raw).arrayBuffer() });
    }
    expect(samples[1]).toEqual(samples[0]);
    expect(samples[2]).toEqual(samples[0]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
