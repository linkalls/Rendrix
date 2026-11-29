import type { CSSProperties } from "react";
import { useVideoConfig } from "./index";
import { VideoClip } from "./media";

type Props = {
  src: string;
  muted?: boolean;
  trimBefore?: number;
  trimAfter?: number;
  startFrom?: number;
  endAt?: number;
  playbackRate?: number;
  loop?: boolean;
  style?: CSSProperties;
};

/** Shared implementation for the facade's local, explicitly muted video subset. */
export function RemotionVideo({
  src, muted, trimBefore, trimAfter, startFrom, endAt, playbackRate = 1, loop = false, style,
  ...unsupported
}: Props) {
  const { fps, durationInFrames } = useVideoConfig();
  const keys = Object.keys(unsupported);
  if (keys.length) throw new Error(`Unsupported Remotion Video props: ${keys.join(", ")}`);
  if (muted !== true) throw new Error("Rendrix Remotion Video requires muted={true}; add AudioClip separately for sound");
  if (loop || playbackRate !== 1) throw new Error("Rendrix Remotion Video requires loop=false and playbackRate=1");
  if ((trimBefore !== undefined && startFrom !== undefined) || (trimAfter !== undefined && endAt !== undefined)) {
    throw new Error("Remotion Video trim bounds can each be specified once");
  }

  const start = trimBefore ?? startFrom ?? 0;
  const end = trimAfter ?? endAt;
  if (!Number.isSafeInteger(start) || start < 0 || (end !== undefined && (!Number.isSafeInteger(end) || end <= start))) {
    throw new Error("Remotion Video requires a nonnegative trim start and an end after the start");
  }
  const length = end === undefined ? durationInFrames : Math.min(durationInFrames, end - start);
  return <VideoClip src={src} durationInFrames={length} style={style}
    trimStart={{ numerator: start, denominator: fps }}
    trimEnd={end === undefined ? undefined : { numerator: end, denominator: fps }} />;
}
