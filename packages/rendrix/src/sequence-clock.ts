import { createContext } from "react";

export type ExactFrame = { numerator: bigint; denominator: bigint };
type ExactClock = ExactFrame & { rate: ExactFrame; aligned: boolean };
type SequenceClock = () => ExactClock;
const unitRate = { numerator: 1n, denominator: 1n };

// Visual hooks use the author-facing floating-point clock. Media looks up
// its exact local frame and the effective rate only when a clip is active.
export const RetimedSequenceContext = createContext<SequenceClock | null>(null);

function reduce(numerator: bigint, denominator: bigint): ExactFrame {
  let a = numerator < 0n ? -numerator : numerator, b = denominator;
  while (b) [a, b] = [b, a % b];
  return { numerator: numerator / a, denominator: denominator / a };
}

function exactRate(rate: number) {
  const [decimal, exponent = "0"] = rate.toString().split("e");
  const [whole, after = ""] = decimal.split(".");
  const scale = Number(exponent) - after.length;
  const r = reduce(BigInt(whole + after) * 10n ** BigInt(Math.max(0, scale)), 10n ** BigInt(Math.max(0, -scale)));
  if (r.numerator > 1_000_000n || r.denominator > 1_000_000n) {
    throw new Error("Retimed media requires Sequence rates with a bounded rational representation");
  }
  return r;
}

const integerFrame = (value: number): ExactFrame => ({ numerator: BigInt(value), denominator: 1n });
const maxFrame = BigInt(Number.MAX_SAFE_INTEGER);

function boundedSeriesFrame(frame: ExactFrame) {
  const limit = maxFrame * frame.denominator;
  if (frame.numerator > limit || frame.numerator < -limit || frame.denominator > 1_000_000_000_000n) {
    throw new Error("Series timeline exceeds the safe frame range or precision budget");
  }
  return frame;
}

export function seriesItemSpan(duration: number, rate: number) {
  const speed = rate === 1 ? unitRate : exactRate(rate);
  return boundedSeriesFrame(reduce(BigInt(duration) * speed.denominator, speed.numerator));
}

export function addSeriesFrames(left: number | ExactFrame, right: number | ExactFrame) {
  const a = typeof left === "number" ? integerFrame(left) : left;
  const b = typeof right === "number" ? integerFrame(right) : right;
  return boundedSeriesFrame(reduce(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator));
}

export function shiftExactSequenceClock(clock: ExactClock, frames: number): ExactClock {
  return { ...clock, numerator: clock.numerator + BigInt(frames) * clock.denominator };
}

export const frozenSequenceClock = (frame: number): SequenceClock => () => ({
  numerator: BigInt(frame), denominator: 1n, rate: unitRate, aligned: true,
});

export function deriveSequenceClock(parent: SequenceClock | null, parentFrame: number, from: number | ExactFrame,
  rate: number, duration: number, loop: boolean, trimBefore: number): SequenceClock {
  return () => {
    const p = parent?.() ?? frozenSequenceClock(parentFrame)();
    const speed = rate === 1 ? unitRate : exactRate(rate);
    const effective = reduce(p.rate.numerator * speed.numerator, p.rate.denominator * speed.denominator);
    const origin = typeof from === "number" ? integerFrame(from) : from;
    let n = (p.numerator * origin.denominator - origin.numerator * p.denominator) * speed.numerator;
    const d = p.denominator * origin.denominator * speed.denominator;
    const span = Number.isFinite(duration) ? BigInt(duration) * d : null;
    if (loop && span !== null) n %= span;
    const frame = reduce(n + BigInt(trimBefore) * d, d);
    if (frame.denominator > 1_000_000_000_000n ||
        effective.numerator > 1_000_000_000_000n || effective.denominator > 1_000_000_000_000n) {
      throw new Error("Retimed media clock exceeds the native precision budget");
    }
    // The PCM path mixes integer output-frame spans. Detect a parent cut or
    // loop reset between output frames instead of silently rounding it.
    const audioDen = d * effective.numerator;
    const aligned = p.aligned && (n * effective.denominator) % audioDen === 0n &&
      (span === null || (span * effective.denominator) % audioDen === 0n);
    return { ...frame, rate: effective, aligned };
  };
}

export function videoFrameOnClock(clock: SequenceClock, from: number, duration: number) {
  const { numerator, denominator } = clock();
  const elapsed = numerator - BigInt(from) * denominator;
  if (elapsed < 0n || elapsed >= BigInt(duration) * denominator) return null;
  const frame = elapsed / denominator;
  const fraction = reduce(elapsed % denominator, denominator);
  if (frame > 0xffff_ffffn || fraction.denominator > 1_000_000n) {
    throw new Error("Retimed video frame exceeds the native precision budget");
  }
  return { frame: Number(frame), ...(fraction.numerator ? { frame_fraction: {
    numerator: Number(fraction.numerator), denominator: Number(fraction.denominator),
  } } : {}) };
}


export function audioTrackOnClock(clock: SequenceClock, from: number, duration: number, fadeIn: number, fadeOut: number) {
  const local = clock();
  const elapsed = (local.numerator - BigInt(from) * local.denominator) * local.rate.denominator;
  const base = local.denominator * local.rate.numerator;
  const frames = (value: number) => [BigInt(value) * local.rate.denominator, local.rate.numerator] as const;
  const [length, scale] = frames(duration);
  const [intro] = frames(fadeIn), [outro] = frames(fadeOut);
  if (!local.aligned || elapsed < 0n || elapsed % base || length % scale || intro % scale || outro % scale) {
    throw new Error("Retimed audio requires Sequence and clip boundaries on whole output frames");
  }
  if (length / scale > 0xffff_ffffn) throw new Error("Retimed audio exceeds the native timeline range");
  return { frame: Number(elapsed / base), duration: Number(length / scale),
    fade_in: Number(intro / scale), fade_out: Number(outro / scale),
    rate: local.rate };
}


// A native repeat uses the same reduced fraction as the tempo filter.
// Do not round a product such as 0.8 × 1.5 through a floating-point string.
export function combinedAudioLoopRate(parent: ExactFrame, clipRate: number) {
  const clip = exactRate(clipRate);
  const pair = reduce(parent.numerator * clip.numerator, parent.denominator * clip.denominator);
  if (pair.numerator > 1_000_000n || pair.denominator > 1_000_000n) {
    throw new Error("Combined audio loop rate exceeds the native precision budget");
  }
  return { numerator: Number(pair.numerator), denominator: Number(pair.denominator) };
}

export function audioLoopCallbackFrame(clock: SequenceClock, clipRate: number, sourceFrames: number) {
  const local = clock(), speed = exactRate(clipRate);
  const scaled = local.numerator * speed.numerator;
  const cycle = BigInt(sourceFrames) * local.denominator * speed.denominator;
  return Number(scaled % cycle) / Number(local.denominator * speed.numerator);
}
