import { expect, test } from "bun:test";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { readWavPcmClock, readWavSampleLayout } from "../packages/rendrix/src/remotion-wav-clock";
import { createLocalAudioDataReader, createSmoothSvgPath, getWaveformPortion, visualizeAudio, visualizeAudioWaveform } from "../packages/rendrix/src/remotion-audio-data";

const ffmpeg = process.env.RENDRIX_FFMPEG || Bun.which("ffmpeg");
const ffprobe = process.env.RENDRIX_FFPROBE || Bun.which("ffprobe");
const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/audio-waveform.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const levels = [.125, .5, .25, .75];

function samplesWav(channelValues: number[][], sampleRate = 8000, sampleBytes: 2 | 4 = 2) {
  const channels = channelValues.length, frames = channelValues[0]!.length;
  const stride = channels * sampleBytes, limit = 2 ** (8 * sampleBytes - 1);
  const bytes = Buffer.alloc(44 + frames * stride);
  bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * stride, 28);
  bytes.writeUInt16LE(stride, 32); bytes.writeUInt16LE(8 * sampleBytes, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) {
    bytes.writeIntLE(channelValues[c]![i]! * limit, 44 + sampleBytes * (i * channels + c), sampleBytes);
  }
  return bytes;
}

function run(args: string[], extraEnv?: Record<string, string>) {
  const p = Bun.spawnSync(args, { stderr: "pipe", ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}) });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return p.stdout;
}

test("waveform portions retain the authored channel, silence at edges, and normalization", () => {
  const audioData = {
    channelWaveforms: [Float32Array.of(.125, .875, -.25, -.75, 0, .25, -.5, .25),
      Float32Array.of(1, .5, 0, 0, .25, .5, .25, .5)],
    sampleRate: 8, durationInSeconds: 1, numberOfChannels: 2, resultId: "test", isRemote: false,
  };
  const options = { audioData, startTimeInSeconds: 0, durationInSeconds: 1, numberOfSamples: 4, normalize: false };
  const amplitude = (extra: Partial<Parameters<typeof getWaveformPortion>[0]>) =>
    getWaveformPortion({ ...options, ...extra }).map(x => x.amplitude);
  expect(getWaveformPortion(options).map(x => x.index)).toEqual([0, 1, 2, 3]);
  expect(amplitude({})).toEqual([.5, .5, .125, .375]);
  expect(amplitude({ outputRange: "minus-one-to-one" })).toEqual([-.5, .5, -.125, .375]);
  expect(amplitude({ normalize: true })).toEqual([1, 1, .25, .75]);
  expect(amplitude({ channel: 1 })).toEqual([.75, 0, .375, .375]);
  expect(amplitude({ startTimeInSeconds: -.25 })).toEqual([0, .5, .5, .125]);
  expect(amplitude({ startTimeInSeconds: .75 })).toEqual([.375, 0, 0, 0]);
  expect(amplitude({ startTimeInSeconds: 2, normalize: true })).toEqual([0, 0, 0, 0]);
  expect(amplitude({ startTimeInSeconds: 1.25, dataOffsetInSeconds: 1 })).toEqual([.5, .125, .375, 0]);
  expect(amplitude({ dataOffsetInSeconds: .05, durationInSeconds: .45, numberOfSamples: 2 })).toEqual([.0625, .5625]);
  expect(amplitude({ numberOfSamples: 3 })).toEqual([.5, .5, .125]);
  expect(amplitude({ numberOfSamples: 12 })).toEqual([]);
  expect(() => amplitude({ channel: 2 })).toThrow("existing audio channel");
  expect(() => amplitude({ startTimeInSeconds: NaN })).toThrow("finite audio window");
  expect(visualizeAudioWaveform({ audioData, frame: 4, fps: 8, windowInSeconds: .5, numberOfSamples: 2 }))
    .toEqual([-.5, .125]);
  expect(() => visualizeAudioWaveform({ audioData, frame: 4, fps: 8, windowInSeconds: .25, numberOfSamples: 3 }))
    .toThrow("needs at least numberOfSamples");
});

test("local waveform reader rejects unsupported URLs and HTTP options before decoding", () => {
  const { read } = createLocalAudioDataReader(tmpdir());
  for (const src of ["http://example.test/a.wav", "pipe:0", "//host/a.wav", "file:///tmp/a.wav?query"]) {
    expect(() => read(src)).toThrow("local");
  }
  expect(() => read("missing.wav", { sampleRate: 0 })).toThrow("sampleRate");
  expect(() => read("missing.wav", { requestInit: {} })).toThrow("requestInit");
});

test.skipIf(!ffmpeg || !ffprobe)("waveform decoding preserves channels, resamples, and caches per scoped reader", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-waveform-"));
  try {
    const samples = levels.flatMap(level => Array<number>(2000).fill(level));
    const right = samples.map(x => -x / 2);
    const path = join(dir, "声 % sample.wav"), wav = samplesWav([samples, right]);
    await writeFile(path, wav);
    const { read, clear } = createLocalAudioDataReader(dir);
    const uri = pathToFileURL(path).href;
    const direct = read(uri, { sampleRate: 8000 });
    expect(direct).toMatchObject({ sampleRate: 8000, numberOfChannels: 2, durationInSeconds: 1, isRemote: false });
    expect(direct.channelWaveforms.map(ch => ch.length)).toEqual([8000, 8000]);
    expect(Array.from(direct.channelWaveforms[0]!.slice(2000, 2004))).toEqual([.5, .5, .5, .5]);
    expect(Array.from(direct.channelWaveforms[1]!.slice(2000, 2004))).toEqual([-.25, -.25, -.25, -.25]);
    const resampled = read(uri);
    expect(resampled).toMatchObject({ sampleRate: 48000, numberOfChannels: 2, durationInSeconds: 1 });
    expect(resampled.channelWaveforms[0]!.length).toBe(48000);
    expect(resampled.channelWaveforms[0]![16000]).toBeCloseTo(.5, 4);
    expect(read(uri, { sampleRate: 48000 })).toBe(resampled);
    expect(direct.resultId).not.toBe(resampled.resultId);
    await writeFile(path, samplesWav([samples.map(() => 0)]));
    expect(read(uri, { sampleRate: 8000 })).toBe(direct);
    clear();
    const changed = read(uri, { sampleRate: 8000 });
    expect(changed.numberOfChannels).toBe(1);
    expect(changed.resultId).not.toBe(direct.resultId);
    expect(changed.channelWaveforms[0]![4000]).toBe(0);
    const silentVideo = join(dir, "video-without-audio.mp4");
    run([ffmpeg!, "-v", "error", "-f", "lavfi", "-i", "color=s=32x32:r=4:d=1", "-an", "-c:v", "libx264", silentVideo]);
    expect(() => read(silentVideo)).toThrow("no audio stream");
    const withAudio = join(dir, "video-with-audio.mkv");
    await writeFile(path, wav);
    run([ffmpeg!, "-v", "error", "-i", silentVideo, "-i", path, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", withAudio]);
    const embedded = read(withAudio, { sampleRate: 8000 });
    expect(embedded.channelWaveforms[1]![2900]).toBe(-.25);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!ffmpeg || !ffprobe)("direct full WAV waveform preserves all channels and exact PCM without subprocesses", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-whole-wav-"));
  const binary = { ffmpeg: process.env.RENDRIX_FFMPEG, ffprobe: process.env.RENDRIX_FFPROBE };
  const previous = process.env.RENDRIX_DIRECT_PCM_WHOLE;
  function restore(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    const frames = 33_131, rate = 48_000;
    const left = Array.from({ length: frames }, (_, i) => (((i * 17139) % 65_536) - 32_768) / 32_768);
    const right = left.map((x, i) => (i % 2 ? x / 2 : -.5));
    const path = join(dir, "両チャンネル.wav");
    await Bun.write(path, samplesWav([left, right], rate));
    const pcm24 = join(dir, "24-bit.wav");
    run([ffmpeg!, "-v", "error", "-i", path, "-af", "volume=0.3333333333333333",
      "-c:a", "pcm_s24le", pcm24]);
    const pcm32 = join(dir, "32-bit.wav");
    run([ffmpeg!, "-v", "error", "-i", path, "-af", "volume=0.3333333333333333",
      "-c:a", "pcm_s32le", pcm32]);
    const extensible = Buffer.from(await Bun.file(pcm32).arrayBuffer());
    expect(extensible.readUInt16LE(20)).toBe(0xfffe);
    expect(readWavSampleLayout(pcm32)).toMatchObject({ sampleBytes: 4, rate, samples: frames });
    expect(readWavPcmClock(pcm32, "loop")).toBeUndefined();
    expect(readWavPcmClock(pcm32, "duration")).toBeUndefined();
    const mismatched = join(dir, "24-valid-bits-in-32.wav");
    extensible.writeUInt16LE(24, 38); // WAVE_FORMAT_EXTENSIBLE valid bits field
    await Bun.write(mismatched, extensible);
    expect(readWavSampleLayout(mismatched)).toBeUndefined();
    for (const src of [path, pcm24, pcm32]) {
      process.env.RENDRIX_DIRECT_PCM_WHOLE = "0";
      const baseline = createLocalAudioDataReader(dir).read(src);
      delete process.env.RENDRIX_DIRECT_PCM_WHOLE;
      process.env.RENDRIX_FFMPEG = join(dir, "no-ffmpeg");
      process.env.RENDRIX_FFPROBE = join(dir, "no-ffprobe");
      const reader = createLocalAudioDataReader(dir), actual = reader.read(src, {}, true);
      expect(actual).toMatchObject({ sampleRate: rate, durationInSeconds: frames / rate, numberOfChannels: 2, isRemote: true });
      expect(reader.read(src, { sampleRate: rate }, true)).toBe(actual);
      const raw = (wave: Float32Array) => Buffer.from(wave.buffer, wave.byteOffset, wave.byteLength);
      for (let i = 0; i < 2; i++) expect(raw(actual.channelWaveforms[i]!).equals(raw(baseline.channelWaveforms[i]!))).toBe(true);
      expect(() => reader.read(src, { sampleRate: 44_100 })).toThrow("ffprobe");
      restore("RENDRIX_FFMPEG", binary.ffmpeg);
      restore("RENDRIX_FFPROBE", binary.ffprobe);
    }
    console.log("Direct full WAV matches every FFmpeg channel sample without spawning a process");
  } finally {
    restore("RENDRIX_DIRECT_PCM_WHOLE", previous);
    restore("RENDRIX_FFMPEG", binary.ffmpeg);
    restore("RENDRIX_FFPROBE", binary.ffprobe);
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test("direct full WAV enforces decoded byte and duration budgets before allocation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-whole-wav-limit-"));
  try {
    for (const [rate, channels, frames] of [[8_000, 1, 8_000 * 1800 + 1], [96_000, 2, 16_777_217]] as const) {
      const file = join(dir, "too-large-" + rate + ".wav");
      const header = samplesWav(Array.from({ length: channels }, () => [0]), rate).subarray(0, 44);
      const bytes = frames * channels * 2;
      header.writeUInt32LE(bytes + 36, 4); header.writeUInt32LE(bytes, 40);
      const handle = await open(file, "w");
      try { await handle.writeFile(header); await handle.truncate(bytes + 44); }
      finally { await handle.close(); }
      expect(() => createLocalAudioDataReader(dir).read(file, { sampleRate: rate }))
        .toThrow("30-minute or 128 MiB decoded-audio limit");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.skipIf(!ffmpeg || !ffprobe)("scoped audio data resolves an explicit HTTP asset mapping locally", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-waveform-mapping-"));
  try {
    const asset = join(dir, "mapped.wav");
    await writeFile(asset, samplesWav([Array<number>(6000).fill(.25)]));
    const source = "https://example.invalid/never-fetch.wav", manifest = join(dir, "assets.json");
    await writeFile(manifest, JSON.stringify({ [source]: "mapped.wav" }));
    const entry = join(dir, "entry.jsx");
    await writeFile(entry, `
import React from "react";
import { Composition, registerRoot } from "remotion";
import { getAudioData, useWindowedAudioData } from "@remotion/media-utils";
registerRoot(() => <Composition id="Mapped" component={() => null} width={32} height={32}
  fps={4} durationInFrames={1} calculateMetadata={async () => {
    const data = await getAudioData(${JSON.stringify(source)}, { sampleRate: 8000 });
    if (!data.isRemote || data.numberOfChannels !== 1 || data.channelWaveforms[0][0] !== 0.25) {
      throw new Error("mapped source did not preserve origin or samples");
    }
    const window = useWindowedAudioData({ src: ${JSON.stringify(source)}, frame: 2, fps: 4, windowInSeconds: .25 });
    if (!window.audioData?.isRemote || window.dataOffsetInSeconds !== .25 ||
        window.audioData.channelWaveforms[0].length !== 4000 || window.audioData.channelWaveforms[0][0] !== .25) {
      throw new Error("mapped window did not preserve origin, samples or offset");
    }
    return { durationInFrames: Math.round(4 * data.durationInSeconds) };
  }} />);
`);
    const command = Bun.spawnSync([process.execPath, cli, "compositions", entry, "--remotion-entry"],
      { env: { ...process.env, RENDRIX_ASSET_MAP: manifest }, stderr: "pipe" });
    if (!command.success) throw new Error(command.stderr.toString());
    expect(JSON.parse(command.stdout.toString())[0]).toMatchObject({ id: "Mapped", durationInFrames: 3 });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);

test.skipIf(!process.env.RENDRIX_ENGINE || !ffmpeg || !ffprobe)("scoped audio-data hooks render time-varying waveform pixels through the native CLI", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-waveform-render-"));
  try {
    const samples = levels.flatMap(level => Array<number>(2000).fill(level));
    await writeFile(join(dir, "wave.wav"), samplesWav([samples, samples.map(x => -x / 2)]));
    expect((await checkCompatibility(fixture)).issues).toEqual([]);
    const out = join(dir, "wave.mp4");
    run([process.execPath, cli, "render", fixture, "LocalWaveform", out, "--remotion-entry", "--renderer", "cpu",
      "--public-dir", dir, "--crf", "0", "--audio-codec", "pcm-16"]);
    const probe = JSON.parse(run([ffprobe!, "-v", "error", "-show_streams", "-of", "json", out]).toString());
    expect(probe.streams).toMatchObject([
      { codec_name: "h264", nb_frames: "4", duration: "1.000000" },
      { codec_name: "pcm_s16le", sample_rate: "48000", channels: 2, duration: "1.000000" },
    ]);
    const decoded = run([ffmpeg!, "-v", "error", "-i", out, "-map", "0:v:0", "-pix_fmt", "gray",
      "-threads", "1", "-f", "rawvideo", "pipe:1"]);
    expect(decoded.length).toBe(4 * 64 * 40);
    expect(levels.map((_, frame) =>
      Array.from({ length: 40 }, (_, row) => decoded[(frame * 40 + row) * 64 + 6]! > 200).filter(Boolean).length))
      .toEqual([5, 20, 10, 30]);
    const reference = join(dir, "reference.mp4");
    run([process.execPath, cli, "render", fixture, "LocalWaveform", reference, "--remotion-entry", "--renderer", "cpu",
      "--public-dir", dir, "--crf", "0", "--audio-codec", "pcm-16"], { RENDRIX_DIRECT_PCM_WHOLE: "0" });
    const expected = run([ffmpeg!, "-v", "error", "-i", reference, "-map", "0:v:0", "-pix_fmt", "gray",
      "-threads", "1", "-f", "rawvideo", "pipe:1"]);
    expect(decoded).toEqual(expected);
    const audio = (file: string) => run([ffmpeg!, "-v", "error", "-i", file, "-map", "0:a:0", "-f", "s16le", "pipe:1"]);
    expect(audio(out)).toEqual(audio(reference));
    console.log("Whole WAV native waveform pixels and PCM equal the FFmpeg-reader export");

  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE || !ffmpeg)("scoped 32-bit PCM waveform renders native stills without FFmpeg inputs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-pcm32-render-"));
  try {
    const samples = levels.flatMap(level => Array<number>(2000).fill(level));
    await Bun.write(join(dir, "wave.wav"), samplesWav([samples, samples.map(x => -x / 2)], 8000, 4));
    const env = { RENDRIX_FFMPEG: join(dir, "no-ffmpeg"), RENDRIX_FFPROBE: join(dir, "no-ffprobe") };
    for (const [frame, level] of levels.entries()) {
      const out = join(dir, frame + ".png");
      run([process.execPath, cli, "still", fixture, "LocalWaveform", out, "--frame", String(frame),
        "--remotion-entry", "--renderer", "cpu", "--public-dir", dir], env);
      const pixels = run([ffmpeg!, "-v", "error", "-i", out, "-pix_fmt", "gray", "-threads", "1", "-f", "rawvideo", "pipe:1"]);
      expect(pixels.length).toBe(64 * 40);
      expect(Array.from({length: 40}, (_, row) => pixels[row * 64 + 6]! > 200).filter(Boolean).length)
        .toBe(Math.round(level * 40));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test("smooth SVG paths pass through every authored point with a continuous tangent", () => {
  expect(createSmoothSvgPath({ points: [] })).toBe("");
  expect(createSmoothSvgPath({ points: [{ x: -2, y: .5 }] })).toBe("M -2,0.5");
  const points = Object.freeze([{ x: 0, y: 0 }, { x: 10, y: 20 }, { x: 30, y: 5 }]);
  expect(createSmoothSvgPath({ points })).toBe("M 0,0 C 2,4 4,19 10,20 C 16,21 26,8 30,5");
  expect(createSmoothSvgPath({ points: [points[0]!, points[0]!] })).toBe("M 0,0 C 0,0 0,0 0,0");
  expect(() => createSmoothSvgPath({ points: [{ x: 0, y: NaN }] })).toThrow("finite point coordinates");
  expect(() => createSmoothSvgPath({ points: [{ x: -1e308, y: 0 }, { x: 1e308, y: 0 }] }))
    .toThrow("finite coordinate range");
});

test.skipIf(!process.env.RENDRIX_ENGINE || !ffmpeg || !ffprobe)("scoped smooth SVG waveform follows native audio samples frame by frame", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-waveform-curve-"));
  try {
    const file = fileURLToPath(new URL("./fixtures/remotion-scope/audio-waveform-curve.jsx", import.meta.url));
    const samples = levels.flatMap(level => Array<number>(2000).fill(level));
    await writeFile(join(dir, "wave.wav"), samplesWav([samples]));
    expect((await checkCompatibility(file)).issues).toEqual([]);
    const out = join(dir, "curve.mp4");
    run([process.execPath, cli, "render", file, "WaveformCurve", out, "--remotion-entry", "--renderer", "cpu",
      "--public-dir", dir, "--crf", "0", "--muted"]);
    const decoded = run([ffmpeg!, "-v", "error", "-i", out, "-map", "0:v:0", "-pix_fmt", "gray",
      "-threads", "1", "-f", "rawvideo", "pipe:1"]);
    expect(decoded.length).toBe(4 * 96 * 48);
    const pixel = (frame: number, x: number, y: number) => decoded[(frame * 48 + y) * 96 + x]!;
    for (const [frame, level] of levels.entries()) {
      expect(pixel(frame, 36, 24 + level * 24)).toBeGreaterThan(200);
      expect(pixel(frame, 60, 24 - level * 24)).toBeGreaterThan(200);
      expect(pixel(frame, 48, 24)).toBeGreaterThan(200);
      expect(pixel(frame, 48, 2)).toBeLessThan(10);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test("FFT magnitudes retain Remotion's bins, edge padding, offsets, and default smoothing", () => {
  const audioData = {
    channelWaveforms: [Float32Array.from({ length: 64 }, () => 1), new Float32Array(64)],
    sampleRate: 32, durationInSeconds: 2, numberOfChannels: 2, resultId: "dc", isRemote: false,
  };
  const options = { audioData, numberOfSamples: 8, fps: 32, frame: 32, smoothing: false };
  // Golden from Remotion 4.0.547 for 16 samples of DC.
  const golden = [2, 1.0617283950617284, .48559670781893005, .20576131687242796,
    .08321902149062642, .03261697911903673, .012091652695219224, 0];
  const bins = visualizeAudio(options);
  expect(bins.length).toBe(golden.length);
  for (const [i, expected] of golden.entries()) expect(bins[i]).toBeCloseTo(expected, 12);
  expect(visualizeAudio({ ...options, optimizeFor: "speed" })).toEqual(bins);
  expect(visualizeAudio({ ...options, frame: 64, dataOffsetInSeconds: 1 })).toEqual(bins);
  expect(visualizeAudio({ ...options, frame: 0 })[0]).toBe(1);
  expect(visualizeAudio({ ...options, frame: -10 })).toEqual(Array(8).fill(0));
  expect(visualizeAudio({ ...options, frame: 63 })[0]).toBe(1.125);
  expect(visualizeAudio({ ...options, frame: 0, smoothing: undefined })).toEqual(bins.map((_, i) =>
    [-1, 0, 1].reduce((sum, frame) => sum + visualizeAudio({ ...options, frame })[i]!, 0) / 3));
  expect(() => visualizeAudio({ ...options, numberOfSamples: 3 })).toThrow("power of two");
  expect(() => visualizeAudio({ ...options, numberOfSamples: 64 })).toThrow("at least twice");
  expect(() => visualizeAudio({ ...options, fps: 0 })).toThrow("positive fps");

  // Isolate a windowed impulse; the FFT is flat and its gain is set by the outer sample.
  const samples = new Float32Array(64);
  samples[0] = -1; samples[32] = .5;
  const impulse = { ...options, audioData: { ...audioData, channelWaveforms: [samples] } };
  expect(visualizeAudio(impulse)).toEqual(Array(8).fill(16383 / 8 / 32768));
  // Do not reuse a stale normalization peak for caller-created samples.
  samples[0] = 0;
  expect(visualizeAudio(impulse)).toEqual(Array(8).fill(16383 / 8 / 16383.5));
  samples[32] = 0;
  expect(visualizeAudio(impulse)).toEqual(Array(8).fill(0));
});

test.skipIf(!process.env.RENDRIX_ENGINE || !ffmpeg || !ffprobe)("native spectrum video follows low and high tones and includes the audio", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-spectrum-"));
  try {
    const entry = fileURLToPath(new URL("./fixtures/remotion-scope/audio-spectrum.jsx", import.meta.url));
    const stage = (frequency: number, length: number) =>
      Array.from({ length }, (_, i) => .5 * Math.sin(2 * Math.PI * frequency * i / 8000));
    const tones = [500, 2250, 500, 2250].flatMap(hz => stage(hz, 2000));
    await writeFile(join(dir, "tones.wav"), samplesWav([tones, tones.map(x => -x / 2)]));
    const out = join(dir, "spectrum.mp4");
    expect((await checkCompatibility(entry)).issues).toEqual([]);
    run([process.execPath, cli, "render", entry, "AudioSpectrum", out, "--remotion-entry", "--renderer", "cpu",
      "--public-dir", dir, "--crf", "0", "--audio-codec", "pcm-16"]);
    const probe = JSON.parse(run([ffprobe!, "-v", "error", "-show_streams", "-of", "json", out]).toString());
    expect(probe.streams).toMatchObject([
      { codec_name: "h264", width: 128, height: 56, nb_frames: "4", duration: "1.000000" },
      { codec_name: "pcm_s16le", sample_rate: "48000", channels: 2, duration: "1.000000" },
    ]);
    const gray = run([ffmpeg!, "-v", "error", "-i", out, "-map", "0:v:0", "-pix_fmt", "gray",
      "-threads", "1", "-f", "rawvideo", "pipe:1"]);
    expect(gray.length).toBe(4 * 128 * 56);
    const height = (frame: number, bin: number) => Array.from({ length: 56 }, (_, y) =>
      gray[(frame * 56 + y) * 128 + bin * 8 + 3]! > 200).filter(Boolean).length;
    expect([0, 1, 2, 3].map(frame => [height(frame, 2), height(frame, 9)]))
      .toEqual([[36, 0], [0, 40], [36, 0], [0, 40]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test("windowed reader rejects invalid coordinates, missing channels and unmapped media", () => {
  const { readWindow } = createLocalAudioDataReader(tmpdir());
  const options = { src: "http://example.test/window.wav", frame: 1, fps: 4, windowInSeconds: .5 };
  for (const overrides of [{ fps: 0 }, { frame: Infinity }, { windowInSeconds: 0 },
    { windowInSeconds: 601 }, { frame: Number.MAX_VALUE, fps: Number.MIN_VALUE }]) {
    expect(() => readWindow({ ...options, ...overrides })).toThrow(RangeError);
  }
  expect(() => readWindow({ ...options, channelIndex: -1 })).toThrow("existing channelIndex");
  expect(() => readWindow({ ...options, requestInit: {} })).toThrow("requestInit");
  for (const src of [options.src, "pipe:0", "//host/a.wav", "file:///tmp/a.wav?query"]) {
    expect(() => readWindow({ ...options, src })).toThrow("local");
  }
});

test.skipIf(!ffmpeg || !ffprobe)("windowed reader selects exact source-clock samples and reuses cached windows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-audio-window-"));
  try {
    const src = "声 % 割.wav", sampleRate = 44_100;
    const left = Array.from({ length: 13_439 }, (_, i) => (i % 1024) / 2048);
    const right = left.map(x => -x / 2);
    await writeFile(join(dir, src), samplesWav([left, right], sampleRate));
    const { readWindow, clear } = createLocalAudioDataReader(dir);
    const base = { src, fps: 20, windowInSeconds: .05, channelIndex: 1 };
    for (const [frame, first, last] of [[0, 0, 4410], [2, 2205, 8820], [4, 6615, 13230], [6, 11025, 13439]] as const) {
      const result = readWindow({ ...base, frame });
      expect(result.dataOffsetInSeconds).toBe(first / sampleRate);
      expect(result.audioData).toMatchObject({ sampleRate, numberOfChannels: 1, durationInSeconds: left.length / sampleRate, isRemote: false });
      expect(result.audioData?.channelWaveforms[0]).toEqual(Float32Array.from(right.slice(first, last)));
    }
    const same = readWindow({ ...base, frame: 2 });
    expect(readWindow({ ...base, frame: 2.5 }).audioData).toBe(same.audioData);
    expect(readWindow({ ...base, frame: 2 }, true).audioData?.isRemote).toBe(true);
    expect(readWindow({ ...base, frame: 2, channelIndex: 0 }).audioData?.channelWaveforms[0]?.[0]).toBe(left[2205]!);
    expect(readWindow({ ...base, frame: 7 }).audioData).toBeNull();
    expect(() => readWindow({ ...base, frame: 1, channelIndex: 2 })).toThrow("existing channelIndex");
    expect(() => readWindow({ ...base, frame: 1, windowInSeconds: 1e-8 })).toThrow("at least one sample");
    const compressed = join(dir, "converted.m4a");
    run([ffmpeg!, "-v", "error", "-i", join(dir, src), "-c:a", "aac", compressed]);
    expect(() => readWindow({ ...base, src: compressed, frame: 1 })).toThrow("local PCM WAV, FLAC or gapless MP3");
    clear();
    expect(readWindow({ ...base, frame: 2 }).audioData?.resultId).not.toBe(same.audioData?.resultId);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!ffmpeg || !ffprobe)("windowed FLAC preserves 24-bit source samples at packet boundaries and EOF", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-flac-window-"));
  try {
    for (const [sampleRate, size, bucketSize] of [[8000, 24_997, 8], [48_000, 152_397, 4801]] as const) {
      const src = join(dir, `stereo ${sampleRate}.flac`);
      const original = join(dir, `stereo ${sampleRate}.s32`);
      const bytes = Buffer.alloc(size * 8);
      let entropy = 30571;
      for (let i = 0; i < size * 2; i++) {
        entropy = Math.imul(entropy, 1664525) + 1013904223 | 0;
        bytes.writeInt32LE(entropy & -256, i * 4);
      }
      await writeFile(original, bytes);
      run([ffmpeg!, "-v", "error", "-f", "s32le", "-ar", String(sampleRate), "-ac", "2", "-i", original,
        "-c:a", "flac", "-sample_fmt", "s32", "-bits_per_raw_sample", "24", src]);
      const probe = JSON.parse(run([ffprobe!, "-v", "error", "-show_streams", "-of", "json", src]).toString());
      expect(probe.streams[0]).toMatchObject({ codec_name: "flac", bits_per_raw_sample: "24" });
      const { readWindow } = createLocalAudioDataReader(dir);
      const opts = { src, fps: sampleRate, windowInSeconds: bucketSize / sampleRate };
      for (const frame of [0, bucketSize, 1023, 4097, 12_345, size - bucketSize, size - 1]) {
        const bucket = Math.floor(frame / bucketSize);
        const first = Math.max(0, bucket - 1) * bucketSize;
        const last = Math.min(size, (bucket + 2) * bucketSize);
        for (const channelIndex of [0, 1]) {
          const { audioData, dataOffsetInSeconds } = readWindow({ ...opts, frame, channelIndex });
          expect(dataOffsetInSeconds).toBe(first / sampleRate);
          expect(audioData).toMatchObject({ sampleRate, durationInSeconds: size / sampleRate, numberOfChannels: 1 });
          const exact = Float32Array.from({ length: last - first }, (_, i) =>
            bytes.readInt32LE(((i + first) * 2 + channelIndex) * 4) / 2 ** 31);
          expect(audioData?.channelWaveforms[0]).toEqual(exact);
        }
      }
      expect(readWindow({ ...opts, frame: size }).audioData).toBeNull();
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!ffmpeg || !ffprobe)("canonical FLAC waveforms skip FFprobe with identical full and windowed samples", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-flac-waveform-clock-"));
  const previous = process.env.RENDRIX_DIRECT_FLAC_WAVEFORM;
  const previousProbe = process.env.RENDRIX_FFPROBE;
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  try {
    for (const [rate, channels, bits] of [[44_100, 1, 16], [48_000, 2, 24]] as const) {
      const frames = rate * 4 + 17, src = join(dir, `音声-${rate}.flac`);
      run([ffmpeg!, "-v", "error", "-f", "lavfi", "-i", `aevalsrc=sin(2*PI*251*t)|cos(2*PI*443*t):s=${rate}`,
        "-af", `atrim=end_sample=${frames}`, "-ac", String(channels), "-c:a", "flac",
        "-sample_fmt", bits === 24 ? "s32" : "s16", "-bits_per_raw_sample", String(bits), src]);
      const windows = [0, 12223, frames - 3, frames].map(frame =>
        ({ src, fps: rate, frame, channelIndex: channels - 1, windowInSeconds: .1937 }));
      const resampled = { sampleRate: 32_000 };
      process.env.RENDRIX_DIRECT_FLAC_WAVEFORM = "0";
      const baseline = createLocalAudioDataReader(dir), all = baseline.read(src, resampled);
      const expected = windows.map(window => baseline.readWindow(window));
      process.env.RENDRIX_DIRECT_FLAC_WAVEFORM = "1";
      process.env.RENDRIX_FFPROBE = join(dir, "no-ffprobe");
      try {
        const reader = createLocalAudioDataReader(dir), actual = reader.read(src, resampled);
        expect(actual).toEqual({ ...all, resultId: actual.resultId });
        for (const [i, window] of windows.entries()) {
          const result = reader.readWindow(window), ref = expected[i]!;
          expect(result).toEqual({ ...ref, audioData: ref.audioData && {
            ...ref.audioData, resultId: result.audioData?.resultId ?? "",
          } });
        }
        expect(() => reader.readWindow({ ...windows[0]!, channelIndex: channels })).toThrow("existing channelIndex");
      } finally { restore("RENDRIX_FFPROBE", previousProbe); }
    }

    // Genuine three-channel FLAC remains on FFprobe, even when clock reads are enabled.
    const surround = join(dir, "three.flac");
    run([ffmpeg!, "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=3.0", "-t", "0.4",
      "-c:a", "flac", surround]);
    const reader = createLocalAudioDataReader(dir);
    expect(reader.read(surround).numberOfChannels).toBe(3);
    expect(reader.readWindow({ src: surround, frame: 0, fps: 30, windowInSeconds: .2, channelIndex: 2 })
      .audioData?.channelWaveforms[0]?.length).toBe(19200);
  } finally {
    restore("RENDRIX_DIRECT_FLAC_WAVEFORM", previous);
    restore("RENDRIX_FFPROBE", previousProbe);
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

test.skipIf(!ffmpeg || !ffprobe)("windowed tagged MP3 matches the full gapless decode at the start, midstream and tail", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-mp3-window-"));
  try {
    const { readWindow } = createLocalAudioDataReader(dir);
    for (const [sampleRate, mode] of [[24_000, "vbr"], [48_000, "cbr"], [24_000, "sparse"]] as const) {
      const frames = (mode === "sparse" ? 30 : 6) * sampleRate + 217, src = join(dir, `gapless ${sampleRate} ${mode}.mp3`);
      const original = join(dir, `sample ${sampleRate} ${mode}.wav`), chunk = sampleRate / 8;
      let entropy = 64489;
      const lane = () => Array.from({ length: frames }, (_, i) => {
        if (mode === "sparse" && i >= 2001 && i < frames - 2001 &&
            (i < Math.floor(frames / 2) || i >= Math.floor(frames / 2) + 2001)) return 0;
        entropy = (Math.imul(entropy, 1664525) + 1013904223) | 0;
        return (entropy >> 16) / 32768;
      });
      await writeFile(original, samplesWav([lane(), lane()], sampleRate));
      run([ffmpeg!, "-v", "error", "-i", original, "-c:a", "libmp3lame",
        ...(mode === "cbr" ? ["-b:a", "128k"] : ["-q:a", "2"]), src]);
      const raw = run([ffmpeg!, "-v", "error", "-i", src, "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"]);
      const decoded = raw.length / 8;
      expect(decoded).toBeGreaterThan(6 * sampleRate);
      const options = { src, fps: sampleRate, windowInSeconds: chunk / sampleRate };
      for (const frame of [0, chunk, 38 * chunk + 13, Math.floor(decoded / 2) + 13, decoded - 1]) {
        const bucket = Math.floor(frame / chunk);
        const first = Math.max(0, bucket - 1) * chunk;
        const last = Math.min(decoded, (bucket + 2) * chunk);
        for (const channelIndex of [0, 1]) {
          const result = readWindow({ ...options, channelIndex, frame });
          expect(result.dataOffsetInSeconds).toBe(first / sampleRate);
          expect(result.audioData).toMatchObject({ sampleRate, durationInSeconds: decoded / sampleRate, numberOfChannels: 1 });
          const exact = Float32Array.from({ length: last - first }, (_, i) => raw.readFloatLE(((i + first) * 2 + channelIndex) * 4));
          expect(result.audioData?.channelWaveforms[0]).toEqual(exact);
        }
      }
      expect(readWindow({ ...options, frame: decoded }).audioData).toBeNull();
    }
    const untagged = join(dir, "without-index.mp3");
    run([ffmpeg!, "-v", "error", "-i", join(dir, "sample 24000 vbr.wav"), "-c:a", "libmp3lame", "-write_xing", "0", untagged]);
    expect(() => readWindow({ src: untagged, frame: 0, fps: 4, windowInSeconds: 1 })).toThrow("verifiable MP3 gapless timing");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!ffmpeg || !ffprobe)("direct PCM windows match FFmpeg byte for byte on both channels, at varied clock boundaries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-direct-window-"));
  const previous = process.env.RENDRIX_DIRECT_PCM_WINDOWS;
  const binary = { ffmpeg: process.env.RENDRIX_FFMPEG, ffprobe: process.env.RENDRIX_FFPROBE };
  function restore(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    for (const [rate, bytesPerSample, channels] of [[48_000, 2, 2], [44_100, 3, 2], [96_000, 2, 1], [32_000, 4, 2]] as const) {
      const frames = rate + 137, shift = (bytesPerSample * 8) - 1, limit = 2 ** shift, stride = channels * bytesPerSample;
      const bytes = Buffer.alloc(56 + frames * stride);
      bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEJUNK", 8);
      bytes.writeUInt32LE(3, 16); bytes.write("abc", 20);
      bytes.write("fmt ", 24); bytes.writeUInt32LE(16, 28); bytes.writeUInt16LE(1, 32);
      bytes.writeUInt16LE(channels, 34); bytes.writeUInt32LE(rate, 36); bytes.writeUInt32LE(rate * stride, 40);
      bytes.writeUInt16LE(stride, 44); bytes.writeUInt16LE(shift + 1, 46);
      bytes.write("data", 48); bytes.writeUInt32LE(frames * stride, 52);
      for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) {
        // Sweep both signs, including full negative scale and low-order bits.
        const signed = ((i * 53_184_521 + c * 91_237) % (2 * limit)) - limit;
        bytes.writeIntLE(signed, 56 + i * stride + c * bytesPerSample, bytesPerSample);
      }
      const src = join(dir, "波形-" + rate + ".wav");
      await Bun.write(src, bytes);
      const inputs = [0, 19, 43, 59, 66].flatMap(frame =>
        Array.from({ length: channels }, (_, channelIndex) => ({ src, frame, fps: 60, windowInSeconds: .1737, channelIndex })));
      process.env.RENDRIX_DIRECT_PCM_WINDOWS = "0";
      const baseline = createLocalAudioDataReader(dir);
      const expected = inputs.map(options => baseline.readWindow(options));
      delete process.env.RENDRIX_DIRECT_PCM_WINDOWS;
      const actual = createLocalAudioDataReader(dir);
      // Missing binaries ensure a canonical WAV never opens either subprocess.
      process.env.RENDRIX_FFMPEG = join(dir, "no-ffmpeg");
      process.env.RENDRIX_FFPROBE = join(dir, "no-ffprobe");
      for (const [i, options] of inputs.entries()) {
        const a = actual.readWindow(options), b = expected[i]!;
        expect(a.dataOffsetInSeconds).toBe(b.dataOffsetInSeconds);
        if (!b.audioData) { expect(a.audioData).toBeNull(); continue; }
        expect(a.audioData).toMatchObject({ sampleRate: rate, durationInSeconds: frames / rate, numberOfChannels: 1 });
        const buf = (wave: Float32Array) => Buffer.from(wave.buffer, wave.byteOffset, wave.byteLength);
        expect(buf(a.audioData!.channelWaveforms[0]!).equals(buf(b.audioData.channelWaveforms[0]!))).toBe(true);
      }
      const changed = Buffer.from(bytes);
      changed.writeIntLE(1, 56, bytesPerSample);
      await Bun.write(src, Buffer.concat([changed, Buffer.from([0])]));
      expect(() => actual.readWindow({ src, frame: 32, fps: 60, windowInSeconds: .137, channelIndex: 0 }))
        .toThrow("PCM source changed");
      restore("RENDRIX_FFMPEG", binary.ffmpeg);
      restore("RENDRIX_FFPROBE", binary.ffprobe);
    }
    console.log("Direct RIFF PCM waveform windows matched FFmpeg exactly without spawning a process");
  } finally {
    restore("RENDRIX_DIRECT_PCM_WINDOWS", previous);
    restore("RENDRIX_FFMPEG", binary.ffmpeg);
    restore("RENDRIX_FFPROBE", binary.ffprobe);
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);

async function writeLongWindowFixture(path: string) {
  const sampleRate = 8000, start = 3600 * sampleRate;
  const tones = [500, 2250, 500, 2250].flatMap(hz =>
    Array.from({ length: 2000 }, (_, i) => .5 * Math.sin(2 * Math.PI * hz * i / sampleRate)));
  const wave = samplesWav([Array<number>(tones.length).fill(0), tones], sampleRate);
  const dataSize = (start + tones.length) * 4;
  wave.writeUInt32LE(36 + dataSize, 4);
  wave.writeUInt32LE(dataSize, 40);
  const handle = await open(path, "w");
  try {
    await handle.write(wave.subarray(0, 44), 0, 44, 0);
    await handle.write(wave.subarray(44), 0, tones.length * 4, 44 + start * 4);
  } finally { await handle.close(); }
}

test.skipIf(!ffmpeg || !ffprobe)("windowed audio seeks one hour into WAV without decoding the entire track", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-window-long-"));
  try {
    const path = join(dir, "long.wav");
    await writeLongWindowFixture(path);
    const { readWindow } = createLocalAudioDataReader(dir);
    const { audioData, dataOffsetInSeconds } = readWindow({
      src: pathToFileURL(path).href, frame: 14_401, fps: 4, windowInSeconds: .5, channelIndex: 1,
    });
    expect(dataOffsetInSeconds).toBe(3599.5);
    expect(audioData?.durationInSeconds).toBe(3601);
    expect(audioData?.channelWaveforms[0]?.length).toBe(12_000);
    expect(audioData?.channelWaveforms[0]?.[3999]).toBe(0);
    expect(audioData?.channelWaveforms[0]?.[4004]).toBe(.5);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test.skipIf(!process.env.RENDRIX_ENGINE || !ffmpeg || !ffprobe)("windowed WAV and FLAC drive identical native spectral video via the scoped CLI", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-window-video-"));
  try {
    const entry = fileURLToPath(new URL("./fixtures/remotion-scope/windowed-audio.jsx", import.meta.url));
    await writeLongWindowFixture(join(dir, "long.wav"));
    expect((await checkCompatibility(entry)).issues).toEqual([]);
    run([ffmpeg!, "-v", "error", "-i", join(dir, "long.wav"), "-c:a", "flac", join(dir, "long.flac")]);
    let wav: ReturnType<typeof run> | undefined;
    for (const id of ["WindowedAudio", "WindowedFlac"]) {
      const out = join(dir, `${id}.mp4`);
      run([process.execPath, cli, "render", entry, id, out, "--remotion-entry", "--renderer", "cpu",
        "--public-dir", dir, "--crf", "0", "--muted"]);
      const probe = JSON.parse(run([ffprobe!, "-v", "error", "-show_streams", "-of", "json", out]).toString());
      expect(probe.streams).toMatchObject([{ codec_name: "h264", width: 128, height: 56, nb_frames: "4", duration: "1.000000" }]);
      const gray = run([ffmpeg!, "-v", "error", "-i", out, "-map", "0:v:0", "-pix_fmt", "gray",
        "-threads", "1", "-f", "rawvideo", "pipe:1"]);
      expect(gray.length).toBe(4 * 128 * 56);
      const height = (frame: number, bin: number) => Array.from({ length: 56 }, (_, y) =>
        gray[(frame * 56 + y) * 128 + bin * 8 + 3]! > 200).filter(Boolean).length;
      expect([0, 1, 2, 3].map(frame => [height(frame, 2), height(frame, 9)]))
        .toEqual([[36, 0], [0, 40], [36, 0], [0, 40]]);
      if (wav) expect(gray).toEqual(wav);
      else wav = gray;
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);


test.skipIf(!process.env.RENDRIX_ENGINE || !ffmpeg || !ffprobe)("windowed MP3 renders the correct channel one hour into a native composition", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rendrix-window-mp3-video-"));
  try {
    const entry = fileURLToPath(new URL("./fixtures/remotion-scope/windowed-audio.jsx", import.meta.url));
    const source = join(dir, "long.wav"), mp3 = join(dir, "long.mp3"), out = join(dir, "mp3.mp4");
    await writeLongWindowFixture(source);
    run([ffmpeg!, "-v", "error", "-i", source, "-c:a", "libmp3lame", "-q:a", "2", mp3]);
    run([process.execPath, cli, "render", entry, "WindowedMp3", out, "--remotion-entry", "--renderer", "cpu",
      "--public-dir", dir, "--crf", "0", "--muted"]);
    const probe = JSON.parse(run([ffprobe!, "-v", "error", "-show_streams", "-of", "json", out]).toString());
    expect(probe.streams).toMatchObject([{ codec_name: "h264", width: 128, height: 56, nb_frames: "4", duration: "1.000000" }]);
    const gray = run([ffmpeg!, "-v", "error", "-i", out, "-map", "0:v:0", "-pix_fmt", "gray",
      "-threads", "1", "-f", "rawvideo", "pipe:1"]);
    expect(gray.length).toBe(4 * 128 * 56);
    const height = (frame: number, bin: number) => Array.from({ length: 56 }, (_, y) =>
      gray[(frame * 56 + y) * 128 + bin * 8 + 3]! > 200).filter(Boolean).length;
    for (const frame of [0, 1, 2, 3]) {
      const [present, absent] = frame % 2 ? [9, 2] : [2, 9];
      expect(height(frame, present)).toBeGreaterThan(25);
      expect(height(frame, absent)).toBeLessThan(5);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 45_000);
