import { constants } from "node:fs";
import { link, lstat, mkdir, mkdtemp, open, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { waitForRenderOperation } from "./render-wait";

export type StitchFramesOptions = {
  /** Trusted local image files, in exactly the order to encode. */
  frames: readonly string[];
  width: number;
  height: number;
  fps: number;
  imageFormat?: "png" | "jpeg";
  codec?: "h264";
  pixelFormat?: "yuv420p";
  crf?: number;
  /** Optional premixed mono/stereo 16-bit PCM WAV; aligned to the video from time zero. */
  audioWav?: string;
  outputLocation?: string | null;
  /** Overwrite the output only after a complete, verified encode. Default: false. */
  force?: boolean;
  signal?: AbortSignal;
  cancelSignal?: AbortSignal;
  /** Maximum time per FFmpeg encode or FFprobe verification. Default: 120 seconds. */
  timeoutMs?: number;
};

const maxFrameBytes = 64 * 1024 * 1024;
const maxBufferBytes = 256 * 1024 * 1024;
const audioHz = 48_000;
const keys = new Set([
  "frames", "width", "height", "fps", "imageFormat", "codec", "pixelFormat",
  "crf", "audioWav", "outputLocation", "force", "signal", "cancelSignal", "timeoutMs",
]);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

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

const isPath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !value.includes("\0") && !value.includes("://");

async function probeStreams(args: string[], description: string, timeoutMs: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const probe = spawnMedia(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", ...args,
  ], "ignore");
  const work = Promise.all([probe.exited, new Response(probe.stdout).text(), new Response(probe.stderr).text()]);
  try {
    const [exit, json, stderr] = await waitForRenderOperation(() => work, timeoutMs, description, signal);
    if (exit !== 0 || stderr.trim()) throw new Error(`FFprobe failed during ${description}: ${stderr.trim() || exit}`);
    return (JSON.parse(json) as { streams?: Record<string, unknown>[] }).streams ?? [];
  } finally {
    await stop(probe);
    await work.catch(() => undefined);
  }
}

async function validateSoundtrack(path: string, timeoutMs: number, signal?: AbortSignal) {
  if (!(await lstat(path).catch(error => {
    throw new Error("audioWav must be a readable local WAV file", { cause: error });
  })).isFile()) throw new Error("audioWav must be a regular local WAV file");
  const streams = await probeStreams([
    "-f", "wav", "-show_entries", "stream=codec_name,codec_type,sample_rate,channels,duration_ts", "-of", "json", path,
  ], "stitch audio input verification", timeoutMs, signal);
  const audio = streams[0];
  if (streams.length !== 1 || audio.codec_type !== "audio" || audio.codec_name !== "pcm_s16le" ||
    (audio.channels !== 1 && audio.channels !== 2) || !["44100", "48000"].includes(String(audio.sample_rate)) ||
    !(Number(audio.duration_ts) > 0)) {
    throw new Error("audioWav requires a nonempty mono or stereo, 44.1 or 48 kHz, 16-bit PCM WAV");
  }
}

export function stitchFramesToVideo(options: StitchFramesOptions & { outputLocation: string }): Promise<null>;
export function stitchFramesToVideo(options: StitchFramesOptions & { outputLocation?: null }): Promise<Buffer>;
export function stitchFramesToVideo(options: StitchFramesOptions): Promise<Buffer | null>;
/** Turn a local list of already-rendered stills into one verified MP4. */
export async function stitchFramesToVideo(options: StitchFramesOptions): Promise<Buffer | null> {
  for (const key of Object.keys(options)) {
    if (!keys.has(key)) throw new Error(`Unsupported native stitchFramesToVideo option: ${key}`);
  }
  const { frames, width, height, fps, imageFormat = "png", codec = "h264", pixelFormat = "yuv420p",
    audioWav, outputLocation, force = false, crf = 18, timeoutMs = 120_000, cancelSignal } = options;
  if (!Array.isArray(frames) || !frames.length || frames.length > 100_000)
    throw new Error("Provide 1 to 100,000 ordered local frame paths");
  const inputs = Array.from(frames);
  if (!inputs.every(isPath)) throw new Error("Provide only local frame paths");
  const paths = inputs.map(path => resolve(path));
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 8192 && n % 2 === 0) ||
    !Number.isSafeInteger(fps) || fps < 1 || fps > 240) {
    throw new Error("Expected even dimensions up to 8192 and integer fps from 1 to 240");
  }
  if ((imageFormat !== "png" && imageFormat !== "jpeg") || codec !== "h264" || pixelFormat !== "yuv420p")
    throw new Error("Stitching supports PNG or JPEG input and opaque H.264 yuv420p output");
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
  if (out !== null && paths.includes(out)) throw new Error("Output must differ from input frame paths");
  if (audioWav !== undefined && (!isPath(audioWav) || extname(audioWav).toLowerCase() !== ".wav"))
    throw new Error("audioWav requires a local .wav path");
  const soundtrack = audioWav === undefined ? undefined : resolve(audioWav);
  const audioSamples = Math.round(paths.length * audioHz / fps);
  if (soundtrack !== undefined) await validateSoundtrack(soundtrack, timeoutMs, signal);
  const parent = out === null ? tmpdir() : dirname(out);
  if (out !== null) {
    const exists = await lstat(out).then(info => info, error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (exists && !force) throw new Error("Output already exists");
    if (exists && !exists.isFile()) throw new Error("Output must be a regular file");
    await mkdir(parent, { recursive: true });
  }

  // Stage next to the requested destination so the final rename/link is atomic.
  const dir = await mkdtemp(join(parent, ".rendrix-stitch-"));
  const stage = join(dir, "movie.mp4");
  try {
    signal?.throwIfAborted();
    const encoder = spawnMedia(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-v", "error", "-xerror", "-err_detect", "explode", "-protocol_whitelist", "pipe",
      "-f", "image2pipe", "-c:v", imageFormat === "png" ? "png" : "mjpeg",
      "-framerate", String(fps), "-noautorotate", "-i", "pipe:0",
      ...(soundtrack === undefined ? [] : ["-protocol_whitelist", "file", "-f", "wav", "-i", soundtrack]),
      "-map", "0:v:0",
      ...(soundtrack === undefined ? ["-an"] : [
        "-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-af",
        `aformat=sample_rates=${audioHz}:channel_layouts=stereo,apad=whole_len=${audioSamples},atrim=end_sample=${audioSamples},asetpts=N/SR/TB`,
        // The default 1 kHz movie clock would round the AAC edit list to milliseconds.
        "-movie_timescale", String(audioHz),
      ]),
      "-filter_threads", "1", "-vf", imageFormat === "png"
        ? "format=gbrap,premultiply=inplace=1:planes=7,format=yuv420p"
        : "scale=out_range=tv,format=yuv420p",
      "-color_range", "tv",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-pix_fmt", "yuv420p",
      "-movflags", "+faststart", "-f", "mp4", stage,
    ], "pipe");
    const encoding = new Response(encoder.stderr).text();
    let stopped = false;
    try {
      await waitForRenderOperation(async () => {
        const input = encoder.stdin!;
        for (const [index, path] of paths.entries()) {
          try {
            const bytes = await readFrame(path);
            if (stopped) return;
            signal?.throwIfAborted();
            const [w, h] = (imageFormat === "png" ? pngDimensions : jpegDimensions)(bytes);
            if (w !== width || h !== height) throw new Error(`expected ${width}x${height}, got ${w}x${h}`);
            // Await each flush before reading another image: no buffered frame list.
            await input.write(bytes);
            await input.flush();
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
      await stop(encoder);
      await encoding;
    }
    const streams = await probeStreams([
      "-count_frames", "-show_entries",
      "stream=codec_name,codec_type,width,height,pix_fmt,nb_read_frames,avg_frame_rate,duration,sample_rate,channels,start_pts,time_base,duration_ts",
      "-of", "json", stage,
    ], "stitch verification", timeoutMs, signal);
    const video = streams[0];
    if (streams.length !== (soundtrack === undefined ? 1 : 2) || video?.codec_type !== "video" || video.codec_name !== "h264" ||
      video.pix_fmt !== "yuv420p" || video.width !== width || video.height !== height ||
      Number(video.nb_read_frames) !== paths.length || video.avg_frame_rate !== `${fps}/1` ||
      !(Math.abs(Number(video.duration) - paths.length / fps) < 0.001)) {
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
    signal?.throwIfAborted();
    if (out === null) {
      if ((await stat(stage)).size > maxBufferBytes) throw new Error("Stitched MP4 exceeds the 256 MiB buffer limit; set outputLocation");
      return await readFile(stage, { signal });
    }
    if (force) await rename(stage, out);
    else {
      try { await link(stage, out); } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Output already exists", { cause });
        throw cause;
      }
    }
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
