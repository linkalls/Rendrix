import { normalizeFrameRanges, type FrameSelection } from "./frame-range";
import { localFrameRate, type LocalFrameRate } from "./frame-timebase";
import { mp4ChapterDurationMs, resolveTimedMp4Chapters, type TimedMp4Chapter } from "./mp4-chapters";

export type RetimeChaptersOptions = FrameSelection & { fps: LocalFrameRate; durationInFrames: number };

/** Map a continuous source chapter manifest onto a packed frame selection. */
export function retimeChapters(chapters: readonly TimedMp4Chapter[], options: RetimeChaptersOptions): TimedMp4Chapter[] {
  const { fps, durationInFrames } = options;
  const rate = localFrameRate(fps);
  if (!rate || !Number.isSafeInteger(durationInFrames) || durationInFrames < 1) {
    throw new Error("Chapter cuts require an integer FPS from 1 to 240 or an exact NTSC rate, and a positive frame duration");
  }
  const { numerator, denominator } = rate, scale = 1000 * denominator;
  const sourceDurationMs = mp4ChapterDurationMs(durationInFrames * denominator / numerator);
  if (options.frameRanges && options.frameRanges.length > 256) throw new Error("Chapter cuts accept at most 256 intervals");
  const ranges = normalizeFrameRanges(options, durationInFrames);
  const source = resolveTimedMp4Chapters(chapters, sourceDurationMs);
  if (!source.length) return [];
  const outputDurationMs = Math.floor(ranges.reduce((n, r) => n + r.endFrame - r.startFrame, 0) * scale / numerator);
  const output: TimedMp4Chapter[] = [];
  let frameOffset = 0, sourceIndex = 0, lastRetainedIndex = -1;
  for (const { startFrame, endFrame } of ranges) {
    const start = startFrame * scale, end = endFrame * scale, offset = frameOffset * scale;
    while (sourceIndex + 1 < source.length && source[sourceIndex + 1]!.startFrame * numerator <= start) sourceIndex++;
    // A cut into an existing chapter inherits its title at the splice point.
    const append = (at: number) => {
      if (lastRetainedIndex === sourceIndex) return;
      const startMs = Math.round(at / numerator);
      if (startMs >= outputDurationMs) return;
      const entry = { startMs, title: source[sourceIndex]!.title };
      if (output.at(-1)?.startMs === startMs) output[output.length - 1] = entry;
      else output.push(entry);
      lastRetainedIndex = sourceIndex;
    };
    append(offset);
    while (sourceIndex + 1 < source.length && source[sourceIndex + 1]!.startFrame * numerator < end) {
      sourceIndex++;
      append(offset + source[sourceIndex]!.startFrame * numerator - start);
    }
    frameOffset += endFrame - startFrame;
  }
  return output;
}
