import { closeSync, fstatSync, openSync, readSync } from "node:fs";

// Rates used by narration exporters as well as the existing CD/studio rates.
// File, frame and mixer alignment are still checked separately for each cue.
const supportedWavClockRates = new Set([16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000]);
// KSDATAFORMAT_SUBTYPE_PCM in RIFF GUID byte order.
const pcmSubformat = Buffer.from("0100000000001000800000aa00389b71", "hex");
export type WavClock = { samples: number; rate: number };

// Only classic, uncompressed PCM with a complete data chunk. Container
// durations for compressed audio can include delay/padding, so do not use them.
export function readWavPcmClock(file: string, purpose: "loop" | "duration"): WavClock | undefined {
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
            !(supportedWavClockRates.has(rate) || (purpose === "duration" && rate === 8000))) return;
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
      } else if (purpose === "duration") {
        // INFO contains metadata, not audio. Other LIST types (for example,
        // wavl with slnt segments) and unfamiliar extensions stay with FFprobe.
        if (kind === "LIST") {
          if (length < 4 || !read(start, 4) || header.toString("latin1", 0, 4) !== "INFO") return;
        } else if (kind !== "JUNK" && kind !== "PAD ") return;
      }
    }
    return samples === undefined || fstatSync(fd).size !== size ? undefined : { samples, rate };
  } finally {
    closeSync(fd);
  }
}
