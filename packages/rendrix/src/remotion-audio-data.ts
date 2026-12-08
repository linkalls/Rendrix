import { localProbePathSync } from "./remotion-local-asset";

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

function audioCommand(tool: "ffmpeg" | "ffprobe", args: string[], timeout: number) {
  const binary = (tool === "ffmpeg" ? process.env.RENDRIX_FFMPEG : process.env.RENDRIX_FFPROBE) || tool;
  let result;
  try {
    result = Bun.spawnSync([binary, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout, killSignal: "SIGKILL",
      maxBuffer: tool === "ffmpeg" ? maxDecodedBytes + 65_536 : 1_048_576 });
  } catch {
    throw new Error(`getAudioData could not start ${tool}; install FFmpeg or set RENDRIX_${tool.toUpperCase()}`);
  }
  if (!result.success) throw new Error(`getAudioData ${tool} failed (invalid file, unsupported format or timeout)`);
  return result.stdout;
}

function decodeLocalAudio(source: string, directory: string, sampleRate: number, isRemote: boolean): MediaUtilsAudioData {
  const file = localProbePathSync(source, directory, "getAudioData", "audio");
  const metadata = audioCommand("ffprobe", ["-v", "error", ...inputFlags,
    "-select_streams", "a:0", "-show_entries", "stream=channels", "-of", "json", "-i", file], 10_000);
  const { streams } = JSON.parse(metadata.toString()) as { streams?: { channels?: number }[] };
  if (!streams?.length) throw new Error("getAudioData found no audio stream");
  const channels = streams[0]?.channels ?? 0;
  if (!Number.isInteger(channels) || channels < 1 || channels > 8) throw new Error("getAudioData supports 1 to 8 audio channels");
  // Read just beyond the limit so oversized inputs fail rather than quietly
  // providing timing and waveforms for truncated audio. The pipe stays bounded.
  const bytesPerFrame = channels * 4;
  const maxFrames = Math.min(sampleRate * 1800, Math.floor(maxDecodedBytes / bytesPerFrame));
  const decodeSeconds = (maxFrames + 2) / sampleRate;
  const pcm = audioCommand("ffmpeg", ["-nostdin", "-hide_banner", "-v", "error", "-xerror",
    ...inputFlags, "-threads", "1", "-i", file, "-map", "0:a:0", "-vn", "-sn", "-dn",
    "-t", decodeSeconds.toFixed(9), "-ac", String(channels), "-ar", String(sampleRate),
    "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"], 30_000);
  if (!pcm.length || pcm.length % bytesPerFrame) throw new Error("getAudioData received no complete PCM sample frames");
  const frames = pcm.length / bytesPerFrame;
  if (frames > maxFrames) throw new Error("getAudioData exceeds the 30-minute or 128 MiB decoded-audio limit; shorten the source or use a lower sampleRate");
  const values = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const channelWaveforms = Array.from({ length: channels }, (_, channel) => {
    const samples = new Float32Array(frames);
    for (let i = 0, offset = channel * 4; i < frames; i++, offset += bytesPerFrame) {
      samples[i] = values.getFloat32(offset, true);
    }
    return samples;
  });
  return { channelWaveforms, sampleRate, durationInSeconds: frames / sampleRate, numberOfChannels: channels,
    resultId: crypto.randomUUID(), isRemote };
}

/** Entry-local cache: native SSR needs audio synchronously on the first frame. */
export function createLocalAudioDataReader(directory: string) {
  const cache = new Map<string, { data: MediaUtilsAudioData; bytes: number }>();
  let cachedBytes = 0;
  function read(source: string, options: AudioDataOptions = {}, isRemote = false): MediaUtilsAudioData {
    const sampleRate = sampleRateFor(options);
    const key = JSON.stringify([source, sampleRate, isRemote]);
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.data;
    }
    const data = decodeLocalAudio(source, directory, sampleRate, isRemote);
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
  return { read, clear() { cache.clear(); cachedBytes = 0; } };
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
