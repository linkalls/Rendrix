import { lstat } from "node:fs/promises";
import { extname } from "node:path";
import { localAudioPath, runAudioCommand as run, textOutput } from "./audio-command";
import { chapterProbeEntries, mp4ChapterDurationMs, resolveTimedMp4Chapters, verifyMp4Chapters,
  type ProbedMp4Chapter, type TimedMp4Chapter } from "./mp4-chapters";

export type ExtractMp4ChaptersOptions = { input: string; timeoutMs?: number; signal?: AbortSignal };
type Probe = { format?: { start_time?: string; duration?: string }; chapters?: ProbedMp4Chapter[] };
const keys = new Set(["input", "timeoutMs", "signal"]);
const seconds = /^\d+(?:\.\d+)?$/u;

/** Read only chapter metadata, returning the same schema accepted by setMp4Chapters. */
export async function extractMp4Chapters(options: ExtractMp4ChaptersOptions): Promise<TimedMp4Chapter[]> {
  for (const key of Object.keys(options)) {
    if (!keys.has(key)) throw new Error("Unsupported extractMp4Chapters option: " + key);
  }
  const input = localAudioPath(options.input, "input", "extractMp4Chapters");
  if (extname(input).toLowerCase() !== ".mp4") throw new Error("extractMp4Chapters requires a local MP4 input");
  const { timeoutMs = 120_000, signal } = options;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Invalid extractMp4Chapters timeoutMs");
  }
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Invalid extractMp4Chapters signal");
  signal?.throwIfAborted();
  if (!(await lstat(input)).isFile()) throw new Error("MP4 source must be a regular file");
  const { stdout } = await run(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov",
    "-show_entries", "format=start_time,duration:" + chapterProbeEntries, "-of", "json", input,
  ], "MP4 chapter extraction", timeoutMs, signal, textOutput);
  signal?.throwIfAborted();
  return chapterManifestFromProbe(JSON.parse(stdout) as Probe);
}

export function chapterManifestFromProbe(probe: Probe): TimedMp4Chapter[] {
  const chapters = probe.chapters ?? [];
  if (!Array.isArray(chapters) || chapters.length > 64) {
    throw new Error("MP4 chapter extraction supports at most 64 chapters");
  }
  if (!chapters.length) return [];
  const startTime = probe.format?.start_time;
  if (typeof startTime !== "string" || !seconds.test(startTime) || Number(startTime) !== 0) {
    throw new Error("Chapter extraction requires an MP4 starting at zero");
  }
  const durationMs = mp4ChapterDurationMs(Number(probe.format?.duration));
  const values = chapters.map((c, i) => {
    const start = c?.start_time, end = c?.end_time;
    if (typeof start !== "string" || !seconds.test(start) ||
        typeof end !== "string" || !seconds.test(end) ||
        !Number.isFinite(Number(start)) || !Number.isFinite(Number(end)) || Number(end) <= Number(start)) {
      throw new Error("MP4 chapter " + (i + 1) + " has an invalid time range");
    }
    return { startMs: Math.round(Number(start) * 1000), title: c.tags?.title };
  });
  const frames = resolveTimedMp4Chapters(values, durationMs);
  // The edit format stores starts, not ends. Refuse non-contiguous chapter
  // ranges rather than silently extending the previous marker across a gap.
  verifyMp4Chapters(frames, chapters, 1000, durationMs, .00101, "Extracted MP4");
  return frames.map(c => ({ startMs: c.startFrame, title: c.title }));
}
