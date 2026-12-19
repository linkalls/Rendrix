import { extname } from "node:path";
import { inspectChapterAudioRange, inspectMp4AudioRange, selectAudioLanguage } from "./extract-audio";
import { lstat } from "node:fs/promises";
import { localAudioPath, runAudioCommand, textOutput } from "./audio-command";

export type SilentPart = { startInSeconds: number; endInSeconds: number };
export type SilentPartsResult = { silentParts: SilentPart[]; audibleParts: SilentPart[]; durationInSeconds: number };
export type GetSilentPartsOptions = {
  src: string;
  noiseThresholdInDecibels?: number;
  minDurationInSeconds?: number;
  /** Zero-based audio track, not the global stream number. */
  audioStreamIndex?: number;
  /** Select the only audio track with this three-letter language tag. */
  audioLanguage?: string;
  /** Analyze only this one-based chapter of a compatible MP4, on a chapter-relative clock. */
  chapter?: number;
  /** Analyze a half-open MP4 interval on a range-relative clock. */
  startMs?: number;
  endMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  cancelSignal?: AbortSignal;
};
const keys = new Set(["src", "noiseThresholdInDecibels", "minDurationInSeconds", "audioStreamIndex", "audioLanguage", "chapter", "startMs", "endMs", "timeoutMs", "signal", "cancelSignal"]);
const formats = "aac,aiff,flac,matroska,mov,mp3,mpegts,ogg,wav,webm";
const maxParts = 100_000;

async function readSilence(output: ReadableStream<Uint8Array>, duration: number) {
  const decoder = new TextDecoder();
  const silent: SilentPart[] = [];
  let pending = "";
  let start: number | undefined;
  function range(end: number) {
    if (start === undefined || end < start) throw new Error("Silence scan returned inconsistent timestamps");
    const from = Math.max(0, Math.min(start, duration));
    const to = Math.max(0, Math.min(end, duration));
    if (to > from) {
      if (silent.length >= maxParts) throw new Error("Silence scan exceeded 100,000 intervals");
      if (silent.length && silent.at(-1)!.endInSeconds > from) throw new Error("Silence intervals overlap");
      silent.push({ startInSeconds: from, endInSeconds: to });
    }
    start = undefined;
  }
  function event(line: string) {
    const match = /^lavfi\.silence_(start|end)=(\S+)\s*$/u.exec(line);
    if (!match) return;
    const time = Number(match[2]);
    if (!Number.isFinite(time)) throw new Error("Silence scan returned a non-finite timestamp");
    if (match[1] === "start") {
      if (start !== undefined) throw new Error("Silence scan returned two consecutive starts");
      start = time;
    } else range(time);
  }
  for await (const chunk of output) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop()!;
    for (const line of lines) event(line);
    if (pending.length > 512) throw new Error("Unexpected FFmpeg silence metadata");
  }
  pending += decoder.decode();
  if (pending) event(pending);
  if (start !== undefined) range(Math.max(start, duration)); // No decoded frame exists at EOF for a silence_end tag.
  return silent;
}

/** Analyze local audio timestamps without creating an output file. */
export async function getSilentParts(options: GetSilentPartsOptions): Promise<SilentPartsResult> {
  for (const name of Object.keys(options)) if (!keys.has(name)) throw new Error(`Unsupported native getSilentParts option: ${name}`);
  const { src, noiseThresholdInDecibels = -20, minDurationInSeconds = 1, audioStreamIndex: requestedIndex, audioLanguage,
    timeoutMs = 120_000, chapter, startMs, endMs, cancelSignal } = options;
  const source = localAudioPath(src, "src", "getSilentParts");
  if (!Number.isFinite(noiseThresholdInDecibels) || noiseThresholdInDecibels < -300 || noiseThresholdInDecibels >= 30) {
    throw new RangeError("noiseThresholdInDecibels must be finite, at least -300 and less than 30");
  }
  if (!Number.isFinite(minDurationInSeconds) || minDurationInSeconds < 0.001 || minDurationInSeconds > 86_400) {
    throw new RangeError("minDurationInSeconds must be between 0.001 and 86400");
  }
  if (audioLanguage !== undefined && (typeof audioLanguage !== "string" || !/^[a-z]{3}$/iu.test(audioLanguage))) {
    throw new TypeError("getSilentParts audioLanguage must be a three-letter language tag");
  }
  if (audioLanguage !== undefined && requestedIndex !== undefined) throw new Error("Pass either audioLanguage or audioStreamIndex, not both");
  if (requestedIndex !== undefined && (!Number.isSafeInteger(requestedIndex) || requestedIndex < 0 || requestedIndex > 1023)) {
    throw new RangeError("getSilentParts audioStreamIndex must be an integer from 0 to 1023");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid getSilentParts timeoutMs");
  if (options.signal !== undefined && cancelSignal !== undefined) throw new Error("Pass either signal or cancelSignal, not both");
  const signal = options.signal ?? cancelSignal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Expected an AbortSignal");
  signal?.throwIfAborted();
  if (!(await lstat(source)).isFile()) throw new Error("Silence analysis requires a regular local file");
  const input = ["-protocol_whitelist", "file", "-format_whitelist", formats] as const;
  if (chapter !== undefined && (!Number.isSafeInteger(chapter) || chapter < 1 || chapter > 64)) {
    throw new RangeError("getSilentParts chapter must be a one-based integer from 1 to 64");
  }
  const timed = startMs !== undefined || endMs !== undefined;
  if (timed && chapter !== undefined) throw new Error("Pass either chapter or startMs/endMs, not both");
  if (timed && (startMs === undefined || endMs === undefined ||
      !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs || endMs > 43_200_000)) {
    throw new RangeError("getSilentParts requires both startMs and endMs as ordered nonnegative whole milliseconds, up to 12 hours");
  }
  if ((chapter !== undefined || timed) && extname(source).toLowerCase() !== ".mp4") {
    throw new Error("Chapter or time range silence analysis requires a local .mp4 input");
  }
  const audioStreamIndex = audioLanguage === undefined ? requestedIndex ?? 0
    : await selectAudioLanguage(source, audioLanguage.toLowerCase(), timeoutMs, signal, formats);
  const range = chapter !== undefined ? await inspectChapterAudioRange(source, audioStreamIndex, chapter, timeoutMs, signal, "Chapter silence analysis")
    : startMs !== undefined && endMs !== undefined ? await inspectMp4AudioRange(source, audioStreamIndex,
      { startMs, endMs }, timeoutMs, signal, "Time range silence analysis") : undefined;
  let rate: number, durationInSeconds: number;
  if (range) {
    rate = Number(range.track.sample_rate);
    durationInSeconds = (range.end - range.start) / rate;
  } else {
    const probe = await runAudioCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
      "-v", "error", ...input, "-select_streams", `a:${audioStreamIndex}`,
      "-show_entries", "stream=codec_type,sample_rate:format=duration", "-of", "json", source,
    ], "silence source inspection", timeoutMs, signal, textOutput);
    const media = JSON.parse(probe.stdout) as { streams?: { codec_type?: string; sample_rate?: string }[]; format?: { duration?: string } };
    const stream = media.streams?.[0];
    if (stream?.codec_type !== "audio") throw new Error(`No audio stream at index ${audioStreamIndex}`);
    rate = Number(stream.sample_rate);
    durationInSeconds = Number(media.format?.duration);
  }
  if (!Number.isSafeInteger(rate) || rate <= 0 || !Number.isFinite(durationInSeconds) || durationInSeconds <= 0) {
    throw new Error("Silence analysis requires a known sample rate and media duration");
  }
  const samples = Math.max(1, Math.min(1024, Math.floor(rate * minDurationInSeconds / 2)));
  // Small frames avoid collapsing multiple transitions into a single metadata
  // key. Disable padding: added end samples would create artificial silence.
  // Trim before detection so the minimum gap duration applies within the
  // selected range, not to quiet samples outside it. Rebase onto the editing WAV clock.
  const trim = range ? `atrim=start_sample=${range.start}:end_sample=${range.end},asetpts=N/SR/TB,` : "";
  const graph = `${trim}asetnsamples=n=${samples}:p=0,silencedetect=noise=${noiseThresholdInDecibels.toFixed(9)}dB:d=${minDurationInSeconds.toFixed(6)},ametadata=mode=print:file='pipe\\:1'`;
  const scan = await runAudioCommand(process.env.RENDRIX_FFMPEG || "ffmpeg", [
    "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-abort_on", "empty_output_stream",
    ...input, "-i", source, "-map", `0:a:${audioStreamIndex}`, "-af", graph, "-f", "null", "-",
  ], "silence analysis", timeoutMs, signal, stdout => readSilence(stdout, durationInSeconds));
  const silentParts = scan.stdout;
  const audibleParts: SilentPart[] = [];
  let cursor = 0;
  for (const { startInSeconds, endInSeconds } of silentParts) {
    if (cursor < startInSeconds) audibleParts.push({ startInSeconds: cursor, endInSeconds: startInSeconds });
    cursor = endInSeconds;
  }
  if (cursor < durationInSeconds) audibleParts.push({ startInSeconds: cursor, endInSeconds: durationInSeconds });
  return { silentParts, audibleParts, durationInSeconds };
}
