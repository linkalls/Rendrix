import { closeSync, fstatSync, mkdtempSync, openSync, readdirSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CSSProperties } from "react";
import { useCurrentFrame, useVideoConfig } from "./index";
import { localProbePathSync } from "./remotion-local-asset";

const maxFile = 16 * 1024 * 1024;
const maxInput = 32 * 1024 * 1024;
const maxDecoded = 64 * 1024 * 1024;
const maxSources = 16;
const maxFrames = 1024;
const maxDimension = 2048;
const operation = "@remotion/gif";
const badGif = () => new Error(operation + ": malformed or unsupported GIF");
type LoopBehavior = "loop" | "pause-after-finish" | "unmount-after-finish";
type GifTimeline = { width: number; height: number; ends: number[]; fileBytes: number };

function readGif(path: string) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    if (size > maxFile) throw new Error(operation + ": GIF exceeds 16 MiB");
    if (size < 14) throw badGif();
    const bytes = Buffer.allocUnsafe(size);
    for (let offset = 0; offset < size;) {
      const got = readSync(fd, bytes, offset, size - offset, offset);
      if (!got) throw badGif();
      offset += got;
    }
    return bytes;
  } finally { closeSync(fd); }
}

// Walk the container without decompressing pixels. This bounds allocations
// before FFmpeg starts and makes duration discovery work without FFmpeg.
export function gifTimeline(bytes: Buffer): GifTimeline {
  if (bytes.length < 14 || !/^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) throw badGif();
  const width = bytes.readUInt16LE(6), height = bytes.readUInt16LE(8);
  if (width < 1 || height < 1 || width > maxDimension || height > maxDimension) {
    throw new Error(operation + ": GIF dimensions must be within 2048×2048");
  }
  let cursor = 13, duration = 0, delay = 10;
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
    if (block === 0x3b && ends.length) return { width, height, ends, fileBytes: cursor };
    if (block === 0x21) {
      const extension = u8();
      if (extension === 0xf9) {
        if (u8() !== 4) throw badGif();
        has(4);
        // The GIF reference treats zero delay as 100 ms and retains 10 ms.
        delay = bytes.readUInt16LE(cursor + 1) || 10;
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
    ends.push(duration += delay);
    delay = 10;
    if (ends.length > maxFrames || ends.length * width * height * 4 > maxDecoded) {
      throw new Error(operation + ": GIF exceeds 1024 frames or 64 MiB of decoded pixels");
    }
  }
  throw badGif();
}

export function gifFrameIndex(ends: readonly number[], frame: number, fps: number, rate: number, behavior: LoopBehavior) {
  const duration = ends[ends.length - 1]!;
  const ticks = Math.max(0, frame / fps * rate * 100);
  // Delays are integral centiseconds. Snap only near a boundary to avoid,
  // for example, a fractional floating-point residue at a repeated cycle.
  let time = Math.floor(ticks + Math.max(1e-9, ticks * Number.EPSILON * 4));
  if (time >= duration) {
    if (behavior === "unmount-after-finish") return null;
    if (behavior === "pause-after-finish") return ends.length - 1;
    time %= duration;
  }
  let low = 0, high = ends.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (time < ends[mid]!) high = mid;
    else low = mid + 1;
  }
  return low;
}

function extractPngFrames(bytes: Buffer, frames: number, tempDir: string) {
  const binary = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const ffmpeg = Bun.which(binary) ?? binary;
  const dir = mkdtempSync(join(tempDir, "gif-"));
  try {
    let result;
    try {
      result = Bun.spawnSync([ffmpeg, "-hide_banner", "-v", "error", "-nostdin", "-xerror",
        "-max_alloc", "134217728", "-protocol_whitelist", "file,pipe", "-threads", "1",
        "-f", "gif", "-ignore_loop", "1", "-min_delay", "0", "-default_delay", "10", "-i", "pipe:0",
        "-map", "0:v:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-threads", "1",
        "-c:v", "png", "-pix_fmt", "rgba", "-frames:v", String(frames + 1), "-f", "image2", "frame-%04d.png"],
      { cwd: dir, stdin: bytes, stdout: "ignore", stderr: "ignore", timeout: 20_000, killSignal: "SIGKILL" });
    } catch {
      throw new Error(operation + ": could not start FFmpeg; install it or set RENDRIX_FFMPEG");
    }
    if (!result.success) throw new Error(operation + ": FFmpeg GIF decode failed (damaged file or timeout)");
    const files = readdirSync(dir).sort();
    if (files.length !== frames || files.some((name, i) => name !== "frame-" + String(i + 1).padStart(4, "0") + ".png")) {
      throw new Error(operation + ": FFmpeg GIF frame count did not match the timeline");
    }
    return files.map(file => pathToFileURL(join(dir, file)).href);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

type Source = { bytes: Buffer; timeline: GifTimeline; images?: string[] };
type GifProps = {
  src: string;
  width?: number;
  height?: number;
  fit?: "fill" | "contain" | "cover";
  playbackRate?: number;
  loopBehavior?: LoopBehavior;
  style?: CSSProperties;
  className?: string;
};

export function createLocalGifAdapter(directory: string, tempDir: string, resolveSource: (src: string) => string) {
  const sources = new Map<string, Source>(), aliases = new Map<string, Source>();
  let inputBytes = 0, decodedBytes = 0;
  function getSource(src: string): Source {
    const source = resolveSource(src);
    const cached = aliases.get(source);
    if (cached) return cached;
    const file = localProbePathSync(source, directory, operation, "GIF");
    const previous = sources.get(file);
    if (previous) {
      if (aliases.size < 64) aliases.set(source, previous);
      return previous;
    }
    if (sources.size >= maxSources) throw new Error(operation + ": maximum of 16 GIF sources per scoped entry");
    const bytes = readGif(file);
    const timeline = gifTimeline(bytes);
    if (inputBytes + bytes.length > maxInput) throw new Error(operation + ": GIF source cache exceeds 32 MiB");
    const value = { bytes: bytes.subarray(0, timeline.fileBytes), timeline };
    inputBytes += bytes.length;
    sources.set(file, value);
    if (aliases.size < 64) aliases.set(source, value);
    return value;
  }
  async function getGifDurationInSeconds(src: string, options?: Record<string, unknown>) {
    if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options) ||
        Object.values(options).some(value => value !== undefined))) {
      throw new Error(operation + ": getGifDurationInSeconds does not accept requestInit or other options");
    }
    return getSource(src).timeline.ends.at(-1)! / 100;
  }
  function Gif({ src, width, height, fit = "fill", playbackRate = 1, loopBehavior = "loop", style, className, ...rest }: GifProps) {
    const frame = useCurrentFrame(), { fps } = useVideoConfig();
    const unsupported = Object.entries(rest).filter(([, value]) => value !== undefined);
    if (unsupported.length) throw new Error(operation + ": unsupported Gif props " + unsupported.map(([name]) => name).join(", "));
    if (fit !== "fill" && fit !== "contain" && fit !== "cover") throw new Error(operation + ": invalid Gif fit");
    if (loopBehavior !== "loop" && loopBehavior !== "pause-after-finish" && loopBehavior !== "unmount-after-finish") {
      throw new Error(operation + ": invalid Gif loopBehavior");
    }
    if (!Number.isFinite(playbackRate) || playbackRate <= 0 || playbackRate > 16) {
      throw new Error(operation + ": Gif playbackRate must be greater than zero and at most 16");
    }
    for (const size of [width, height]) {
      if (size !== undefined && (!Number.isSafeInteger(size) || size < 1 || size > 8192)) {
        throw new Error(operation + ": Gif dimensions must be integers from 1 to 8192");
      }
    }
    if (style?.width !== undefined || style?.height !== undefined) {
      throw new Error(operation + ": pass Gif width and height as props, not style");
    }
    const source = getSource(src);
    const t = source.timeline;
    const index = gifFrameIndex(t.ends, frame, fps, playbackRate, loopBehavior);
    if (index === null) return null;
    if (!source.images) {
      const cost = t.width * t.height * t.ends.length * 4;
      if (decodedBytes + cost > 2 * maxDecoded) throw new Error(operation + ": scoped GIF decoded-pixel budget exceeds 128 MiB");
      source.images = extractPngFrames(source.bytes, t.ends.length, tempDir);
      decodedBytes += cost;
    }
    return <img alt="" src={source.images[index]!} className={className} style={{
      // Match the legacy browser canvas defaults, not the source size.
      width: width ?? 300, height: height ?? 150, ...style, objectFit: fit,
    }} />;
  }
  return { Gif, getGifDurationInSeconds, clear: () => { sources.clear(); aliases.clear(); inputBytes = decodedBytes = 0; } };
}
