import { link, lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, sep } from "node:path";
import { localAudioPath, runAudioCommand as runMediaCommand, textOutput } from "./audio-command";

export type CombineChunksOptions = {
  videoFiles: readonly string[];
  outputLocation: string;
  codec: "h264";
  fps: number;
  framesPerChunk: number;
  compositionDurationInFrames: number;
  frameRange?: readonly [number, number | null] | number | null;
  audioFiles?: readonly [];
  audioCodec?: null;
  preferLossless?: boolean;
  everyNthFrame?: 1;
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  cancelSignal?: AbortSignal;
};

const keys = new Set(["videoFiles", "outputLocation", "codec", "fps", "framesPerChunk", "compositionDurationInFrames",
  "frameRange", "audioFiles", "audioCodec", "preferLossless", "everyNthFrame", "force", "timeoutMs", "signal", "cancelSignal"]);
const codecFields = ["codec_name", "codec_tag_string", "profile", "level", "width", "height", "pix_fmt", "sample_aspect_ratio",
  "field_order", "color_range", "color_space", "color_transfer", "color_primaries", "chroma_location", "extradata_hash"] as const;
const fixedFormat = ["-protocol_whitelist", "file", "-f", "mov"] as const;
type Digest = InstanceType<typeof Bun.CryptoHasher>;

function integer(input: unknown, low: number, high: number): input is number {
  return typeof input === "number" && Number.isSafeInteger(input) && input >= low && input <= high;
}

function absoluteMp4(path: unknown, label: string) {
  const file = localAudioPath(path, label, "combineChunks");
  if (/[\r\n]/u.test(file) || extname(file).toLowerCase() !== ".mp4") {
    throw new Error("combineChunks accepts local .mp4 paths without newlines");
  }
  return file;
}

function selectedFrameCount(total: number, range: CombineChunksOptions["frameRange"]) {
  if (range == null) return total;
  if (typeof range === "number" && integer(range, 0, total - 1)) return 1;
  if (!Array.isArray(range) || range.length !== 2) throw new Error("Invalid combineChunks frameRange");
  const [start, end] = range;
  const last = end === null ? total - 1 : end;
  if (!integer(start, 0, total - 1) || !integer(last, start, total - 1)) throw new Error("Invalid combineChunks frameRange");
  return last - start + 1;
}

async function metadata(path: string, fps: number, timeoutMs: number, signal?: AbortSignal, outputFrames?: number) {
  const { stdout } = await runMediaCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", ...fixedFormat, "-show_entries",
    `stream=codec_type,${codecFields.join(",")},start_pts,duration_ts,time_base:stream_side_data=rotation`,
    "-show_data_hash", "sha256", "-of", "json", path,
  ], "MP4 chunk metadata verification", timeoutMs, signal, textOutput);
  const { streams = [] } = JSON.parse(stdout) as { streams?: Record<string, unknown>[] };
  const stream = streams[0];
  if (streams.length !== 1 || stream.codec_type !== "video" || stream.codec_name !== "h264" ||
      stream.codec_tag_string !== "avc1" || stream.pix_fmt !== "yuv420p" ||
      !integer(stream.width, 2, 8192) || stream.width % 2 || !integer(stream.height, 2, 8192) || stream.height % 2 ||
      typeof stream.extradata_hash !== "string" || !/^SHA256:[\da-f]{64}$/iu.test(stream.extradata_hash)) {
    throw new Error("Expected an audio-free MP4 chunk containing only one H.264 AVC1 yuv420p video track");
  }
  if (Array.isArray(stream.side_data_list) && stream.side_data_list.some(entry => entry.rotation !== 0)) {
    throw new Error("Video chunks must not use display rotation or other display transforms");
  }
  const scale = typeof stream.time_base === "string" && /^1\/\d+$/u.test(stream.time_base) ? Number(stream.time_base.slice(2)) : 0;
  if (!integer(scale, fps, 1_000_000) || scale % fps !== 0) {
    throw new Error(`MP4 time base ${String(stream.time_base)} cannot represent every frame at ${fps} fps`);
  }
  // Input rate guesses and edit-list rounding can disagree with the actual
  // packets: FFmpeg 8.0.1 may report 2,043 ticks for four 512-tick packets.
  // Verify each input packet instead. The published container must advertise
  // the right span as well as pass the same packet checks.
  if (outputFrames !== undefined && (stream.start_pts !== 0 || stream.duration_ts !== outputFrames * (scale / fps))) {
    throw new Error(`Combined MP4 has start PTS ${String(stream.start_pts)} and duration ${String(stream.duration_ts)} ticks; expected 0 and ${outputFrames * (scale / fps)}`);
  }
  return { scale, signature: JSON.stringify([scale, ...codecFields.map(key => stream[key] ?? null)]) };
}

async function verifyPackets(path: string, frames: number, tick: number, digest: Digest, timeoutMs: number, signal?: AbortSignal) {
  const { stdout: reorderDelay } = await runMediaCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", ...fixedFormat, "-select_streams", "v:0", "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,flags,data_hash:packet_side_data=", "-of", "compact=p=0", path,
  ], "MP4 video packet verification", timeoutMs, signal, async output => {
    const decoder = new TextDecoder(), present = new Uint8Array(frames);
    let pending = "", count = 0, previousDts = -Infinity, reorderDelay = 0;
    function packet(line: string) {
      const fields = Object.fromEntries(line.trim().split("|").map(field => field.split("=", 2)));
      const pts = Number(fields.pts), dts = Number(fields.dts), duration = Number(fields.duration), local = pts / tick;
      if (!integer(local, 0, frames - 1) || present[local] || !Number.isSafeInteger(dts) || dts <= previousDts ||
          duration !== tick || (count === 0 && (local !== 0 || fields.flags?.[0] !== "K")) ||
          !/^SHA256:[\da-f]{64}$/iu.test(fields.data_hash ?? "")) {
        throw new Error(`MP4 chunk has a nonconstant timeline, missing initial keyframe, or invalid video packets at packet ${count + 1} (PTS ${pts}, DTS ${dts}, duration ${duration}, expected tick ${tick})`);
      }
      present[local] = 1;
      reorderDelay = Math.max(reorderDelay, count - local);
      count++;
      previousDts = dts;
      digest.update(fields.data_hash!);
    }
    for await (const chunk of output) {
      const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
      pending = lines.pop()!;
      for (const line of lines) packet(line);
      if (pending.length > 512) throw new Error("Unexpected MP4 packet metadata");
    }
    pending += decoder.decode();
    if (pending) packet(pending);
    if (count !== frames) throw new Error(`Expected ${frames} video packets but found ${count}`);
    return reorderDelay;
  });
  return reorderDelay;
}

function concatPath(path: string) {
  const portable = sep === "\\" ? path.replaceAll("\\", "/") : path;
  return "'file:" + portable.replaceAll("'", "'\\''") + "'";
}

/** Verify and join already encoded, matching silent AVC MP4 chunks. */
export async function combineChunks(options: CombineChunksOptions): Promise<void> {
  for (const key of Object.keys(options)) if (!keys.has(key)) throw new Error(`Unsupported native combineChunks option: ${key}`);
  const { videoFiles, outputLocation, codec, fps, framesPerChunk, compositionDurationInFrames: total,
    frameRange, audioFiles, audioCodec, preferLossless, everyNthFrame = 1, force = false, timeoutMs = 120_000, cancelSignal } = options;
  if (codec !== "h264" || (audioFiles !== undefined && (!Array.isArray(audioFiles) || audioFiles.length !== 0)) || audioCodec != null ||
      everyNthFrame !== 1 || (preferLossless !== undefined && typeof preferLossless !== "boolean")) {
    throw new Error("Native combineChunks supports silent H.264 MP4 without audio chunks or frame sampling");
  }
  if (!integer(fps, 1, 240) || !integer(total, 1, 1_000_000) || !integer(framesPerChunk, 1, 1_000_000)) {
    throw new RangeError("Invalid combineChunks FPS or frame count");
  }
  const frames = selectedFrameCount(total, frameRange);
  if (!Array.isArray(videoFiles) || videoFiles.length !== Math.ceil(frames / framesPerChunk) || videoFiles.length > 256) {
    throw new Error("Expected 1 to 256 video chunks matching the frame range and framesPerChunk");
  }
  if (typeof force !== "boolean" || !integer(timeoutMs, 1, 2_147_483_647)) throw new RangeError("Invalid combineChunks force or timeoutMs");
  if (options.signal !== undefined && cancelSignal !== undefined) throw new Error("Pass either signal or cancelSignal, not both");
  const signal = options.signal ?? cancelSignal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Expected an AbortSignal");
  signal?.throwIfAborted();
  const sources = videoFiles.map(path => absoluteMp4(path, "videoFiles"));
  const output = absoluteMp4(outputLocation, "outputLocation");
  const target = await lstat(output).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (target && (!target.isFile() || !force)) throw new Error("Video output already exists or is not a regular file");
  const inputs = new Bun.CryptoHasher("sha256");
  let expected: Awaited<ReturnType<typeof metadata>> | undefined;
  let reorderDelay = 0;
  let list = "ffconcat version 1.0\n";
  for (const [i, path] of sources.entries()) {
    const info = await lstat(path);
    if (!info.isFile()) throw new Error("Video chunks must be regular local files");
    if (path === output || (target && info.dev === target.dev && info.ino === target.ino)) throw new Error("Video output must differ from chunks");
    const begin = i * framesPerChunk, end = Math.min(begin + framesPerChunk, frames);
    const head = await metadata(path, fps, timeoutMs, signal);
    if (expected && expected.signature !== head.signature) throw new Error("Video chunks have mismatched encoding parameters");
    expected ??= head;
    reorderDelay = Math.max(reorderDelay, await verifyPackets(path, end - begin, head.scale / fps, inputs, timeoutMs, signal));
    // Round boundaries, not each chunk length independently, so the concat
    // demuxer's microsecond clock does not accumulate error across cuts.
    const micros = Math.round(end * 1_000_000 / fps) - Math.round(begin * 1_000_000 / fps);
    list += `file ${concatPath(path)}\nduration ${(micros / 1_000_000).toFixed(6)}\n`;
  }
  if (!expected) throw new Error("No video chunks found");
  const parent = dirname(output);
  await mkdir(parent, { recursive: true });
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(parent, ".rendrix-combine-"));
  try {
    const manifest = join(dir, "chunks.ffconcat"), staged = join(dir, "video.mp4");
    await writeFile(manifest, list);
    const tick = expected.scale / fps;
    // A short final chunk can have no B-frames, even with identical codec
    // settings. Keep presentation time and packet bytes; assign one continuous
    // decode clock so that its shorter local reorder delay won't extend the MP4.
    const timestamps = `setts=pts=PTS:dts=(N-${reorderDelay})*${tick}:duration=${tick}`;
    await runMediaCommand(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file", "-format_whitelist", "concat,mov",
      "-f", "concat", "-safe", "0", "-auto_convert", "0", "-i", manifest,
      "-map", "0:v:0", "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "copy",
      "-bsf:v", timestamps, "-avoid_negative_ts", "disabled",
      "-video_track_timescale", String(expected.scale), "-movie_timescale", String(expected.scale), "-movflags", "+faststart", staged,
    ], "MP4 chunk joining", timeoutMs, signal, textOutput);
    const result = await metadata(staged, fps, timeoutMs, signal, frames);
    if (result.signature !== expected.signature) throw new Error("Combined MP4 encoding parameters changed");
    const digest = new Bun.CryptoHasher("sha256");
    await verifyPackets(staged, frames, result.scale / fps, digest, timeoutMs, signal);
    if (inputs.digest("hex") !== digest.digest("hex")) throw new Error("Combined MP4 changed the encoded video packets");
    signal?.throwIfAborted();
    if (force) await rename(staged, output);
    else await link(staged, output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
