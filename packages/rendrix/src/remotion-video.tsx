import type { CSSProperties } from "react";
import { useVideoConfig } from "./index";
import { VideoAudio, VideoClip, rationalPlaybackRate, type AudioClipProps } from "./media";

type Props = {
  src: string;
  muted?: boolean;
  volume?: AudioClipProps["volume"];
  trimBefore?: number;
  trimAfter?: number;
  startFrom?: number;
  endAt?: number;
  playbackRate?: number;
  loop?: boolean;
  style?: CSSProperties;
};

/** Shared implementation for the facade's local video adapters. */
export function RemotionVideo({
  src, muted, volume, trimBefore, trimAfter, startFrom, endAt, playbackRate = 1, loop = false, style,
  ...unsupported
}: Props) {
  const { fps, durationInFrames } = useVideoConfig();
  const keys = Object.keys(unsupported);
  if (keys.length) throw new Error(`Unsupported Remotion Video props: ${keys.join(", ")}`);
  if (!muted && (playbackRate < 0.5 || playbackRate > 2)) {
    throw new Error("Rendrix Remotion Video requires muted={true} for rates outside 0.5–2");
  }
  const speed = rationalPlaybackRate(playbackRate);
  if ((trimBefore !== undefined && startFrom !== undefined) || (trimAfter !== undefined && endAt !== undefined)) {
    throw new Error("Remotion Video trim bounds can each be specified once");
  }

  const start = trimBefore ?? startFrom ?? 0;
  const end = trimAfter ?? endAt;
  if (!Number.isSafeInteger(start) || start < 0 || (end !== undefined && (!Number.isSafeInteger(end) || end <= start))) {
    throw new Error("Remotion Video requires a nonnegative trim start and an end after the start");
  }
  if (loop && end === undefined) throw new Error("Remotion Video loop requires an explicit trimAfter or endAt");
  let length = durationInFrames;
  if (!loop && end !== undefined) {
    const numerator = BigInt(end - start) * BigInt(speed.denominator);
    const divisor = BigInt(speed.numerator);
    const trimmedFrames = (numerator + divisor - 1n) / divisor;
    if (trimmedFrames < BigInt(length)) length = Number(trimmedFrames);
  }
  const trimStart = { numerator: start, denominator: fps };
  const trimEnd = end === undefined ? undefined : { numerator: end, denominator: fps };
  return <>
    <VideoClip src={src} durationInFrames={length} style={style} playbackRate={speed} loop={loop}
      trimStart={trimStart} trimEnd={trimEnd} />
    {!muted && <VideoAudio src={src} durationInFrames={length} trimStart={trimStart} volume={volume}
      loop={loop ? { end: trimEnd, rate: playbackRate === 1 ? undefined : speed } : undefined}
      tempo={playbackRate === 1 ? undefined : { rate: playbackRate, end: trimEnd }} />}
  </>;
}
