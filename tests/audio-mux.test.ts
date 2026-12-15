import { test, expect } from "bun:test";
import { mkdtemp, open, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { AudioClip } from "../packages/rendrix/src/index";
import { render, renderLoadedComponent, renderMedia } from "../packages/rendrix/src/render";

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

function toneInChannel(channel: 0 | 1, frequency: number, frames = 11000, rate = 48000) {
  const header = waveform().subarray(0, 44);
  const wav = Buffer.alloc(44 + frames * 4);
  header.copy(wav);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(frames * 4, 40);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 4, 28);
  for (let i = 0; i < frames; i++) {
    wav.writeInt16LE(Math.round(13000 * Math.sin(2 * Math.PI * frequency * i / rate)), 44 + i * 4 + 2 * channel);
  }
  return wav;
}

test.skipIf(!engine)("44.1 kHz WAV imports and mixes on the existing 48 kHz edit clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-wav-input-rate-"));
  try {
    const source = join(dir, "素材 % 441.wav"), right = join(dir, "右.wav"), baseline = join(dir, "reference.wav");
    // 4410 stereo frames are exactly 0.1 s at 44.1 kHz.
    await Bun.write(source, toneInChannel(0, 970, 4410, 44100));
    await Bun.write(right, toneInChannel(1, 1550, 11000));
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    const separate = join(dir, "from-cli.wav"), video = join(dir, "from-cli.mp4");
    const run = (cmd: string[]) => {
      const proc = Bun.spawnSync(cmd);
      if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
      return proc.stdout;
    };
    run([ffmpeg, "-v", "error", "-i", source, "-ar", "48000", "-c:a", "pcm_s16le", baseline]);
    const input = "tests/audio-timeline-fixture.tsx";
    run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, video,
      "--renderer", "cpu", "--audio-wav", source, "--separate-audio-to", separate, "--frames", "0-3"]);
    const decode = (path: string) => run([ffmpeg, "-v", "error", "-i", path, "-f", "s16le", "-"]);
    const cliPcm = decode(separate), expected = decode(baseline);
    expect(cliPcm.length).toBe(Math.floor(4 * 48000 / 29) * 4);
    expect(expected.length).toBe(4800 * 4);
    let delta = 0;
    for (let i = 0; i < expected.length; i += 2)
      delta = Math.max(delta, Math.abs(cliPcm.readInt16LE(i) - expected.readInt16LE(i)));
    expect(delta).toBeLessThanOrEqual(2);
    expect(cliPcm.subarray(expected.length).every(byte => byte === 0)).toBe(true);

    const tracks = [source, baseline];
    const options = { input, renderer: "cpu" as const, engine };
    const mixed = await Promise.all(tracks.map(async (path, i) => {
      const out = join(dir, `mix-${i}.wav`);
      await render({ ...options, out, audioTracks: [
        { path, startFrame: 2, durationFrames: 4, trimSamples: 1200 },
        { path: right, startFrame: 3, durationFrames: 2, gain: .4 },
      ] });
      return decode(out);
    }));
    const a = mixed[0]!, b = mixed[1]!;
    expect(a.length).toBe(b.length);
    delta = 0;
    for (let i = 0; i < a.length; i += 2) delta = Math.max(delta, Math.abs(a.readInt16LE(i) - b.readInt16LE(i)));
    expect(delta).toBeLessThanOrEqual(2);
    const first = Math.floor(2 * 48000 / 29);
    expect(a.subarray(0, first * 4).every(byte => byte === 0)).toBe(true);
    expect(a.subarray(first * 4, (first + 300) * 4).some(byte => byte !== 0)).toBe(true);

    // A one-sample source must not get dropped while priming the resampler.
    for (const rate of [44_100, 96_000] as const) {
      const tiny = join(dir, `short-${rate}.wav`), output = join(dir, `short-output-${rate}.wav`);
      const sample = toneInChannel(0, 970, 1, rate);
      sample.writeInt16LE(12000, 44);
      await Bun.write(tiny, sample);
      await render({ ...options, out: output, endFrame: 1, audioWav: tiny });
      const decoded = decode(output);
      expect(Math.abs(decoded.readInt16LE(0))).toBeGreaterThan(1000);
      expect(decoded.subarray(Math.ceil(48000 / rate) * 4).every(byte => byte === 0)).toBe(true);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 60000);

test.skipIf(!engine)("native render places mono PCM WAV narration on the 48 kHz mix clock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-narration-"));
  try {
    const input = "tests/audio-timeline-fixture.tsx"; // 29 fps, 10 frames.
    const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
    const run = (cmd: string[]) => {
      const proc = Bun.spawnSync(cmd);
      if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
      return proc.stdout;
    };
    const decode = (file: string) => run([ffmpeg, "-v", "error", "-i", file, "-f", "s16le", "pipe:1"]);
    const begin = Math.floor(2 * 48000 / 29);
    const trim = 1200;
    for (const rate of [16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000] as const) {
      const source = join(dir, `声 ${rate}.wav`);
      const reference = join(dir, `ref-${rate}.wav`);
      const mixed = join(dir, `mix-${rate}.wav`);
      run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", `sine=f=997:r=${rate}:d=0.1`, "-ac", "1", "-c:a", "pcm_s16le", source]);
      run([ffmpeg, "-v", "error", "-i", source, "-af", "pan=stereo|c0=c0|c1=c0,aresample=48000", "-c:a", "pcm_s16le", reference]);
      const expected = decode(reference).subarray(trim * 4);
      expect(expected.length).toBe((4800 - trim) * 4);
      await render({ input, out: mixed, renderer: "cpu", engine, audioTracks: [
        { path: source, startFrame: 2, durationFrames: 4, trimSamples: trim },
      ] });
      const pcm = decode(mixed);
      expect(pcm.length).toBe(Math.floor(10 * 48000 / 29) * 4);
      expect(pcm.subarray(0, begin * 4).every(byte => byte === 0)).toBe(true);
      let error = 0;
      for (let i = 0; i < expected.length; i += 2) {
        error = Math.max(error, Math.abs(pcm.readInt16LE(begin * 4 + i) - expected.readInt16LE(i)));
      }
      expect(error).toBeLessThanOrEqual(2);
      expect(pcm.subarray(begin * 4 + expected.length).every(byte => byte === 0)).toBe(true);

      if (rate === 22_050 || rate === 24_000) {
        const video = join(dir, `voice-${rate}.mp4`), separate = join(dir, `voice-${rate}.wav`);
        run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "--out", video,
          "--renderer", "cpu", "--audio-wav", source, "--separate-audio-to", separate, "--frames", "0-3"]);
        const cliPcm = decode(separate), clip = decode(reference);
        expect(cliPcm.length).toBe(Math.floor(4 * 48000 / 29) * 4);
        let delta = 0;
        for (let i = 0; i < clip.length; i += 2)
          delta = Math.max(delta, Math.abs(cliPcm.readInt16LE(i) - clip.readInt16LE(i)));
        expect(delta).toBeLessThanOrEqual(2);
        expect(cliPcm.subarray(clip.length).every(byte => byte === 0)).toBe(true);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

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

test.skipIf(!engine)("WAV source trim and timeline fades shape decoded MP4 audio without shifting the clip", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-clip-envelope-"));
  try {
    const wav = join(dir, "clip.wav");
    const out = join(dir, "clip.mp4");
    const source = toneInChannel(0, 970, 14000);
    const trimSamples = 2200;
    // Give the skipped interval a different channel; testing silence on this
    // channel distinguishes source trimming from merely delaying playback.
    for (let i = 0; i < trimSamples; i++) {
      const slot = 44 + i * 4;
      source.writeInt16LE(source.readInt16LE(slot), slot + 2);
      source.writeInt16LE(0, slot);
    }
    await Bun.write(wav, source);
    const options = { input: "tests/audio-timeline-fixture.tsx", out, renderer: "cpu" as const, engine };
    const track = { path: wav, startFrame: 2, durationFrames: 6, trimSamples, fadeInFrames: 2, fadeOutFrames: 2 };
    await render({ ...options, audioTracks: [track] });
    const decoder = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
      "-map", "0:a:0", "-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
    const pcm = new DataView(await new Response(decoder.stdout).arrayBuffer());
    expect(await decoder.exited).toBe(0);
    const sample = (frame: number) => Math.floor(frame * 48000 / 29);
    const power = (from: number, to: number, channel: number) => {
      let sum = 0;
      const first = sample(from), last = sample(to);
      for (let i = first; i < last; i++) sum += pcm.getFloat32(i * 8 + channel * 4, true) ** 2;
      return sum / (last - first);
    };
    expect(power(0.3, 1.7, 0)).toBeLessThan(0.001);
    expect(power(8.3, 9.7, 0)).toBeLessThan(0.001);
    expect(power(2.1, 4.0, 1)).toBeLessThan(0.001);
    const plateau = power(4.2, 5.8, 0);
    expect(plateau).toBeGreaterThan(0.055);
    expect(power(2.2, 2.7, 0)).toBeLessThan(plateau * 0.20);
    expect(power(3.0, 3.5, 0)).toBeGreaterThan(plateau * 0.20);
    expect(power(6.5, 7.0, 0)).toBeGreaterThan(plateau * 0.20);
    expect(power(7.3, 7.8, 0)).toBeLessThan(plateau * 0.20);
    const prior = await Bun.file(out).arrayBuffer();
    for (const invalid of [{ trimSamples: 14000 }, { trimSamples: 1.25 }, { fadeInFrames: 7 }, { fadeOutFrames: -1 }]) {
      await expect(render({ ...options, audioTracks: [{ ...track, ...invalid }] })).rejects.toThrow();
      expect(await Bun.file(out).arrayBuffer()).toEqual(prior);
    }
    expect((await readdir(dir)).sort()).toEqual(["clip.mp4", "clip.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);

test.skipIf(!engine)("reusing one WAV with separate trims produces the same decoded audio as two copies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-shared-wav-"));
  try {
    const original = join(dir, "声.wav"), copied = join(dir, "別.wav");
    const source = toneInChannel(0, 970, 14000);
    await Bun.write(original, source);
    await Bun.write(copied, source);
    const first = { path: original, startFrame: 1, durationFrames: 4, trimSamples: 512, gain: 0.7 };
    const second = { path: original, startFrame: 3, durationFrames: 4, trimSamples: 3600, gain: 0.2 };
    const base = { input: "tests/audio-timeline-fixture.tsx", renderer: "cpu" as const, engine };
    const decode = async (out: string) => {
      const p = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
        "-map", "0:a:0", "-f", "f32le", "-c:a", "pcm_f32le", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
      const bytes = await new Response(p.stdout).arrayBuffer();
      expect(await p.exited).toBe(0);
      expect(bytes.byteLength).toBeGreaterThan(48000);
      return bytes;
    };
    const shared = join(dir, "shared.mp4"), independent = join(dir, "independent.mp4");
    await render({ ...base, out: shared, audioTracks: [first, second] });
    await render({ ...base, out: independent, audioTracks: [first, { ...second, path: copied }] });
    expect(await decode(shared)).toEqual(await decode(independent));
    const saved = await Bun.file(shared).arrayBuffer();
    await expect(render({ ...base, out: shared, audioTracks: [first, { ...second, trimSamples: 14000 }] })).rejects.toThrow();
    expect(await Bun.file(shared).arrayBuffer()).toEqual(saved);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);

test.skipIf(!engine)("selected MP4 range uses composition-absolute AAC cue positions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-range-"));
  try {
    const path = join(dir, "cue.wav");
    const out = join(dir, "range.mp4");
    await Bun.write(path, toneInChannel(0, 880, 11000));
    const result = await render({
      input: "tests/audio-timeline-fixture.tsx", out, renderer: "cpu", engine,
      startFrame: 2, endFrame: 9,
      audioTracks: [{ path, startFrame: 5, durationFrames: 3 }],
    });
    const [video, audio] = result.probe.streams;
    expect(video.nb_read_frames).toBe("7");
    expect(Number(video.start_time)).toBe(0);
    expect(Number(audio.start_time)).toBe(0);
    const process = Bun.spawn([Bun.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
      "-map", "0:a:0", "-f", "f32le", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
    const pcm = new DataView(await new Response(process.stdout).arrayBuffer());
    expect(await process.exited).toBe(0);
    const power = (from: number, to: number) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += pcm.getFloat32(i * 8, true) ** 2;
      return sum / (to - from);
    };
    expect(power(600, 2400)).toBeLessThan(0.001);
    expect(power(5700, 7900)).toBeGreaterThan(0.04);
    expect(power(10800, 11400)).toBeLessThan(0.001);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!engine)("normalize decodes local FLAC, AAC and MP3 through FFmpeg", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-formats-"));
  const wav = join(dir, "源.wav");
  const ffmpeg = Bun.env.RENDRIX_FFMPEG || "ffmpeg";
  try {
    await Bun.write(wav, toneInChannel(0, 880, 14000));
    for (const [extension, codec] of [["flac", "flac"], ["m4a", "aac"], ["mp3", "libmp3lame"]]) {
      const path = join(dir, `源.${extension}`);
      const out = join(dir, `${extension}.mp4`);
      const fixture = Bun.spawn([ffmpeg, "-v", "error", "-i", wav, "-ar", "32000", "-ac", "1", "-c:a", codec, path],
        { stdout: "ignore", stderr: "inherit" });
      expect(await fixture.exited).toBe(0);
      const result = await render({
        input: "tests/audio-timeline-fixture.tsx", out, renderer: "cpu", engine,
        audioTracks: [{ path, normalize: true }],
      });
      const [, audio] = result.probe.streams;
      expect(audio.sample_rate).toBe("48000");
      expect(audio.channels).toBe(2);
      const decoder = Bun.spawn([ffmpeg, "-v", "error", "-i", out, "-map", "0:a:0", "-f", "f32le", "pipe:1"],
        { stdout: "pipe", stderr: "inherit" });
      const pcm = new DataView(await new Response(decoder.stdout).arrayBuffer());
      expect(await decoder.exited).toBe(0);
      let power = 0;
      for (let i = 2000; i < 4000; i++) power += pcm.getFloat32(i * 8, true) ** 2;
      expect(power / 2000).toBeGreaterThan(0.005);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(!engine)("CLI --muted removes Audio, video sound and an explicit WAV without changing the video", async () => {
  const { mkdir } = await import("node:fs/promises");
  const { resolve } = await import("node:path");
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts/rendrix-muted-"));
  try {
    const av = join(dir, "pattern.mp4");
    const wav = join(dir, "cue.wav");
    await Bun.write(wav, waveform());
    const generator = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error",
      "-f", "lavfi", "-i", "testsrc2=s=64x48:r=30:d=0.4",
      "-f", "lavfi", "-i", "sine=frequency=800:sample_rate=48000:duration=0.4",
      "-c:v", "libx264", "-c:a", "aac", "-shortest", av], { stderr: "inherit" });
    expect(await generator.exited).toBe(0);

    const input = join(dir, "entry.tsx");
    await Bun.write(input, `import {Composition, registerRoot, staticFile, useCurrentFrame} from "remotion";
      import {Audio, Video} from "@remotion/media";
      const Scene = () => <><Video src={staticFile("pattern.mp4")} style={{width:64,height:48}} />
        <Audio src={staticFile("cue.wav")} />
        <div style={{position:"absolute",left:useCurrentFrame()*7,top:0,width:8,height:8,background:"white"}} /></>;
      registerRoot(() => <Composition id="Mute" component={Scene} width={64} height={48} fps={30} durationInFrames={8} />);`);
    async function cli(out: string, rgba: string, extra: string[]) {
      const child = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "render", input,
        "--remotion-entry", "--public-dir", dir, "--composition", "Mute",
        "--frames=2-5", "--renderer", "cpu", "--out", out, "--raw-frames", rgba, ...extra],
        { stdout: "pipe", stderr: "pipe" });
      const [exit, stdout, stderr] = await Promise.all([child.exited,
        new Response(child.stdout).text(), new Response(child.stderr).text()]);
      if (exit !== 0) throw new Error(stderr);
      return JSON.parse(stdout).probe.streams;
    }
    const raw = join(dir, "audible.rgba"), mutedRaw = join(dir, "muted.rgba");
    const audible = await cli(join(dir, "audible.mp4"), raw, []);
    const missingWav = join(dir, "not-read.wav");
    const muted = await cli(join(dir, "muted.mp4"), mutedRaw, ["--muted", "--audio-wav", missingWav]);
    expect(audible.map((s: {codec_name: string}) => s.codec_name)).toEqual(["h264", "aac"]);
    expect(muted.map((s: {codec_name: string}) => s.codec_name)).toEqual(["h264"]);
    expect(muted[0].nb_read_frames).toBe("4");
    const pixels = await Bun.file(mutedRaw).arrayBuffer();
    expect(pixels.byteLength).toBe(64 * 48 * 4 * 4);
    expect(pixels).toEqual(await Bun.file(raw).arrayBuffer());
    expect(new Uint8Array(pixels.slice(0, 64 * 48 * 4))).not.toEqual(new Uint8Array(pixels.slice(64 * 48 * 4, 64 * 48 * 8)));

    const api = await render({ input, out: join(dir, "api.mp4"), engine, renderer: "cpu",
      remotionEntry: true, publicDir: dir, muted: true, audioTracks: [{ path: missingWav }] });
    expect(api.probe.streams.map((s: {codec_name: string}) => s.codec_name)).toEqual(["h264"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(!engine)("audio-only WAV CLI keeps exact cropped stereo samples without a renderer or FFmpeg", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-wav-export-"));
  try {
    const wav = join(dir, "音声 input.wav");
    const out = join(dir, "output.wav");
    const input = "tests/audio-timeline-fixture.tsx";
    const source = waveform();
    await Bun.write(wav, source);
    const env = { ...process.env, RENDRIX_FFMPEG: join(dir, "does-not-exist"),
      RENDRIX_FFPROBE: join(dir, "does-not-exist") };
    const cmd = (args: string[]) => Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts",
      "render", input, out, "--engine", engine!, "--renderer", "gpu", "--codec", "wav",
      "--frames", "1-2", "--audio-wav", wav, ...args], { env });
    const rendered = cmd([]);
    expect(rendered.stderr.toString()).not.toContain("Rendrix failed");
    expect(rendered.exitCode).toBe(0);
    const info = JSON.parse(rendered.stdout.toString());
    expect(info.backend).toBe("audio");
    expect(info.frames).toBe(2);
    const start = Math.floor(48_000 / 29);
    const end = Math.floor(3 * 48_000 / 29);
    expect(info.samples).toBe(end - start);
    const result = Buffer.from(await Bun.file(out).arrayBuffer());
    expect(result.toString("ascii", 0, 4)).toBe("RIFF");
    expect(result.readUInt16LE(20)).toBe(1);
    expect(result.readUInt16LE(22)).toBe(2);
    expect(result.readUInt32LE(24)).toBe(48_000);
    expect(result.readUInt16LE(34)).toBe(16);
    expect(result.readUInt32LE(40)).toBe((end - start) * 4);
    const expected = Buffer.alloc((end - start) * 4);
    source.copy(expected, 0, 44 + start * 4);
    expect(result.subarray(44)).toEqual(expected);
    const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error", "-show_streams", "-of", "json", out]);
    expect(probe.exitCode).toBe(0);
    const streams = JSON.parse(probe.stdout.toString()).streams;
    expect(streams).toHaveLength(1);
    expect(streams[0].codec_name).toBe("pcm_s16le");
    expect(streams[0].duration_ts).toBe(end - start);
    expect(cmd(["--no-overwrite"]).exitCode).not.toBe(0);
    expect(Buffer.from(await Bun.file(out).arrayBuffer())).toEqual(result);
    await expect(render({ input, out: wav, engine, audioWav: wav })).rejects.toThrow();
    expect(Buffer.from(await Bun.file(wav).arrayBuffer())).toEqual(source);
    const controller = new AbortController();
    await expect(render({ input, out, engine, audioWav: wav, signal: controller.signal,
      onProgress: () => controller.abort(new Error("cancel WAV")) })).rejects.toThrow("cancel WAV");
    expect(Buffer.from(await Bun.file(out).arrayBuffer())).toEqual(result);
    expect((await readdir(dir)).sort()).toEqual(["output.wav", "音声 input.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function pcm24Header(frames: number, channels: 1 | 2, rate: number) {
  const header = waveform().subarray(0, 44);
  const align = channels * 3, dataBytes = frames * align;
  header.writeUInt32LE(36 + dataBytes + (dataBytes & 1), 4);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * align, 28);
  header.writeUInt16LE(align, 32);
  header.writeUInt16LE(24, 34);
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

test.skipIf(!engine)("native CLI reads the requested excerpt of a 24-bit WAV beyond the buffered input limit without FFmpeg", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-native-24bit-window-"));
  try {
    const wav = join(dir, "高音質の音声.wav"), out = join(dir, "excerpt.wav");
    const frame = 7200;
    const start = Math.floor(frame * 48_000 / 29);
    const end = Math.floor((frame + 1) * 48_000 / 29);
    const samples = end - start;
    // Use one frame of data at the end of a long WAV, beyond 32 MiB.
    const payload = Buffer.alloc(samples * 3), expected = Buffer.alloc(samples * 4);
    for (let i = 0; i < samples; i++) {
      const value = i % 2 === 0 ? 16_384 : -16_384;
      payload.writeIntLE(value * 256, i * 3, 3);
      expected.writeInt16LE(value, i * 4);
      expected.writeInt16LE(value, i * 4 + 2);
    }
    expect(start * 3).toBeGreaterThan(32 * 1024 * 1024);
    const file = await open(wav, "w");
    try {
      await file.write(pcm24Header(end, 1, 48_000), 0, 44, 0);
      await file.write(payload, 0, payload.length, 44 + start * 3);
      await file.truncate(44 + end * 3 + (end & 1));
    } finally { await file.close(); }
    const result = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render",
      "tests/audio-timeline-fixture.tsx", out, "--engine", engine!, "--codec", "wav",
      "--duration", String(frame + 1), "--frames", `${frame}-${frame}`, "--audio-wav", wav],
    { env: { ...process.env, RENDRIX_FFMPEG: join(dir, "no-ffmpeg"), RENDRIX_FFPROBE: join(dir, "no-ffprobe") } });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    expect(JSON.parse(result.stdout.toString())).toMatchObject({ frames: 1, samples, backend: "audio" });
    const actual = Buffer.from(await Bun.file(out).arrayBuffer());
    expect(actual.readUInt16LE(34)).toBe(16);
    expect(actual.subarray(44)).toEqual(expected);
    console.log("Verified long PCM24 WAV range is sample exact without FFmpeg");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!engine)("native audio mix resamples a 24-bit stereo WAV from 96 kHz without changing channel placement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-native-24bit-resample-"));
  try {
    const wav = join(dir, "stereo.wav"), out = join(dir, "mix.wav");
    const frames = 480, pcm = Buffer.alloc(frames * 6);
    for (let i = 0; i < frames; i++) {
      pcm.writeIntLE(0x480000, i * 6, 3);
      pcm.writeIntLE(-0x200000, i * 6 + 3, 3);
    }
    await Bun.write(wav, Buffer.concat([pcm24Header(frames, 2, 96_000), pcm]));
    await render({ input: "tests/audio-timeline-fixture.tsx", out, engine, frames: 1,
      audioTracks: [{ path: wav, startFrame: 0 }] });
    const mix = Buffer.from(await Bun.file(out).arrayBuffer()).subarray(44);
    for (let i = 40; i < 200; i++) {
      expect(Math.abs(mix.readInt16LE(i * 4) - 18432)).toBeLessThanOrEqual(4);
      expect(Math.abs(mix.readInt16LE(i * 4 + 2) + 8192)).toBeLessThanOrEqual(4);
    }
    expect(mix.subarray(240 * 4).every(byte => byte === 0)).toBe(true);
    console.log("Verified 96 kHz PCM24 stereo resampling on the native mix clock");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!engine)("audio-only WAV mixes scheduled tracks and can export silence without opening sources", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-wav-mix-"));
  try {
    const sound = join(dir, "sample.wav");
    const out = join(dir, "mix.wav");
    const input = "tests/audio-timeline-fixture.tsx";
    const source = waveform();
    await Bun.write(sound, source);
    await render({ input, out, engine, frames: 5,
      audioTracks: [{ path: sound, startFrame: 1, gain: 0.25 }, { path: sound, startFrame: 1, gain: 0.75 }] });
    const mixed = Buffer.from(await Bun.file(out).arrayBuffer()).subarray(44);
    const offset = Math.floor(48_000 / 29) * 4;
    const expected = Buffer.alloc(Math.floor(5 * 48_000 / 29) * 4);
    source.copy(expected, offset, 44);
    expect(mixed).toEqual(expected);
    await renderLoadedComponent({ input, out, engine },
      () => createElement(AudioClip, { src: sound, from: 1, durationInFrames: 4 }),
      { width: 320, height: 180, fps: 29, durationInFrames: 5 });
    expect(Buffer.from(await Bun.file(out).arrayBuffer()).subarray(44)).toEqual(expected);
    await render({ input, out, engine, frames: 5, muted: true, audioWav: join(dir, "missing.wav") });
    const silence = Buffer.from(await Bun.file(out).arrayBuffer()).subarray(44);
    expect(silence).toEqual(Buffer.alloc(expected.length));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!engine)("audio-only MP3, ADTS AAC and M4A export one audible stream without drawing frames", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-compressed-audio-"));
  try {
    const source = join(dir, "音声 input.wav");
    const input = "tests/audio-timeline-fixture.tsx";
    const tone = waveform();
    const padded = Buffer.alloc(tone.length + 2400 * 4);
    tone.copy(padded, 0, 0, 44);
    tone.copy(padded, 44 + 2400 * 4, 44);
    padded.writeUInt32LE(padded.length - 8, 4);
    padded.writeUInt32LE(padded.length - 44, 40);
    await Bun.write(source, padded);
    const check = (name: string, args: string[]) => {
      const run = Bun.spawnSync([name, ...args]);
      if (run.exitCode !== 0) throw new Error(run.stderr.toString());
      return Buffer.from(run.stdout);
    };
    for (const [extension, codec, container] of [
      ["mp3", "mp3", "mp3"], ["aac", "aac", "aac"], ["m4a", "aac", "m4a"],
    ] as const) {
      const out = join(dir, `音声 output.${extension}`);
      const result = JSON.parse(check(process.execPath, [
        "packages/rendrix/src/cli.ts", "render", input, out, "--engine", engine!,
        "--renderer", "gpu", "--codec", codec, "--frames", "1-5", "--audio-wav", source,
      ]).toString());
      const sampleCount = Math.floor(6 * 48_000 / 29) - Math.floor(48_000 / 29);
      expect(result.backend).toBe("audio");
      expect(result.samples).toBe(sampleCount);
      const probe = JSON.parse(check(process.env.RENDRIX_FFPROBE || "ffprobe", [
        "-v", "error", "-show_streams", "-show_format", "-of", "json", out,
      ]).toString());
      expect(probe.streams).toHaveLength(1);
      expect(probe.streams[0]).toMatchObject({
        codec_type: "audio", codec_name: codec, sample_rate: "48000", channels: 2,
      });
      expect(probe.format.format_name.split(",")).toContain(container);
      const decoded = check(process.env.RENDRIX_FFMPEG || "ffmpeg", [
        "-v", "error", "-i", out, "-map", "0:a:0", "-f", "s16le", "pipe:1",
      ]);
      expect(decoded.length / 4).toBeGreaterThanOrEqual(sampleCount - 64);
      expect(decoded.length / 4).toBeLessThan(sampleCount + 4096);
      const power = (start: number, end: number) => {
        let sum = 0;
        for (let i = start; i < end; i++) sum += (decoded.readInt16LE(i * 4) / 32768) ** 2;
        return sum / (end - start);
      };
      // The cropped fixture opens with silence, then a real tone, then silence.
      // A broad middle window remains audible despite ADTS encoder delay.
      expect(power(0, 350)).toBeLessThan(0.001);
      expect(power(3150, 3500)).toBeGreaterThan(0.01);
      expect(power(5600, 6300)).toBeLessThan(0.001);
      const original = await Bun.file(out).arrayBuffer();
      await expect(render({ input, out, engine, overwrite: false })).rejects.toThrow();
      expect(await Bun.file(out).arrayBuffer()).toEqual(original);
    }
    const mismatch = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render",
      input, join(dir, "wrong.wav"), "--codec", "mp3"]);
    expect(mismatch.exitCode).not.toBe(0);
    expect(mismatch.stderr.toString()).toContain("must match the audio output filename");
    expect((await readdir(dir)).sort()).toEqual([
      "音声 input.wav", "音声 output.aac", "音声 output.m4a", "音声 output.mp3",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);

test.skipIf(!engine)("scoped Html5Audio source duration limits decoded WAV to the selected frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-html5-audio-"));
  try {
    const source = waveform();
    await Bun.write(join(dir, "cue.wav"), source);
    const input = join(dir, "entry.tsx"), out = join(dir, "out.wav");
    await Bun.write(input, `import {Composition, Html5Audio, Sequence, registerRoot, staticFile} from "remotion";
      const Scene = () => <Sequence from={1}><Html5Audio src={staticFile("cue.wav")}
        trimBefore={1} durationInFrames={1} trimAfter={3} /></Sequence>;
      registerRoot(() => <Composition id="Audio" component={Scene} width={64} height={48} fps={30} durationInFrames={4} />);`);
    await render({input, out, engine, remotionEntry:true, publicDir:dir});
    const pcm = Buffer.from(await Bun.file(out).arrayBuffer()).subarray(44);
    const expected = Buffer.alloc(4 * 1600 * 4);
    source.copy(expected, 1600 * 4, 44 + 1600 * 4, 44 + 3200 * 4);
    expect(pcm).toEqual(expected);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(!engine)("WebM CLI exports cropped VP9 with exact-length audible stereo Opus", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webm-"));
  try {
    const wav = join(dir, "音声.wav");
    const out = join(dir, "result.WEBM");
    await Bun.write(wav, waveform());
    const input = "tests/audio-timeline-fixture.tsx";
    const invoked = Bun.spawn([process.execPath, "packages/rendrix/src/cli.ts", "render",
      input, out, "--codec", "vp9", "--crf", "35", "--renderer", "cpu", "--frames", "1-5",
      "--audio-wav", wav], { stdout: "pipe", stderr: "pipe" });
    const [stdout, error, status] = await Promise.all([
      new Response(invoked.stdout).text(), new Response(invoked.stderr).text(), invoked.exited,
    ]);
    if (status !== 0) throw new Error(error);
    const result = JSON.parse(stdout);
    expect(result.encoder).toBe("libvpx-vp9");
    expect(result.probe.format.format_name.split(",")).toContain("webm");
    expect(result.probe.streams).toHaveLength(2);
    expect(result.probe.streams[0]).toMatchObject({
      codec_type: "video", codec_name: "vp9", width: 320, height: 180, r_frame_rate: "29/1", nb_read_frames: "5",
    });
    expect(result.probe.streams[1]).toMatchObject({
      codec_type: "audio", codec_name: "opus", sample_rate: "48000", channels: 2,
    });
    const original = Buffer.from(await Bun.file(out).arrayBuffer());
    expect(original.readUInt32BE()).toBe(0x1a45dfa3);
    const decoder = Bun.spawn([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
      "-map", "0:a:0", "-f", "f32le", "pipe:1"], { stdout: "pipe", stderr: "inherit" });
    const decoded = new DataView(await new Response(decoder.stdout).arrayBuffer());
    expect(await decoder.exited).toBe(0);
    expect(decoded.byteLength / 8).toBe(Math.floor(6 * 48_000 / 29) - Math.floor(48_000 / 29));
    let signal = 0, tail = 0;
    for (let i = 100; i < 1000; i++) signal += decoded.getFloat32(i * 8, true) ** 2;
    for (let i = 6500; i < 7400; i++) tail += decoded.getFloat32(i * 8, true) ** 2;
    expect(signal / 900).toBeGreaterThan(0.02);
    expect(tail / 900).toBeLessThan(0.001);
    await expect(render({ input, out, engine, overwrite: false })).rejects.toThrow();
    expect(Buffer.from(await Bun.file(out).arrayBuffer()).equals(original)).toBe(true);
    expect((await readdir(dir)).sort()).toEqual(["result.WEBM", "音声.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!engine)("WebM supports scene audio, mute and encoder-specific validation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-webm-scene-audio-"));
  try {
    const wav = join(dir, "sound.wav");
    const out = join(dir, "mixed.webm");
    const mutedOut = join(dir, "silent.webm");
    const input = "tests/audio-timeline-fixture.tsx";
    await Bun.write(wav, waveform());
    const Component = () => createElement(AudioClip, { src: wav, from: 1, durationInFrames: 4 });
    const config = { width: 320, height: 180, fps: 29, durationInFrames: 7 };
    const mixed = await renderLoadedComponent({ input, out, engine, renderer: "cpu" }, Component, config);
    expect(mixed.probe.streams[1].codec_name).toBe("opus");
    const silent = await renderLoadedComponent({ input, out: mutedOut, engine, muted: true, renderer: "cpu" }, Component, config);
    expect(silent.probe.streams).toHaveLength(1);
    expect(silent.probe.streams[0]).toMatchObject({ codec_name: "vp9", nb_read_frames: "7" });
    for (const [extra, message] of [
      [{ encoder: "libx264" }, "WebM output requires libvpx-vp9"],
      [{ x264Preset: "fast" }, "WebM output does not accept an x264 preset"],
      [{ crf: 64 }, "0 to 63"],
      [{ out: join(dir, "wrong.mp4"), encoder: "libvpx-vp9" }, "requires a .webm output filename"],
    ] as const) {
      await expect(render({ input, out, engine, ...extra })).rejects.toThrow(message);
    }
    const mismatch = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render", input,
      join(dir, "wrong.mp4"), "--codec", "vp9"]);
    expect(mismatch.exitCode).not.toBe(0);
    expect(mismatch.stderr.toString()).toContain("requires a .webm output filename");
    expect((await readdir(dir)).sort()).toEqual(["mixed.webm", "silent.webm", "sound.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

test.skipIf(!engine)("audio bitrate changes decoded AAC, Opus and MP3 outputs without changing video", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-bitrate-"));
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const run = async (args: string[]) => {
    const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(err);
    return Buffer.from(out);
  };
  const codecAndBytes = async (path: string, codec: string) => {
    const info = JSON.parse((await run([ffprobe, "-v", "error", "-select_streams", "a:0",
      "-show_entries", "stream=codec_name,sample_rate,channels:packet=size", "-of", "json", path])).toString());
    expect(info.streams).toEqual([{ codec_name: codec, sample_rate: "48000", channels: 2 }]);
    expect(info.packets.length).toBeGreaterThan(50);
    const decoded = await run([ffmpeg, "-v", "error", "-i", path, "-map", "0:a:0", "-f", "s16le", "pipe:1"]);
    expect(decoded.length).toBeGreaterThan(350000);
    expect(decoded.some(b => b !== 0)).toBe(true);
    return (info.packets as { size: string }[]).reduce((sum, p) => sum + Number(p.size), 0);
  };
  const streamHash = async (path: string, stream: "a" | "v") =>
    (await run([ffmpeg, "-v", "error", "-i", path, "-map", `0:${stream}:0`,
      "-c", "copy", "-f", "hash", "-hash", "sha256", "pipe:1"])).toString();
  try {
    const input = "tests/audio-timeline-fixture.tsx";
    const source = join(dir, "source.wav");
    await run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "anoisesrc=c=pink:a=0.6:r=48000:d=2:s=42",
      "-ac", "2", "-c:a", "pcm_s16le", source]);
    const options = { input, renderer: "cpu" as const, engine, audioWav: source, configOverrides: { durationInFrames: 60 } };
    const mp4 = join(dir, "low.mp4"), prior = join(dir, "default.mp4"), explicit = join(dir, "explicit.mp4");
    await run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "--out", mp4,
      "--renderer", "cpu", "--duration", "60", "--audio-wav", source, "--audio-bitrate", "64.001K"]);
    for (const [out, audioBitrate] of [[prior, undefined], [explicit, "192000"]] as const) {
      await render({ ...options, out, audioBitrate });
    }
    expect(await codecAndBytes(prior, "aac")).toBeGreaterThan((await codecAndBytes(mp4, "aac")) * 1.6);
    expect(await streamHash(prior, "a")).toBe(await streamHash(explicit, "a"));
    expect(await streamHash(prior, "v")).toBe(await streamHash(mp4, "v"));

    // Composition-local clips use a different native mux path than an external WAV.
    const Component = () => createElement(AudioClip, { src: source, from: 0, durationInFrames: 60 });
    const config = { width: 64, height: 48, fps: 30, durationInFrames: 60 };
    for (const [extension, codec, low, high] of [
      ["webm", "opus", "48k", "160k"],
      ["m4a", "aac", "0.064M", "192k"],
      ["mp3", "mp3", "64k", "192k"],
    ] as const) {
      const encodes: number[] = [];
      for (const audioBitrate of [low, high]) {
        const out = join(dir, `${audioBitrate}.${extension}`);
        await renderLoadedComponent({ input, out, renderer: "cpu", engine, audioBitrate }, Component, config);
        encodes.push(await codecAndBytes(out, codec));
      }
      expect(encodes[1]!).toBeGreaterThan(encodes[0]! * 1.6);
    }
    const silent = join(dir, "silent.mp4");
    const silentResult = await renderLoadedComponent({ input, out: silent, renderer: "cpu", engine, audioBitrate: "64k" },
      () => createElement("div"), { ...config, durationInFrames: 2 });
    expect(silentResult.probe.streams.length).toBe(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);

test("audio bitrate rejects unsupported formats, muted video and malformed values", async () => {
  const input = "tests/audio-timeline-fixture.tsx";
  for (const out of ["no.wav", "no.mov", "no.gif"]) {
    await expect(render({ input, out, audioBitrate: "128k" })).rejects.toThrow("requires compressed audio");
  }
  await expect(render({ input, out: "no.mp4", muted: true, audioBitrate: "128k" })).rejects.toThrow("requires compressed audio");
  for (const audioBitrate of ["0", "4k", "1M", "128 kbps", "-128k", "9e4", "128ki", "8.0001k"]) {
    await expect(render({ input, out: "no.mp4", audioBitrate })).rejects.toThrow("8k to 512k");
  }
  await expect(render({ input, out: "no.mp3", audioBitrate: "99k" })).rejects.toThrow("MP3 requires a standard");
});

test.skipIf(!engine)("forced tracks add only silence for the selected range in MP4, WebM and MOV", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-force-audio-"));
  const input = "tests/audio-timeline-fixture.tsx";
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const run = async (args: string[]) => {
    const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(err);
    return Buffer.from(out);
  };
  const hash = async (path: string, stream: string) => (await run([ffmpeg, "-v", "error", "-i", path,
    "-map", stream, "-c", "copy", "-f", "hash", "-hash", "sha256", "pipe:1"])).toString();
  const base = { input, renderer: "cpu" as const, engine, startFrame: 2, endFrame: 7 };
  try {
    const expectedSamples = Math.floor(7 * 48000 / 29) - Math.floor(2 * 48000 / 29);
    for (const [ext, audioCodec] of [["mp4", "aac"], ["webm", "opus"], ["mov", "pcm_s16le"]] as const) {
      const forced = join(dir, `forced.${ext}`), plain = join(dir, `plain.${ext}`);
      const without = await render({ ...base, out: plain });
      expect(without.probe.streams).toHaveLength(1);
      const withAudio = ext === "mp4" ? JSON.parse((await run([process.execPath,
        "packages/rendrix/src/cli.ts", "render", input, "--out", forced, "--frames", "2-6",
        "--enforce-audio-track", "--audio-bitrate", "64k", "--renderer", "cpu"])).toString())
        : await render({ ...base, out: forced, enforceAudioTrack: true });
      expect(withAudio.probe.streams).toHaveLength(2);
      expect(withAudio.probe.streams[0]).toMatchObject({ codec_type: "video", nb_read_frames: "5" });
      expect(withAudio.probe.streams[1]).toMatchObject({ codec_name: audioCodec, codec_type: "audio", sample_rate: "48000", channels: 2 });
      const pcm = await run([ffmpeg, "-v", "error", "-i", forced, "-map", "0:a:0", "-f", "s16le", "pipe:1"]);
      const decoded = pcm.length / 4;
      if (ext === "mp4") {
        // AAC's final packet can have up to 1023 samples of codec padding.
        expect(Math.abs(decoded - expectedSamples)).toBeLessThan(1024);
      } else {
        expect(decoded).toBe(expectedSamples);
      }
      expect(pcm.every(value => value === 0)).toBe(true);
      expect(await hash(forced, "0:v:0")).toBe(await hash(plain, "0:v:0"));
    }

    const source = join(dir, "sound.wav");
    await Bun.write(source, toneInChannel(0, 970, 16000));
    const external = join(dir, "external.mp4"), preserved = join(dir, "preserved.mp4");
    await render({ ...base, out: external, audioWav: source });
    await render({ ...base, out: preserved, audioWav: source, enforceAudioTrack: true });
    expect(await hash(external, "0:a:0")).toBe(await hash(preserved, "0:a:0"));

    const muted = await render({ ...base, out: join(dir, "muted.mp4"), muted: true,
      audioWav: join(dir, "missing.wav"), enforceAudioTrack: true });
    expect(muted.probe.streams).toHaveLength(1);
    const wav = await render({ ...base, out: join(dir, "still-silent.wav"), enforceAudioTrack: true });
    expect(wav.samples).toBe(expectedSamples);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);

test("GIF refuses a forced audio stream", async () => {
  await expect(render({ input: "tests/fixture.tsx", out: "not-written.gif", enforceAudioTrack: true }))
    .rejects.toThrow("GIF cannot contain an audio track");
});

test.skipIf(!engine)("explicit AAC in ProRes and MP3 in H.264 keep the video and the cropped soundtrack", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-codec-"));
  const input = "tests/audio-timeline-fixture.tsx";
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const run = async (args: string[]) => {
    const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(err);
    return Buffer.from(out);
  };
  const hash = async (file: string, stream: string) => (await run([ffmpeg, "-v", "error", "-i", file,
    "-map", stream, "-c", "copy", "-f", "hash", "-hash", "sha256", "pipe:1"])).toString();
  const audioWav = join(dir, "source.wav");
  try {
    await Bun.write(audioWav, toneInChannel(0, 970, 16000));
    const base = { input, renderer: "cpu" as const, engine, audioWav, startFrame: 2, endFrame: 7 };
    const aac = join(dir, "edit-aac.mov"), pcm = join(dir, "edit-pcm.mov");
    const mp3 = join(dir, "delivery-mp3.mp4"), avcAac = join(dir, "delivery-default.mp4");
    const cli = await run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "--out", aac,
      "--renderer", "cpu", "--frames", "2-6", "--codec", "prores", "--prores-profile", "4444",
      "--audio-wav", audioWav, "--audio-codec", "aac", "--audio-bitrate", "128k"]);
    const proresAac = JSON.parse(cli.toString()).probe.streams;
    expect(proresAac[0]).toMatchObject({ codec_name: "prores", codec_tag_string: "ap4h", nb_read_frames: "5" });
    expect(proresAac[1]).toMatchObject({ codec_name: "aac", channels: 2, start_time: "0.000000" });

    const proresPcm = (await render({ ...base, out: pcm, proResProfile: "4444", audioCodec: "pcm-16" })).probe.streams;
    expect(proresPcm[1]).toMatchObject({ codec_name: "pcm_s16le", channels: 2 });
    expect(await hash(aac, "0:v:0")).toBe(await hash(pcm, "0:v:0"));

    const explicitMp3 = (await render({ ...base, out: mp3, audioCodec: "mp3", audioBitrate: "128k" })).probe.streams;
    const defaultMp4 = (await render({ ...base, out: avcAac })).probe.streams;
    expect(explicitMp3[0]).toMatchObject({ codec_name: "h264", nb_read_frames: "5" });
    expect(explicitMp3[1]).toMatchObject({ codec_name: "mp3", channels: 2, start_time: "0.000000" });
    expect(defaultMp4[1]).toMatchObject({ codec_name: "aac", channels: 2 });
    expect(await hash(mp3, "0:v:0")).toBe(await hash(avcAac, "0:v:0"));
    for (const file of [aac, mp3]) {
      const decoded = await run([ffmpeg, "-v", "error", "-i", file, "-map", "0:a:0", "-f", "s16le", "pipe:1"]);
      expect(Math.abs(decoded.length / 4 - 5 * 48000 / 29)).toBeLessThan(1152);
      let left = 0, right = 0;
      for (let i = 1200; i < 3200; i++) {
        left += (decoded.readInt16LE(i * 4) / 32768) ** 2;
        right += (decoded.readInt16LE(i * 4 + 2) / 32768) ** 2;
      }
      expect(left / 2000).toBeGreaterThan(.04);
      expect(right / 2000).toBeLessThan(.001);
    }

    const silent = join(dir, "compat.mp4");
    const forced = await render({ ...base, out: silent, audioWav: undefined, enforceAudioTrack: true, audioCodec: "mp3" });
    expect(forced.probe.streams[1].codec_name).toBe("mp3");
    const muted = await render({ ...base, out: join(dir, "muted.mov"), muted: true, audioCodec: "aac", enforceAudioTrack: true });
    expect(muted.probe.streams).toHaveLength(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);

test.skipIf(!engine)("native H.264 and H.265 MP4 preserve exact PCM16 samples after a nonzero cut", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-mp4-pcm-"));
  const input = "tests/audio-timeline-fixture.tsx";
  const audioWav = join(dir, "source.wav");
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const run = (args: string[]) => {
    const result = Bun.spawnSync(args);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout;
  };
  const hashVideo = (file: string) => run([ffmpeg, "-v", "error", "-i", file, "-map", "0:v:0",
    "-c", "copy", "-f", "hash", "-hash", "sha256", "pipe:1"]).toString();
  const start = Math.floor(2 * 48000 / 29), end = Math.floor(7 * 48000 / 29);
  const source = toneInChannel(0, 970, 16000);
  try {
    await Bun.write(audioWav, source);
    for (const [codec, videoCodec, encoder, tag] of [
      ["h264", "h264", "libx264", "avc1"],
      ["h265", "hevc", "libx265", "hvc1"],
    ] as const) {
      const out = join(dir, `${codec}-pcm.mp4`), plain = join(dir, `${codec}-aac.mp4`);
      const cli = run([process.execPath, "packages/rendrix/src/cli.ts", "render", input, "--out", out,
        "--renderer", "cpu", "--frames", "2-6", "--codec", codec, "--audio-wav", audioWav,
        "--audio-codec", "pcm-16", "--sample-rate", "48000"]);
      const streams = JSON.parse(cli.toString()).probe.streams;
      expect(streams[0]).toMatchObject({ codec_name: videoCodec, nb_read_frames: "5", start_time: "0.000000" });
      expect(streams[1]).toMatchObject({ codec_name: "pcm_s16le", sample_rate: "48000", channels: 2, start_time: "0.000000" });
      // The public report is a subset of FFprobe. Inspect sample entry tags on disk.
      const raw = run([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
        "-show_entries", "stream=codec_tag_string", "-of", "json", out]);
      expect(JSON.parse(raw.toString()).streams.map((stream: { codec_tag_string: string }) => stream.codec_tag_string))
        .toEqual([tag, "ipcm"]);
      expect(run([ffmpeg, "-v", "error", "-i", out, "-map", "0:a:0", "-f", "s16le", "pipe:1"]))
        .toEqual(source.subarray(44 + 4 * start, 44 + 4 * end));
      const aac = await render({ input, out: plain, engine, renderer: "cpu", encoder,
        audioWav, startFrame: 2, endFrame: 7 });
      expect(aac.probe.streams[1]).toMatchObject({ codec_name: "aac" });
      expect(hashVideo(out)).toBe(hashVideo(plain));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test("embedded-audio codec rejects unsupported combinations and invalid bitrate before rendering", async () => {
  const input = "tests/fixture.tsx";
  await expect(render({ input, out: "no.webm", audioCodec: "aac" })).rejects.toThrow("must be opus");
  await expect(render({ input, out: "no.mp4", encoder: "libx265", audioCodec: "mp3" })).rejects.toThrow("must be aac");
  await expect(render({ input, out: "no.mov", audioCodec: "opus" })).rejects.toThrow("must be pcm-16 or aac");
  await expect(render({ input, out: "no.wav", audioCodec: "pcm-16" })).rejects.toThrow("use --codec for audio-only");
  await expect(render({ input, out: "no.mp4", audioCodec: "mp3", audioBitrate: "99k" })).rejects.toThrow("MP3 requires a standard");
  await expect(render({ input, out: "no.mov", audioCodec: "pcm-16", audioBitrate: "128k" })).rejects.toThrow("requires compressed audio");
  await expect(render({ input, out: "no.mp4", audioCodec: "pcm-16", audioBitrate: "128k" })).rejects.toThrow("requires compressed audio");
  await expect(render({ input, out: "no.mp4", encoder: "libx265", audioCodec: "pcm-16", sampleRate: 44100 }))
    .rejects.toThrow("44100 Hz requires AAC or MP3");
});

test.skipIf(!engine)("disjoint range audio follows the source cuts with exact samples, including late scene audio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cut-audio-"));
  const n = 1600; // 48 kHz at 30 fps.
  const source = Buffer.alloc(44 + 6 * n * 4);
  waveform().subarray(0, 44).copy(source);
  source.writeUInt32LE(source.length - 8, 4);
  source.writeUInt32LE(source.length - 44, 40);
  for (let i = 0; i < 6 * n; i++) {
    const frame = Math.floor(i / n);
    const v = (frame + 1) * 750 + (i % 100);
    source.writeInt16LE(v, 44 + 4 * i);
    source.writeInt16LE(-v, 46 + 4 * i);
  }
  const select = [1, 2, 4, 5];
  const segment = (frame: number) => source.subarray(44 + 4 * n * frame, 44 + 4 * n * (frame + 1));
  const wav = join(dir, "input.wav");
  const config = {width: 64, height: 32, fps: 30, durationInFrames: 6};
  const frameRanges = [{startFrame: 4, endFrame: 6}, {startFrame: 1, endFrame: 3}];
  const base = {input: "tests/fixture.tsx", engine, renderer: "cpu" as const, frameRanges};
  const Solid = () => createElement("div", {style: {width: "100%", height: "100%", background: "#369"}});
  const Late = () => [createElement(Solid, {key: "visual"}),
    createElement(AudioClip, {key: "audio", src: wav, from: 4, durationInFrames: 2})];
  try {
    await Bun.write(wav, source);
    for (const [name, Component, expected] of [
      ["external", Solid, Buffer.concat(select.map(segment))],
      ["overlap", Late, (() => {
        const bytes = Buffer.concat(select.map(segment));
        const clip = Buffer.concat([segment(0), segment(1)]);
        for (let i = 0; i < clip.length; i += 2) {
          const dest = 2 * n * 4 + i;
          bytes.writeInt16LE(bytes.readInt16LE(dest) + clip.readInt16LE(i), dest);
        }
        return bytes;
      })()],
    ] as const) {
      const out = join(dir, name + ".mov");
      const result = await renderLoadedComponent({...base, out, audioWav: wav}, Component, config);
      expect(result.probe.streams[0].nb_read_frames).toBe("4");
      expect(result.probe.streams[1].codec_name).toBe("pcm_s16le");
      const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
        "-map", "0:a:0", "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"]);
      if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
      expect(Buffer.from(decoded.stdout)).toEqual(expected);
    }
    const separateAudioTo = join(dir, "cut.wav");
    const result = await renderLoadedComponent({...base, out: join(dir, "cut.mp4"), separateAudioTo}, Late, config);
    expect(result.probe.streams).toHaveLength(1);
    const separate = Buffer.from(await Bun.file(separateAudioTo).arrayBuffer());
    expect(separate.readUInt32LE(40)).toBe(4 * n * 4);
    expect(separate.subarray(44)).toEqual(Buffer.concat([Buffer.alloc(2 * n * 4), segment(0), segment(1)]));
    const audioOnly = join(dir, "cli-cut.wav");
    const cli = Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render", base.input,
      "--out", audioOnly, "--renderer", "cpu", "--engine", engine!, "--audio-wav", wav,
      "--fps", "30", "--duration", "6", "--frames=1-2,4-"]);
    if (cli.exitCode !== 0) throw new Error(cli.stderr.toString());
    const probe = Bun.spawnSync([process.env.RENDRIX_FFPROBE || "ffprobe", "-v", "error",
      "-show_streams", "-of", "json", audioOnly]);
    if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
    const streams = JSON.parse(probe.stdout.toString()).streams;
    expect(streams).toHaveLength(1);
    expect(streams[0]).toMatchObject({codec_type: "audio", codec_name: "pcm_s16le", sample_rate: "48000", channels: 2});
    const cliWav = Buffer.from(await Bun.file(audioOnly).arrayBuffer());
    expect(cliWav.readUInt32LE(40)).toBe(4 * n * 4);
    expect(cliWav.subarray(44)).toEqual(Buffer.concat(select.map(segment)));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 30_000);

test.skipIf(!engine)("29 fps range cuts only correct the outgoing edge, preserving all interior PCM", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-cut-29fps-"));
  const sample = (frame: number) => Math.floor(frame * 48000 / 29);
  const source = Buffer.alloc(44 + 4 * sample(8));
  waveform().subarray(0, 44).copy(source);
  source.writeUInt32LE(source.length - 8, 4);
  source.writeUInt32LE(source.length - 44, 40);
  for (let i = 0; i < sample(8); i++) {
    source.writeInt16LE(i + 1, 44 + 4 * i);
    source.writeInt16LE(-i - 1, 46 + 4 * i);
  }
  const wav = join(dir, "ramp.wav");
  const pcm = (start: number, end: number) => source.subarray(44 + 4 * start, 44 + 4 * end);
  // [1,6) needs one fewer sample and [7,8) needs one more.
  // Splitting contiguous [1,6) into two ranges should not add another cut.
  const first = pcm(sample(1), sample(6) - 1);
  const last = pcm(sample(7), sample(8));
  const expected = Buffer.concat([first, last, last.subarray(-4)]);
  expect(expected.length).toBe(4 * sample(6));
  const frameRanges = [{startFrame: 1, endFrame: 3}, {startFrame: 3, endFrame: 6}, {startFrame: 7, endFrame: 8}];
  const config = {width: 64, height: 32, fps: 29, durationInFrames: 8};
  const Solid = () => createElement("div", {style: {width: "100%", height: "100%", background: "#369"}});
  const Late = () => [createElement(Solid, {key: "visual"}),
    createElement(AudioClip, {key: "audio", src: wav, from: 7, durationInFrames: 1})];
  const base = {input: "tests/fixture.tsx", engine, renderer: "cpu" as const, frameRanges};
  const decode = (out: string) => {
    const decoded = Bun.spawnSync([process.env.RENDRIX_FFMPEG || "ffmpeg", "-v", "error", "-i", out,
      "-map", "0:a:0", "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"]);
    if (decoded.exitCode !== 0) throw new Error(decoded.stderr.toString());
    return Buffer.from(decoded.stdout);
  };
  try {
    await Bun.write(wav, source);
    const external = join(dir, "external.mov");
    const result = await renderLoadedComponent({...base, out: external, audioWav: wav}, Solid, config);
    expect(result.probe.streams[0].nb_read_frames).toBe("6");
    expect(decode(external)).toEqual(expected);
    const late = join(dir, "late.mov");
    await renderLoadedComponent({...base, out: late}, Late, config);
    const clip = pcm(0, sample(8) - sample(7));
    expect(decode(late)).toEqual(Buffer.concat([Buffer.alloc(first.length), clip, clip.subarray(-4)]));
    const separateAudioTo = join(dir, "cut.wav");
    await renderLoadedComponent({...base, out: join(dir, "cut.mp4"), audioWav: wav, separateAudioTo}, Solid, config);
    const separate = Buffer.from(await Bun.file(separateAudioTo).arrayBuffer());
    expect(separate.readUInt32LE(40)).toBe(4 * sample(6));
    expect(separate.subarray(44)).toEqual(expected);
    const silent = join(dir, "silent.mov");
    await renderLoadedComponent({...base, out: silent, enforceAudioTrack: true}, Solid, config);
    expect(decode(silent)).toEqual(Buffer.alloc(4 * sample(6)));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}, 30_000);

test("CLI rejects malformed audio track manifests before evaluating the scene", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-track-validation-"));
  const file = join(dir, "tracks.json");
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", ...args]);
  try {
    for (const [contents, fragment] of [
      ["not JSON", "does not contain valid JSON"],
      [" ".repeat(512 * 1024 + 1), "up to 512 KiB"],
      ["{}", "1 to 2048 tracks"],
      ["[]", "1 to 2048 tracks"],
      [JSON.stringify(Array.from({ length: 2049 }, () => ({ path: "voice.wav" }))), "1 to 2048 tracks"],
      ["[42]", "expected an object"],
      ['[{"path":"https://example.invalid/audio.wav"}]', "local filesystem path"],
      ['[{"path":"voice.wav","gain":2,"fadeInFrame":4}]', "unknown field fadeInFrame"],
      ['[{"path":"voice.wav","gain":9}]', "gain must be from 0 to 8"],
      ['[{"path":"voice.wav","startFrame":-1}]', "startFrame must be an integer"],
    ]) {
      await Bun.write(file, contents!);
      const result = run("render", "not-opened.tsx", "--out", join(dir, "unused.wav"), "--audio-tracks", file);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(fragment!);
    }
    for (const [args, fragment] of [
      [["still", "not-opened.tsx", "--out", "unused.png"], "only applies to rendrix render media or preview"],
      [["render", "not-opened.tsx", "--out", "unused.mp4", "--muted"], "cannot be combined with --muted"],
      [["preview", "not-opened.tsx", "--audio-wav", "unused.wav"], "Choose either --audio-wav or --audio-tracks"],
    ] as const) {
      const result = run(...args, "--audio-tracks", file);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(fragment);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(!engine)("native CLI keeps 600 separate 48 kHz narration WAVs sample-exact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-many-cues-"));
  try {
    const fps = 24, samplesPerCue = 2000, totalFrames = 617;
    const manifest = join(dir, "cues.json"), output = join(dir, "sound.wav");
    const sources = Array.from({ length: 600 }, (_, i) => toneInChannel((i % 2) as 0 | 1, 330 + i * 7, 2200));
    // Write a bounded batch of files at a time; exercise reopens after the cache is full.
    for (let j = 0; j < sources.length; j += 25) {
      await Promise.all(sources.slice(j, j + 25).map((wav, i) => Bun.write(join(dir, `声 ${j + i}.wav`), wav)));
    }
    const pcm = Buffer.alloc(totalFrames * samplesPerCue * 4);
    const cues = Array.from({ length: totalFrames - 2 }, (_, i) => {
      const startFrame = i + 1, trimSamples = (i % 4) * 20, source = i % sources.length;
      sources[source]!.copy(pcm, startFrame * samplesPerCue * 4,
        44 + trimSamples * 4, 44 + (trimSamples + samplesPerCue) * 4);
      return { path: `声 ${source}.wav`, startFrame, durationFrames: 1, trimSamples };
    });
    await Bun.write(manifest, JSON.stringify(cues.reverse(), undefined, 2));
    const renderCueFile = () => Bun.spawnSync([process.execPath, "packages/rendrix/src/cli.ts", "render", "tests/audio-timeline-fixture.tsx",
      "--fps", String(fps), "--duration", String(totalFrames), "--audio-tracks", manifest, "--out", output]);
    const run = renderCueFile();
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    const wav = Buffer.from(await Bun.file(output).arrayBuffer());
    expect(wav.readUInt32LE(24)).toBe(48000);
    expect(wav.readUInt32LE(40)).toBe(pcm.length);
    expect(wav.subarray(44).equals(pcm)).toBe(true);
    await Bun.write(manifest, JSON.stringify(cues.slice(0, 65).map(cue => ({ ...cue, startFrame: 1 }))));
    const overlapping = renderCueFile();
    expect(overlapping.exitCode).toBe(1);
    expect(overlapping.stderr.toString()).toContain("At most 64 external audio cues may overlap");
    expect(Buffer.from(await Bun.file(output).arrayBuffer()).equals(wav)).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(!engine)("streamed WAV cues match decoded cues through exact cuts, trims, gain and fades", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-streamed-edits-"));
  try {
    const a = join(dir, "声.wav"), b = join(dir, "鐘.wav");
    await Bun.write(a, toneInChannel(0, 731, 6900));
    await Bun.write(b, toneInChannel(1, 993, 3900));
    const cues = [
      { path: a, startFrame: 1, durationFrames: 6, trimSamples: 543, gain: .6, fadeInFrames: 2, fadeOutFrames: 1 },
      { path: b, startFrame: 2, durationFrames: 3, trimSamples: 765, gain: 1.4, fadeOutFrames: 2 },
      { path: a, startFrame: 6, durationFrames: 4, trimSamples: 1507, gain: .3, fadeInFrames: 1 },
    ];
    const streamed = join(dir, "streamed.wav"), buffered = join(dir, "decoded.wav");
    for (const [path, normalize] of [[streamed, false], [buffered, true]] as const) {
      await render({
        input: "tests/audio-timeline-fixture.tsx", out: path, renderer: "cpu", engine,
        frameRanges: [{ startFrame: 2, endFrame: 4 }, { startFrame: 5, endFrame: 10 }],
        audioTracks: cues.map(cue => ({ ...cue, normalize })),
      });
    }
    expect(await Bun.file(streamed).arrayBuffer()).toEqual(await Bun.file(buffered).arrayBuffer());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

test.skipIf(!engine)("external audio track manifest keeps the same native mix in CLI, renderMedia and audio preview", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-track-manifest-"));
  try {
    const cwd = process.cwd();
    const path = (file: string) => join(dir, file);
    const input = path("scene.jsx");
    await Bun.write(input, `
      import { Composition, registerRoot } from "remotion";
      registerRoot(() => <Composition id="Scene" component={() => <div />} width={32} height={32} fps={20} durationInFrames={12} />);
    `);
    await Promise.all([
      Bun.write(path("音 声.wav"), toneInChannel(0, 440, 24_000)),
      Bun.write(path("music.wav"), toneInChannel(1, 880, 24_000)),
    ]);
    const tracks = [
      { path: "音 声.wav", startFrame: 1, durationFrames: 7, trimSamples: 500, gain: 0.65, fadeInFrames: 2, fadeOutFrames: 2 },
      { path: "music.wav", startFrame: 5, durationFrames: 5, normalize: true, gain: 0.55 },
      { path: "音 声.wav", startFrame: 8, durationFrames: 1, gain: 0.7, trimSamples: 400 },
    ];
    const native = tracks.map(track => ({ ...track, path: path(track.path) }));
    const manifest = path("mix.json");
    await Bun.write(manifest, JSON.stringify(tracks));
    const options = { input, composition: { id: "Scene" }, renderer: "cpu", engine, frameRange: [2, 9], codec: "wav" } as const;
    const expected = await renderMedia({ ...options, audioTracks: native });
    const pcm = expected.buffer.subarray(44);
    expect(pcm.length).toBe(8 * 2400 * 4);

    const cli = [process.execPath, resolve("packages/rendrix/src/cli.ts")];
    const args = [input, "--renderer", "cpu", "--remotion-entry", "--frames", "2-9", "--audio-tracks", manifest];
    const run = Bun.spawnSync([...cli, "render", ...args, "--out", path("clip.wav")], { cwd });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    expect(Buffer.from(await Bun.file(path("clip.wav")).arrayBuffer()).equals(expected.buffer)).toBe(true);
    const power = (start: number, end: number, channel: number, source: DataView, float: boolean) => {
      let total = 0;
      for (let i = start; i < end; i++) {
        const sample = float ? source.getFloat32(i * 8 + channel * 4, true) :
          source.getInt16(i * 4 + channel * 2, true) / 32768;
        total += sample * sample;
      }
      return total / (end - start);
    };
    const mix = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    expect(power(700, 1600, 0, mix, false)).toBeLessThan(power(4100, 5400, 0, mix, false) * 0.8);
    expect(power(8200, 9500, 1, mix, false)).toBeGreaterThan(0.009);
    expect(power(400, 1800, 1, mix, false)).toBe(0);
    expect(power(14900, 16200, 0, mix, false)).toBeGreaterThan(0.025);
    expect(power(17200, 18500, 0, mix, false)).toBe(0);

    if (process.platform === "win32") return; // Portable test cleanup below uses SIGTERM.
    const preview = Bun.spawn([...cli, "preview", ...args, "--engine", resolve(engine!)],
      { cwd: tmpdir(), stdout: "pipe", stderr: "inherit", signal: AbortSignal.timeout(15_000) });
    const reader = preview.stdout.getReader();
    try {
      let line = "";
      while (!line.includes("\n")) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Audio preview did not open a local server");
        line += new TextDecoder().decode(chunk.value);
      }
      const url = new URL("preview.mp4", line.trim());
      const response = await fetch(url);
      expect(response.headers.get("content-type")).toBe("video/mp4");
      await Bun.write(path("preview.mp4"), response);
      const decode = Bun.spawnSync([process.env.RENDRIX_FFMPEG ?? "ffmpeg", "-v", "error", "-i", path("preview.mp4"),
        "-map", "0:a:0", "-f", "f32le", "pipe:1"]);
      if (decode.exitCode !== 0) throw new Error(decode.stderr.toString());
      const bytes = decode.stdout;
      expect(bytes.length).toBeGreaterThanOrEqual(8 * 2400 * 8);
      const sound = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      expect(power(8200, 9500, 1, sound, true)).toBeGreaterThan(0.009);
      expect(power(400, 1800, 1, sound, true)).toBeLessThan(0.001);
      expect(power(14900, 16200, 0, sound, true)).toBeGreaterThan(0.025);
      expect(power(17200, 18500, 0, sound, true)).toBeLessThan(0.001);
      expect(power(700, 1600, 0, sound, true)).toBeLessThan(power(4100, 5400, 0, sound, true) * 0.8);
    } finally {
      reader.releaseLock();
      preview.kill("SIGTERM");
      expect(await preview.exited).toBe(0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
