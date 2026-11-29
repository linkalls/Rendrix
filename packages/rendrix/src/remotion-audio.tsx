import { useVideoConfig } from "./index";
import { AudioClip, type AudioClipProps } from "./media";

type RemotionAudioProps = {
  src: string;
  trimBefore?: number;
  trimAfter?: number;
  startFrom?: number;
  endAt?: number;
  volume?: AudioClipProps["volume"];
  muted?: boolean;
  playbackRate?: number;
  loop?: boolean;
};

export function RemotionAudio({
  src, trimBefore, trimAfter, startFrom, endAt, volume, muted, playbackRate = 1, loop = false,
  ...unsupported
}: RemotionAudioProps) {
  const { fps, durationInFrames } = useVideoConfig();
  const keys = Object.keys(unsupported);
  if (keys.length) throw new Error(`Unsupported Remotion Audio props: ${keys.join(", ")}`);
  if (loop || playbackRate !== 1) throw new Error("Remotion Audio requires loop=false and playbackRate=1");
  if ((trimBefore !== undefined && startFrom !== undefined) || (trimAfter !== undefined && endAt !== undefined)) {
    throw new Error("Remotion Audio trim bounds can each be specified once");
  }

  const start = trimBefore ?? startFrom ?? 0;
  const end = trimAfter ?? endAt;
  if (!Number.isSafeInteger(start) || start < 0 || (end !== undefined && (!Number.isSafeInteger(end) || end <= start))) {
    throw new Error("Remotion Audio requires a nonnegative trim start and an end after the start");
  }
  const length = end === undefined ? durationInFrames : Math.min(durationInFrames, end - start);
  return <AudioClip src={src} durationInFrames={length} trimStart={{ numerator: start, denominator: fps }}
    volume={volume} muted={muted} />;
}
