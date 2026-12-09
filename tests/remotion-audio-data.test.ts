import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";
import { createLocalAudioDataReader, createSmoothSvgPath, getWaveformPortion, visualizeAudio, visualizeAudioWaveform } from "../packages/rendrix/src/remotion-audio-data";

const ffmpeg = process.env.RENDRIX_FFMPEG || Bun.which("ffmpeg");
const ffprobe = process.env.RENDRIX_FFPROBE || Bun.which("ffprobe");
const fixture = fileURLToPath(new URL("./fixtures/remotion-scope/audio-waveform.jsx", import.meta.url));
const cli = fileURLToPath(new URL("../packages/rendrix/src/cli.ts", import.meta.url));
const levels = [.125, .5, .25, .75];

function samplesWav(channelValues: number[][], sampleRate = 8000) {
  const channels = channelValues.length, frames = channelValues[0]!.length;
  const bytes = Buffer.alloc(44 + frames * channels * 2);
  bytes.write("RIFF"); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * channels * 2, 28);
  bytes.writeUInt16LE(channels * 2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) {
    bytes.writeInt16LE(channelValues[c]![i]! * 32768, 44 + 2 * (i * channels + c));
  }
  return bytes;
}

function run(args: string[]) {
  const p = Bun.spawnSync(args, { stderr: "pipe" });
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
import { getAudioData } from "@remotion/media-utils";
registerRoot(() => <Composition id="Mapped" component={() => null} width={32} height={32}
  fps={4} durationInFrames={1} calculateMetadata={async () => {
    const data = await getAudioData(${JSON.stringify(source)}, { sampleRate: 8000 });
    if (!data.isRemote || data.numberOfChannels !== 1 || data.channelWaveforms[0][0] !== 0.25) {
      throw new Error("mapped source did not preserve origin or samples");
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
