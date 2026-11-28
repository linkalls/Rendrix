import type { CSSProperties } from "react";
import { useCurrentFrame, useVideoConfig } from "./index";

/** Exact rational seconds/speed; no accumulated floating-point playback clock. */
export type Rational = { numerator: number; denominator: number };
export type VideoClipProps = {
  src: string;
  from?: number;
  durationInFrames: number;
  trimStart?: Rational;
  trimEnd?: Rational;
  playbackRate?: Rational;
  style?: CSSProperties;
};
const zero = { numerator: 0, denominator: 1 };
const one = { numerator: 1, denominator: 1 };
export function validateRational(value: Rational, allowZero = false) {
  if (!value || !Number.isSafeInteger(value.numerator) || !Number.isSafeInteger(value.denominator) ||
    value.denominator < 1 || value.denominator > 1_000_000 || value.numerator < (allowZero ? 0 : 1) || value.numerator > 1_000_000)
    throw new Error("Media rational requires integer numerator/denominator <=1000000 and positive denominator");
}
/** Silent local video. CSS on the img supports position/size/crop/transform/opacity. */
export function VideoClip({ src, from = 0, durationInFrames, trimStart = zero, trimEnd, playbackRate = one, style }: VideoClipProps) {
  const frame = useCurrentFrame() - from;
  const { fps } = useVideoConfig();
  if (!src || !Number.isSafeInteger(from) || !Number.isSafeInteger(durationInFrames) || durationInFrames <= 0)
    throw new Error("VideoClip requires src, integer from and positive durationInFrames");
  validateRational(trimStart, true); validateRational(playbackRate);
  if (trimEnd) {
    validateRational(trimEnd);
    if (BigInt(trimEnd.numerator) * BigInt(trimStart.denominator) <= BigInt(trimStart.numerator) * BigInt(trimEnd.denominator))
      throw new Error("VideoClip trimEnd must exceed trimStart");
  }
  if (frame < 0 || frame >= durationInFrames) return null;
  const query = new URLSearchParams({ request: JSON.stringify({ src, frame, fps, speed: playbackRate, trim: trimStart, end: trimEnd ?? null }) });
  return <img alt="" src={`rendrix-video:frame?${query}`} style={style} />;
}
