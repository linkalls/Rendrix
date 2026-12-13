import { expect, test } from "bun:test";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "../packages/rendrix/src/render";

const engine = process.env.RENDRIX_ENGINE;

test.skipIf(!engine)("a 10-minute 48 kHz WAV renders CPU MP4 and sample-exact cut audio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-long-soundtrack-"));
  try {
    const path = join(dir, "10分ナレーション.wav");
    const wav = join(dir, "cuts.wav");
    const video = join(dir, "cuts.mp4");
    const fps = 29;
    const boundary = (frame: number) => Math.floor(frame * 48000 / fps);
    const late = 600 * fps - 1;
    const sampleCount = boundary(late + 1) + 17;
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + sampleCount * 2, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(48000, 24);
    header.writeUInt32LE(96000, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(sampleCount * 2, 40);
    const first = Buffer.alloc((boundary(4) - boundary(2)) * 2);
    const tail = Buffer.alloc((sampleCount - boundary(late)) * 2);
    for (let i = 0; i < first.length / 2; i++) first.writeInt16LE(10000 + (i % 503), i * 2);
    for (let i = 0; i < tail.length / 2; i++) {
      tail.writeInt16LE(Math.round(18000 * Math.sin(2 * Math.PI * i / 48)), i * 2);
    }
    const source = await open(path, "wx");
    try {
      await source.truncate(44 + sampleCount * 2);
      await source.write(header, 0, header.length, 0);
      await source.write(first, 0, first.length, 44 + boundary(2) * 2);
      await source.write(tail, 0, tail.length, 44 + boundary(late) * 2);
    } finally {
      await source.close();
    }

    const result = await render({
      input: "tests/audio-timeline-fixture.tsx", out: wav, engine,
      renderer: "cpu", audioWav: path, configOverrides: { durationInFrames: late + 3 },
      frameRanges: [{ startFrame: 2, endFrame: 4 }, { startFrame: late, endFrame: late + 2 }],
    });
    expect(result.frames).toBe(4);
    const pcm = Buffer.from(await Bun.file(wav).arrayBuffer()).subarray(44);
    expect(pcm.length).toBe(boundary(4) * 4);
    for (let i = 0; i < pcm.length / 4; i++) {
      const value = i < boundary(2)
        ? first.readInt16LE(Math.min(i, first.length / 2 - 1) * 2)
        : i - boundary(2) < tail.length / 2
          ? tail.readInt16LE((i - boundary(2)) * 2)
          : 0;
      if (pcm.readInt16LE(i * 4) !== value || pcm.readInt16LE(i * 4 + 2) !== value) {
        throw new Error(`Unexpected stereo PCM at output sample ${i}`);
      }
    }

    const videoOptions = {
      input: "tests/audio-timeline-fixture.tsx", out: video, engine,
      renderer: "cpu" as const, audioWav: path, configOverrides: { durationInFrames: late + 3 },
      startFrame: late, endFrame: late + 3,
    };
    await expect(render({ ...videoOptions, separateAudioTo: path })).rejects.toThrow("Output is the audio source");
    const exportResult = await render(videoOptions);
    expect(exportResult.probe.streams.map((s: { codec_name: string }) => s.codec_name)).toEqual(["h264", "aac"]);
    const decoder = Bun.spawn([
      process.env.RENDRIX_FFMPEG || "ffmpeg",
      "-v", "error", "-i", video, "-map", "0:a:0", "-f", "s16le", "pipe:1",
    ], { stdout: "pipe", stderr: "inherit" });
    const audio = Buffer.from(await new Response(decoder.stdout).arrayBuffer());
    expect(await decoder.exited).toBe(0);
    expect(audio.length).toBeGreaterThanOrEqual(boundary(3) * 4 - 16);
    const meanAbs = (from: number, to: number) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += Math.abs(audio.readInt16LE(i * 4));
      return sum / (to - from);
    };
    expect(meanAbs(256, 1300)).toBeGreaterThan(8000);
    expect(meanAbs(2900, 4200)).toBeLessThan(1500);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);
