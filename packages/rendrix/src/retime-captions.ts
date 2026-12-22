import { normalizeFrameRanges, type FrameSelection } from "./frame-range";
import type { Subtitle } from "./timeline";

export type RetimeCaptionsOptions = FrameSelection & { fps: number; durationInFrames: number };
export type ExactCaptionFrameRate = { numerator: number; denominator: number };
export type RetimedCaptions = {
  fps: number;
  frames: number;
  /** Source intervals in chronological order. Starts inclusive, ends exclusive. */
  sourceRanges: { startFrame: number; endFrameExclusive: number }[];
  cues: Subtitle[];
};

const maxCues = 10_000, maxRanges = 256, maxCueBytes = 1024 * 1024;

/** Clip cues to the same source frame ranges as render(), removing holes on the output clock. */
export function retimeCaptions(cues: readonly Subtitle[], options: RetimeCaptionsOptions, exact?: ExactCaptionFrameRate): RetimedCaptions {
  const { fps, durationInFrames } = options;
  const numerator = exact?.numerator ?? fps, denominator = exact?.denominator ?? 1;
  if (!Number.isSafeInteger(numerator) || numerator < 1 || numerator > 60_000 ||
      !Number.isSafeInteger(denominator) || denominator < 1 || denominator > 1001 ||
      numerator / denominator !== fps || fps < 1 || fps > 240 ||
      !Number.isSafeInteger(durationInFrames) || durationInFrames < 1 || durationInFrames > 0xffffffff) {
    throw new Error("Caption cuts require an integer FPS from 1 to 240 and a positive 32-bit frame duration");
  }
  if (options.frameRanges && options.frameRanges.length > maxRanges) throw new Error("Caption cuts accept at most 256 intervals");
  const ranges = normalizeFrameRanges(options, durationInFrames);
  if (!Array.isArray(cues) || cues.length > maxCues) throw new Error("Caption cuts accept at most 10,000 cues");
  let chars = 0;
  for (const cue of cues) {
    if (!cue || typeof cue.text !== "string" || !cue.text.trim() || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(cue.text) ||
        /\n[ \t]*\n/u.test(cue.text) || !Number.isSafeInteger(cue.startMs) || cue.startMs < 0 ||
        !Number.isSafeInteger(cue.endMs) || cue.endMs <= cue.startMs || !Number.isSafeInteger(cue.endMs * numerator)) {
      throw new Error("Invalid cue text or timing");
    }
    chars += Buffer.byteLength(cue.text);
    if (chars > maxCueBytes) throw new Error("Caption cuts accept at most 1 MiB of cue text");
  }
  const sorted = [...cues].sort((a,b) => a.startMs - b.startMs);
  const output: Subtitle[] = [];
  let kept = 0, outputBytes = 0;
  for (const range of ranges) {
    const sourceStart = range.startFrame * 1000 * denominator;
    const sourceEnd = range.endFrame * 1000 * denominator;
    const dest = kept * 1000 * denominator;
    for (const cue of sorted) {
      const start = cue.startMs * numerator, end = cue.endMs * numerator;
      if (start >= sourceEnd) break;
      if (end <= sourceStart) continue;
      // Use integer numerator units (one millisecond times fps) through clipping
      // and concatenation, and round only after placing the cue on the new clock.
      const startMs = Math.round((dest + Math.max(start, sourceStart) - sourceStart) / numerator);
      const endMs = Math.round((dest + Math.min(end, sourceEnd) - sourceStart) / numerator);
      if (startMs >= endMs) continue;
      outputBytes += Buffer.byteLength(cue.text);
      if (output.length >= maxCues || outputBytes > maxCueBytes) throw new Error("Caption cuts exceed 10,000 cues or 1 MiB of output cue text");
      output.push({ startMs, endMs, text: cue.text });
    }
    kept += range.endFrame - range.startFrame;
  }
  return { fps, frames: kept, sourceRanges: ranges.map(({startFrame,endFrame})=>({startFrame,endFrameExclusive:endFrame})), cues: output };
}

function srtClock(ms: number) {
  const two = (n: number) => String(n).padStart(2, "0");
  return two(Math.floor(ms / 3_600_000)) + ":" + two(Math.floor(ms / 60_000) % 60) + ":" +
    two(Math.floor(ms / 1_000) % 60) + "," + String(ms % 1000).padStart(3, "0");
}

/** Serialize already retimed plain subtitle cues as SubRip. */
/** Clip a known half-open millisecond interval and shift it to zero. */
export function cropCaptionInterval(cues: readonly Subtitle[], startMs: number, endMs: number): Subtitle[] {
  return cues.flatMap(cue => {
    const from = Math.max(startMs, cue.startMs);
    const until = Math.min(endMs, cue.endMs);
    return from < until ? [{ startMs: from - startMs, endMs: until - startMs, text: cue.text }] : [];
  });
}

export function writeCutSrt(cues: readonly Subtitle[]) {
  return cues.map((cue,i) => (i + 1) + "\n" + srtClock(cue.startMs) + " --> " + srtClock(cue.endMs) +
    "\n" + cue.text + "\n\n").join("");
}
