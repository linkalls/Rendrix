import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { isNarrationWavRate, localAudioPath, runAudioCommand as run, textOutput } from "./audio-command";
import { chapterSampleRange, checkAacClock } from "./chapter-audio-clock";
import { readMp4PacketDigest } from "./mp4-packet-digest";
import { mp4FileStatus, publishStagedMp4, sameFileRevision } from "./publish-mp4";
import { chapterProbeEntries, type ProbedMp4Chapter } from "./mp4-chapters";

export type ExtractAudioOptions = {
  videoSource: string;
  audioOutput: string;
  /** Select a zero-based audio track, not a container stream index. */
  audioStreamIndex?: number;
  /** Select the only audio track with this three-letter language tag. */
  audioLanguage?: string;
  /** Decode this one-based MP4 chapter to 24-bit PCM WAV instead of stream-copying. */
  chapter?: number;
  /** Decode a half-open interval on the MP4 clock to 24-bit PCM WAV. */
  startMs?: number;
  endMs?: number;
  /** Replace the destination only after the new output has been verified. */
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  cancelSignal?: AbortSignal;
};

const keys = new Set(["videoSource", "audioOutput", "audioStreamIndex", "audioLanguage", "chapter", "startMs", "endMs", "force", "timeoutMs", "signal", "cancelSignal"]);
const sourceDemuxers = "mov,matroska,webm,mpegts";
const outputFormats = new Map<string, { format: string; codecs: readonly string[] }>([
  [".m4a", { format: "ipod", codecs: ["aac", "alac"] }],
  [".aac", { format: "adts", codecs: ["aac"] }],
  [".mp3", { format: "mp3", codecs: ["mp3"] }],
  [".opus", { format: "opus", codecs: ["opus"] }],
  [".ogg", { format: "ogg", codecs: ["opus", "vorbis"] }],
  [".flac", { format: "flac", codecs: ["flac"] }],
  [".wav", { format: "wav", codecs: ["pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_f32le"] }],
]);
type Track = { codec_type?: string; codec_name?: string; sample_rate?: string; channels?: number; nb_read_packets?: string; profile?: string; start_time?: string; time_base?: string; duration_ts?: number };

type AudioTrackProbe = {
  index: number; codec_name?: string; sample_rate?: string; channels?: number;
  tags?: { language?: string; title?: string; handler_name?: string };
  disposition?: { default?: number };
};

async function probeAudioTracks(source: string, timeoutMs: number, signal?: AbortSignal, demuxers = sourceDemuxers) {
  const { stdout } = await run(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", demuxers,
    "-select_streams", "a", "-show_entries",
    "stream=index,codec_name,sample_rate,channels:stream_tags=language,title,handler_name:stream_disposition=default", "-of", "json", source,
  ], "source audio track inspection", timeoutMs, signal, textOutput);
  return (JSON.parse(stdout) as { streams?: AudioTrackProbe[] }).streams ?? [];
}

/** Inspect local audio tracks without extracting audio or modifying the source. */
export async function listAudioTracks(videoSource: string, timeoutMs = 120_000, signal?: AbortSignal) {
  const source = localAudioPath(videoSource, "videoSource", "listAudioTracks");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Invalid listAudioTracks timeoutMs");
  }
  signal?.throwIfAborted();
  if (!(await lstat(source)).isFile()) throw new Error("Video source must be a regular local file");
  return (await probeAudioTracks(source, timeoutMs, signal)).map((track, audioStreamIndex) => ({
    audioStreamIndex,
    containerStreamIndex: track.index,
    codec: track.codec_name ?? null,
    sampleRateHz: Number(track.sample_rate) || null,
    channels: track.channels ?? null,
    language: track.tags?.language ?? null,
    title: track.tags?.title ?? null,
    handlerName: track.tags?.handler_name ?? null,
    isDefault: track.disposition?.default === 1,
  }));
}

/** Resolve a unique language tag to the audio-relative index used by FFmpeg. */
export async function selectAudioLanguage(source: string, language: string, timeoutMs: number,
  signal?: AbortSignal, demuxers = sourceDemuxers) {
  const streams = await probeAudioTracks(source, timeoutMs, signal, demuxers);
  return resolveAudioLanguageIndex(streams.map(track => track.tags?.language), language);
}

/** Identify one track using language tags from the caller's existing probe. */
export function resolveAudioLanguageIndex(tags: readonly unknown[], language: string) {
  const normalized = language.toLowerCase();
  const matches = tags.flatMap((tag, index) => typeof tag === "string" && tag.toLowerCase() === normalized ? [index] : []);
  if (!matches.length) throw new Error(`No audio stream tagged with language ${normalized}`);
  if (matches.length > 1) throw new Error(`Multiple audio streams tagged with language ${normalized}; select an audio stream index`);
  if (matches[0]! > 1023) throw new RangeError("Matched audio index exceeds 1023");
  return matches[0]!;
}

async function probe(path: string, options: { select?: number; verify?: boolean; timeoutMs: number; signal?: AbortSignal }) {
  const { select, verify, timeoutMs, signal } = options;
  const { stdout } = await run(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file",
    ...(verify ? ["-count_packets"] : ["-format_whitelist", sourceDemuxers]),
    ...(select === undefined ? [] : ["-select_streams", `a:${select}`]),
    "-show_entries", "stream=codec_name,codec_type,sample_rate,channels,nb_read_packets,duration_ts,time_base", "-of", "json", path,
  ], verify ? "extracted audio verification" : "source audio inspection", timeoutMs, signal, textOutput);
  return (JSON.parse(stdout) as { streams?: Track[] }).streams ?? [];
}

/** Shared sample-clock check for MP4 chapter audio operations. */
export async function inspectChapterAudioRange(source: string, index: number, chapter: number,
  timeoutMs: number, signal?: AbortSignal, operation = "Chapter extraction") {
  return inspectMp4AudioRange(source, index, { chapter }, timeoutMs, signal, operation);
}

export async function inspectMp4AudioRange(source: string, index: number,
  selection: { chapter: number } | { startMs: number; endMs: number },
  timeoutMs: number, signal: AbortSignal | undefined, operation: string) {
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const inputArgs = ["-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", `a:${index}`];
  const { stdout } = await run(ffprobe, [...inputArgs, "-show_entries",
    "format=start_time,duration:stream=codec_type,codec_name,profile,start_time,time_base,duration_ts,sample_rate,channels" +
    ("chapter" in selection ? ":" + chapterProbeEntries : ""), "-of", "json", source], "MP4 audio range inspection", timeoutMs, signal, textOutput);
  const report = JSON.parse(stdout) as { streams?: Track[]; chapters?: ProbedMp4Chapter[];
    format?: { start_time?: string; duration?: string } };
  const track = report.streams?.[0], rate = Number(track?.sample_rate), samples = Number(track?.duration_ts);
  const duration = Number(report.format?.duration);
  if (!track || track.codec_type !== "audio") throw new Error(`No audio stream at index ${index}`);
  if (track.codec_name !== "aac" || track.profile !== "LC" || Number(track.start_time) !== 0 ||
      (!("chapter" in selection) && Number(report.format?.start_time) !== 0) ||
      track.time_base !== `1/${rate}` || (track.channels !== 1 && track.channels !== 2) ||
      !isNarrationWavRate(rate) || !(duration > 0 && duration <= 43_200) ||
      !Number.isSafeInteger(samples) || samples <= 0 || Math.abs(samples - Math.round(duration * rate)) > Math.ceil(.002 * rate)) {
    throw new Error(`${"${operation}"} requires a zero-start mono/stereo AAC-LC track spanning the MP4`);
  }
  const range = "chapter" in selection ? chapterSampleRange(report, selection.chapter, rate, samples) : {
    start: Math.round(selection.startMs / 1000 * rate),
    end: Math.round(selection.endMs / 1000 * rate),
  };
  if (range.start >= range.end || range.end > samples) throw new Error("Time range is outside the source audio track");
  await run(ffprobe, [...inputArgs, "-show_frames", "-show_entries", "frame=pts,nb_samples:frame_side_data=",
    "-of", "compact", source], "MP4 audio clock verification", timeoutMs, signal,
    stdout => checkAacClock(stdout, samples, operation));
  return { ...range, track };
}

async function packetDigest(output: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  const hasher = new Bun.CryptoHasher("sha256");
  let pending = "", count = 0;
  function packet(line: string) {
    const key = line.trim();
    if (!/^SHA256:[\da-f]{64}$/iu.test(key)) throw new Error("Invalid FFprobe packet fingerprint");
    hasher.update(key);
    count++;
  }
  for await (const chunk of output) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop()!;
    for (const line of lines) packet(line);
    if (pending.length > 80) throw new Error("Invalid FFprobe packet fingerprint");
  }
  pending += decoder.decode();
  if (pending) packet(pending);
  return { hash: hasher.digest("hex"), count };
}

async function compareOpusPackets(source: string, stage: string, index: number, packets: number, timeoutMs: number,
  signal?: AbortSignal) {
  const fingerprint = (path: string, stream: number, input: boolean) => run(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file",
    ...(input ? ["-format_whitelist", sourceDemuxers] : ["-f", "ogg"]),
    "-select_streams", `a:${stream}`, "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=data_hash:packet_side_data=", "-of", "default=nw=1:nk=1", path,
  ], "Opus packet verification", timeoutMs, signal, packetDigest, input);
  const { stdout: before } = await fingerprint(source, index, true);
  const { stdout: after } = await fingerprint(stage, 0, false);
  if (before.count !== packets || after.count !== packets || before.hash !== after.hash) {
    throw new Error("Audio output failed Opus packet verification");
  }
  // A true decode failure must still prevent publication. Decompress to a
  // discard sink only in this compatibility check; don't alter the staged file.
  await run(process.env.RENDRIX_FFMPEG || "ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-err_detect", "explode",
    "-protocol_whitelist", "file", "-f", "ogg", "-i", stage, "-map", "0:a:0", "-f", "null", "-",
  ], "Opus decode verification", timeoutMs, signal, textOutput);
}

async function inspectAacM4a(path: string, index: number, timeoutMs: number, signal?: AbortSignal) {
  const { stdout } = await run(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", "a:" + index,
    "-show_data_hash", "sha256", "-show_entries",
    "stream=codec_name,profile,extradata_hash,channel_layout,time_base,start_pts,duration_ts:stream_tags=language,handler_name",
    "-of", "json", path,
  ], "AAC track configuration inspection", timeoutMs, signal, textOutput);
  return (JSON.parse(stdout) as { streams?: Array<Record<string, unknown>> }).streams?.[0];
}

/** Copy one local audio stream, or decode an explicitly selected MP4 chapter or interval to WAV. */
export async function extractAudio(options: ExtractAudioOptions): Promise<void> {
  for (const key of Object.keys(options)) if (!keys.has(key)) throw new Error(`Unsupported native extractAudio option: ${key}`);
  const { videoSource, audioOutput, audioStreamIndex: requestedIndex, audioLanguage, chapter, startMs, endMs, force = false, timeoutMs = 120_000, cancelSignal } = options;
  const source = localAudioPath(videoSource, "videoSource", "extractAudio");
  const output = localAudioPath(audioOutput, "audioOutput", "extractAudio");
  const extension = extname(output).toLowerCase();
  const timed = startMs !== undefined || endMs !== undefined;
  if (timed && chapter !== undefined) throw new Error("extractAudio chapter cannot be combined with a time range");
  if (timed && (startMs === undefined || endMs === undefined ||
    !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs || endMs > 43_200_000)) {
    throw new RangeError("extractAudio requires both startMs and endMs as ordered nonnegative whole milliseconds, up to 12 hours");
  }
  if (timed && (extname(source).toLowerCase() !== ".mp4" || extension !== ".wav")) {
    throw new Error("Time range extraction requires a .wav output and a local .mp4 input");
  }
  if (chapter !== undefined) {
    if (!Number.isInteger(chapter) || chapter < 1 || chapter > 64) {
      throw new RangeError("extractAudio chapter must be a one-based integer from 1 to 64");
    }
    if (extname(source).toLowerCase() !== ".mp4" || extension !== ".wav") {
      throw new Error("Chapter extraction requires a .wav output and a local .mp4 input");
    }
  }
  const muxer = outputFormats.get(extension);
  if (!muxer) throw new Error("extractAudio output must be .m4a, .aac, .mp3, .opus, .ogg, .flac, or .wav");
  if (audioLanguage !== undefined && (typeof audioLanguage !== "string" || !/^[a-z]{3}$/iu.test(audioLanguage))) {
    throw new TypeError("extractAudio audioLanguage must be a three-letter language tag");
  }
  if (audioLanguage !== undefined && requestedIndex !== undefined) throw new Error("Pass either audioLanguage or audioStreamIndex, not both");
  if (requestedIndex !== undefined && (!Number.isSafeInteger(requestedIndex) || requestedIndex < 0 || requestedIndex > 1023)) {
    throw new RangeError("extractAudio audioStreamIndex must be an integer from 0 to 1023");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid extractAudio timeoutMs");
  if (typeof force !== "boolean") throw new TypeError("extractAudio force must be a boolean");
  if (options.signal !== undefined && cancelSignal !== undefined) throw new Error("Pass either signal or cancelSignal, not both");
  const signal = options.signal ?? cancelSignal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Expected an AbortSignal");
  signal?.throwIfAborted();
  if (source === output) throw new Error("Audio output must differ from video source");
  const input = await mp4FileStatus(source);
  if (!input?.isFile()) throw new Error("Video source must be a regular local file");
  const existing = await mp4FileStatus(output);
  if (existing && !existing.isFile()) throw new Error("Audio output must be a regular file");
  if (existing && (input.dev === existing.dev && input.ino === existing.ino)) throw new Error("Audio output must differ from video source");
  if (existing && !force) throw new Error("Audio output already exists");
  const audioStreamIndex = audioLanguage === undefined ? requestedIndex ?? 0
    : await selectAudioLanguage(source, audioLanguage.toLowerCase(), timeoutMs, signal);
  const range = chapter !== undefined ? await inspectChapterAudioRange(source, audioStreamIndex, chapter, timeoutMs, signal) :
    startMs !== undefined && endMs !== undefined ? await inspectMp4AudioRange(source, audioStreamIndex,
      { startMs, endMs }, timeoutMs, signal, "Time range extraction") : undefined;
  const track = range?.track ?? (await probe(source, { select: audioStreamIndex, timeoutMs, signal }))[0];
  if (track?.codec_type !== "audio" || !track.codec_name) throw new Error(`No audio stream at index ${audioStreamIndex}`);
  if (!range && !muxer.codecs.includes(track.codec_name)) {
    throw new Error(`Cannot copy ${track.codec_name} into ${extension} without transcoding`);
  }
  const verifyAac = !range && track.codec_name === "aac" && extension === ".m4a" && extname(source).toLowerCase() === ".mp4";
  const aacBefore = verifyAac ? await inspectAacM4a(source, audioStreamIndex, timeoutMs, signal) : undefined;
  if (verifyAac && (!aacBefore?.extradata_hash || typeof aacBefore.start_pts !== "number" ||
      typeof aacBefore.duration_ts !== "number" || aacBefore.duration_ts <= 0)) {
    throw new Error("Cannot verify the MP4 AAC codec configuration and clock");
  }
  const sourceTags = aacBefore?.tags as { language?: string; handler_name?: string } | undefined;
  const aacMetadata = [sourceTags?.language && "language=" + sourceTags.language,
    sourceTags?.handler_name && "handler_name=" + sourceTags.handler_name]
    .flatMap(tag => tag ? ["-metadata:s:a:0", tag] : []);
  const parent = dirname(output);
  await mkdir(parent, { recursive: true });
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(parent, ".rendrix-extract-"));
  const staged = join(dir, "audio" + extension);
  try {
    // FFmpeg 8.0.1 can emit an error at Opus parser flush despite copying all
    // packets successfully (fixed upstream in 618fc15e65). Don't accept any real
    // failure or publish this result without independently checking the audio.
    const { opusEof } = await run(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file",
      ...(verifyAac ? ["-copyts"] : []),
      ...(range || verifyAac ? ["-f", "mov"] : ["-format_whitelist", sourceDemuxers]), "-i", source, "-map", `0:a:${audioStreamIndex}`,
      "-map_metadata", "-1",
      "-map_metadata:s:a", "-1", "-map_chapters", "-1", ...aacMetadata,
      ...(range ? ["-af", `atrim=start_sample=${range.start}:end_sample=${range.end},asetpts=N/SR/TB`,
        "-c:a", "pcm_s24le", "-rf64", "auto"] : ["-c:a", "copy"]), "-f", muxer.format, staged,
    ], range ? "MP4 audio range decode" : "audio stream copy", timeoutMs, signal, textOutput, !range && track.codec_name === "opus");
    const streams = await probe(staged, { verify: true, timeoutMs, signal });
    const [out] = streams;
    if (streams.length !== 1 || out.codec_type !== "audio" || out.codec_name !== (range ? "pcm_s24le" : track.codec_name) ||
        out.channels !== track.channels || out.sample_rate !== track.sample_rate ||
        !(Number(out.nb_read_packets) > 0) ||
        (range && (Number(out.duration_ts) !== range.end - range.start || out.time_base !== `1/${out.sample_rate}`))) {
      throw new Error("Audio output failed stream verification");
    }
    if (opusEof) await compareOpusPackets(source, staged, audioStreamIndex, Number(out.nb_read_packets), timeoutMs, signal);
    if (verifyAac && aacBefore) {
      const [aacAfter, before, after] = await Promise.all([
        inspectAacM4a(staged, 0, timeoutMs, signal),
        readMp4PacketDigest(source, "a:" + audioStreamIndex, timeoutMs, signal),
        readMp4PacketDigest(staged, "a:0", timeoutMs, signal),
      ]);
      const keys = ["codec_name", "profile", "extradata_hash", "channel_layout", "time_base", "start_pts", "duration_ts"];
      const outputTags = aacAfter?.tags as typeof sourceTags;
      if (!aacAfter || keys.some(key => aacBefore[key] !== aacAfter[key]) ||
          (sourceTags?.language ?? "und") !== (outputTags?.language ?? "und") ||
          (sourceTags?.handler_name && sourceTags.handler_name !== outputTags?.handler_name) ||
          !before.count || before.count !== after.count || before.count !== Number(out.nb_read_packets) ||
          before.sha256 !== after.sha256) throw new Error("Audio output changed AAC packets, timing, or track metadata");
    }
    signal?.throwIfAborted();
    if (!sameFileRevision(input, await mp4FileStatus(source))) throw new Error("Audio source changed during extraction");
    await publishStagedMp4(staged, output, existing, signal);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
