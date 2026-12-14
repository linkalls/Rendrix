import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { localProbePathSync } from "./remotion-local-asset";

const mixerRate = 48_000n;
// Rates used by narration exporters as well as the existing CD/studio rates.
// File, frame and mixer alignment are still checked separately for each cue.
const supportedWavClockRates = new Set([16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000]);
// KSDATAFORMAT_SUBTYPE_PCM in RIFF GUID byte order.
const pcmSubformat = Buffer.from("0100000000001000800000aa00389b71", "hex");
type WavClock = { samples: number; rate: number };

// Only classic, uncompressed PCM with a complete data chunk. Container
// durations for compressed audio can include delay/padding, so do not use them.
function wavClock(file: string): WavClock | undefined {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const header = Buffer.alloc(40);
    const read = (offset: number, length: number) => readSync(fd, header, 0, length, offset) === length;
    if (!read(0, 12) || header.toString("latin1", 0, 4) !== "RIFF" ||
        header.toString("latin1", 8, 12) !== "WAVE" || header.readUInt32LE(4) + 8 !== size) return;
    let stride = 0;
    let rate = 0;
    let samples: number | undefined;
    for (let at = 12, chunks = 0; at < size;) {
      if (++chunks > 256 || size - at < 8 || !read(at, 8)) return;
      const kind = header.toString("latin1", 0, 4);
      const length = header.readUInt32LE(4);
      const start = at + 8;
      at = start + length + (length % 2);
      if (at > size) return;
      if (kind === "fmt ") {
        if (stride || (length !== 16 && length !== 40) || !read(start, length)) return;
        const tag = header.readUInt16LE(0);
        const channels = header.readUInt16LE(2);
        rate = header.readUInt32LE(4);
        const bits = header.readUInt16LE(14);
        if ((channels !== 1 && channels !== 2) || (bits !== 16 && bits !== 24) ||
            !supportedWavClockRates.has(rate)) return;
        if (length === 40) {
          const mask = header.readUInt32LE(20);
          if (tag !== 0xfffe || header.readUInt16LE(16) !== 22 || header.readUInt16LE(18) !== bits ||
              (mask !== 0 && mask !== (channels === 1 ? 0x4 : 0x3)) ||
              !header.subarray(24, 40).equals(pcmSubformat)) return;
        } else if (tag !== 1) return;
        stride = channels * (bits / 8);
        if (header.readUInt32LE(8) !== rate * stride || header.readUInt16LE(12) !== stride) return;
      } else if (kind === "data") {
        if (!stride || samples !== undefined || !length || length % stride) return;
        samples = length / stride;
      }
    }
    return samples === undefined ? undefined : { samples, rate };
  } finally {
    closeSync(fd);
  }
}

export function createWavLoopEnd(directory: string) {
  const cache = new Map<string, WavClock | undefined>();
  return (source: string, fps: number, start: number): number | undefined => {
    if (!Number.isSafeInteger(fps) || fps <= 0 || !Number.isSafeInteger(start) || start < 0) return;
    if (!cache.has(source)) {
      const file = localProbePathSync(source, directory, "Remotion Audio loop", "audio");
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(source, wavClock(file));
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
