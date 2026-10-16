import type { CSSProperties } from "react";
import { useCurrentFrame, useVideoConfig, useAudioDeclaration } from "./index";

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
export type AudioClipProps = {
  src: string; from?: number; durationInFrames: number; trimStart?: Rational;
  volume?: number | ((localFrame: number) => number); muted?: boolean;
  fadeInFrames?: number; fadeOutFrames?: number;
};
export type AudioRequest = { src: string; frame: number; trim: Rational; gain: number; duration: number; fade_in: number; fade_out: number };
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

/** Native stereo 48kHz mix, AAC output. Use the video's src to include its audio. */
export function AudioClip({ src, from = 0, durationInFrames, trimStart = zero, volume = 1, muted = false, fadeInFrames = 0, fadeOutFrames = 0 }: AudioClipProps) {
  const frame = useCurrentFrame() - from;
  validateRational(trimStart, true);
  if (!src || !Number.isSafeInteger(from) || !Number.isSafeInteger(durationInFrames) || durationInFrames <= 0 ||
      !Number.isSafeInteger(fadeInFrames) || fadeInFrames < 0 || !Number.isSafeInteger(fadeOutFrames) || fadeOutFrames < 0)
    throw new Error("AudioClip requires valid src and integer timeline/fades");
  const active = frame >= 0 && frame < durationInFrames;
  const gain = active ? (typeof volume === "function" ? volume(frame) : volume) : 0;
  if (!Number.isFinite(gain) || gain < 0 || gain > 8) throw new Error("AudioClip volume must be finite and between 0 and 8; leave headroom when mixing");
  useAudioDeclaration(active && !muted ? { src, frame, trim: trimStart, gain, duration: durationInFrames, fade_in: fadeInFrames, fade_out: fadeOutFrames } : null);
  return null;
}
