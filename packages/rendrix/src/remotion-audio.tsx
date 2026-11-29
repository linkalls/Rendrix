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
  loopVolumeCurveBehavior?: "repeat" | "extend";
};

export function RemotionAudio({
  src, trimBefore, trimAfter, startFrom, endAt, volume, muted, playbackRate = 1, loop = false, loopVolumeCurveBehavior = "repeat",
  ...unsupported
}: RemotionAudioProps) {
  const { fps, durationInFrames } = useVideoConfig();
  const keys = Object.keys(unsupported);
  if (keys.length) throw new Error(`Unsupported Remotion Audio props: ${keys.join(", ")}`);
  if (playbackRate !== 1) throw new Error("Remotion Audio requires playbackRate=1");
  if ((trimBefore !== undefined && startFrom !== undefined) || (trimAfter !== undefined && endAt !== undefined)) {
    throw new Error("Remotion Audio trim bounds can each be specified once");
  }

  const start = trimBefore ?? startFrom ?? 0;
  const end = trimAfter ?? endAt;
  if (!Number.isSafeInteger(start) || start < 0 || (end !== undefined && (!Number.isSafeInteger(end) || end <= start))) {
    throw new Error("Remotion Audio requires a nonnegative trim start and an end after the start");
  }
  if (loopVolumeCurveBehavior !== "repeat" && loopVolumeCurveBehavior !== "extend") {
    throw new Error("Remotion Audio loopVolumeCurveBehavior must be repeat or extend");
  }
  let nativeVolume = volume;
  if (!muted && loop && loopVolumeCurveBehavior === "repeat" && typeof volume === "function") {
    if (end === undefined) {
      throw new Error('Remotion Audio needs trimAfter or endAt for a repeating volume callback; set loopVolumeCurveBehavior="extend" to use clip time');
    }
    const loopFrames = end - start;
    nativeVolume = (frame) => volume(frame % loopFrames);
  }
  const length = loop || end === undefined ? durationInFrames : Math.min(durationInFrames, end - start);
  return <AudioClip src={src} durationInFrames={length} trimStart={{ numerator: start, denominator: fps }}
    loop={loop ? { end: end === undefined ? undefined : { numerator: end, denominator: fps } } : undefined}
    volume={nativeVolume} muted={muted} />;
}
