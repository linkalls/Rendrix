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

function toneInChannel(channel: 0 | 1, frequency: number) {
  const frames = 11000;
  const header = waveform().subarray(0, 44);
  const wav = Buffer.alloc(44 + frames * 4);
  header.copy(wav);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    wav.writeInt16LE(Math.round(13000 * Math.sin(2 * Math.PI * frequency * i / 48000)), 44 + i * 4 + 2 * channel);
  }
  return wav;
}

test.skipIf(!engine)("overlapping PCM tracks mix on one 29 fps clock with independent gain and silence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-two-tracks-"));
  try {
    const left = join(dir, "左.wav");
    const right = join(dir, "右.wav");
    const out = join(dir, "merged.mp4");
    await Bun.write(left, toneInChannel(0, 970));
    await Bun.write(right, toneInChannel(1, 1530));
    const audioTracks = [
      { path: left, startFrame: 2, durationFrames: 4 },
      { path: right, startFrame: 4, durationFrames: 4, gain: 0.5 },
    ];
    const input = "tests/audio-timeline-fixture.tsx";
    const result = await render({ input, out, renderer: "cpu", engine, audioTracks });
    expect(result.probe.streams[0].nb_read_frames).toBe("10");
    expect(result.probe.streams[1].codec_name).toBe("aac");
    const proc = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
      "-map", "0:a:0", "-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
    const decoded = new DataView(await new Response(proc.stdout).arrayBuffer());
    expect(await proc.exited).toBe(0);
    const power = (from: number, to: number, ch: number) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += decoded.getFloat32(i * 8 + ch * 4, true) ** 2;
      return sum / (to - from);
    };
    const quiet = 0.005;
    for (const ch of [0, 1]) {
      expect(power(200, 2500, ch)).toBeLessThan(quiet);
      expect(power(14200, 15000, ch)).toBeLessThan(quiet);
    }
    expect(power(4100, 5800, 0)).toBeGreaterThan(0.04);
    expect(power(4100, 5800, 1)).toBeLessThan(quiet);
    expect(power(7300, 9000, 0)).toBeGreaterThan(0.04);
    expect(power(7300, 9000, 1)).toBeGreaterThan(0.01);
    expect(power(11100, 12500, 0)).toBeLessThan(quiet);
    expect(power(11100, 12500, 1)).toBeGreaterThan(0.01);
    expect(power(11100, 12500, 1)).toBeLessThan(0.045);

    const prior = await Bun.file(out).arrayBuffer();
    await Bun.write(right, "invalid second track");
    await expect(render({ input, out, renderer: "cpu", engine, audioTracks })).rejects.toThrow();
    await expect(render({ input, out, renderer: "cpu", engine, audioWav: left, audioTracks })).rejects.toThrow("Choose either");
    expect(await Bun.file(out).arrayBuffer()).toEqual(prior);
    expect((await readdir(dir)).sort()).toEqual(["merged.mp4", "右.wav", "左.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
