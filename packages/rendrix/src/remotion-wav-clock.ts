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
function readWavPcmLayout(file: string, purpose: "loop" | "duration" | "window"): WavPcmLayout | undefined {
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
        if ((channels !== 1 && channels !== 2) || (bits !== 16 && bits !== 24) ||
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

export function readWavWindowLayout(file: string) {
  return readWavPcmLayout(file, "window");
}

/** Read interleaved RIFF PCM on its integer sample clock without starting FFmpeg. */
export function readWavWindow(file: string, layout: WavPcmLayout, first: number, count: number, channel: number) {
  const { sampleBytes, stride, dataOffset, revision, samples, channels } = layout;
  if (!Number.isSafeInteger(first) || first < 0 || !Number.isSafeInteger(count) || count < 1 ||
      count > 32 * 1024 * 1024 || first + count > samples || !Number.isInteger(channel) || channel < 0 || channel >= channels) {
    throw new RangeError("useWindowedAudioData received an invalid PCM window");
  }
  const fd = openSync(file, "r");
  try {
    if (!sameWavRevision(revision, fstatSync(fd, { bigint: true }))) {
      throw new Error("useWindowedAudioData PCM source changed; open a new audio reader");
    }
    const output = new Float32Array(count);
    const blockFrames = Math.min(count, 16_384);
    const block = Buffer.allocUnsafe(blockFrames * stride);
    for (let i = 0; i < count; i += blockFrames) {
      const frames = Math.min(count - i, blockFrames), bytes = frames * stride;
      const sourceOffset = dataOffset + (first + i) * stride;
      for (let read = 0; read < bytes;) {
        const got = readSync(fd, block, read, bytes - read, sourceOffset + read);
        if (got === 0) throw new Error("useWindowedAudioData received an incomplete PCM window");
        read += got;
      }
      let offset = channel * sampleBytes;
      if (sampleBytes === 2) {
        for (let j = 0; j < frames; j++, offset += stride) output[i + j] = block.readInt16LE(offset) / 32_768;
      } else {
        for (let j = 0; j < frames; j++, offset += stride) output[i + j] = block.readIntLE(offset, 3) / 8_388_608;
      }
    }
    if (!sameWavRevision(revision, fstatSync(fd, { bigint: true }))) {
      throw new Error("useWindowedAudioData PCM source changed; open a new audio reader");
    }
    return output;
  } finally {
    closeSync(fd);
  }
}
