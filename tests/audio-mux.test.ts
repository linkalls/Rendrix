import { test, expect } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;

function waveform() {
  const frames = 4800;
  const wav = Buffer.alloc(44 + frames * 4);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(192000, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 4, 40);
  for (let i = 1200; i < 3000; i++) {
    const v = Math.round(14000 * Math.sin(2 * Math.PI * 1000 * i / 48000));
    wav.writeInt16LE(v, 44 + i * 4);
    wav.writeInt16LE(v, 46 + i * 4);
  }
  return wav;
}

test.skipIf(!engine)("native CPU MP4 contains nonzero audio at the authored time, not merely an AAC track", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-soundtrack-"));
  try {
    const wav = join(dir, "音声 sample.wav");
    const out = join(dir, "video.mp4");
    await Bun.write(wav, waveform());
    const result = await render({ input: "tests/fixture.tsx", out, renderer: "cpu", engine, audioWav: wav });
    const [video, audio] = result.probe.streams;
    expect(video.nb_read_frames).toBe("4");
    expect(audio.codec_name).toBe("aac");
    expect(audio.sample_rate).toBe("48000");
    expect(audio.channels).toBe(2);
    const decoder = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
      "-map", "0:a:0", "-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
    const samples = new DataView(await new Response(decoder.stdout).arrayBuffer());
    expect(await decoder.exited).toBe(0);
    const meanSquare = (start: number, end: number) => {
      let power = 0;
      for (let i = start; i < end; i++) power += samples.getFloat32(i * 8, true) ** 2;
      return power / (end - start);
    };
    expect(meanSquare(1600, 2600)).toBeGreaterThan(0.025);
    expect(meanSquare(0, 300)).toBeLessThan(0.001);
    expect(meanSquare(5000, 5900)).toBeLessThan(0.001);
    const prior = await Bun.file(out).arrayBuffer();
    await Bun.write(wav, "invalid audio");
    await expect(render({ input: "tests/fixture.tsx", out, renderer: "cpu", engine, audioWav: wav })).rejects.toThrow();
    expect(await Bun.file(out).arrayBuffer()).toEqual(prior);
    expect((await readdir(dir)).sort()).toEqual(["video.mp4", "音声 sample.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
