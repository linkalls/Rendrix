export const maxAnimatedSourceBytes = 16 * 1024 * 1024;
export const maxAnimatedFrames = 1024;
export const maxAnimatedDimension = 2048;
export const maxAnimatedDecodedBytes = 64 * 1024 * 1024;
export const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export type AnimatedTimeline = { width: number; height: number; ends: number[]; fileBytes: number };
export type AnimatedLoopBehavior = "loop" | "pause-after-finish" | "clear-after-finish";

const malformed = () => new Error("AnimatedImage: malformed APNG chunk sequence");

// Restrict the initial APNG subset to an animated default image. Walk chunk
// lengths and frame control before handing any pixels to the image decoder.
export function apngTimeline(bytes: Buffer): AnimatedTimeline {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(pngSignature) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString("latin1", 12, 16) !== "IHDR") throw malformed();
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > maxAnimatedDimension || height > maxAnimatedDimension) {
    throw new Error("AnimatedImage: APNG dimensions must be within 2048×2048");
  }
  let cursor = 33, total = 0, sequence = 0, declared = 0;
  let seenIdat = false, frameData = false;
  const ends: number[] = [];
  while (cursor + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(cursor);
    const type = bytes.toString("latin1", cursor + 4, cursor + 8);
    const data = cursor + 8;
    cursor += 12 + length;
    if (cursor > bytes.length) throw malformed();
    if (type === "acTL") {
      if (length !== 8 || declared || seenIdat || ends.length) throw malformed();
      declared = bytes.readUInt32BE(data);
      if (!declared || declared > maxAnimatedFrames || declared * width * height * 4 > maxAnimatedDecodedBytes) {
        throw new Error("AnimatedImage: APNG exceeds 1024 frames or 64 MiB of decoded pixels");
      }
    } else if (type === "fcTL") {
      if (length !== 26 || !declared || ends.length >= declared ||
          (ends.length > 0 && !frameData) || bytes.readUInt32BE(data) !== sequence++) throw malformed();
      const w = bytes.readUInt32BE(data + 4), h = bytes.readUInt32BE(data + 8);
      const x = bytes.readUInt32BE(data + 12), y = bytes.readUInt32BE(data + 16);
      if (!w || !h || x + w > width || y + h > height || bytes[data + 24]! > 2 || bytes[data + 25]! > 1 ||
          (!ends.length && (w !== width || h !== height || x || y))) throw malformed();
      const num = bytes.readUInt16BE(data + 20), den = bytes.readUInt16BE(data + 22) || 100;
      // The pinned browser exposes APNG frame delays at whole milliseconds.
      const milliseconds = Math.floor(num * 1000 / den);
      if (!milliseconds) throw new Error("AnimatedImage: APNG requires a positive delay of at least 1 ms for each frame");
      ends.push(total += milliseconds * 1000);
      frameData = false;
    } else if (type === "IDAT") {
      if (!declared) throw new Error("AnimatedImage: PNG must contain an APNG animation");
      if (!ends.length) throw new Error("AnimatedImage: APNG default image must be the first animation frame");
      if (ends.length !== 1) throw malformed();
      seenIdat = true;
      frameData ||= length > 0;
    } else if (type === "fdAT") {
      if (length < 4 || !seenIdat || ends.length < 2 || bytes.readUInt32BE(data) !== sequence++) throw malformed();
      frameData ||= length > 4;
    } else if (type === "IEND") {
      if (length !== 0 || !seenIdat || !frameData || ends.length !== declared) throw malformed();
      return { width, height, ends, fileBytes: cursor };
    } else if (type === "IHDR") {
      throw malformed();
    }
  }
  throw malformed();
}

export function animatedFrameIndex(ends: readonly number[], frame: number, fps: number, rate: number, behavior: AnimatedLoopBehavior, trimBefore = 0) {
  const duration = ends[ends.length - 1]!;
  let time = Math.max(0, (frame * rate + trimBefore) / fps * 1_000_000);
  if (!Number.isFinite(time) || time > Number.MAX_SAFE_INTEGER) throw new Error("AnimatedImage: time exceeds the supported range");
  const epsilon = Math.max(1e-7, Math.min(1e-4, time * Number.EPSILON * 4));
  if (behavior === "loop") {
    time %= duration;
    if (time >= duration - epsilon) time = 0;
  } else if (time >= duration - epsilon) {
    return behavior === "clear-after-finish" && time > duration + epsilon ? null : ends.length - 1;
  }
  // Unlike legacy Gif, choose the closest frame start with ties going to
  // the later frame. The last hold ends at the total source duration.
  let low = 0, high = ends.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const start = mid ? ends[mid - 1]! : 0;
    const boundary = (start + ends[mid]!) / 2;
    if (time + epsilon < boundary) high = mid;
    else low = mid + 1;
  }
  return low;
}
