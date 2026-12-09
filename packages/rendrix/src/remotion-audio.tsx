import { useContext } from "react";
import { LoopVolumeOffset } from "./loop-clock";
import { audioLoopCallbackFrame, RetimedSequenceContext } from "./sequence-clock";
import { mediaTrimEnd } from "./remotion-media-duration";
import { useVideoConfig } from "./index";
import { AudioClip, rationalPlaybackRate, validateAudioStreamIndex, validatePreservePitch, validateToneFrequency, type AudioClipProps } from "./media";

type RemotionAudioProps = {
  src: string;
  audioStreamIndex?: number;
  trimBefore?: number;
  trimAfter?: number;
  durationInFrames?: number;
  startFrom?: number;
  endAt?: number;
  volume?: AudioClipProps["volume"];
  muted?: boolean;
  playbackRate?: number;
  preservePitch?: boolean;
  toneFrequency?: number;
  loop?: boolean;
  loopVolumeCurveBehavior?: "repeat" | "extend";
};

function ScopedAudio({
  extendEnclosingLoop,
  src, audioStreamIndex, trimBefore, trimAfter, durationInFrames: mediaDuration, startFrom, endAt, volume, muted, playbackRate = 1, preservePitch, toneFrequency, loop = false, loopVolumeCurveBehavior = "repeat",
  ...unsupported
}: RemotionAudioProps & { extendEnclosingLoop: boolean }) {
  const { fps, durationInFrames } = useVideoConfig();
  const outerLoopOffset = useContext(LoopVolumeOffset);
  const retimed = useContext(RetimedSequenceContext);
  validateAudioStreamIndex(audioStreamIndex);
  validatePreservePitch(preservePitch);
  validateToneFrequency(toneFrequency);
  const processAudio = playbackRate !== 1 || (toneFrequency ?? 1) !== 1;
  const keys = Object.keys(unsupported);
  if (keys.length) throw new Error(`Unsupported Remotion Audio props: ${keys.join(", ")}`);
  if (!Number.isFinite(playbackRate) || playbackRate < 0.5 || playbackRate > 2) {
    throw new Error("Remotion Audio playbackRate must be between 0.5 and 2");
  }
  if ((trimBefore !== undefined && startFrom !== undefined) || (trimAfter !== undefined && endAt !== undefined)) {
    throw new Error("Remotion Audio trim bounds can each be specified once");
  }

  const start = trimBefore ?? startFrom ?? 0;
  const end = mediaTrimEnd(start, trimAfter ?? endAt, mediaDuration);
  if (loopVolumeCurveBehavior !== "repeat" && loopVolumeCurveBehavior !== "extend") {
    throw new Error("Remotion Audio loopVolumeCurveBehavior must be repeat or extend");
  }
  const trimEnd = end === undefined ? undefined : { numerator: end, denominator: fps };
  const loopRate = loop && processAudio ? rationalPlaybackRate(playbackRate) : undefined;
  let nativeVolume = volume;
  if (!muted && loop && loopVolumeCurveBehavior === "repeat" && typeof volume === "function") {
    if (end === undefined) {
      throw new Error('Remotion Audio needs trimAfter or endAt (or durationInFrames) for a repeating volume callback; set loopVolumeCurveBehavior="extend" to use clip time');
    }
    const loopFrames = end - start;
    if (retimed) {
      nativeVolume = () => volume(audioLoopCallbackFrame(retimed, playbackRate, loopFrames));
    } else if (loopRate) {
      const speed = BigInt(loopRate.numerator);
      const scale = BigInt(loopRate.denominator);
      const cycle = BigInt(loopFrames) * scale;
      nativeVolume = (frame) => volume(Number((BigInt(frame) * speed % cycle) / speed));
    } else {
      nativeVolume = (frame) => volume(frame % loopFrames);
    }
  }
  if (extendEnclosingLoop && !muted && !loop && outerLoopOffset !== 0 && loopVolumeCurveBehavior === "extend" && typeof volume === "function") {
    nativeVolume = frame => volume(frame + outerLoopOffset);
  }
  const length = loop || end === undefined ? durationInFrames : Math.min(durationInFrames, Math.ceil((end - start) / playbackRate));
  return <AudioClip src={src} audioStreamIndex={audioStreamIndex} durationInFrames={length} trimStart={{ numerator: start, denominator: fps }}
    loop={loop ? { end: trimEnd, rate: loopRate } : undefined}
    tempo={processAudio || retimed ? { rate: playbackRate, end: trimEnd, preservePitch, toneFrequency } : undefined}
    volume={nativeVolume} muted={muted} />;
}


// The pinned @remotion/media server renderer keeps the local curve for
// a non-looping clip; the legacy Html5Audio renderer can extend it.
export const RemotionAudio = (props: RemotionAudioProps) => <ScopedAudio {...props} extendEnclosingLoop />;
export const RemotionMediaAudio = (props: RemotionAudioProps) => <ScopedAudio {...props} extendEnclosingLoop={false} />;
