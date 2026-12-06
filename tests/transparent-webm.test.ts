import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const input = fileURLToPath(new URL("./fixtures/remotion-scope/transparent.tsx", import.meta.url));

async function invoke(...args: string[]) {
  const child = Bun.spawn([process.execPath, cli, ...args], { stdout: "pipe", stderr: "pipe" });
  const [text, error, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { text, error, code };
}

async function decode(file: string, args: string[], decoder: string[] = []) {
  const child = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg",
    "-v", "error", ...decoder, "-i", file, "-threads", "1", ...args, "pipe:1"], { stdout: "pipe", stderr: "pipe" });
  const [data, error, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(error);
  return data;
}

function alphaFlag(tags: Record<string, string>) {
  return Object.entries(tags).find(([key]) => key.toLowerCase() === "alpha_mode")?.[1];
}

function tone() {
  const samples = 3200;
  const wav = Buffer.alloc(44 + samples * 4);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(192000, 28);
  wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(samples * 4, 40);
  for (let i = 0; i < samples; i++) {
    const v = Math.round(15000 * Math.sin(2 * Math.PI * 800 * i / 48000));
    wav.writeInt16LE(v, 44 + i * 4); wav.writeInt16LE(v, 46 + i * 4);
  }
  return wav;
}

for (const [codec, encoder] of [["vp8", "libvpx"], ["vp9", "libvpx-vp9"]] as const) {
  test.skipIf(!engine)(`transparent ${codec} preserves straight colors, changing alpha, and audible Opus through muxing`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "rendrix-alpha-webm-"));
    try {
      const audio = join(dir, "tone.wav");
      const overlay = join(dir, "overlay.webm");
      await Bun.write(audio, tone());
      const result = await invoke("render", input, overlay, "--codec", codec, "--pixel-format", "yuva420p",
        "--remotion-entry", "--composition", "Overlay", "--renderer", "cpu", "--audio-wav", audio);
      if (result.code !== 0) throw new Error(result.error);
      const [video, soundtrack] = JSON.parse(result.text).probe.streams;
      expect(video.codec_name).toBe(codec);
      expect(alphaFlag(video.tags)).toBe("1");
      expect(video.nb_read_frames).toBe("2");
      expect(soundtrack.codec_name).toBe("opus");

      // Explicitly use libvpx to decode the alpha plane.
      const data = new Uint8Array(await decode(overlay, ["-an", "-f", "rawvideo", "-pix_fmt", "rgba"], ["-c:v", encoder]));
      expect(data).toHaveLength(2 * 48 * 24 * 4);
      const pixel = (frame: number, x: number, y: number) => {
        const i = ((frame * 24 + y) * 48 + x) * 4;
        return [...data.slice(i, i + 4)];
      };
      const [r, g, b, a] = pixel(0, 6, 6);
      const [r2, g2, b2, a2] = pixel(1, 22, 6);
      expect(r).toBeGreaterThan(220);
      expect(g + b).toBeLessThan(45);
      expect(b2).toBeGreaterThan(220);
      expect(r2 + g2).toBeLessThan(45);
      for (const alpha of [a, a2]) expect(Math.abs(alpha - 128)).toBeLessThanOrEqual(4);
      for (const alpha of [pixel(0, 22, 6)[3], pixel(1, 6, 6)[3], pixel(1, 40, 22)[3]]) expect(alpha).toBeLessThanOrEqual(3);
      expect(pixel(0, 40, 6)[3]).toBeGreaterThanOrEqual(252);

      const sound = new Float32Array(await decode(overlay, ["-map", "0:a:0", "-f", "f32le", "-c:a", "pcm_f32le"]));
      expect(sound).toHaveLength(6400);
      expect(sound.some(s => Math.abs(s) > 0.25)).toBe(true);

      const silent = await render({ input, out: join(dir, "silent.webm"), transparent: true, muted: true,
        encoder: codec === "vp8" ? encoder : undefined,
        audioWav: join(dir, "not-a-file"), remotionEntry: true, composition: "Overlay", renderer: "cpu" });
      expect(silent.probe.streams).toHaveLength(1);
      expect(silent.probe.streams[0].codec_name).toBe(codec);
      expect(alphaFlag(silent.probe.streams[0].tags)).toBe("1");
      expect((await readdir(dir)).sort()).toEqual(["overlay.webm", "silent.webm", "tone.wav"]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30000);
}

test("transparent video validation rejects incompatible filenames, formats and commands", async () => {
  for (const [args, error] of [
    [["render", input, "blocked.mp4", "--transparent"], "requires a .webm"],
    [["render", input, "blocked.webm", "--transparent", "--pixel-format", "yuv420p"], "conflicts"],
    [["render", input, "blocked.webm", "--pixel-format", "rgba"], "accepts yuv420p or yuva420p"],
    [["render", input, "blocked.wav", "--pixel-format", "yuv420p"], "requires a video output"],
    [["still", input, "blocked.png", "--pixel-format", "yuva420p"], "only supported by rendrix render"],
    [["render", input, "blocked.mp4", "--codec", "vp8"], "requires a .webm"],
    [["render", input, "blocked.webm", "--codec", "vp8", "--encoder", "libvpx-vp9"], "conflicts"],
    [["render", input, "blocked.webm", "--codec", "vp9", "--encoder", "libvpx"], "conflicts"],
    [["render", input, "blocked.webm", "--codec", "vp8", "--crf", "3"], "from 4 to 63"],
  ] as const) {
    const result = await invoke(...args);
    expect(result.code).toBe(1);
    expect(result.error).toContain(error);
  }
  await expect(render({ input, out: "blocked.webm", transparent: "yes" as unknown as boolean })).rejects.toThrow("must be a boolean");
});

test.skipIf(!engine)("opaque VP8 accepts both CRF boundaries without adding alpha", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-opaque-vp8-"));
  try {
    for (const crf of [4, 63]) {
      const out = join(dir, `video-${crf}.webm`);
      const result = await invoke("render", input, out, "--codec", "vp8", "--crf", String(crf), "--muted",
        "--remotion-entry", "--composition", "Overlay", "--renderer", "cpu");
      if (result.code !== 0) throw new Error(result.error);
      const [video] = JSON.parse(result.text).probe.streams;
      expect(video.codec_name).toBe("vp8");
      expect(alphaFlag(video.tags)).toBeUndefined();
      expect(video.nb_read_frames).toBe("2");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
