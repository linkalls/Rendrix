import { createContext } from "react";

type ExactFrame = { numerator: bigint; denominator: bigint };
type SequenceClock = () => ExactFrame;

// Visual hooks still use the author-facing floating-point clock. Only a
// video lookup needs the lazy exact clock; audible retiming is not implied.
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
    throw new Error("Retimed video requires Sequence rates with a bounded rational representation");
  }
  return r;
}

export const frozenSequenceClock = (frame: number): SequenceClock => () => ({
  numerator: BigInt(frame), denominator: 1n,
});

export function deriveSequenceClock(parent: SequenceClock | null, parentFrame: number, from: number,
  rate: number, loopDuration: number | null, trimBefore: number): SequenceClock {
  return () => {
    const p = parent?.() ?? frozenSequenceClock(parentFrame)();
    const speed = rate === 1 ? { numerator: 1n, denominator: 1n } : exactRate(rate);
    let n = (p.numerator - BigInt(from) * p.denominator) * speed.numerator;
    const d = p.denominator * speed.denominator;
    if (loopDuration !== null) n %= BigInt(loopDuration) * d;
    const frame = reduce(n + BigInt(trimBefore) * d, d);
    if (frame.denominator > 1_000_000_000_000n) {
      throw new Error("Retimed video clock exceeds the native precision budget");
    }
    return frame;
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
