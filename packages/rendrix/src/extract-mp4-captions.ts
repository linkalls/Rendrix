import { lstat } from "node:fs/promises";
import { extname } from "node:path";
import { localAudioPath, runAudioCommand } from "./audio-command";
import { parseSrt, type Subtitle } from "./timeline";
import { chapterManifestFromProbe } from "./extract-mp4-chapters";
import { chapterProbeEntries, mp4ChapterDurationMs } from "./mp4-chapters";
import { serializeSrt } from "./remotion-captions";
import { cropCaptionInterval } from "./retime-captions";

export type Mp4CaptionTrack = {
  track: number; codec: string; language: string | null; isDefault: boolean;
  /** MP4 track label, distinct from its language tag. */
  handlerName?: string;
  /** Present only when the MP4 declares a forced subtitle track. */
  isForced?: true;
};
export type ListMp4CaptionTracksOptions = { input: string; timeoutMs?: number; signal?: AbortSignal };
export type ExtractMp4CaptionsOptions = ListMp4CaptionTracksOptions & {
  track?: number;
  /** Three-letter MP4 language tag, only if unique. */
  language?: string;
  /** One-based embedded chapter, with rebased cue times. */
  chapter?: number;
  /** Inclusive start and exclusive end on the source clock, in integer milliseconds. */
  startMs?: number;
  endMs?: number;
};
export type ExtractedMp4Captions = { track: Mp4CaptionTrack; cues: Subtitle[]; srt: string };

type ProbedTrack = { codec_name?: unknown; tags?: {language?: unknown; handler_name?: unknown}; disposition?: {default?: unknown; forced?: unknown} };
type Probe = Parameters<typeof chapterManifestFromProbe>[0] & { streams?: ProbedTrack[] };
const maxTracks = 64;
const maxCues = 10_000;
const keys = new Set(["input", "timeoutMs", "signal"]);
const localMediaArgs = ["-v", "error", "-protocol_whitelist", "file", "-f", "mov"];

function boundedUtf8(limit: number) {
  return async (stdout: ReadableStream<Uint8Array>) => {
    const reader = stdout.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0, output = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return output + decoder.decode();
        bytes += value.byteLength;
        if (bytes > limit) throw new Error("MP4 caption extraction exceeds its output limit");
        output += decoder.decode(value, { stream: true });
      }
    } finally { reader.releaseLock(); }
  };
}

async function probeCaptions(options: ExtractMp4CaptionsOptions, extract = false) {
  for (const key of Object.keys(options)) {
    if (!keys.has(key) && !(extract && (key === "track" || key === "language" || key === "chapter" || key === "startMs" || key === "endMs"))) throw new Error("Unsupported MP4 caption option: " + key);
  }
  const input = localAudioPath(options.input, "input", "MP4 caption tools");
  if (extname(input).toLowerCase() !== ".mp4") throw new Error("Caption extraction requires a local MP4 input");
  const { timeoutMs = 120_000, signal, track, language, chapter, startMs, endMs } = options;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid caption timeoutMs");
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Invalid caption signal");
  if (language !== undefined && (typeof language !== "string" || !/^[a-z]{3}$/i.test(language))) {
    throw new Error("Caption language must be a three-letter MP4 tag, e.g. jpn or eng");
  }
  if (language !== undefined && track !== undefined) throw new Error("Choose either caption track or language, not both");
  if (track !== undefined && (!Number.isSafeInteger(track) || track < 0 || track >= maxTracks)) {
    throw new RangeError("Caption track must be a zero-based integer between 0 and 63");
  }
  if (chapter !== undefined && (!Number.isSafeInteger(chapter) || chapter < 1 || chapter > 64)) {
    throw new RangeError("Caption chapter must be a one-based integer from 1 to 64");
  }
  const timed = startMs !== undefined || endMs !== undefined;
  if (timed) {
    if (chapter !== undefined) throw new Error("Chapter and a timed caption range cannot be combined");
    if (startMs === undefined || endMs === undefined) throw new Error("Provide both start and end for a timed caption range");
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0) {
      throw new RangeError("Caption range requires nonnegative integer milliseconds");
    }
    if (endMs <= startMs) throw new RangeError("Caption range must end after start");
  }
  signal?.throwIfAborted();
  if (!(await lstat(input)).isFile()) throw new Error("MP4 source must be a regular file");
  const subtitleEntries = "stream=codec_name:stream_tags=language,handler_name:stream_disposition=default,forced";
  const entries = "format=start_time" + (timed || chapter !== undefined ? ",duration" : "") +
    ":" + subtitleEntries + (chapter !== undefined ? ":" + chapterProbeEntries : "");
  const { stdout } = await runAudioCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
    ...localMediaArgs, "-select_streams", "s",
    "-show_entries", entries,
    "-of", "json", input,
  ], "MP4 caption track list", timeoutMs, signal, boundedUtf8(64 * 1024));
  const probe = JSON.parse(stdout) as Probe;
  const streams = probe.streams ?? [];
  if (!Array.isArray(streams) || streams.length > maxTracks) throw new Error("Too many subtitle tracks");
  const tracks = streams.map((x, track): Mp4CaptionTrack => ({
    track, codec: typeof x.codec_name === "string" ? x.codec_name : "unknown",
    language: typeof x.tags?.language === "string" && /^[a-z]{3}$/u.test(x.tags.language) ? x.tags.language : null,
    isDefault: x.disposition?.default === 1,
    ...((typeof x.tags?.handler_name === "string" && x.tags.handler_name) ? { handlerName: x.tags.handler_name } : {}),
    ...(x.disposition?.forced === 1 ? { isForced: true as const } : {}),
  }));
  signal?.throwIfAborted();
  return { input, timeoutMs, signal, start: probe.format?.start_time, tracks, probe };
}

/** List selectable MP4 subtitle tracks without decoding the picture or modifying the file. */
export async function listMp4CaptionTracks(options: ListMp4CaptionTracksOptions): Promise<Mp4CaptionTrack[]> {
  return (await probeCaptions(options)).tracks;
}

/** Extract one MP4 text track as SRT and timed cues. No writes and no video/audio decoding. */
export async function extractMp4Captions(options: ExtractMp4CaptionsOptions): Promise<ExtractedMp4Captions> {
  const { input, timeoutMs, signal, start, tracks, probe } = await probeCaptions(options, true);
  if (!tracks.length) throw new Error("MP4 has no selectable subtitle tracks");
  const language = options.language?.toLowerCase();
  const matches = language === undefined ? undefined : tracks.filter(track => track.language === language);
  if (matches && !matches.length) throw new Error("MP4 has no subtitle track tagged " + language + "; use --list to see available tracks");
  if (matches && matches.length > 1) throw new Error("MP4 has multiple subtitle tracks tagged " + language +
    " (" + matches.map(track => track.track).join(", ") + "); choose one by index with --track");
  if (!matches && options.track === undefined && tracks.length !== 1) {
    throw new Error("MP4 has multiple subtitle tracks; select one by index or language");
  }
  const track = matches?.[0] ?? tracks[options.track ?? 0];
  if (!track) throw new Error("MP4 has no subtitle track " + options.track);
  if (track.codec !== "mov_text") throw new Error("Caption extraction supports MP4 mov_text tracks, not " + track.codec);
  if (typeof start !== "string" || !/^0(?:\.0+)?$/u.test(start)) {
    throw new Error("Caption extraction requires an MP4 starting at zero");
  }
  const chapter = options.chapter;
  let range: { startMs: number; endMs: number } | undefined;
  if (chapter !== undefined) {
    const chapters = chapterManifestFromProbe(probe);
    const selected = chapters[chapter - 1];
    if (!selected) throw new Error("Source MP4 has no chapter " + chapter);
    range = {
      startMs: selected.startMs,
      endMs: chapters[chapter]?.startMs ?? mp4ChapterDurationMs(Number(probe.format?.duration)),
    };
  } else if (options.startMs !== undefined && options.endMs !== undefined) {
    if (options.endMs > mp4ChapterDurationMs(Number(probe.format?.duration))) {
      throw new RangeError("Caption range exceeds the MP4 duration");
    }
    range = { startMs: options.startMs, endMs: options.endMs };
  }
  const { stdout: srt } = await runAudioCommand(process.env.RENDRIX_FFMPEG || "ffmpeg", [
    "-nostdin", ...localMediaArgs, "-i", input, "-map", "0:s:" + track.track,
    "-c:s", "srt", "-f", "srt", "pipe:1",
  ], "MP4 subtitle extraction", timeoutMs, signal, boundedUtf8(2 * 1024 * 1024));
  const cues = parseSrt(srt);
  if (cues.length > maxCues) throw new Error("Caption extraction supports at most 10,000 cues");
  signal?.throwIfAborted();
  if (!range) return { track, cues, srt };
  const clipped = cropCaptionInterval(cues, range.startMs, range.endMs);
  return { track, cues: clipped, srt: serializeSrt({
    lines: clipped.map(cue => [{ ...cue, timestampMs: null, confidence: null }]),
  }) };
}
