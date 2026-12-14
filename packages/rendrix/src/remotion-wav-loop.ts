import { localProbePathSync } from "./remotion-local-asset";
import { readWavPcmClock, type WavClock } from "./remotion-wav-clock";

const mixerRate = 48_000n;

export function createWavLoopEnd(directory: string) {
  const cache = new Map<string, WavClock | undefined>();
  return (source: string, fps: number, start: number): number | undefined => {
    if (!Number.isSafeInteger(fps) || fps <= 0 || !Number.isSafeInteger(start) || start < 0) return;
    if (!cache.has(source)) {
      const file = localProbePathSync(source, directory, "Remotion Audio loop", "audio");
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(source, readWavPcmClock(file, "loop"));
    }
    const clock = cache.get(source);
    if (!clock) return;
    const framesPerSecond = BigInt(fps);
    const startFrame = BigInt(start);
    const rate = BigInt(clock.rate);
    const sampleFrames = BigInt(clock.samples) * framesPerSecond;
    const end = sampleFrames / rate;
    // FFmpeg converts to the native mix clock before trimming. Reject rather
    // than round if the declared cue is not exact on either sample grid.
    if (sampleFrames % rate || end <= startFrame || end > 1_000_000n ||
        startFrame * rate % framesPerSecond || startFrame * mixerRate % framesPerSecond ||
        end * mixerRate % framesPerSecond) return;
    return Number(end);
  };
}
