import { maxAnimatedDecodedBytes, maxAnimatedDimension, maxAnimatedFrames, type AnimatedTimeline } from "./remotion-apng";

const operation = "@remotion/gif";
export const badGif = () => new Error(operation + ": malformed or unsupported GIF");
export type GifTimeline = AnimatedTimeline & { defaultDelay?: true };

export function looksLikeGif(bytes: Buffer): boolean {
  return /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6));
}

// Walk the container without decompressing pixels. This bounds allocations
// before FFmpeg starts and makes duration discovery work without FFmpeg.
export function gifTimeline(bytes: Buffer): GifTimeline {
  if (bytes.length < 14 || !looksLikeGif(bytes)) throw badGif();
  const width = bytes.readUInt16LE(6), height = bytes.readUInt16LE(8);
  if (width < 1 || height < 1 || width > maxAnimatedDimension || height > maxAnimatedDimension) {
    throw new Error(operation + ": GIF dimensions must be within 2048×2048");
  }
  let cursor = 13, duration = 0, delay = 0, defaultDelay = false;
  const ends: number[] = [];
  const has = (length: number) => {
    if (cursor + length > bytes.length) throw badGif();
  };
  const skip = (length: number) => { has(length); cursor += length; };
  const u8 = () => { has(1); return bytes[cursor++]!; };
  const skipTable = (flags: number) => { if (flags & 0x80) skip(3 * (2 << (flags & 7))); };
  const subBlocks = () => {
    for (let n = u8(); n !== 0; n = u8()) skip(n);
  };
  skipTable(bytes[10]!);
  while (cursor < bytes.length) {
    const block = u8();
    if (block === 0x3b && ends.length) return { width, height, ends, fileBytes: cursor, ...(defaultDelay ? { defaultDelay: true } : {}) };
    if (block === 0x21) {
      const extension = u8();
      if (extension === 0xf9) {
        if (u8() !== 4) throw badGif();
        has(4);
        // The GIF reference treats zero delay as 100 ms and retains 10 ms.
        delay = bytes.readUInt16LE(cursor + 1);
        skip(4);
        if (u8() !== 0) throw badGif();
      } else if (extension === 0x01) {
        // Plain Text is a rendering block, not an inert metadata extension.
        throw new Error(operation + ": GIF Plain Text rendering blocks are unsupported");
      } else subBlocks();
      continue;
    }
    if (block !== 0x2c) throw badGif();
    has(9);
    const x = bytes.readUInt16LE(cursor), y = bytes.readUInt16LE(cursor + 2);
    const w = bytes.readUInt16LE(cursor + 4), h = bytes.readUInt16LE(cursor + 6);
    const flags = bytes[cursor + 8]!;
    if (w < 1 || h < 1 || x + w > width || y + h > height) throw badGif();
    skip(9);
    skipTable(flags);
    const minCodeBits = u8();
    if (minCodeBits < 2 || minCodeBits > 8) throw badGif();
    subBlocks();
    defaultDelay ||= delay === 0;
    ends.push(duration += delay || 10);
    delay = 0;
    if (ends.length > maxAnimatedFrames || ends.length * width * height * 4 > maxAnimatedDecodedBytes) {
      throw new Error(operation + ": GIF exceeds 1024 frames or 64 MiB of decoded pixels");
    }
  }
  throw badGif();
}

