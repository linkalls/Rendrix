import { open, type FileHandle } from "node:fs/promises";
import { maxAnimatedSourceBytes, pngSignature } from "./remotion-apng";
import { inspectAvifDimensions, looksLikeAvif } from "./remotion-avif";
import { gifTimeline, looksLikeGif } from "./remotion-gif-timeline";
import { declaredSvgDimensions } from "./remotion-svg-dimensions";
import { localProbePath } from "./remotion-local-asset";

const svgReadLimit = 1024 * 1024;

async function readPrefix(handle: FileHandle, data: Buffer, offset = 0) {
  while (offset < data.length) {
    const chunk = await handle.read(data, offset, data.length - offset, offset);
    if (chunk.bytesRead === 0) break;
    offset += chunk.bytesRead;
  }
  return offset;
}

async function readMetadataBytes(handle: FileHandle, kind: "AVIF" | "GIF" | "SVG", limit: number, label: string): Promise<Buffer> {
  const metadata = await handle.stat();
  if (metadata.size > limit) throw new Error(`getImageDimensions ${kind} metadata input exceeds ${label}`);
  const data = Buffer.alloc(metadata.size);
  if (await readPrefix(handle, data) !== data.length || (await handle.stat()).size !== metadata.size) {
    throw new Error(`getImageDimensions ${kind} changed during metadata read`);
  }
  return data;
}
// PNG-3 §11.2.1: the first chunk supplies the canvas size without
// inflating pixels. Verify its CRC and fields, not subsequent chunks.
const pngHeaderBytes = 33;
const pngDepths = new Map<number, readonly number[]>([
  [0, [1, 2, 4, 8, 16]], [2, [8, 16]], [3, [1, 2, 4, 8]], [4, [8, 16]], [6, [8, 16]],
]);

function pngDimensions(header: Buffer, bytesRead: number) {
  if (bytesRead < pngHeaderBytes || header.readUInt32BE(8) !== 13 ||
      header.toString("latin1", 12, 16) !== "IHDR" ||
      Bun.hash.crc32(header.subarray(12, 29)) !== header.readUInt32BE(29)) {
    throw new Error("getImageDimensions: invalid PNG IHDR");
  }
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  if (width === 0 || height === 0 || width > 0x7fffffff || height > 0x7fffffff ||
      !pngDepths.get(header[25]!)?.includes(header[24]!) ||
      header[26] !== 0 || header[27] !== 0 || header[28]! > 1) {
    throw new Error("getImageDimensions: invalid PNG IHDR fields");
  }
  return { width, height };
}

// RFC 9649: the first chunk is VP8, VP8L or VP8X. VP8X gives the
// whole canvas, even when the first animation frame uses only a subrectangle.
// This reads dimensions, not the validity of later chunks or encoded pixels.
function webpDimensions(header: Buffer, bytesRead: number, fileSize: number) {
  const invalid = () => new Error("getImageDimensions: invalid WebP header");
  if (bytesRead < 20) throw invalid();
  const riffEnd = 8 + header.readUInt32LE(4);
  const size = header.readUInt32LE(16);
  const chunkEnd = 20 + size + (size % 2);
  if (riffEnd % 2 !== 0 || riffEnd > fileSize || chunkEnd > riffEnd) throw invalid();
  const type = header.toString("latin1", 12, 16);
  if (type === "VP8 ") {
    if (size <= 10 || bytesRead < 30 || (header[20]! & 1) !== 0 ||
        header.readUIntLE(23, 3) !== 0x2a019d) throw invalid();
    const width = header.readUInt16LE(26) & 0x3fff;
    const height = header.readUInt16LE(28) & 0x3fff;
    if (!width || !height) throw invalid();
    return { width, height };
  }
  if (type === "VP8L") {
    if (size <= 5 || bytesRead < 25 || header[20] !== 0x2f) throw invalid();
    const bits = header.readUInt32LE(21);
    if (bits >>> 29) throw invalid();
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (type === "VP8X") {
    if (size !== 10 || bytesRead < 30 || riffEnd - chunkEnd < 8) throw invalid();
    const width = header.readUIntLE(24, 3) + 1;
    const height = header.readUIntLE(27, 3) + 1;
    if (width * height > 0xffffffff) throw invalid();
    return { width, height };
  }
  throw invalid();
}

// CIPA EXIF Orientation (0x0112), a single unsigned SHORT in the primary
// TIFF directory. Never follow nested offsets, thumbnails, XMP or pointers.
function exifOrientation(tiff: Buffer): number {
  if (tiff.length < 8) return 1;
  const marker = tiff.readUInt16BE(0);
  if (marker !== 0x4949 && marker !== 0x4d4d) return 1;
  const u16 = (offset: number) => marker === 0x4949 ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset);
  const u32 = (offset: number) => marker === 0x4949 ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset);
  if (u16(2) !== 42) return 1;
  const first = u32(4);
  if (first < 8 || first + 2 > tiff.length) return 1;
  const count = u16(first), end = first + 2 + count * 12;
  if (end + 4 > tiff.length) return 1;
  let orientation: number | undefined;
  for (let offset = first + 2; offset < end; offset += 12) {
    if (u16(offset) !== 0x0112) continue;
    if (orientation !== undefined || u16(offset + 2) !== 3 || u32(offset + 4) !== 1) return 1;
    orientation = u16(offset + 8);
  }
  return orientation !== undefined && orientation >= 1 && orientation <= 8 ? orientation : 1;
}

// ITU-T T.81: SOF0/SOF1/SOF2 supply coded dimensions. Read ordinary EXIF
// before the first scan, in the same 64 KiB budget as native JPEG rendering.
// Incomplete/unfamiliar later metadata leaves the original coded size intact.
async function jpegDimensions(handle: FileHandle) {
  const header = Buffer.alloc(Math.min((await handle.stat()).size, 64 * 1024));
  const read = await readPrefix(handle, header);
  if (read < 4 || header.readUInt16BE(0) !== 0xffd8) return;
  let offset = 2, orientation: number | undefined;
  let coded: { width: number; height: number } | undefined;
  while (offset < read && header[offset++] === 0xff) {
    while (offset < read && header[offset] === 0xff) offset++;
    if (offset + 3 > read) break;
    const code = header[offset++]!;
    const frame = code === 0xc0 || code === 0xc1 || code === 0xc2;
    if (!frame && !(code >= 0xe0 && code <= 0xef) && ![0xda, 0xfe, 0xc4, 0xcc, 0xdb, 0xdd].includes(code)) break;
    const length = header.readUInt16BE(offset);
    if (length < 2 || offset + length > read) break;
    if (code === 0xda) {
      return coded && orientation !== undefined && orientation >= 5
        ? { width: coded.height, height: coded.width }
        : coded;
    }
    if (frame) {
      if (coded || length < 11) break;
      const depth = header[offset + 2]!;
      const height = header.readUInt16BE(offset + 3);
      const width = header.readUInt16BE(offset + 5);
      const components = header[offset + 7]!;
      const supportedDepth = depth === 8 || (code !== 0xc0 && depth === 12);
      if (!width || !height || !supportedDepth ||
          components < 1 || components > 4 || length !== 8 + 3 * components) break;
      coded = { width, height };
    }
    if (code === 0xe1 && orientation === undefined && length >= 8 &&
        header.toString("latin1", offset + 2, offset + 8) === "Exif\0\0") {
      orientation = exifOrientation(header.subarray(offset + 8, offset + length));
    }
    offset += length;
  }
  return coded;
}

// AVIF and ordinary MP4 share the same container. Read only a bounded brand
// box before deciding whether to inspect the rest of the file.
async function avifDimensions(handle: FileHandle, head: Buffer, bytesRead: number) {
  if (bytesRead < 16 || head.toString("latin1", 4, 8) !== "ftyp") return;
  const size = head.readUInt32BE(0);
  if (size < 16 || size > 4096 || size % 4) return;
  const brandBox = size <= bytesRead ? head.subarray(0, size) : Buffer.alloc(size);
  if (size > bytesRead) {
    head.copy(brandBox, 0, 0, bytesRead);
    if (await readPrefix(handle, brandBox, bytesRead) !== size) return;
  }
  if (!looksLikeAvif(brandBox)) return;
  const data = await readMetadataBytes(handle, "AVIF", maxAnimatedSourceBytes, "16 MiB");
  try {
    return inspectAvifDimensions(data);
  } catch (cause) {
    throw new Error(`getImageDimensions: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** Choose only single-image demuxers; never interpret the path as a sequence. */
async function imageMetadataInput(path: string): Promise<string | { width: number; height: number }> {
  const handle = await open(path, "r");
  const head = Buffer.alloc(pngHeaderBytes);
  try {
    const bytesRead = await readPrefix(handle, head);
    if (bytesRead >= pngSignature.length && head.subarray(0, pngSignature.length).equals(pngSignature)) {
      return pngDimensions(head, bytesRead);
    }
    if (bytesRead >= 3 && head[0] === 255 && head[1] === 216 && head[2] === 255) {
      return (await jpegDimensions(handle)) ?? "jpeg_pipe";
    }
    if (bytesRead >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP") {
      return webpDimensions(head, bytesRead, (await handle.stat()).size);
    }
    if (bytesRead >= 6 && looksLikeGif(head)) {
      // Respect the logical screen, even when the first frame is a subrect.
      // Reuse the same structure and budget checks as the GIF renderer.
      const { width, height } = gifTimeline(await readMetadataBytes(handle, "GIF", maxAnimatedSourceBytes, "16 MiB"));
      return { width, height };
    }
    const avif = await avifDimensions(handle, head, bytesRead);
    if (avif) return avif;
    const first = head.toString("utf8", 0, bytesRead).trimStart();
    if (first.startsWith("<") || /\.svg$/i.test(path)) {
      const data = await readMetadataBytes(handle, "SVG", svgReadLimit, "1 MiB");
      const dimensions = declaredSvgDimensions(new TextDecoder("utf-8", { fatal: true }).decode(data));
      if (dimensions) return dimensions;
    }
  } finally {
    await handle.close();
  }
  throw new Error("getImageDimensions supports local PNG, JPEG, WebP, GIF, compatible AVIF and supported standalone SVG images");
}

export async function probeLocalImageDimensions(source: string, directory: string): Promise<{ width: number; height: number }> {
  const local = await localProbePath(source, directory, "getImageDimensions", "image");
  const demuxer = await imageMetadataInput(local);
  if (typeof demuxer !== "string") return demuxer;
  const binary = process.env.RENDRIX_FFPROBE || "ffprobe";
  const args = [binary, "-v", "error", "-protocol_whitelist", "file", "-f", demuxer,
    "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", "-i", local];
  let processHandle;
  try {
    processHandle = Bun.spawn(args, { stdout: "pipe", stderr: "ignore", timeout: 10_000, killSignal: "SIGKILL" });
  } catch {
    throw new Error("getImageDimensions could not start ffprobe; install FFmpeg or set RENDRIX_FFPROBE");
  }
  const [output, exit] = await Promise.all([new Response(processHandle.stdout).text(), processHandle.exited]);
  if (exit !== 0) throw new Error("getImageDimensions could not probe the image (invalid image or timeout)");
  const dimensions = (JSON.parse(output) as { streams?: { width: number; height: number }[] }).streams?.[0];
  if (!dimensions || !Number.isSafeInteger(dimensions.width) || dimensions.width <= 0 ||
      !Number.isSafeInteger(dimensions.height) || dimensions.height <= 0) {
    throw new Error("getImageDimensions could not determine positive image dimensions");
  }
  return { width: dimensions.width, height: dimensions.height };
}
