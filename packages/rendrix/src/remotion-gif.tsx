import { closeSync, fstatSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CSSProperties } from "react";
import { Sequence, useCurrentFrame, useVideoConfig } from "./index";
import { localProbePathSync } from "./remotion-local-asset";
import { resolveEngineSync } from "./engine-path";
import { decodeAvif, looksLikeAvif } from "./remotion-avif";
import { animatedFrameIndex, apngTimeline, pngSignature, maxAnimatedDecodedBytes as maxDecoded,
  maxAnimatedDimension as maxDimension, maxAnimatedFrames as maxFrames,
  type AnimatedLoopBehavior, type AnimatedTimeline } from "./remotion-apng";

const maxFile = 16 * 1024 * 1024;
const maxInput = 32 * 1024 * 1024;
const maxSources = 16;
const operation = "@remotion/gif";
const transparentFrame = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==";
const badGif = () => new Error(operation + ": malformed or unsupported GIF");
type LoopBehavior = "loop" | "pause-after-finish" | "unmount-after-finish";
type GifTimeline = AnimatedTimeline & { defaultDelay?: true };

function readAnimatedFile(path: string) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    if (size > maxFile) throw new Error("Animated image source exceeds 16 MiB");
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

type FfmpegImageFormat = "gif" | "apng";
type ImageFormat = FfmpegImageFormat | "webp" | "avif";

function frameUrls(dir: string, frames: number, label: string) {
  const files = readdirSync(dir).sort();
  if (files.length !== frames || files.some((name, i) => name !== "frame-" + String(i + 1).padStart(4, "0") + ".png")) {
    throw new Error(label + ": decoded frame count did not match the timeline");
  }
  return files.map(file => pathToFileURL(join(dir, file)).href);
}

function decodeWebp(bytes: Buffer, tempDir: string, budget: number, enginePath?: string) {
  const label = "AnimatedImage: WebP";
  if (budget < 1) throw new Error(label + " decoded-pixel budget exhausted");
  const engine = resolveEngineSync(enginePath);
  const dir = mkdtempSync(join(tempDir, "animated-webp-"));
  try {
    const result = Bun.spawnSync([engine, "decode-animated-webp", String(budget)], {
      cwd: dir, stdin: bytes, stdout: "pipe", stderr: "pipe",
      timeout: 20_000, killSignal: "SIGKILL", maxBuffer: 65_536,
    });
    if (!result.success) {
      const detail = result.stderr.toString().trim().slice(0, 512);
      throw new Error(label + " decode failed" + (detail ? ": " + detail : " (timeout or unavailable decoder)"));
    }
    const { width, height, ends } = JSON.parse(result.stdout.toString()) as Partial<AnimatedTimeline>;
    if (!width || width > maxDimension || !Number.isSafeInteger(width) ||
        !height || height > maxDimension || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
        !Array.isArray(ends) || !ends.length || ends.length > maxFrames ||
        ends.some((value, i) => !Number.isSafeInteger(value) || value <= (ends[i - 1] ?? 0)) ||
        width * height * ends.length * 4 > budget) {
      throw new Error(label + " worker returned an invalid timeline");
    }
    return { timeline: { width, height, ends, fileBytes: bytes.length }, images: frameUrls(dir, ends.length, label) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
function extractPngFrames(bytes: Buffer, frames: number, tempDir: string, format: FfmpegImageFormat, label: string) {
  const binary = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const ffmpeg = Bun.which(binary) ?? binary;
  const dir = mkdtempSync(join(tempDir, "animated-"));
  try {
    // FFmpeg's APNG demuxer requires a seekable source, unlike GIF.
    const input = format === "apng" ? "source.apng" : "pipe:0";
    if (format === "apng") writeFileSync(join(dir, input), bytes, { flag: "wx" });
    const formatOptions = format === "gif" ? ["-min_delay", "0", "-default_delay", "10"] : [];
    let result;
    try {
      result = Bun.spawnSync([ffmpeg, "-hide_banner", "-v", "error", "-nostdin", "-xerror",
        "-max_alloc", "134217728", "-protocol_whitelist", "file,pipe", "-threads", "1",
        "-f", format, "-ignore_loop", "1", ...formatOptions, "-i", input,
        "-map", "0:v:0", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-threads", "1",
        "-c:v", "png", "-pix_fmt", "rgba", "-frames:v", String(frames + 1), "-f", "image2", "frame-%04d.png"],
      { cwd: dir, stdin: format === "gif" ? bytes : "ignore", stdout: "ignore", stderr: "ignore", timeout: 20_000, killSignal: "SIGKILL" });
    } catch {
      throw new Error(label + ": could not start FFmpeg; install it or set RENDRIX_FFMPEG");
    }
    if (!result.success) throw new Error(label + ": FFmpeg " + format.toUpperCase() + " decode failed (damaged file or timeout)");
    if (format === "apng") unlinkSync(join(dir, input));
    return frameUrls(dir, frames, label);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

type Source = { bytes: Buffer; format: ImageFormat; timeline: GifTimeline; images?: string[]; modernEnds?: number[] };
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

type AnimatedImageProps = Omit<GifProps, "loopBehavior"> & {
  loopBehavior?: AnimatedLoopBehavior;
  from?: number;
  durationInFrames?: number;
  trimBefore?: number;
};

function validateImageProps(label: string, fit: string, playbackRate: number, width?: number, height?: number, style?: CSSProperties) {
  if (fit !== "fill" && fit !== "contain" && fit !== "cover") throw new Error(label + ": invalid fit");
  if (!Number.isFinite(playbackRate) || playbackRate <= 0 || playbackRate > 16) {
    throw new Error(label + ": playbackRate must be greater than zero and at most 16");
  }
  for (const size of [width, height]) {
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 1 || size > 8192)) {
      throw new Error(label + ": dimensions must be integers from 1 to 8192");
    }
  }
  if (style?.width !== undefined || style?.height !== undefined) {
    throw new Error(label + ": pass width and height as props, not style");
  }
}

function rejectExtra(label: string, rest: Record<string, unknown>) {
  const keys = Object.keys(rest).filter(key => rest[key] !== undefined);
  if (keys.length) throw new Error(label + ": unsupported props " + keys.join(", "));
}

export function createLocalGifAdapter(directory: string, tempDir: string, resolveSource: (src: string) => string,
  enginePath?: string) {
  const sources = new Map<string, Source>(), aliases = new Map<string, Source>();
  let inputBytes = 0, decodedBytes = 0;
  function getSource(src: string, label: string): Source {
    const source = resolveSource(src);
    const cached = aliases.get(source);
    if (cached) return cached;
    const file = localProbePathSync(source, directory, label, "animated image");
    const previous = sources.get(file);
    if (previous) {
      if (aliases.size < 64) aliases.set(source, previous);
      return previous;
    }
    if (sources.size >= maxSources) throw new Error(label + ": maximum of 16 animated image sources per scoped entry");
    const bytes = readAnimatedFile(file);
    if (inputBytes + bytes.length > maxInput) throw new Error(label + ": animated image source cache exceeds 32 MiB");
    const webp = bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
    const avif = looksLikeAvif(bytes);
    let value: Source;
    if (webp || avif) {
      if (label !== "AnimatedImage") throw new Error(operation + ": use a GIF source");
      const budget = Math.min(maxDecoded, 2 * maxDecoded - decodedBytes);
      const result = avif ? decodeAvif(bytes, tempDir, budget) : decodeWebp(bytes, tempDir, budget, enginePath);
      value = { bytes, format: avif ? "avif" : "webp", ...result };
      const { width, height, ends } = result.timeline;
      decodedBytes += width * height * ends.length * 4;
    } else {
      const format = bytes.subarray(0, 8).equals(pngSignature) ? "apng" : "gif";
      if (label === "AnimatedImage" && format === "gif" && !/^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) {
        throw new Error(label + ": only local GIF, APNG, animated WebP and animated AVIF are supported");
      }
      const timeline = format === "apng" ? apngTimeline(bytes) : gifTimeline(bytes);
      value = { bytes: bytes.subarray(0, timeline.fileBytes), timeline, format };
    }
    inputBytes += bytes.length;
    sources.set(file, value);
    if (aliases.size < 64) aliases.set(source, value);
    return value;
  }
  const gifSource = (src: string) => {
    const source = getSource(src, operation);
    if (source.format !== "gif") throw new Error(operation + ": use a GIF source");
    return source;
  };
  function image(source: Source, index: number | null, label: string, width: number, height: number,
    fit: NonNullable<GifProps["fit"]>, style?: CSSProperties, className?: string) {
    if (index !== null && !source.images) {
      const t = source.timeline;
      const cost = t.width * t.height * t.ends.length * 4;
      if (decodedBytes + cost > 2 * maxDecoded) throw new Error(label + ": scoped animated image decoded-pixel budget exceeds 128 MiB");
      if (source.format === "webp" || source.format === "avif") throw new Error(label + ": decoded animation frames are unavailable");
      source.images = extractPngFrames(source.bytes, t.ends.length, tempDir, source.format, label);
      decodedBytes += cost;
    }
    // Clearing the modern canvas preserves its box and authored styling.
    const src = index === null ? transparentFrame : source.images![index]!;
    return <img alt="" src={src} className={className} style={{ width, height, ...style, objectFit: fit }} />;
  }
  async function getGifDurationInSeconds(src: string, options?: Record<string, unknown>) {
    if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options) ||
        Object.values(options).some(value => value !== undefined))) {
      throw new Error(operation + ": getGifDurationInSeconds does not accept requestInit or other options");
    }
    return gifSource(src).timeline.ends.at(-1)! / 100;
  }
  function Gif({ src, width, height, fit = "fill", playbackRate = 1, loopBehavior = "loop", style, className, ...rest }: GifProps) {
    const frame = useCurrentFrame(), { fps } = useVideoConfig();
    rejectExtra(operation + " Gif", rest);
    validateImageProps(operation + " Gif", fit, playbackRate, width, height, style);
    if (loopBehavior !== "loop" && loopBehavior !== "pause-after-finish" && loopBehavior !== "unmount-after-finish") {
      throw new Error(operation + ": invalid Gif loopBehavior");
    }
    const source = gifSource(src);
    const index = gifFrameIndex(source.timeline.ends, frame, fps, playbackRate, loopBehavior);
    // Match the legacy browser canvas defaults, not the source size.
    return index === null ? null : image(source, index, operation, width ?? 300, height ?? 150, fit, style, className);
  }
  function AnimatedFrame({ src, width, height, fit = "fill", playbackRate = 1,
    loopBehavior = "loop", style, className, trimBefore, ...rest }: Omit<AnimatedImageProps, "from" | "durationInFrames">) {
    const frame = useCurrentFrame(), { fps } = useVideoConfig();
    const label = "AnimatedImage";
    rejectExtra(label, rest);
    validateImageProps(label, fit, playbackRate, width, height, style);
    if (loopBehavior !== "loop" && loopBehavior !== "pause-after-finish" && loopBehavior !== "clear-after-finish") {
      throw new Error(label + ": invalid loopBehavior");
    }
    const source = getSource(src, label);
    const t = source.timeline;
    if (t.defaultDelay) throw new Error(label + ": GIF requires a positive delay for each frame; use legacy Gif for zero-delay GIFs");
    const ends = source.modernEnds ??= source.format === "gif" ? t.ends.map(value => value * 10_000) : t.ends;
    const index = animatedFrameIndex(ends, frame, fps, playbackRate, loopBehavior, trimBefore);
    return image(source, index, label, width ?? t.width, height ?? t.height, fit, style, className);
  }
  function AnimatedImage({ from, durationInFrames, trimBefore = 0, playbackRate = 1, ...props }: AnimatedImageProps) {
    if (!Number.isSafeInteger(trimBefore) || trimBefore < 0) {
      throw new Error("AnimatedImage: trimBefore must be a nonnegative integer");
    }
    if (!Number.isFinite(playbackRate) || playbackRate <= 0 || playbackRate > 16) {
      throw new Error("AnimatedImage: playbackRate must be greater than zero and at most 16");
    }
    if (durationInFrames !== undefined && (!Number.isSafeInteger(durationInFrames) || durationInFrames < 1)) {
      throw new Error("AnimatedImage: durationInFrames must be a positive integer");
    }
    const visible = durationInFrames === undefined ? undefined : Math.ceil(durationInFrames / playbackRate);
    return <Sequence from={from} durationInFrames={visible} layout="none">
      <AnimatedFrame {...props} trimBefore={trimBefore} playbackRate={playbackRate} />
    </Sequence>;
  }
  return { Gif, AnimatedImage, getGifDurationInSeconds, clear: () => { sources.clear(); aliases.clear(); inputBytes = decodedBytes = 0; } };
}
