import { useContext, type CSSProperties } from "react";
import { LoopVolumeOffset } from "./loop-clock";
import { audioLoopCallbackFrame, RetimedSequenceContext } from "./sequence-clock";
import { mediaTrimEnd } from "./remotion-media-duration";
import { useVideoConfig } from "./index";
import { VideoAudio, VideoClip, rationalPlaybackRate, validateAudioStreamIndex, validatePreservePitch, validateToneFrequency, type AudioClipProps } from "./media";

type Props = {
  src: string;
  audioStreamIndex?: number;
  muted?: boolean;
  volume?: AudioClipProps["volume"];
  trimBefore?: number;
  trimAfter?: number;
  durationInFrames?: number;
  startFrom?: number;
  endAt?: number;
  playbackRate?: number;
  preservePitch?: boolean;
  toneFrequency?: number;
  loop?: boolean;
  loopVolumeCurveBehavior?: "repeat" | "extend";
  className?: string;
  style?: CSSProperties;
};

/** Shared implementation for the facade's local video adapters. */
function ScopedVideo({
  opaqueSource, src, audioStreamIndex, muted, volume, trimBefore, trimAfter, durationInFrames: mediaDuration, startFrom, endAt, playbackRate = 1, preservePitch, toneFrequency, loop = false, loopVolumeCurveBehavior = "repeat", className, style,
  ...unsupported
}: Props & { opaqueSource: boolean }) {
  const { fps, durationInFrames } = useVideoConfig();
  const outerLoopOffset = useContext(LoopVolumeOffset);
  const retimed = useContext(RetimedSequenceContext);
  validateAudioStreamIndex(audioStreamIndex);
  validatePreservePitch(preservePitch);
  validateToneFrequency(toneFrequency);
  const processAudio = playbackRate !== 1 || (toneFrequency ?? 1) !== 1;
  const keys = Object.keys(unsupported);
  if (keys.length) throw new Error(`Unsupported Remotion Video props: ${keys.join(", ")}`);
  if (!muted && (playbackRate < 0.5 || playbackRate > 2)) {
    throw new Error("Rendrix Remotion Video requires muted={true} for rates outside 0.5–2");
  }
  const speed = rationalPlaybackRate(playbackRate);
  if (loopVolumeCurveBehavior !== "repeat" && loopVolumeCurveBehavior !== "extend") {
    throw new Error("Remotion Video loopVolumeCurveBehavior must be repeat or extend");
  }
  if ((trimBefore !== undefined && startFrom !== undefined) || (trimAfter !== undefined && endAt !== undefined)) {
    throw new Error("Remotion Video trim bounds can each be specified once");
  }

  const start = trimBefore ?? startFrom ?? 0;
  const end = mediaTrimEnd(start, trimAfter ?? endAt, mediaDuration);
  let length = durationInFrames;
  if (!loop && end !== undefined) {
    const numerator = BigInt(end - start) * BigInt(speed.denominator);
    const divisor = BigInt(speed.numerator);
    const trimmedFrames = (numerator + divisor - 1n) / divisor;
    if (trimmedFrames < BigInt(length)) length = Number(trimmedFrames);
  }
  let nativeVolume = volume;
  if (!muted && loop && loopVolumeCurveBehavior === "repeat" && typeof volume === "function") {
    if (end === undefined) {
      throw new Error('Remotion Video needs trimAfter, endAt or durationInFrames for a repeating volume callback; set loopVolumeCurveBehavior="extend" to use clip time');
    }
    const speedNumerator = BigInt(speed.numerator);
    const sourceSpan = BigInt(end - start) * BigInt(speed.denominator);
    // Keep the local callback frame fractional for non-integral cycle lengths.
    // Use the same rational loop boundary as the media sampler.
    nativeVolume = retimed
      ? () => volume(audioLoopCallbackFrame(retimed, playbackRate, end - start))
      : frame => volume(Number(BigInt(frame) * speedNumerator % sourceSpan) / speed.numerator);
  } else if (!muted && !loop && outerLoopOffset !== 0 && loopVolumeCurveBehavior === "extend" && typeof volume === "function") {
    nativeVolume = frame => volume(frame + outerLoopOffset);
  }
  const trimStart = { numerator: start, denominator: fps };
  const trimEnd = end === undefined ? undefined : { numerator: end, denominator: fps };
  return <>
    <VideoClip src={src} durationInFrames={length} className={className} style={style} playbackRate={speed} loop={loop} opaqueSource={opaqueSource}
      trimStart={trimStart} trimEnd={trimEnd} />
    {!muted && <VideoAudio src={src} audioStreamIndex={audioStreamIndex} durationInFrames={length} trimStart={trimStart} volume={nativeVolume}
      loop={loop ? { end: trimEnd, rate: processAudio ? speed : undefined } : undefined}
      tempo={processAudio || retimed ? { rate: playbackRate, end: trimEnd, preservePitch, toneFrequency } : undefined} />}
  </>;
}

export const RemotionVideo = (props: Props) => <ScopedVideo {...props} opaqueSource={false} />;

/** Choose source alpha per placement without changing the video or audio clock. */
export function RemotionOffthreadVideo({ transparent, ...props }: Props & { transparent?: boolean }) {
  if (transparent !== undefined && typeof transparent !== "boolean") {
    throw new Error("Rendrix OffthreadVideo transparent must be a boolean");
  }
  return <ScopedVideo {...props} opaqueSource={transparent === false} />;
}
