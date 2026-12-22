export type Mp4Chapter = Readonly<{ startFrame: number; title: string }>;
export type TimedMp4Chapter = Readonly<{ startMs: number; title: string }>;
export type ProbedMp4Chapter = { start_time?: string; end_time?: string; tags?: { title?: string } };

const maxChapters = 64;
export const chapterProbeEntries = "chapter=start_time,end_time:chapter_tags=title";
export const isMp4ChapterTrack = (track: Record<string, unknown>) =>
  track.codec_type === "data" && track.codec_tag_string === "text";

/** Validate chapter positions on the final, zero-based output clock. */
export function resolveMp4Chapters(value: unknown, frameCount: number, context: string): Mp4Chapter[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxChapters) {
    throw new Error("Provide at most 64 " + context + " chapters as an array of { startFrame, title }");
  }
  let previous = -1;
  const chapters: Mp4Chapter[] = [];
  for (const [index, entry] of value.entries()) {
    const label = "Invalid " + context + " chapter " + (index + 1);
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        !Object.hasOwn(entry, "startFrame") || !Object.hasOwn(entry, "title") ||
        Object.keys(entry).some(key => key !== "startFrame" && key !== "title")) {
      throw new Error(label + ": expected { startFrame, title }");
    }
    const { startFrame, title } = entry as Record<string, unknown>;
    if (typeof startFrame !== "number" || !Number.isSafeInteger(startFrame) ||
        startFrame <= previous || startFrame >= frameCount || (index === 0 && startFrame !== 0)) {
      throw new Error(label + ": startFrame must begin at 0 and increase within the output frames");
    }
    // FFmetadata treats a terminal backslash as a continuation of the next line.
    if (typeof title !== "string" || !title.trim() || /[\u0000-\u001f\u007f]/u.test(title) || title.endsWith("\\") ||
        Buffer.byteLength(title) > 255 || Buffer.from(title).toString() !== title) {
      throw new Error(label + ": use a nonempty UTF-8 title up to 255 bytes, without controls or a trailing backslash");
    }
    chapters.push({ startFrame, title });
    previous = startFrame;
  }
  return chapters;
}

/** Ranges are already validated, sorted and half-open in source frames. */
export function packSourceMp4Chapters(value: unknown, durationInFrames: number,
  ranges: readonly { startFrame: number; endFrame: number }[]): Mp4Chapter[] {
  const source = resolveMp4Chapters(value, durationInFrames, "source");
  if (!source.length) return [];
  const chapters: Mp4Chapter[] = [];
  let active = 0, emitted = -1, offset = 0;
  const next = () => source[active + 1]?.startFrame ?? Infinity;
  const append = (startFrame: number) => {
    if (active === emitted) return;
    chapters.push({ startFrame, title: source[active]!.title });
    emitted = active;
  };
  for (const range of ranges) {
    while (next() <= range.startFrame) active++;
    append(offset);
    while (next() < range.endFrame) {
      active++;
      append(offset + source[active]!.startFrame - range.startFrame);
    }
    offset += range.endFrame - range.startFrame;
  }
  return chapters;
}

export function mp4ChapterDurationMs(durationSeconds: number) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 43_200) {
    throw new Error("MP4 duration is invalid or exceeds 12 hours");
  }
  // Floor the chapter track end to milliseconds so it does not extend the media container.
  return Math.floor(durationSeconds * 1000 + 1e-7);
}

export function resolveTimedMp4Chapters(value: unknown, durationMs: number) {
  if (!Array.isArray(value) || value.length > 64) throw new Error("Use a chapter array of up to 64 { startMs, title } entries");
  const frames = value.map((entry, i) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        !Object.hasOwn(entry, "startMs") || !Object.hasOwn(entry, "title") ||
        Object.keys(entry).some(key => key !== "startMs" && key !== "title")) {
      throw new Error("Invalid chapter " + (i + 1) + ": expected { startMs, title }");
    }
    return { startFrame: entry.startMs, title: entry.title };
  });
  try { return resolveMp4Chapters(frames, durationMs, "MP4"); }
  catch (cause) {
    throw new Error(String((cause as Error).message).replaceAll("startFrame", "startMs")
      .replace("within the output frames", "before the end of the MP4"), { cause });
  }
}

export function chapterMetadata(chapters: readonly Mp4Chapter[], rateNumerator: number, frameCount: number, rateDenominator = 1) {
  const parts = [";FFMETADATA1"];
  for (const [i, { startFrame, title }] of chapters.entries()) {
    parts.push("[CHAPTER]", "TIMEBASE=" + rateDenominator + "/" + rateNumerator, "START=" + startFrame,
      "END=" + (chapters[i + 1]?.startFrame ?? frameCount),
      "title=" + title.replace(/[\\#;=]/g, "\\$&"));
  }
  return parts.join("\n") + "\n";
}

/** FFmpeg versions may quantize chapters to a millisecond. */
export function verifyMp4Chapters(chapters: readonly Mp4Chapter[], written: readonly ProbedMp4Chapter[],
  fps: number, frameCount: number, tolerance: number, label: string) {
  if (written.length !== chapters.length) throw new Error(label + " does not match the requested chapter count");
  for (const [i, chapter] of chapters.entries()) {
    const actual = written[i]!;
    const end = chapters[i + 1]?.startFrame ?? frameCount;
    if (actual.tags?.title !== chapter.title ||
        !(Math.abs(Number(actual.start_time) - chapter.startFrame / fps) < tolerance) ||
        !(Math.abs(Number(actual.end_time) - end / fps) < tolerance)) {
      throw new Error(label + " chapter " + (i + 1) + " title or timing does not match");
    }
  }
}
