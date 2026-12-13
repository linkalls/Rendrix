import { lstat } from "node:fs/promises";
import { extname } from "node:path";
import { localAudioPath, runAudioCommand } from "./audio-command";
import { parseSrt, type Subtitle } from "./timeline";

export type Mp4CaptionTrack = { track: number; codec: string; language: string | null; isDefault: boolean };
export type ListMp4CaptionTracksOptions = { input: string; timeoutMs?: number; signal?: AbortSignal };
export type ExtractMp4CaptionsOptions = ListMp4CaptionTracksOptions & { track?: number };
export type ExtractedMp4Captions = { track: Mp4CaptionTrack; cues: Subtitle[]; srt: string };

type ProbedTrack = { codec_name?: unknown; tags?: {language?: unknown}; disposition?: {default?: unknown} };
type Probe = { format?: {start_time?: unknown}; streams?: ProbedTrack[] };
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
    if (!keys.has(key) && !(extract && key === "track")) throw new Error("Unsupported MP4 caption option: " + key);
  }
  const input = localAudioPath(options.input, "input", "MP4 caption tools");
  if (extname(input).toLowerCase() !== ".mp4") throw new Error("Caption extraction requires a local MP4 input");
  const { timeoutMs = 120_000, signal, track } = options;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid caption timeoutMs");
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Invalid caption signal");
  if (track !== undefined && (!Number.isSafeInteger(track) || track < 0 || track >= maxTracks)) {
    throw new RangeError("Caption track must be a zero-based integer between 0 and 63");
  }
  signal?.throwIfAborted();
  if (!(await lstat(input)).isFile()) throw new Error("MP4 source must be a regular file");
  const { stdout } = await runAudioCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
    ...localMediaArgs, "-select_streams", "s",
    "-show_entries", "format=start_time:stream=codec_name:stream_tags=language:stream_disposition=default",
    "-of", "json", input,
  ], "MP4 caption track list", timeoutMs, signal, boundedUtf8(64 * 1024));
  const probe = JSON.parse(stdout) as Probe;
  const streams = probe.streams ?? [];
  if (!Array.isArray(streams) || streams.length > maxTracks) throw new Error("Too many subtitle tracks");
  const tracks = streams.map((x, track): Mp4CaptionTrack => ({
    track, codec: typeof x.codec_name === "string" ? x.codec_name : "unknown",
    language: typeof x.tags?.language === "string" && /^[a-z]{3}$/u.test(x.tags.language) ? x.tags.language : null,
    isDefault: x.disposition?.default === 1,
  }));
  signal?.throwIfAborted();
  return { input, timeoutMs, signal, start: probe.format?.start_time, tracks };
}

/** List selectable MP4 subtitle tracks without decoding the picture or modifying the file. */
export async function listMp4CaptionTracks(options: ListMp4CaptionTracksOptions): Promise<Mp4CaptionTrack[]> {
  return (await probeCaptions(options)).tracks;
}

/** Extract one MP4 text track as SRT and timed cues. No writes and no video/audio decoding. */
export async function extractMp4Captions(options: ExtractMp4CaptionsOptions): Promise<ExtractedMp4Captions> {
  const { input, timeoutMs, signal, start, tracks } = await probeCaptions(options, true);
  if (!tracks.length) throw new Error("MP4 has no selectable subtitle tracks");
  if (options.track === undefined && tracks.length !== 1) throw new Error("MP4 has multiple subtitle tracks; select one by index");
  const track = tracks[options.track ?? 0];
  if (!track) throw new Error("MP4 has no subtitle track " + options.track);
  if (track.codec !== "mov_text") throw new Error("Caption extraction supports MP4 mov_text tracks, not " + track.codec);
  if (typeof start !== "string" || !/^0(?:\.0+)?$/u.test(start)) {
    throw new Error("Caption extraction requires an MP4 starting at zero");
  }
  const { stdout: srt } = await runAudioCommand(process.env.RENDRIX_FFMPEG || "ffmpeg", [
    "-nostdin", ...localMediaArgs, "-i", input, "-map", "0:s:" + track.track,
    "-c:s", "srt", "-f", "srt", "pipe:1",
  ], "MP4 subtitle extraction", timeoutMs, signal, boundedUtf8(2 * 1024 * 1024));
  const cues = parseSrt(srt);
  if (cues.length > maxCues) throw new Error("Caption extraction supports at most 10,000 cues");
  signal?.throwIfAborted();
  return { track, cues, srt };
}
