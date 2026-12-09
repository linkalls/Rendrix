import { createContext } from "react";

type ExactFrame = { numerator: bigint; denominator: bigint };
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

export const frozenSequenceClock = (frame: number): SequenceClock => () => ({
  numerator: BigInt(frame), denominator: 1n, rate: unitRate, aligned: true,
});

export function deriveSequenceClock(parent: SequenceClock | null, parentFrame: number, from: number,
  rate: number, duration: number, loop: boolean, trimBefore: number): SequenceClock {
  return () => {
    const p = parent?.() ?? frozenSequenceClock(parentFrame)();
    const speed = rate === 1 ? unitRate : exactRate(rate);
    const effective = reduce(p.rate.numerator * speed.numerator, p.rate.denominator * speed.denominator);
    let n = (p.numerator - BigInt(from) * p.denominator) * speed.numerator;
    const d = p.denominator * speed.denominator;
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
    rate: Number(local.rate.numerator) / Number(local.rate.denominator) };
}
