import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { createWavLoopEnd } from "../packages/rendrix/src/remotion-wav-loop";

const engine = process.env.RENDRIX_ENGINE;
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));

function wav(samples: number, rate = 48_000, channels = 1) {
  const stride = 2 * channels;
  // Include an odd-sized metadata chunk before the data and a padding byte.
  const b = Buffer.alloc(54 + samples * stride);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * stride, 28);
  b.writeUInt16LE(stride, 32);
  b.writeUInt16LE(16, 34);
  b.write("JUNK", 36);
  b.writeUInt32LE(1, 40);
  b.write("data", 46);
  b.writeUInt32LE(samples * stride, 50);
  for (let s = 0; s < samples; s++) {
    for (let ch = 0; ch < channels; ch++) {
      b.writeInt16LE(Math.round(8_000 * Math.sin(2 * Math.PI * s / (64 + 16 * ch))), 54 + stride * s + 2 * ch);
    }
  }
  return b;
}

test("natural WAV loop accepts only a complete frame-aligned PCM16 source", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-wav-loop-"));
  try {
    await Bun.write(join(dir, "声.wav"), wav(19_200));
    await Bun.write(join(dir, "fraction.wav"), wav(19_201));
    await Bun.write(join(dir, "cd.wav"), wav(17_640, 44_100));
    await Bun.write(join(dir, "cd-unaligned.wav"), wav(19_200, 44_100));
    await Bun.write(join(dir, "mix-unaligned.wav"), wav(900, 44_100)); // 1 frame at 49 fps, but not a mixer sample.
    await Bun.write(join(dir, "trim-unaligned.wav"), wav(1_470, 44_100)); // 4 frames at 120 fps, odd trims split a source sample.
    await Bun.write(join(dir, "mix-trim-unaligned.wav"), wav(44_100, 44_100)); // 49 frames, but a 1-frame trim splits a mixer sample.
    await Bun.write(join(dir, "wrong-rate.wav"), wav(12_800, 32_000));
    await Bun.write(join(dir, "truncated.wav"), wav(19_200).subarray(0, 120));
    const end = createWavLoopEnd(dir);
    expect(end("声.wav", 30, 3)).toBe(12);
    expect(end(pathToFileURL(join(dir, "声.wav")).href, 25, 0)).toBe(10);
    expect(end("声.wav", 30, 12)).toBeUndefined();
    expect(end("声.wav", 29, 0)).toBeUndefined();
    expect(end("声.wav", 35, 1)).toBeUndefined();
    expect(end("fraction.wav", 30, 0)).toBeUndefined();
    expect(end("cd.wav", 30, 3)).toBe(12);
    expect(end("cd-unaligned.wav", 30, 0)).toBeUndefined();
    expect(end("mix-unaligned.wav", 49, 0)).toBeUndefined();
    expect(end("trim-unaligned.wav", 120, 2)).toBe(4);
    expect(end("trim-unaligned.wav", 120, 1)).toBeUndefined();
    expect(end("mix-trim-unaligned.wav", 49, 0)).toBe(49);
    expect(end("mix-trim-unaligned.wav", 49, 1)).toBeUndefined();
    expect(end("wrong-rate.wav", 30, 0)).toBeUndefined();
    expect(end("cd.wav", 30, 0.5)).toBeUndefined();
    expect(end("truncated.wav", 30, 0)).toBeUndefined();
    expect(() => end("https://example.invalid/voice.wav", 30, 0)).toThrow("local");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!engine)("scoped audio aliases render the exact same PCM with natural and explicit loop bounds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-wav-loop-native-"));
  try {
    const assets = join(dir, "public");
    const source = join(assets, "声 test.wav");
    const input = join(dir, "input.jsx");
    const out = join(dir, "result.wav");
    await mkdir(assets);
    const entry = (legacy: boolean, rate: number, trim: string) => `
      import React from "react";
      import { Html5Audio, Composition, Sequence, registerRoot, staticFile } from "remotion";
      import { Audio } from "@remotion/media";
      const Track = ${legacy ? "Html5Audio" : "Audio"};
      const Scene = () => <Sequence from={2} durationInFrames={20}>
        <Track src={${legacy ? 'staticFile("声 test.wav")' : '"public/声 test.wav"'}}
          trimBefore={3} loop playbackRate={${rate}} ${trim} volume={f => f < 2 ? 0.5 : 0} />
      </Sequence>;
      registerRoot(() => <Composition id="Loop" component={Scene} width={32} height={24}
        fps={30} durationInFrames={24} />);
    `;
    const run = async () => {
      const child = Bun.spawn([process.execPath, cli, "render", input, "--remotion-entry",
        "--composition", "Loop", "--renderer", "cpu", "--out", out],
      { stdout: "pipe", stderr: "pipe", env: { ...process.env, RENDRIX_ENGINE: engine } });
      const [, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (exit) throw new Error(stderr);
      const pcm = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
        "-map", "0:a:0", "-f", "s16le", "-c:a", "pcm_s16le", "pipe:1"]);
      if (pcm.exitCode) throw new Error(pcm.stderr.toString());
      return pcm.stdout;
    };
    for (const [legacy, rate, cycle, samples, sampleRate, channels] of [
      [true, 1, 9, 19_200, 48_000, 1],
      [false, 1.5, 6, 19_200, 48_000, 1],
      [true, 1, 9, 17_640, 44_100, 1],
      [false, 1.5, 6, 17_640, 44_100, 2],
    ] as const) {
      await Bun.write(source, wav(samples, sampleRate, channels));
      await Bun.write(input, entry(legacy, rate, "trimAfter={12}"));
      const explicit = await run();
      await Bun.write(input, entry(legacy, rate, ""));
      expect((await checkCompatibility(input)).issues).toEqual([]);
      const natural = await run();
      expect(natural.length).toBe(24 * 1600 * 4); // 48 kHz PCM16, stereo.
      expect(natural.equals(explicit)).toBe(true);
      const peak = (frame: number) => {
        let max = 0;
        for (let i = frame * 6400; i < (frame + 1) * 6400; i += 2) max = Math.max(max, Math.abs(natural.readInt16LE(i)));
        return max;
      };
      for (const f of [2, 2 + cycle, 2 + 2 * cycle]) expect(peak(f)).toBeGreaterThan(1000);
      for (const f of [0, 4, 4 + cycle, 23]) expect(peak(f)).toBe(0);
    }
    const previous = await Bun.file(out).arrayBuffer();
    await Bun.write(source, wav(19_201));
    await expect(run()).rejects.toThrow("frame-aligned PCM16 WAV at 44.1 or 48 kHz");
    expect(await Bun.file(out).arrayBuffer()).toEqual(previous);
    await Bun.write(input, entry(false, 1, 'loopVolumeCurveBehavior="extend"'));
    expect((await run()).length).toBe(24 * 1600 * 4);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60_000);
