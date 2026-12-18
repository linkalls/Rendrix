import { extname } from "node:path";
import { readFlacTrackClock } from "./remotion-flac-clock";
import { localProbePathSync } from "./remotion-local-asset";
import { readWavSampleLayout, readWavWhole, readWavWindow } from "./remotion-wav-clock";

export type MediaUtilsAudioData = {
  channelWaveforms: Float32Array[];
  sampleRate: number;
  durationInSeconds: number;
  numberOfChannels: number;
  resultId: string;
  isRemote: boolean;
};

type AudioDataOptions = { sampleRate?: number; requestInit?: unknown };
const maxDecodedBytes = 128 * 1024 * 1024;
const maxCachedBytes = 192 * 1024 * 1024;
const maxCacheEntries = 16;
// Only cache peak scans for our own decoded PCM, which scenes should treat as read-only.
const decodedSpectrumPeaks = new WeakMap<Float32Array, number | undefined>();
const formats = "wav,mp3,flac,ogg,mov,matroska,webm,aac,aiff,mpegts";
const inputFlags = ["-protocol_whitelist", "file", "-format_whitelist", formats];

function sampleRateFor(options: AudioDataOptions) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("getAudioData options must be an object");
  }
  if (options.requestInit !== undefined) throw new Error("getAudioData cannot fetch remote media or use requestInit");
  const sampleRate = options.sampleRate === undefined ? 48_000 : options.sampleRate;
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96_000) {
    throw new RangeError("getAudioData sampleRate must be an integer from 8000 to 96000 Hz");
  }
  return sampleRate;
}

function audioCommand(tool: "ffmpeg" | "ffprobe", args: string[], timeout: number,
  operation = "getAudioData", maxBuffer = tool === "ffmpeg" ? maxDecodedBytes + 65_536 : 1_048_576) {
  const binary = (tool === "ffmpeg" ? process.env.RENDRIX_FFMPEG : process.env.RENDRIX_FFPROBE) || tool;
  let result;
  try {
    result = Bun.spawnSync([binary, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout, killSignal: "SIGKILL",
      maxBuffer });
  } catch {
    throw new Error(`${operation} could not start ${tool}; install FFmpeg or set RENDRIX_${tool.toUpperCase()}`);
  }
  if (!result.success) throw new Error(`${operation} ${tool} failed (invalid file, unsupported format or timeout)`);
  return result.stdout;
}

function maxWholeAudioFrames(rate: number, channels: number) {
  return Math.min(rate * 1800, Math.floor(maxDecodedBytes / (channels * 4)));
}
const wholeAudioLimit = "getAudioData exceeds the 30-minute or 128 MiB decoded-audio limit; shorten the source or use a lower sampleRate";

function wholeAudioResult(channelWaveforms: Float32Array[], rate: number, isRemote: boolean): MediaUtilsAudioData {
  decodedSpectrumPeaks.set(channelWaveforms[0]!, undefined);
  return { channelWaveforms, sampleRate: rate, durationInSeconds: channelWaveforms[0]!.length / rate,
    numberOfChannels: channelWaveforms.length, resultId: crypto.randomUUID(), isRemote };
}

function directFlacTrack(file: string) {
  if (process.env.RENDRIX_DIRECT_FLAC_WAVEFORM === "0" || extname(file).toLowerCase() !== ".flac") return;
  return readFlacTrackClock(file);
}

function decodeLocalAudio(source: string, directory: string, sampleRate: number, isRemote: boolean): MediaUtilsAudioData {
  const file = localProbePathSync(source, directory, "getAudioData", "audio");
  const direct = process.env.RENDRIX_DIRECT_PCM_WHOLE === "0" ? undefined : readWavSampleLayout(file);
  if (direct?.rate === sampleRate) {
    if (direct.samples > maxWholeAudioFrames(sampleRate, direct.channels)) throw new Error(wholeAudioLimit);
    return wholeAudioResult(readWavWhole(file, direct), sampleRate, isRemote);
  }
  const flac = directFlacTrack(file);
  let channels = flac?.channels ?? 0;
  if (!flac) {
    const metadata = audioCommand("ffprobe", ["-v", "error", ...inputFlags,
      "-select_streams", "a:0", "-show_entries", "stream=channels", "-of", "json", "-i", file], 10_000);
    const { streams } = JSON.parse(metadata.toString()) as { streams?: { channels?: number }[] };
    if (!streams?.length) throw new Error("getAudioData found no audio stream");
    channels = streams[0]?.channels ?? 0;
  }
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) throw new Error("getAudioData supports 1 to 8 audio channels");
  // Read just beyond the limit so oversized inputs fail rather than quietly
  // providing timing and waveforms for truncated audio. The pipe stays bounded.
  const bytesPerFrame = channels * 4;
  const maxFrames = maxWholeAudioFrames(sampleRate, channels);
  const decodeSeconds = (maxFrames + 2) / sampleRate;
  const pcm = audioCommand("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-xerror",
    ...inputFlags, "-threads", "1", "-i", file, "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-t", decodeSeconds.toFixed(9), "-ac", String(channels), "-ar", String(sampleRate),
    "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"], 30_000);
  if (!pcm.length || pcm.length % bytesPerFrame) throw new Error("getAudioData received no complete PCM sample frames");
  const frames = pcm.length / bytesPerFrame;
  if (frames > maxFrames) throw new Error(wholeAudioLimit);
  const values = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const channelWaveforms = Array.from({ length: channels }, (_, channel) => {
    const samples = new Float32Array(frames);
    for (let i = 0, offset = channel * 4; i < frames; i++, offset += bytesPerFrame) {
      samples[i] = values.getFloat32(offset, true);
    }
    return samples;
  });
  return wholeAudioResult(channelWaveforms, sampleRate, isRemote);
}

type WindowedAudioOptions = {
  src: string; frame: number; fps: number; windowInSeconds: number; channelIndex?: number; requestInit?: unknown;
};

const windowedAudio = "useWindowedAudioData";
const maxWindowSeconds = 600;
const flacPrerollSeconds = 2;
const mp3PrerollSeconds = 4;
const pcmWavCodecs = new Set(["pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_u8", "pcm_f32le", "pcm_f64le"]);
// Round only values indistinguishable from an integer after a few float operations.
function floorAudioBoundary(value: number) {
  const rounded = Math.round(value);
  return Math.abs(rounded - value) <= Math.min(1e-6, 4 * Number.EPSILON * Math.max(1, value))
    ? rounded : Math.floor(value);
}

type WindowedTrack = {
  file: string; container: "wav" | "flac" | "mp3"; sampleRate: number; channels: number; samples: number;
  directPcm?: NonNullable<ReturnType<typeof readWavSampleLayout>>;
};
type WindowedResult = { audioData: MediaUtilsAudioData | null; dataOffsetInSeconds: number };

type PacketTiming = {
  pts?: number;
  duration?: number;
  side_data_list?: { side_data_type?: string; skip_samples?: number; discard_padding?: number }[];
};

function mp3DecodedSampleCount(file: string, sampleRate: number, timeBase: string | undefined,
  durationTicks: number, startTicks: number | undefined): number {
  const diagnostic = `${windowedAudio} requires verifiable MP3 gapless timing; convert the source to PCM WAV or FLAC`;
  const clock = /^(\d{1,12})\/(\d{1,12})$/.exec(timeBase ?? "");
  if (!clock || clock[1] === "0" || clock[2] === "0") throw new Error(diagnostic);
  const numerator = BigInt(clock[1]!) * BigInt(sampleRate), denominator = BigInt(clock[2]!);
  if (numerator < 1n || denominator < 1n) throw new Error(diagnostic);
  function samples(ticks?: number): number {
    if (typeof ticks !== "number" || !Number.isSafeInteger(ticks) || ticks < 0) throw new Error(diagnostic);
    const scaled = BigInt(ticks) * numerator;
    if (scaled % denominator !== 0n || scaled / denominator > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(diagnostic);
    }
    return Number(scaled / denominator);
  }

  function packets(interval: string): PacketTiming[] {
    const metadata = audioCommand("ffprobe", ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mp3",
      "-select_streams", "a:0", "-read_intervals", interval, "-show_packets",
      "-show_entries", "packet=pts,duration:packet_side_data=side_data_type,skip_samples,discard_padding",
      "-of", "json", "-i", file], 10_000, windowedAudio);
    return (JSON.parse(metadata.toString()) as { packets?: PacketTiming[] }).packets ?? [];
  }
  const reportedSamples = samples(durationTicks);
  const begin = packets("%+#1")[0];
  const headSkips = begin?.side_data_list?.filter(side => side.side_data_type === "Skip Samples") ?? [];
  const skip = headSkips[0]?.skip_samples ?? 0;
  if (begin?.pts !== 0 || headSkips.length !== 1 || !Number.isSafeInteger(skip) || skip <= 0 ||
      skip >= reportedSamples || samples(startTicks) !== skip) throw new Error(diagnostic);

  // FFmpeg 7 reports the padded packet duration; FFmpeg 8 can already omit
  // encoder padding. Check the real endpoint and match either convention.
  const tailStart = Math.max(0, reportedSamples / sampleRate - 2);
  const maxPacketEnd = Math.min(Number.MAX_SAFE_INTEGER, reportedSamples + 8192);
  const tail = packets(tailStart === 0 ? "%+#300" : `${tailStart.toFixed(6)}%+#300`);
  if (!tail.length || tail.length > 300) throw new Error(diagnostic);
  let next = samples(tail[0]?.pts), padding = 0;
  for (const packet of tail) {
    const size = samples(packet.duration);
    if (samples(packet.pts) !== next || size < 1 || size > 1152 || size > maxPacketEnd - next) throw new Error(diagnostic);
    next += size;
    const discards = packet.side_data_list?.filter(side => side.side_data_type === "Skip Samples") ?? [];
    const discard = discards[0]?.discard_padding ?? 0;
    if (discards.length > 1 || !Number.isSafeInteger(discard) || discard < 0 || discard > size) throw new Error(diagnostic);
    padding += discard;
  }
  const decodedSamples = next - skip - padding;
  if (decodedSamples < 1 || (reportedSamples !== next && reportedSamples !== decodedSamples)) throw new Error(diagnostic);
  return decodedSamples;
}

function probeWindowedTrack(src: string, directory: string): WindowedTrack {
  const file = localProbePathSync(src, directory, windowedAudio, "audio");
  const directPcm = process.env.RENDRIX_DIRECT_PCM_WINDOWS === "0" ? undefined : readWavSampleLayout(file);
  if (directPcm) return { file, container: "wav", sampleRate: directPcm.rate,
    channels: directPcm.channels, samples: directPcm.samples, directPcm };
  const flac = directFlacTrack(file);
  if (flac && flac.rate <= 96_000) return { file, container: "flac", sampleRate: flac.rate,
    channels: flac.channels, samples: flac.samples };
  const metadata = audioCommand("ffprobe", ["-v", "error", ...inputFlags, "-select_streams", "a:0",
    "-show_entries", "stream=codec_name,channels,sample_rate,duration_ts,time_base,start_pts:format=format_name",
    "-of", "json", "-i", file], 10_000, windowedAudio);
  const { streams, format } = JSON.parse(metadata.toString()) as {
    streams?: { codec_name?: string; channels?: number; sample_rate?: string; duration_ts?: number; time_base?: string; start_pts?: number }[];
    format?: { format_name?: string };
  };
  const stream = streams?.[0], container = format?.format_name;
  const codec = stream?.codec_name;
  if (!stream || !codec || !((container === "wav" && pcmWavCodecs.has(codec)) ||
      (container === "flac" && codec === "flac") || (container === "mp3" && codec === "mp3"))) {
    throw new Error(`${windowedAudio} currently requires a local PCM WAV, FLAC or gapless MP3 file`);
  }
  const sampleRate = Number(stream.sample_rate), channels = stream.channels ?? 0, duration = stream.duration_ts ?? 0;
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96_000 ||
      !Number.isInteger(channels) || channels < 1 || channels > 8 ||
      !Number.isSafeInteger(duration) || duration < 1 || (container !== "mp3" && stream.time_base !== `1/${sampleRate}`)) {
    throw new Error(`${windowedAudio} requires 8–96 kHz, 1–8 channels, and a valid audio sample clock`);
  }
  const samples = container === "mp3"
    ? mp3DecodedSampleCount(file, sampleRate, stream.time_base, duration, stream.start_pts) : duration;
  return { file, container, sampleRate, channels, samples };
}

function decodeWindowWithFfmpeg(track: WindowedTrack, first: number, count: number, channel: number) {
  const { file, container, sampleRate } = track;
  // Compressed formats may not decode stably immediately after seeking.
  // Discard a bounded lead-in by sample count; sparse VBR MP3 needs more
  // preroll than FLAC with some FFmpeg versions.
  const preroll = container === "mp3" ? mp3PrerollSeconds : container === "flac" ? flacPrerollSeconds : 0;
  const seek = Math.max(0, first - preroll * sampleRate);
  // FFmpeg's explicit seek to zero does not always preserve MP3 encoder delay.
  const seekFlags = container === "mp3" && seek === 0 ? [] : ["-ss", (seek / sampleRate).toFixed(9)];
  const skip = first - seek;
  // Input seek avoids decoding the prefix; atrim limits the output and pan
  // selects a channel without averaging it with other channels.
  const pcm = audioCommand("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-xerror",
    "-protocol_whitelist", "file", "-format_whitelist", container, "-threads", "1",
    ...seekFlags, "-i", file, "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-af", `pan=mono|c0=c${channel},atrim=start_sample=${skip}:end_sample=${skip + count}`,
    "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"], 30_000, windowedAudio, count * 4 + 65_536);
  if (pcm.length !== count * 4) throw new Error(`${windowedAudio} received an incomplete PCM window`);
  const floats = new Float32Array(count), source = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  for (let i = 0; i < count; i++) floats[i] = source.getFloat32(i * 4, true);
  return floats;
}

function decodeWindow(track: WindowedTrack, first: number, count: number, channel: number,
  isRemote: boolean): MediaUtilsAudioData {
  const { file, directPcm, sampleRate, samples } = track;
  const floats = directPcm ? readWavWindow(file, directPcm, first, count, channel)
    : decodeWindowWithFfmpeg(track, first, count, channel);
  decodedSpectrumPeaks.set(floats, undefined);
  return { channelWaveforms: [floats], sampleRate, durationInSeconds: samples / sampleRate, numberOfChannels: 1,
    resultId: crypto.randomUUID(), isRemote };
}

/** Entry-local cache: native SSR needs audio synchronously on the first frame. */
export function createLocalAudioDataReader(directory: string) {
  const cache = new Map<string, { data: MediaUtilsAudioData; bytes: number }>();
  let cachedBytes = 0;
  const tracks = new Map<string, WindowedTrack>();
  function cachedData(key: string, decode: () => MediaUtilsAudioData) {
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.data;
    }
    const data = decode();
    const bytes = data.channelWaveforms.reduce((sum, channel) => sum + channel.byteLength, 0);
    while (cachedBytes + bytes > maxCachedBytes || cache.size >= maxCacheEntries) {
      const oldest = cache.keys().next().value as string;
      cachedBytes -= cache.get(oldest)!.bytes;
      cache.delete(oldest);
    }
    cache.set(key, { data, bytes });
    cachedBytes += bytes;
    return data;
  }
  function read(source: string, options: AudioDataOptions = {}, isRemote = false): MediaUtilsAudioData {
    const sampleRate = sampleRateFor(options);
    return cachedData(JSON.stringify([source, sampleRate, isRemote]),
      () => decodeLocalAudio(source, directory, sampleRate, isRemote));
  }
  function readWindow({ src, frame, fps, windowInSeconds, channelIndex = 0, requestInit }: WindowedAudioOptions,
    isRemote = false): WindowedResult {
    if (requestInit !== undefined) throw new Error(`${windowedAudio} cannot use requestInit or fetch remote media`);
    if (!Number.isFinite(frame) || !Number.isFinite(fps) || fps <= 0 ||
        !Number.isFinite(windowInSeconds) || windowInSeconds <= 0 || windowInSeconds > maxWindowSeconds) {
      throw new RangeError(`${windowedAudio} requires a finite frame, positive fps and windowInSeconds up to ${maxWindowSeconds}`);
    }
    if (!Number.isSafeInteger(channelIndex) || channelIndex < 0 || channelIndex > 7) {
      throw new RangeError(`${windowedAudio} requires an existing channelIndex`);
    }
    const time = Math.max(0, frame / fps);
    if (!Number.isFinite(time)) throw new RangeError(`${windowedAudio} time is outside the finite range`);
    let track = tracks.get(src);
    if (track) tracks.delete(src);
    else {
      track = probeWindowedTrack(src, directory);
      if (tracks.size >= maxCacheEntries) tracks.delete(tracks.keys().next().value!);
    }
    tracks.set(src, track);
    const { channels, sampleRate, samples } = track;
    if (channelIndex >= channels) throw new RangeError(`${windowedAudio} requires an existing channelIndex`);
    if (windowInSeconds * sampleRate < 1) throw new RangeError(`${windowedAudio} window must cover at least one sample`);
    if (time >= samples / sampleRate) return { audioData: null, dataOffsetInSeconds: 0 };
    const bucket = floorAudioBoundary(time / windowInSeconds);
    const first = floorAudioBoundary(Math.max(0, (bucket - 1) * windowInSeconds) * sampleRate);
    const last = Math.min(samples, floorAudioBoundary((bucket + 2) * windowInSeconds * sampleRate));
    const count = last - first;
    if (!Number.isSafeInteger(count) || count < 1 || count * 4 > maxDecodedBytes) {
      throw new RangeError(`${windowedAudio} window exceeds the 128 MiB decoded-audio limit or has no samples`);
    }
    return {
      audioData: cachedData(JSON.stringify(["window", src, first, last, channelIndex, isRemote]),
        () => decodeWindow(track, first, count, channelIndex, isRemote)),
      dataOffsetInSeconds: first / sampleRate,
    };
  }
  return { read, readWindow, clear() { cache.clear(); tracks.clear(); cachedBytes = 0; } };
}

type WaveformOptions = {
  audioData: MediaUtilsAudioData;
  startTimeInSeconds: number;
  durationInSeconds: number;
  numberOfSamples: number;
  channel?: number;
  outputRange?: "minus-one-to-one" | "zero-to-one";
  dataOffsetInSeconds?: number;
  normalize?: boolean;
};

export function getWaveformPortion({ audioData, startTimeInSeconds, durationInSeconds, numberOfSamples,
  channel = 0, outputRange = "zero-to-one", dataOffsetInSeconds = 0, normalize = true }: WaveformOptions) {
  const waveform = audioData.channelWaveforms[channel];
  if (!Number.isSafeInteger(channel) || channel < 0 || !waveform) throw new RangeError("getWaveformPortion requires an existing audio channel");
  if (!Number.isSafeInteger(numberOfSamples) || numberOfSamples < 0 || numberOfSamples > 65_536) {
    throw new RangeError("getWaveformPortion numberOfSamples must be an integer from 0 to 65536");
  }
  if (outputRange !== "zero-to-one" && outputRange !== "minus-one-to-one") {
    throw new Error("getWaveformPortion outputRange must be zero-to-one or minus-one-to-one");
  }
  // Quantize both endpoints on the source clock before partitioning into bins.
  const relativeStart = startTimeInSeconds - dataOffsetInSeconds;
  const origin = Math.floor(relativeStart * audioData.sampleRate);
  const endSample = Math.floor((relativeStart + durationInSeconds) * audioData.sampleRate);
  const count = endSample - origin;
  if (!Number.isSafeInteger(origin) || !Number.isSafeInteger(count) || count < 0 ||
      !Number.isSafeInteger(origin + count) || !(audioData.sampleRate > 0)) {
    throw new RangeError("getWaveformPortion requires a finite audio window");
  }
  if (!numberOfSamples) return [];
  const stride = Math.floor(count / numberOfSamples);
  if (!stride) return [];
  let peak = 0;
  const bars = Array.from({ length: numberOfSamples }, (_, index) => {
    // Divide by the full stride even at the edges; out-of-range data is silence.
    const from = origin + index * stride;
    const end = Math.min(from + stride, waveform.length);
    let total = 0;
    for (let i = Math.max(0, from); i < end; i++) total += Math.abs(waveform[i]!);
    const level = total / stride;
    peak = Math.max(peak, level);
    return { index, amplitude: outputRange === "minus-one-to-one" && index % 2 === 0 ? -level : level };
  });
  if (normalize && peak > 0) for (const bar of bars) bar.amplitude /= peak;
  return bars;
}

type VisualizeWaveformOptions = Pick<WaveformOptions, "audioData" | "numberOfSamples" | "channel" | "dataOffsetInSeconds" | "normalize"> & {
  frame: number; fps: number; windowInSeconds: number;
};

export function visualizeAudioWaveform({ audioData, frame, fps, windowInSeconds, numberOfSamples,
  channel, dataOffsetInSeconds, normalize = false }: VisualizeWaveformOptions): number[] {
  if (!Number.isFinite(frame) || !Number.isFinite(fps) || fps <= 0 || !Number.isFinite(windowInSeconds) || windowInSeconds <= 0) {
    throw new RangeError("visualizeAudioWaveform requires a finite frame, positive fps and positive windowInSeconds");
  }
  if (windowInSeconds * audioData.sampleRate < numberOfSamples) {
    throw new RangeError("visualizeAudioWaveform needs at least numberOfSamples PCM samples in the window");
  }
  return getWaveformPortion({
    audioData, startTimeInSeconds: frame / fps - windowInSeconds / 2, durationInSeconds: windowInSeconds,
    numberOfSamples, channel, dataOffsetInSeconds, normalize, outputRange: "minus-one-to-one",
  }).map(bar => bar.amplitude);
}

type SvgPoint = { readonly x: number; readonly y: number };

/** Interpolate the supplied vertices with cubic segments tangent to their neighbors. */
export function createSmoothSvgPath({ points }: { readonly points: readonly SvgPoint[] }): string {
  if (points.length === 0) return "";
  for (const point of points) {
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) {
      throw new RangeError("createSmoothSvgPath requires finite point coordinates");
    }
  }
  const first = points[0]!;
  const segments = [`M ${first.x},${first.y}`];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]!, to = points[i]!;
    const before = points[i - 2] ?? from;
    const after = points[i + 1] ?? to;
    // The same tangent on either side of each vertex makes joins continuous.
    const x1 = from.x + (to.x - before.x) / 5;
    const y1 = from.y + (to.y - before.y) / 5;
    const x2 = to.x - (after.x - from.x) / 5;
    const y2 = to.y - (after.y - from.y) / 5;
    if (![x1, y1, x2, y2].every(Number.isFinite)) {
      throw new RangeError("createSmoothSvgPath control points exceed the finite coordinate range");
    }
    segments.push(`C ${x1},${y1} ${x2},${y2} ${to.x},${to.y}`);
  }
  return segments.join(" ");
}

type VisualizeSpectrumOptions = {
  audioData: MediaUtilsAudioData;
  frame: number;
  fps: number;
  numberOfSamples: number;
  smoothing?: boolean;
  optimizeFor?: "accuracy" | "speed";
  dataOffsetInSeconds?: number;
};

function pcmScale(sample: number): number {
  return sample * (sample < 0 ? 32768 : 32767);
}

function spectrumPeak(samples: Float32Array): number {
  const cached = decodedSpectrumPeaks.get(samples);
  if (cached !== undefined) return cached;
  let peak = 0;
  for (const sample of samples) {
    const magnitude = Math.abs(pcmScale(sample));
    if (Number.isFinite(magnitude) && magnitude > peak) peak = magnitude;
  }
  if (decodedSpectrumPeaks.has(samples)) decodedSpectrumPeaks.set(samples, peak);
  return peak;
}

/** An in-place radix-2 transform with a bit-reversed input layout. */
function fft(real: Float64Array, imag: Float64Array) {
  for (let size = 2; size <= real.length; size *= 2) {
    const half = size / 2, angle = -2 * Math.PI / size;
    const stepRe = Math.cos(angle), stepIm = Math.sin(angle);
    for (let left = 0; left < real.length; left += size) {
      let re = 1, im = 0;
      for (let j = 0; j < half; j++) {
        const a = left + j, b = a + half;
        const u = real[b]! * re - imag[b]! * im;
        const v = real[b]! * im + imag[b]! * re;
        real[b] = real[a]! - u; imag[b] = imag[a]! - v;
        real[a] = real[a]! + u; imag[a] = imag[a]! + v;
        const nextRe = re * stepRe - im * stepIm;
        im = re * stepIm + im * stepRe;
        re = nextRe;
      }
    }
  }
}

function spectrumAt(samples: Float32Array, center: number, count: number, peak: number): number[] {
  const start = center - count;
  if (!peak || center + count <= 0 || start >= samples.length) return Array<number>(count).fill(0);
  const size = 2 * count;
  const real = new Float64Array(size), imag = new Float64Array(size);
  for (let i = 0, reversed = 0; i < size; i++) {
    // Round to Float32 before converting to signed PCM16.
    real[reversed] = (Math.fround(pcmScale(samples[start + i] ?? 0)) << 16) >> 16;
    let bit = size >> 1;
    while (bit && (reversed & bit)) { reversed ^= bit; bit >>= 1; }
    reversed ^= bit;
  }
  fft(real, imag);
  const bins = Array.from({ length: count }, (_, i) => Math.hypot(real[i]!, imag[i]!) / count / peak);
  // Keep the endpoints and smooth neighboring frequencies before optional frame blending.
  const raw = bins.slice();
  for (let i = 1; i < count - 1; i++) bins[i] = (raw[i - 1]! + raw[i]! + raw[i + 1]!) / 3;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < count - 1; i++) bins[i] = (bins[i - 1]! + bins[i]! + bins[i + 1]!) / 3;
  }
  return bins;
}

/** Analyze the first channel with the same bounded FFT for either optimizeFor mode. */
export function visualizeAudio({ audioData, frame, fps, numberOfSamples, smoothing = true,
  optimizeFor = "accuracy", dataOffsetInSeconds = 0 }: VisualizeSpectrumOptions): number[] {
  if (!Number.isSafeInteger(numberOfSamples) || numberOfSamples < 1 || numberOfSamples > 65_536 ||
      (numberOfSamples & (numberOfSamples - 1)) !== 0) {
    throw new RangeError("visualizeAudio numberOfSamples must be a power of two from 1 to 65536");
  }
  if (optimizeFor !== "accuracy" && optimizeFor !== "speed") {
    throw new RangeError("visualizeAudio optimizeFor must be accuracy or speed");
  }
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(frame) || !Number.isFinite(dataOffsetInSeconds) ||
      !Number.isFinite(audioData.sampleRate) || audioData.sampleRate <= 0) {
    throw new RangeError("visualizeAudio requires a finite frame and offset, positive fps and positive sampleRate");
  }
  const samples = audioData.channelWaveforms[0];
  if (!samples || samples.length < 2 * numberOfSamples) {
    throw new RangeError("visualizeAudio needs at least twice numberOfSamples PCM samples in the first channel");
  }
  const peak = spectrumPeak(samples);
  const at = (f: number) => {
    const center = Math.floor((f / fps - dataOffsetInSeconds) * audioData.sampleRate);
    if (!Number.isSafeInteger(center) || Math.abs(center) > Number.MAX_SAFE_INTEGER - numberOfSamples) {
      throw new RangeError("visualizeAudio sample position is outside the safe integer range");
    }
    return spectrumAt(samples, center, numberOfSamples, peak);
  };
  const current = at(frame);
  if (!smoothing) return current;
  const previous = at(frame - 1), next = at(frame + 1);
  return current.map((value, i) => (previous[i]! + value + next[i]!) / 3);
}
