import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { isNarrationWavCodec, isNarrationWavRate, narrationWavRates } from "./audio-command";
import { jpegExifOrientation } from "./jpeg-exif-orientation";
import { waitForRenderOperation } from "./render-wait";
import { loadRenderCaptions, type RenderCaptionTrack } from "./render-mp4-captions";
import { addMp4CaptionTracksOnMovieClock } from "./set-mp4-chapters";
import { mp4FileStatus, publishStagedMp4, sameFileRevision } from "./publish-mp4";
import { chapterMetadata, chapterProbeEntries, isMp4ChapterTrack, resolveMp4Chapters, verifyMp4Chapters, type Mp4Chapter, type ProbedMp4Chapter } from "./mp4-chapters";

export type StitchFrame = string | Readonly<{ path: string; holdFrames: number }>;
export type StitchChapter = Mp4Chapter;
type StitchFps = number | "24000/1001" | "30000/1001" | "60000/1001";

function stitchRate(fps: unknown) {
  if (typeof fps === "number" && Number.isSafeInteger(fps) && fps >= 1 && fps <= 240) {
    return { numerator: fps, denominator: 1, ffmpeg: String(fps) };
  }
  if (fps === "24000/1001" || fps === "30000/1001" || fps === "60000/1001") {
    return { numerator: Number(fps.split("/")[0]), denominator: 1001, ffmpeg: fps };
  }
  throw new Error("Expected integer fps from 1 to 240, or 24000/1001, 30000/1001 or 60000/1001");
}

export function isStitchFps(value: unknown): value is StitchFps {
  try { stitchRate(value); return true; } catch { return false; }
}

type StitchPixelFormat = "yuv420p" | "yuv422p" | "yuv444p";

export function isStitchPixelFormat(value: unknown): value is StitchPixelFormat {
  return value === "yuv420p" || value === "yuv422p" || value === "yuv444p";
}

export type StitchFramesOptions = {
  /** Trusted local images in playback order. A plain path lasts exactly one output frame. */
  frames: readonly StitchFrame[];
  /** Optional MP4 navigation chapters on the zero-based output frame clock. */
  chapters?: readonly StitchChapter[];
  width: number;
  height: number;
  /** Integer FPS or one of three exact NTSC rates. */
  fps: StitchFps;
  imageFormat?: "png" | "jpeg" | "webp";
  /** JPEG only: normalize each photo to its displayed EXIF orientation before stitching. */
  respectJpegOrientation?: boolean;
  codec?: "h264";
  /** Opaque H.264 chroma format. Defaults to yuv420p. */
  pixelFormat?: StitchPixelFormat;
  /** Opaque #RRGGBB behind transparent PNG or WebP pixels. Defaults to black. */
  backgroundColor?: string;
  crf?: number;
  /** Optional premixed mono/stereo PCM16 or PCM24 WAV at 16, 22.05, 24, 32, 44.1, 48 or 96 kHz, starting at video time zero. */
  audioWav?: string;
  /** Optional selectable SRT/WebVTT subtitles on the expanded output frame clock. */
  captionTrack?: RenderCaptionTrack;
  /** Multiple selectable tracks, in manifest order; use instead of captionTrack. */
  captionTracks?: readonly RenderCaptionTrack[];
  outputLocation?: string | null;
  /** Overwrite the output only after a complete, verified encode. Default: false. */
  force?: boolean;
  signal?: AbortSignal;
  cancelSignal?: AbortSignal;
  /** Maximum time per FFmpeg encode or FFprobe verification. Default: 120 seconds. */
  timeoutMs?: number;
};

const maxFrameBytes = 64 * 1024 * 1024;
const maxFrameCount = 100_000;
const maxBufferBytes = 256 * 1024 * 1024;
const audioHz = 48_000;
const keys = new Set([
  "frames", "chapters", "width", "height", "fps", "imageFormat", "respectJpegOrientation", "codec", "pixelFormat",
  "crf", "backgroundColor", "audioWav", "captionTrack", "captionTracks", "outputLocation", "force", "signal", "cancelSignal", "timeoutMs",
]);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const vp8Keyframe = Buffer.from([0x9d, 0x01, 0x2a]);

function pngDimensions(bytes: Buffer): [number, number] {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(pngSignature) ||
    bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Expected a static PNG frame");
  }
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + 12 + size;
    if (end > bytes.length) break;
    const kind = bytes.toString("ascii", offset + 4, offset + 8);
    if (kind === "acTL") throw new Error("Animated PNG is not a single frame");
    if (kind === "IEND" && size === 0 && end === bytes.length)
      return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    offset = end;
  }
  throw new Error("Expected one complete PNG frame with no trailing data");
}

function jpegDimensions(bytes: Buffer): [number, number] {
  if (bytes.length < 12 || bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw new Error("Expected a complete JPEG frame");
  for (let offset = 2; offset < bytes.length;) {
    if (bytes[offset++] !== 0xff) break;
    while (bytes[offset] === 0xff) offset++;
    const kind = bytes[offset++];
    if (kind === 0xda || kind === 0xd9 || offset + 2 > bytes.length) break;
    const size = bytes.readUInt16BE(offset);
    if (size < 2 || offset + size > bytes.length) break;
    if ((kind === 0xc0 || kind === 0xc1 || kind === 0xc2) && size >= 8)
      return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    offset += size;
  }
  throw new Error("Could not read JPEG frame dimensions");
}

// WebP RIFF container and the VP8/VP8L picture headers. The actual decode
// remains in FFmpeg; reject multiple images, animation and mismatched canvas sizes here.
function webpDimensions(bytes: Buffer): [number, number] {
  const invalid = () => new Error("Expected one complete static WebP frame with no trailing data");
  if (bytes.length < 20 || bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.toString("latin1", 8, 12) !== "WEBP" || bytes.readUInt32LE(4) !== bytes.length - 8) throw invalid();
  let canvas: [number, number] | undefined;
  let picture: [number, number] | undefined;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw invalid();
    const kind = bytes.toString("latin1", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const data = offset + 8;
    const next = data + size + (size & 1);
    if (next > bytes.length) throw invalid();
    if (kind === "ANIM" || kind === "ANMF") throw new Error("Animated WebP is not a single frame");
    if (kind === "VP8X") {
      if (offset !== 12 || size !== 10) throw invalid();
      if ((bytes[data]! & 2) !== 0) throw new Error("Animated WebP is not a single frame");
      canvas = [1 + bytes.readUIntLE(data + 4, 3), 1 + bytes.readUIntLE(data + 7, 3)];
    } else if (kind === "VP8L") {
      if (picture || size < 5 || bytes[data] !== 0x2f) throw invalid();
      const header = bytes.readUInt32LE(data + 1);
      if (header >>> 29) throw invalid();
      picture = [1 + (header & 0x3fff), 1 + ((header >>> 14) & 0x3fff)];
    } else if (kind === "VP8 ") {
      if (picture || size < 10 || (bytes[data]! & 1) !== 0 ||
        !bytes.subarray(data + 3, data + 6).equals(vp8Keyframe)) throw invalid();
      picture = [bytes.readUInt16LE(data + 6) & 0x3fff, bytes.readUInt16LE(data + 8) & 0x3fff];
    }
    offset = next;
  }
  if (!picture || !picture[0] || !picture[1]) throw invalid();
  if (canvas && (canvas[0] !== picture[0] || canvas[1] !== picture[1]))
    throw new Error("Static WebP canvas and picture dimensions differ");
  return picture;
}

async function readFrame(path: string) {
  if (!(await lstat(path)).isFile()) throw new Error("Frame is not a regular local file");
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const meta = await file.stat();
    if (!meta.isFile()) throw new Error("Frame is not a regular local file");
    const { size } = meta;
    if (size < 1 || size > maxFrameBytes) throw new Error("Frame must be 1 byte to 64 MiB");
    const data = Buffer.allocUnsafe(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(data, offset, size - offset, offset);
      if (!bytesRead) throw new Error("Frame changed while reading");
      offset += bytesRead;
    }
    if ((await file.stat()).size !== size) throw new Error("Frame changed while reading");
    return data;
  } finally {
    await file.close();
  }
}

function spawnMedia(binary: string, args: string[], stdin: "pipe" | "ignore") {
  try {
    return Bun.spawn([binary, ...args], { stdin, stdout: "pipe", stderr: "pipe", env: { ...process.env } });
  } catch (cause) {
    throw new Error(`Could not start ${binary}; install FFmpeg and FFprobe or set RENDRIX_FFMPEG and RENDRIX_FFPROBE`, { cause });
  }
}

async function stop(child: ReturnType<typeof spawnMedia>) {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await child.exited;
}

// Apply per-image rather than stream autorotation: neighboring JPEGs can have
// different orientations and coded sizes. RGB conversion also avoids moving
// subsampled chroma planes under a rotation or a mirror.
const orientationFilters = [
  "", "", "hflip", "hflip,vflip", "vflip", "transpose=clock,hflip",
  "transpose=clock", "transpose=clock,vflip", "transpose=cclock",
];

async function readOrientedPng(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > maxBytes) throw new Error("JPEG normalization exceeded the single-frame size limit");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

async function orientedJpeg(bytes: Buffer, orientation: number, width: number, height: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const filter = orientationFilters[orientation];
  const child = spawnMedia(process.env.RENDRIX_FFMPEG || "ffmpeg", [
    "-hide_banner", "-v", "error", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "pipe",
    "-f", "image2pipe", "-c:v", "mjpeg", "-threads", "1", "-noautorotate", "-i", "pipe:0",
    "-map", "0:v:0", "-filter_threads", "1", "-vf", "format=rgb24" + (filter ? "," + filter : ""),
    "-frames:v", "2", "-map_metadata", "-1", "-threads", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1",
  ], "pipe");
  const writer = (async () => { await child.stdin!.write(bytes); await child.stdin!.end(); })();
  const output = readOrientedPng(child.stdout, width * height * 4 + 1024 * 1024);
  const errors = new Response(child.stderr).text();
  const work = Promise.all([child.exited, output, errors, writer]);
  try {
    const [exit, png, stderr] = await waitForRenderOperation(() => work, undefined, "JPEG orientation", signal);
    if (exit !== 0 || stderr.trim()) throw new Error(`Could not normalize JPEG orientation: ${stderr.trim() || exit}`);
    const [w, h] = pngDimensions(png);
    if (w !== width || h !== height) throw new Error("Normalized JPEG dimensions differ from the requested size");
    return png;
  } finally {
    await stop(child);
    await Promise.allSettled([child.exited, output, errors, writer]);
  }
}

const isPath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !value.includes("\0") && !value.includes("://");

/** Validate before opening files or spawning FFmpeg; expand only the duration, not the path list. */
export function resolveStitchFrames(value: unknown, base = process.cwd()) {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxFrameCount) {
    throw new Error("Provide 1 to 100,000 ordered local frame paths");
  }
  let frameCount = 0;
  const inputs: { path: string; holdFrames: number }[] = [];
  for (const [index, entry] of value.entries()) {
    let path: unknown = entry;
    let holdFrames: unknown = 1;
    if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
      if (!Object.hasOwn(entry, "path") || !Object.hasOwn(entry, "holdFrames") ||
        Object.keys(entry).some(key => key !== "path" && key !== "holdFrames")) {
        throw new Error(`Invalid stitch frame ${index + 1}: expected a path or { path, holdFrames }`);
      }
      ({ path, holdFrames } = entry);
    }
    if (!isPath(path)) throw new Error(`Invalid stitch frame ${index + 1}: provide only local frame paths`);
    if (typeof holdFrames !== "number" || !Number.isSafeInteger(holdFrames) || holdFrames < 1 || holdFrames > maxFrameCount) {
      throw new Error(`Invalid stitch frame ${index + 1}: holdFrames must be a positive integer up to 100,000`);
    }
    frameCount += holdFrames;
    if (frameCount > maxFrameCount) throw new Error("The stitch timeline cannot exceed 100,000 output frames");
    inputs.push({ path: resolve(base, path), holdFrames });
  }
  return { inputs, frameCount };
}


/** Validate a chapter list against the expanded frame count, not the number of image paths. */
export function resolveStitchChapters(value: unknown, frameCount: number): StitchChapter[] {
  return resolveMp4Chapters(value, frameCount, "stitch");
}

// FFmpeg may rebuild a stateful filter graph when a decoded frame changes
// format, color properties or aspect ratio. Only ordinary 8-bit RGB or
// RGBA PNGs with the same layout and square pixels use held timestamps.
async function stableHoldPng(size: number, read: (offset: number, length: number) => Promise<Buffer>) {
  if (size < 45 || size > maxFrameBytes) return undefined;
  const header = await read(0, 33);
  if (header.length !== 33 || !header.subarray(0, 8).equals(pngSignature) ||
      header.readUInt32BE(8) !== 13 || header.toString("ascii", 12, 16) !== "IHDR" ||
      header[24] !== 8 || ![2, 6].includes(header[25]!) ||
      header[26] !== 0 || header[27] !== 0 || header[28] !== 0) return undefined;
  const colorType = header[25];
  let sawData = false, aspectKey = "none";
  // Only need chunk headers; skip compressed payload without reading twice.
  for (let offset = 33, inspected = 0; offset + 12 <= size && inspected < 4096; inspected++) {
    const head = await read(offset, 8);
    if (head.length !== 8) return undefined;
    const length = head.readUInt32BE(0);
    const next = offset + 12 + length;
    if (next > size) return undefined;
    const kind = head.toString("ascii", 4);
    if (kind === "IEND") return length === 0 && next === size && sawData ? colorType + ":" + aspectKey : undefined;
    if (kind === "IDAT") sawData = true;
    else if (kind === "pHYs" && !sawData && aspectKey === "none" && length === 9) {
      const aspect = await read(offset + 8, 9);
      if (aspect.length !== 9 || aspect.readUInt32BE(0) !== aspect.readUInt32BE(4)) return undefined;
      aspectKey = aspect.toString("hex");
    } else return undefined;
    offset = next;
  }
  return undefined;
}

type StableHoldProfile = (size: number, read: (offset: number, length: number) => Promise<Buffer>) =>
  Promise<string | undefined>;

// Restrict timestamp holds to the simple, single-chunk lossless layout. Match
// coded size and alpha hint across images, and let all extended, metadata-bearing
// or mixed layouts use the established path to avoid filter reinitialization.
async function stableHoldWebp(size: number, read: (offset: number, length: number) => Promise<Buffer>) {
  if (size < 26 || size > maxFrameBytes) return undefined;
  const header = await read(0, 25);
  if (header.length !== 25 ||
      header.toString("latin1", 0, 4) !== "RIFF" ||
      header.readUInt32LE(4) !== size - 8 ||
      header.toString("latin1", 8, 16) !== "WEBPVP8L" ||
      header[20] !== 0x2f) return undefined;
  const length = header.readUInt32LE(16);
  if (length < 5 || size !== 20 + length + (length & 1)) return undefined;
  const layout = header.readUInt32LE(21);
  return layout >>> 29 === 0 ? "vp8l:" + layout : undefined;
}

async function stableHoldInputs(inputs: readonly { path: string }[], profileFor: StableHoldProfile, signal?: AbortSignal) {
  const checked = new Set<string>();
  let profile: string | undefined;
  for (const { path } of inputs) {
    signal?.throwIfAborted();
    if (checked.has(path)) continue;
    checked.add(path);
    if (checked.size > 4096) return undefined;
    try {
      if (!(await lstat(path)).isFile()) return undefined;
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const info = await file.stat();
        if (!info.isFile()) return undefined;
        const source = await profileFor(info.size, async (offset, length) => {
          const bytes = Buffer.allocUnsafe(length);
          const { bytesRead } = await file.read(bytes, 0, length, offset);
          return bytes.subarray(0, bytesRead);
        });
        if (source === undefined || (profile !== undefined && source !== profile)) return undefined;
        profile = source;
      } finally { await file.close(); }
    } catch {
      // Fall back to the existing path, which supplies the normal source error.
      signal?.throwIfAborted();
      return undefined;
    }
  }
  return profile;
}

// For substantial holds, let FFmpeg repeat an already-decoded image on the
// output frame clock. A bounded, balanced expression converts source-image
// indices into presentation frames without scanning every previous hold.
function heldFrameFilter(inputs: readonly { holdFrames: number }[], rate: ReturnType<typeof stitchRate>, frameCount: number) {
  // Avoid a header pass when it is unlikely to pay for itself.
  if (frameCount - inputs.length < Math.max(17, inputs.length)) return undefined;
  const offsets = [{ index: 0, offset: 0 }];
  let offset = 0;
  for (const [i, { holdFrames }] of inputs.entries()) {
    if (holdFrames === 1) continue;
    offset += holdFrames - 1;
    offsets.push({ index: i + 1, offset });
    if (offsets.length > 513) return undefined;
  }
  const expression = (lo: number, hi: number): string => {
    if (lo + 1 === hi) return String(offsets[lo]!.offset);
    const mid = (lo + hi) >>> 1;
    return "if(lt(N," + offsets[mid]!.index + ")," + expression(lo, mid) + "," + expression(mid, hi) + ")";
  };
  const pts = expression(0, offsets.length);
  if (pts.length > 12_000) return undefined;
  // The last still is sent once more at frameCount so the fps filter knows
  // exactly where its hold ends. Drop that sentinel alone, not later frames:
  // excess decoded images must still fail the normal output-count check.
  return "settb=" + rate.denominator + "/" + rate.numerator + ",setpts='N+" + pts + "',fps=" + rate.ffmpeg +
    ":start_time=0:round=near,select='not(eq(n," + frameCount + "))'";
}

type MediaProbe = { streams?: Record<string, unknown>[];
  chapters?: ProbedMp4Chapter[];
};

async function probeMedia(args: string[], description: string, timeoutMs: number, signal?: AbortSignal): Promise<MediaProbe> {
  signal?.throwIfAborted();
  const probe = spawnMedia(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", ...args,
  ], "ignore");
  const work = Promise.all([probe.exited, new Response(probe.stdout).text(), new Response(probe.stderr).text()]);
  try {
    const [exit, json, stderr] = await waitForRenderOperation(() => work, timeoutMs, description, signal);
    if (exit !== 0 || stderr.trim()) throw new Error(`FFprobe failed during ${description}: ${stderr.trim() || exit}`);
    return JSON.parse(json) as MediaProbe;
  } finally {
    await stop(probe);
    await work.catch(() => undefined);
  }
}

async function validateSoundtrack(path: string, timeoutMs: number, signal?: AbortSignal) {
  const revision = await lstat(path, { bigint: true }).catch(error => {
    throw new Error("audioWav must be a readable local WAV file", { cause: error });
  });
  if (!revision.isFile()) throw new Error("audioWav must be a regular local WAV file");
  const { streams = [] } = await probeMedia([
    "-f", "wav", "-show_entries", "stream=codec_name,codec_type,sample_rate,channels,duration_ts,time_base", "-of", "json", path,
  ], "stitch audio input verification", timeoutMs, signal);
  const audio = streams[0];
  if (streams.length !== 1 || audio.codec_type !== "audio" || !isNarrationWavCodec(audio.codec_name) ||
    (audio.channels !== 1 && audio.channels !== 2) || !isNarrationWavRate(audio.sample_rate) ||
    audio.time_base !== `1/${audio.sample_rate}` || !Number.isSafeInteger(Number(audio.duration_ts)) || Number(audio.duration_ts) < 1) {
    throw new Error(`audioWav requires a nonempty mono or stereo, ${narrationWavRates}, 16- or 24-bit PCM WAV`);
  }
  return revision;
}

export function stitchFramesToVideo(options: StitchFramesOptions & { outputLocation: string }): Promise<null>;
export function stitchFramesToVideo(options: StitchFramesOptions & { outputLocation?: null }): Promise<Buffer>;
export function stitchFramesToVideo(options: StitchFramesOptions): Promise<Buffer | null>;
/** Turn a local list of already-rendered stills into one verified MP4. */
export async function stitchFramesToVideo(options: StitchFramesOptions): Promise<Buffer | null> {
  for (const key of Object.keys(options)) {
    if (!keys.has(key)) throw new Error(`Unsupported native stitchFramesToVideo option: ${key}`);
  }
  const { frames, width, height, fps: requestedFps, imageFormat = "png", codec = "h264", pixelFormat = "yuv420p", backgroundColor,
    audioWav, outputLocation, respectJpegOrientation = false, force = false, crf = 18, timeoutMs = 120_000, cancelSignal } = options;
  const { inputs, frameCount } = resolveStitchFrames(frames);
  const chapters = resolveStitchChapters(options.chapters, frameCount);
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 8192)) {
    throw new Error("Expected positive integer dimensions up to 8192");
  }
  const rate = stitchRate(requestedFps), fps = rate.numerator / rate.denominator;
  if ((imageFormat !== "png" && imageFormat !== "jpeg" && imageFormat !== "webp") ||
    codec !== "h264" || !isStitchPixelFormat(pixelFormat))
    throw new Error("Stitching supports PNG, JPEG or static WebP input and opaque H.264 yuv420p, yuv422p or yuv444p output");
  if (typeof respectJpegOrientation !== "boolean" || (respectJpegOrientation && imageFormat !== "jpeg"))
    throw new Error("respectJpegOrientation requires JPEG input and a boolean value");
  if (backgroundColor !== undefined) {
    if (typeof backgroundColor !== "string" || !/^#[a-f\d]{6}$/i.test(backgroundColor)) {
      throw new Error("backgroundColor must be an opaque #RRGGBB color");
    }
    if (imageFormat === "jpeg") throw new Error("backgroundColor requires PNG or WebP input");
  }
  if (pixelFormat === "yuv420p" && (width % 2 || height % 2)) throw new Error("H.264 yuv420p requires even dimensions");
  if (pixelFormat === "yuv422p" && width % 2) throw new Error("H.264 yuv422p requires even width");
  const [inputCodec, dimensions] = imageFormat === "jpeg" ? ["mjpeg", jpegDimensions] as const
    : imageFormat === "webp" ? ["webp", webpDimensions] as const : ["png", pngDimensions] as const;
  if (!Number.isSafeInteger(crf) || crf < 0 || crf > 51) throw new Error("crf must be an integer from 0 to 51");
  if (typeof force !== "boolean") throw new Error("force must be a boolean");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw new Error("Invalid stitch timeoutMs");
  if (options.signal !== undefined && cancelSignal !== undefined) throw new Error("Pass either signal or cancelSignal, not both");
  const signal = options.signal ?? cancelSignal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new Error("Expected an AbortSignal");
  signal?.throwIfAborted();
  if (outputLocation != null && (!isPath(outputLocation) || extname(outputLocation).toLowerCase() !== ".mp4"))
    throw new Error("Stitching requires a local .mp4 outputLocation or null");
  const out = outputLocation == null ? null : resolve(outputLocation);
  if (out !== null && inputs.some(frame => frame.path === out)) throw new Error("Output must differ from input frame paths");
  if (audioWav !== undefined && (!isPath(audioWav) || extname(audioWav).toLowerCase() !== ".wav"))
    throw new Error("audioWav requires a local .wav path");
  const soundtrack = audioWav === undefined ? undefined : resolve(audioWav);
  const audioSamples = Math.round(frameCount * audioHz * rate.denominator / rate.numerator);
  const prior = out === null ? null : await mp4FileStatus(out);
  if (prior && !force) throw new Error("Output already exists");
  if (prior && !prior.isFile()) throw new Error("Output must be a regular file");
  // Clip to a whole millisecond inside the movie so MOV text cannot extend it.
  const captions = await loadRenderCaptions({ out: out ?? "buffer.mp4",
    captionTrack: options.captionTrack, captionTracks: options.captionTracks, signal },
    { fps, durationInFrames: frameCount }, "floor", rate.denominator === 1 ? undefined : rate);
  for (const { sourceStatus } of captions) {
    if (prior?.dev === sourceStatus.dev && prior.ino === sourceStatus.ino) {
      throw new Error("Stitched output must differ from the captions file");
    }
  }
  const soundtrackRevision = soundtrack === undefined ? null : await validateSoundtrack(soundtrack, timeoutMs, signal);
  if (soundtrackRevision && prior?.dev === soundtrackRevision.dev && prior.ino === soundtrackRevision.ino) {
    throw new Error("Stitched output must differ from the soundtrack file");
  }
  const verifySoundtrackRevision = async () => {
    if (soundtrack !== undefined && soundtrackRevision &&
      !sameFileRevision(soundtrackRevision, await mp4FileStatus(soundtrack))) {
      throw new Error("Soundtrack changed during stitching; the output was not overwritten");
    }
  };
  const profileFor = imageFormat === "png" ? stableHoldPng : imageFormat === "webp" ? stableHoldWebp : undefined;
  const schedule = profileFor ? heldFrameFilter(inputs, rate, frameCount) : undefined;
  const holdProfile = schedule && profileFor ? await stableHoldInputs(inputs, profileFor, signal) : undefined;
  const held = holdProfile !== undefined ? schedule : undefined;
  const colorFilter = (imageFormat === "jpeg" && !respectJpegOrientation ? "scale=out_range=tv"
    : "format=gbrap,premultiply=inplace=1:planes=7") + ",format=" + pixelFormat;
  // Keep the default black path unchanged. Composite an explicit matte in RGB,
  // after expanding any sparse holds onto the output frame clock.
  const matte = backgroundColor === undefined || backgroundColor === "#000000" ? undefined
    : `[0:v]${held ? held + "," : ""}format=rgba[stills];` +
      `color=c=0x${backgroundColor.slice(1)}:s=${width}x${height}:r=${rate.ffmpeg},format=rgba[matte];` +
      `[matte][stills]overlay=shortest=1:format=rgb:alpha=straight,format=${pixelFormat}[video]`;
  const parent = out === null ? tmpdir() : dirname(out);
  if (out !== null) await mkdir(parent, { recursive: true });

  // Stage next to the requested destination so the final rename/link is atomic.
  const dir = await mkdtemp(join(parent, ".rendrix-stitch-"));
  const stage = join(dir, "movie.mp4");
  try {
    signal?.throwIfAborted();
    const chapterFile = chapters.length ? join(dir, "chapters.ffmeta") : undefined;
    if (chapterFile) await writeFile(chapterFile, chapterMetadata(chapters, rate.numerator, frameCount, rate.denominator), { flag: "wx", signal });
    signal?.throwIfAborted();
    await verifySoundtrackRevision();
    signal?.throwIfAborted();
    const encoder = spawnMedia(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-v", "error", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "pipe",
      "-f", "image2pipe", "-c:v", respectJpegOrientation ? "png" : inputCodec,
      "-framerate", rate.ffmpeg, "-noautorotate", "-i", "pipe:0",
      ...(soundtrack === undefined ? [] : ["-protocol_whitelist", "file", "-f", "wav", "-i", soundtrack]),
      ...(chapterFile === undefined ? [] : ["-protocol_whitelist", "file", "-f", "ffmetadata", "-i", chapterFile,
        "-map_chapters", soundtrack === undefined ? "1" : "2"]),
      "-map", matte === undefined ? "0:v:0" : "[video]",
      ...(soundtrack === undefined ? ["-an"] : [
        "-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-af",
        `aformat=sample_rates=${audioHz}:channel_layouts=stereo,apad=whole_len=${audioSamples},atrim=end_sample=${audioSamples},asetpts=N/SR/TB`,
        // The default 1 kHz movie clock would round the AAC edit list to milliseconds.
        "-movie_timescale", String(audioHz),
      ]),
      ...(matte === undefined ? ["-filter_threads", "1", "-vf", held ? colorFilter + "," + held : colorFilter]
        : ["-filter_complex_threads", "1", "-filter_complex", matte]),
      ...(held ? ["-fps_mode", "passthrough"] : []),
      "-color_range", "tv",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-pix_fmt", pixelFormat,
      "-movflags", "+faststart", "-f", "mp4", stage,
    ], "pipe");
    const encoding = new Response(encoder.stderr).text();
    let stopped = false;
    const normalize = new AbortController();
    try {
      await waitForRenderOperation(async () => {
        const input = encoder.stdin!;
        for (const [index, { path, holdFrames }] of inputs.entries()) {
          try {
            const bytes = await readFrame(path);
            if (stopped) return;
            signal?.throwIfAborted();
            const orientation = respectJpegOrientation ? jpegExifOrientation(bytes) : 1;
            const [codedWidth, codedHeight] = dimensions(bytes);
            const [w, h] = orientation >= 5 ? [codedHeight, codedWidth] : [codedWidth, codedHeight];
            if (w !== width || h !== height) throw new Error(`expected ${width}x${height}, got ${w}x${h}`);
            const frameBytes = respectJpegOrientation
              ? await orientedJpeg(bytes, orientation, width, height, normalize.signal) : bytes;
            if (stopped) return;
            if (held && profileFor) {
              const profile = await profileFor(bytes.length, async (offset, length) => bytes.subarray(offset, offset + length));
              if (profile !== holdProfile) throw new Error(imageFormat === "png"
                ? "PNG layout changed during stitch" : "WebP layout changed during stitch");
            }
            const copies = held ? (index === inputs.length - 1 ? 2 : 1) : holdFrames;
            for (let frame = 0; frame < copies; frame++) {
              if (stopped) return;
              signal?.throwIfAborted();
              await input.write(frameBytes);
              await input.flush();
            }
          } catch (cause) {
            signal?.throwIfAborted();
            throw new Error(`Invalid stitch frame ${index + 1}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
          }
        }
        await input.end();
        const [exit, stderr] = await Promise.all([encoder.exited, encoding]);
        if (exit !== 0) throw new Error(`FFmpeg could not stitch the frames: ${stderr.trim() || exit}`);
      }, timeoutMs, "stitch encoding", signal);
    } finally {
      stopped = true;
      normalize.abort();
      await stop(encoder);
      await encoding;
    }
    const { streams: tracks = [], chapters: written = [] } = await probeMedia([
      "-count_frames", "-show_entries",
      "stream=codec_name,codec_type,codec_tag_string,width,height,pix_fmt,nb_read_frames,avg_frame_rate,duration,sample_rate,channels,start_pts,time_base,duration_ts" +
        ":" + chapterProbeEntries,
      "-of", "json", stage,
    ], "stitch verification", timeoutMs, signal);
    const streams = tracks.filter(track => chapters.length === 0 || !isMp4ChapterTrack(track));
    if (tracks.length - streams.length > 1) {
      throw new Error("Stitched MP4 does not match the requested chapter count");
    }
    // The muxer writes chapter positions in the movie clock (1 kHz by
    // default, 48 kHz with audio). Allow one tick plus ffprobe's rounding.
    const chapterTolerance = 1 / (soundtrack === undefined ? 1000 : audioHz) + 0.000001;
    verifyMp4Chapters(chapters, written, fps, frameCount, chapterTolerance, "Stitched MP4");
    const video = streams[0];
    if (streams.length !== (soundtrack === undefined ? 1 : 2) || video?.codec_type !== "video" || video.codec_name !== "h264" ||
      video.pix_fmt !== pixelFormat || video.width !== width || video.height !== height ||
      Number(video.nb_read_frames) !== frameCount || video.avg_frame_rate !== `${rate.numerator}/${rate.denominator}` ||
      !(Math.abs(Number(video.duration) - frameCount / fps) < 0.001)) {
      throw new Error("Stitched MP4 does not match the requested frame count, timeline or dimensions");
    }
    if (soundtrack !== undefined) {
      const audio = streams[1];
      if (audio.codec_type !== "audio" || audio.codec_name !== "aac" || audio.channels !== 2 ||
        Number(audio.sample_rate) !== audioHz || audio.time_base !== `1/${audioHz}` ||
        Number(audio.start_pts) !== 0 || Number(audio.duration_ts) !== audioSamples || !(Number(audio.nb_read_frames) > 0)) {
        throw new Error("Stitched MP4 audio does not match the requested timeline");
      }
    }
    let finished = stage;
    if (captions.length) {
      const tracks = [];
      for (const [index, { srt, language }] of captions.entries()) {
        const captionsFile = join(dir, "captions-" + index + ".srt");
        await writeFile(captionsFile, srt, { flag: "wx", encoding: "utf8", signal });
        tracks.push({ captionsFile, language });
      }
      finished = join(dir, "captioned.mp4");
      await addMp4CaptionTracksOnMovieClock({ input: stage, outputLocation: finished, tracks, timeoutMs, signal },
        soundtrack === undefined ? undefined : audioHz);
      for (const { file, sourceStatus } of captions) {
        if (!sameFileRevision(sourceStatus, await stat(file, { bigint: true }).catch(() => null))) {
          throw new Error("Caption file changed during stitching");
        }
      }
    }
    await verifySoundtrackRevision();
    signal?.throwIfAborted();
    if (out === null) {
      if ((await stat(finished)).size > maxBufferBytes) throw new Error("Stitched MP4 exceeds the 256 MiB buffer limit; set outputLocation");
      return await readFile(finished, { signal });
    }
    await publishStagedMp4(finished, out, prior, signal);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
