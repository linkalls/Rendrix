import { closeSync, fstatSync, openSync, readSync, type BigIntStats } from "node:fs";

// Rates used by narration exporters as well as the existing CD/studio rates.
// File, frame and mixer alignment are still checked separately for each cue.
const supportedWavClockRates = new Set([16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000]);
// KSDATAFORMAT_SUBTYPE_PCM in RIFF GUID byte order.
const pcmSubformat = Buffer.from("0100000000001000800000aa00389b71", "hex");
export type WavClock = { samples: number; rate: number };
type WavPcmLayout = WavClock & { channels: number; sampleBytes: number; stride: number; dataOffset: number; revision: BigIntStats };

function sameWavRevision(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

// Only classic, uncompressed PCM with a complete data chunk. Container
// durations for compressed audio can include delay/padding, so do not use them.
function readWavPcmLayout(file: string, purpose: "loop" | "duration" | "samples"): WavPcmLayout | undefined {
  const fd = openSync(file, "r");
  try {
    const revision = fstatSync(fd, { bigint: true });
    const size = Number(revision.size);
    const header = Buffer.alloc(40);
    const read = (offset: number, length: number) => readSync(fd, header, 0, length, offset) === length;
    if (!read(0, 12) || header.toString("latin1", 0, 4) !== "RIFF" ||
        header.toString("latin1", 8, 12) !== "WAVE" || header.readUInt32LE(4) + 8 !== size) return;
    let stride = 0;
    let rate = 0, channels = 0, sampleBytes = 0, dataOffset = 0;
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
        channels = header.readUInt16LE(2);
        rate = header.readUInt32LE(4);
        const bits = header.readUInt16LE(14);
        // Full-width signed PCM32 is supported for waveform samples only.
        // Duration and looping keep their separate, existing format guarantees.
        const sampleBits = bits === 16 || bits === 24 || (purpose === "samples" && bits === 32);
        if ((channels !== 1 && channels !== 2) || !sampleBits ||
            !(supportedWavClockRates.has(rate) || (purpose !== "loop" && rate === 8000))) return;
        if (length === 40) {
          const mask = header.readUInt32LE(20);
          if (tag !== 0xfffe || header.readUInt16LE(16) !== 22 || header.readUInt16LE(18) !== bits ||
              (mask !== 0 && mask !== (channels === 1 ? 0x4 : 0x3)) ||
              !header.subarray(24, 40).equals(pcmSubformat)) return;
        } else if (tag !== 1) return;
        sampleBytes = bits / 8;
        stride = channels * sampleBytes;
        if (header.readUInt32LE(8) !== rate * stride || header.readUInt16LE(12) !== stride) return;
      } else if (kind === "data") {
        if (!stride || samples !== undefined || !length || length % stride) return;
        samples = length / stride;
        dataOffset = start;
      } else if (purpose !== "loop") {
        // INFO contains metadata, not audio. Other LIST types (for example,
        // wavl with slnt segments) and unfamiliar extensions stay with FFprobe.
        if (kind === "LIST") {
          if (length < 4 || !read(start, 4) || header.toString("latin1", 0, 4) !== "INFO") return;
        } else if (kind !== "JUNK" && kind !== "PAD ") return;
      }
    }
    if (samples === undefined || !sameWavRevision(revision, fstatSync(fd, { bigint: true }))) return;
    return { samples, rate, channels, sampleBytes, stride, dataOffset, revision };
  } finally {
    closeSync(fd);
  }
}

export function readWavPcmClock(file: string, purpose: "loop" | "duration"): WavClock | undefined {
  const layout = readWavPcmLayout(file, purpose);
  return layout && { samples: layout.samples, rate: layout.rate };
}

export function readWavSampleLayout(file: string) {
  return readWavPcmLayout(file, "samples");
}

const maxFloatBytes = 128 * 1024 * 1024;

/** Read interleaved RIFF PCM on its integer sample clock without starting FFmpeg. */
function readWavFloats(file: string, layout: WavPcmLayout, first: number, count: number,
  operation: string, channel?: number): Float32Array[] {
  const { sampleBytes, stride, dataOffset, revision, samples, channels } = layout;
  const outputChannels = channel === undefined ? channels : 1;
  if (!Number.isSafeInteger(first) || first < 0 || !Number.isSafeInteger(count) || count < 1 ||
      count > maxFloatBytes / (outputChannels * 4) || first + count > samples ||
      (channel !== undefined && (!Number.isInteger(channel) || channel < 0 || channel >= channels))) {
    throw new RangeError(operation + " received an invalid PCM window");
  }
  const fd = openSync(file, "r");
  try {
    const checkRevision = () => {
      if (!sameWavRevision(revision, fstatSync(fd, { bigint: true }))) {
        throw new Error(operation + " PCM source changed; open a new audio reader");
      }
    };
    checkRevision();
    const output = Array.from({ length: outputChannels }, () => new Float32Array(count));
    const blockFrames = Math.min(count, 16_384);
    const block = Buffer.allocUnsafe(blockFrames * stride);
    for (let i = 0; i < count; i += blockFrames) {
      const frames = Math.min(count - i, blockFrames), bytes = frames * stride;
      const sourceOffset = dataOffset + (first + i) * stride;
      for (let read = 0; read < bytes;) {
        const got = readSync(fd, block, read, bytes - read, sourceOffset + read);
        if (got === 0) throw new Error(operation + " received an incomplete PCM window");
        read += got;
      }
      for (let c = 0; c < outputChannels; c++) {
        let offset = (channel ?? c) * sampleBytes;
        const target = output[c]!;
        if (sampleBytes === 2) {
          for (let j = 0; j < frames; j++, offset += stride) target[i + j] = block.readInt16LE(offset) / 32_768;
        } else if (sampleBytes === 3) {
          for (let j = 0; j < frames; j++, offset += stride) target[i + j] = block.readIntLE(offset, 3) / 8_388_608;
        } else {
          for (let j = 0; j < frames; j++, offset += stride) target[i + j] = block.readInt32LE(offset) / 2_147_483_648;
        }
      }
    }
    checkRevision();
    return output;
  } finally {
    closeSync(fd);
  }
}

export function readWavWindow(file: string, layout: WavPcmLayout, first: number, count: number, channel: number) {
  return readWavFloats(file, layout, first, count, "useWindowedAudioData", channel)[0]!;
}

/** Materialize only the output channels, not a second full-size interleaved PCM buffer. */
export function readWavWhole(file: string, layout: WavPcmLayout) {
  return readWavFloats(file, layout, 0, layout.samples, "getAudioData");
}
