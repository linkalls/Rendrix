import { createContext, useContext, type CSSProperties } from "react";
import { useCurrentFrame, useVideoConfig } from "./index";
import { audioTrackOnClock, combinedAudioLoopRate, RetimedSequenceContext, videoFrameOnClock } from "./sequence-clock";
import { useCheckTrailMedia } from "./trail-context";

/** Exact rational seconds/speed; no accumulated floating-point playback clock. */
export type Rational = { numerator: number; denominator: number };
export type VideoClipProps = {
  src: string;
  from?: number;
  durationInFrames: number;
  trimStart?: Rational;
  trimEnd?: Rational;
  loop?: boolean;
  playbackRate?: Rational;
  opaqueSource?: boolean;
  className?: string;
  style?: CSSProperties;
};
export function rationalPlaybackRate(value: number): Rational {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("Media playbackRate must be finite and positive");
  }
  // Interpret the authored decimal rather than introducing binary rounding at PTS boundaries.
  const [decimal, exponent = "0"] = value.toString().split("e");
  const [whole, fraction = ""] = decimal.split(".");
  const scale = Number(exponent) - fraction.length;
  let numerator = BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, scale));
  let denominator = 10n ** BigInt(Math.max(0, -scale));
  let a = numerator, b = denominator;
  while (b !== 0n) [a, b] = [b, a % b];
  numerator /= a;
  denominator /= a;
  if (numerator > 1_000_000n || denominator > 1_000_000n) {
    throw new Error("Media playbackRate exceeds the native rational range");
  }
  return { numerator: Number(numerator), denominator: Number(denominator) };
}

const zero = { numerator: 0, denominator: 1 };
const one = { numerator: 1, denominator: 1 };
export function validateRational(value: Rational, allowZero = false) {
  if (!value || !Number.isSafeInteger(value.numerator) || !Number.isSafeInteger(value.denominator) ||
    value.denominator < 1 || value.denominator > 1_000_000 || value.numerator < (allowZero ? 0 : 1) || value.numerator > 1_000_000)
    throw new Error("Media rational requires integer numerator/denominator <=1000000 and positive denominator");
}
/** Silent local video. CSS on the img supports position/size/crop/transform/opacity. */
export function VideoClip({ src, from = 0, durationInFrames, trimStart = zero, trimEnd, loop = false, playbackRate = one, opaqueSource = false, className, style }: VideoClipProps) {
  useCheckTrailMedia("VideoClip or OffthreadVideo");
  const frame = useCurrentFrame() - from;
  const { fps } = useVideoConfig();
  const clock = useContext(RetimedSequenceContext);
  if (!src || !Number.isSafeInteger(from) || !Number.isSafeInteger(durationInFrames) || durationInFrames <= 0)
    throw new Error("VideoClip requires src, integer from and positive durationInFrames");
  validateRational(trimStart, true); validateRational(playbackRate);
  if (trimEnd) {
    validateRational(trimEnd);
    if (BigInt(trimEnd.numerator) * BigInt(trimStart.denominator) <= BigInt(trimStart.numerator) * BigInt(trimEnd.denominator))
      throw new Error("VideoClip trimEnd must exceed trimStart");
  }
  const position = clock ? videoFrameOnClock(clock, from, durationInFrames)
    : frame < 0 || frame >= durationInFrames ? null : { frame };
  if (!position) return null;
  const query = new URLSearchParams({ request: JSON.stringify({ src, ...position, fps, speed: playbackRate, trim: trimStart, end: trimEnd ?? null, ...(loop ? { repeat_trim: true } : {}), ...(opaqueSource ? { opaque_source: true } : {}) }) });
  return <img alt="" src={`rendrix-video:frame?${query}`} className={className} style={style} />;
}

export type AudioClipProps = {
  src: string; from?: number; durationInFrames: number; trimStart?: Rational;
  volume?: number | ((localFrame: number) => number); muted?: boolean;
  fadeInFrames?: number; fadeOutFrames?: number;
  /** Zero-based audio stream ordinal, not a channel or container stream ID. */
  audioStreamIndex?: number;
  loop?: AudioLoop;
  tempo?: { rate: number; end?: Rational; preservePitch?: boolean; toneFrequency?: number };
};
type AudioLoop = { end?: Rational; rate?: Rational };
export type AudioRequest = { src: string; frame: number; trim: Rational; gain: number; duration: number; fade_in: number; fade_out: number; video_audio?: true; stream_index?: number; repeat?: AudioLoop; tempo?: { rate: number; end?: Rational; varispeed?: true; pitch?: number } };

export function validateAudioStreamIndex(index: number | undefined) {
  if (index !== undefined && (!Number.isInteger(index) || index < 0 || index > 0xffffffff)) {
    throw new Error("audioStreamIndex requires a zero-based unsigned integer");
  }
}

export function validatePreservePitch(value: boolean | undefined) {
  if (value !== undefined && typeof value !== "boolean") throw new Error("preservePitch must be a boolean");
}

export function validateToneFrequency(value: number | undefined) {
  if (value !== undefined && (!Number.isFinite(value) || value < 0.5 || value > 2)) {
    throw new Error("toneFrequency must be between 0.5 and 2");
  }
}

export const AudioDeclarations = createContext<AudioRequest[] | null>(null);
/** Native stereo 48kHz mix, AAC output. Use the video's src to include its audio. */
export function AudioClip(props: AudioClipProps) {
  return useAudioDeclaration(props, false);
}

export function VideoAudio(props: AudioClipProps) {
  return useAudioDeclaration(props, true);
}

function useAudioDeclaration({ src, from = 0, durationInFrames, trimStart = zero, volume = 1, muted = false, fadeInFrames = 0, fadeOutFrames = 0, audioStreamIndex, loop, tempo }: AudioClipProps, videoAudio: boolean) {
  const declarations = useContext(AudioDeclarations);
  const retimed = useContext(RetimedSequenceContext);
  const frame = useCurrentFrame() - from;
  validateRational(trimStart, true);
  if (typeof src !== "string" || !src || !Number.isSafeInteger(from) || !Number.isSafeInteger(durationInFrames) || durationInFrames <= 0 || durationInFrames > 0xffffffff ||
      !Number.isSafeInteger(fadeInFrames) || fadeInFrames < 0 || !Number.isSafeInteger(fadeOutFrames) || fadeOutFrames < 0 ||
      fadeInFrames > durationInFrames || fadeOutFrames > durationInFrames)
    throw new Error("AudioClip requires valid src and integer timeline/fades");
  validateAudioStreamIndex(audioStreamIndex);
  if (tempo) {
    validatePreservePitch(tempo.preservePitch);
    validateToneFrequency(tempo.toneFrequency);
    if (!Number.isFinite(tempo.rate) || tempo.rate < 0.5 || tempo.rate > 2 || (loop && !loop.rate && !retimed)) {
      throw new Error("AudioClip tempo requires a rate from 0.5 to 2 and a rational loop rate");
    }
    if (tempo.end) validateRational(tempo.end);
  }
  if (loop?.end) validateRational(loop.end);
  if (loop?.rate) {
    validateRational(loop.rate);
    if (!tempo || loop.rate.numerator / loop.rate.denominator !== tempo.rate ||
        loop.end?.numerator !== tempo.end?.numerator || loop.end?.denominator !== tempo.end?.denominator) {
      throw new Error("AudioClip loop and tempo must share speed and trim bounds");
    }
  }
  if (!declarations || muted || frame < 0 || frame >= durationInFrames) return null;
  if (retimed && loop && tempo?.end && (loop.end?.numerator !== tempo.end.numerator ||
      loop.end?.denominator !== tempo.end.denominator)) {
    throw new Error("AudioClip loop and tempo must share trim bounds");
  }
  const timeline = retimed ? audioTrackOnClock(retimed, from, durationInFrames, fadeInFrames, fadeOutFrames)
    : { frame, duration: durationInFrames, fade_in: fadeInFrames, fade_out: fadeOutFrames, rate: null };
  const clipRate = tempo?.rate ?? 1;
  const combined = timeline.rate && loop ? combinedAudioLoopRate(timeline.rate, clipRate) : null;
  const rate = combined ? combined.numerator / combined.denominator
    : clipRate * (timeline.rate ? Number(timeline.rate.numerator) / Number(timeline.rate.denominator) : 1);
  if (!Number.isFinite(rate) || rate < .5 || rate > 2) {
    throw new Error("Combined Sequence and audio playbackRate must be between 0.5 and 2");
  }
  const gain = typeof volume === "function" ? volume(frame) : volume;
  if (!Number.isFinite(gain) || gain < 0 || gain > 8) throw new Error("AudioClip volume must be finite and between 0 and 8; leave headroom when mixing");
  if (declarations.length >= 64) throw new Error("Too many active AudioClips");
  const pitch = tempo?.toneFrequency;
  const nativeTempo = rate !== 1 || (pitch !== undefined && pitch !== 1) || (!retimed && tempo)
    ? { rate, end: combined && loop ? loop.end : tempo?.end,
      ...(tempo?.preservePitch === false && rate !== 1 ? { varispeed: true as const } : {}),
      ...(pitch !== undefined && pitch !== 1 ? { pitch } : {}) }
    : undefined;
  const repeat = combined && loop
    ? { end: loop.end, ...(nativeTempo ? { rate: combined } : {}) }
    : loop;
  declarations.push({ src, frame: timeline.frame, trim: trimStart, gain, duration: timeline.duration,
    fade_in: timeline.fade_in, fade_out: timeline.fade_out, ...(repeat ? { repeat } : {}), ...(videoAudio ? { video_audio: true } : {}), ...(audioStreamIndex === undefined ? {} : { stream_index: audioStreamIndex }), tempo: nativeTempo });
  return null;
}
