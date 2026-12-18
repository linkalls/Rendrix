import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/** Read the declared sample clock of a standard native FLAC (RFC 9639 §8.2).
 * This is metadata only. It does not validate/decode the frame payload. */
export function readFlacTrackClock(file: string): { samples: number; rate: number; channels: number } | undefined {
  const fd = openSync(file, "r");
  try {
    const start = fstatSync(fd, { bigint: true });
    if (!start.isFile() || start.size > BigInt(Number.MAX_SAFE_INTEGER)) return;
    const size = Number(start.size);
    const data = Buffer.alloc(42);
    if (readSync(fd, data, 0, data.length, 0) !== data.length ||
        data.toString("latin1", 0, 4) !== "fLaC" || (data[4]! & 0x7f) !== 0 ||
        data.readUIntBE(5, 3) !== 34) return;
    let last = (data[4]! & 0x80) !== 0;
    const minBlock = data.readUInt16BE(8), maxBlock = data.readUInt16BE(10);
    const minFrame = data.readUIntBE(12, 3), maxFrame = data.readUIntBE(15, 3);
    const packed = data.readBigUInt64BE(18);
    const rate = Number(packed >> 44n), channels = Number((packed >> 41n) & 7n) + 1;
    const bits = Number((packed >> 36n) & 31n) + 1, samples = Number(packed & 0xf_ffff_ffffn);
    if (!samples || rate < 8000 || rate > 192000 || channels > 2 || (bits !== 16 && bits !== 24) ||
        minBlock < 16 || maxBlock < minBlock || (minFrame > 0 && maxFrame > 0 && minFrame > maxFrame)) return;

    // Metadata is skipped by file position; a large picture or padding block is never loaded.
    let position = data.length;
    for (let blocks = 1; !last; blocks++) {
      if (blocks >= 64 || position + 4 > size ||
          readSync(fd, data, 0, 4, position) !== 4) return;
      last = (data[0]! & 0x80) !== 0;
      const type = data[0]! & 0x7f;
      if (type < 1 || type > 6) return;
      position += 4 + data.readUIntBE(1, 3);
    }
    if (size - position < 8 || readSync(fd, data, 0, 4, position) !== 4 ||
        data[0] !== 0xff || (data[1]! & 0xfe) !== 0xf8 || (data[2]! >> 4) === 0 ||
        (data[2]! & 15) === 15 || (data[3]! & 1) !== 0) return;
    const end = fstatSync(fd, { bigint: true });
    if (start.size !== end.size || start.mtimeNs !== end.mtimeNs || start.ctimeNs !== end.ctimeNs) return;
    return { samples, rate, channels };
  } finally {
    closeSync(fd);
  }
}

export function readFlacClock(file: string): { samples: number; rate: number } | undefined {
  const track = readFlacTrackClock(file);
  return track && { samples: track.samples, rate: track.rate };
}
