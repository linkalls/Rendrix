import { link, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { waitForRenderOperation } from "./render-wait";

export type ExtractAudioOptions = {
  videoSource: string;
  audioOutput: string;
  /** Select a zero-based audio track, not a container stream index. */
  audioStreamIndex?: number;
  /** Replace the destination only after the audio has been copied and verified. */
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  cancelSignal?: AbortSignal;
};

const keys = new Set(["videoSource", "audioOutput", "audioStreamIndex", "force", "timeoutMs", "signal", "cancelSignal"]);
const sourceDemuxers = "mov,matroska,webm,mpegts";
const outputFormats = new Map<string, { format: string; codecs: readonly string[] }>([
  [".m4a", { format: "ipod", codecs: ["aac", "alac"] }],
  [".aac", { format: "adts", codecs: ["aac"] }],
  [".mp3", { format: "mp3", codecs: ["mp3"] }],
  [".opus", { format: "opus", codecs: ["opus"] }],
  [".ogg", { format: "ogg", codecs: ["opus", "vorbis"] }],
  [".flac", { format: "flac", codecs: ["flac"] }],
  [".wav", { format: "wav", codecs: ["pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_f32le"] }],
]);
type Track = { codec_type?: string; codec_name?: string; sample_rate?: string; channels?: number; nb_read_packets?: string };

function localAbsolutePath(value: unknown, name: string) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("://") || value.includes("\0") ||
      value.startsWith("//") || value.startsWith("\\\\")) {
    throw new TypeError(`extractAudio requires an absolute local ${name} path`);
  }
  return resolve(value);
}

async function run(binary: string, args: string[], description: string, timeoutMs: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  let child: ReturnType<typeof Bun.spawn<"ignore", "pipe", "pipe">>;
  try {
    child = Bun.spawn([binary, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (cause) {
    throw new Error(`Could not launch ${binary}; install FFmpeg and FFprobe or set RENDRIX_FFMPEG and RENDRIX_FFPROBE`, { cause });
  }
  const done = Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  try {
    const [code, stdout, stderr] = await waitForRenderOperation(() => done, timeoutMs, description, signal);
    if (code !== 0 || stderr.trim()) throw new Error(`${description} failed: ${stderr.trim() || code}`);
    return stdout;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await done.catch(() => undefined);
  }
}

async function probe(path: string, options: { select?: number; verify?: boolean; timeoutMs: number; signal?: AbortSignal }) {
  const { select, verify, timeoutMs, signal } = options;
  const result = await run(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file",
    ...(verify ? ["-count_packets"] : ["-format_whitelist", sourceDemuxers]),
    ...(select === undefined ? [] : ["-select_streams", `a:${select}`]),
    "-show_entries", "stream=codec_name,codec_type,sample_rate,channels,nb_read_packets", "-of", "json", path,
  ], verify ? "extracted audio verification" : "source audio inspection", timeoutMs, signal);
  return (JSON.parse(result) as { streams?: Track[] }).streams ?? [];
}

/** Copy one local audio stream without decoding or re-encoding. */
export async function extractAudio(options: ExtractAudioOptions): Promise<void> {
  for (const key of Object.keys(options)) if (!keys.has(key)) throw new Error(`Unsupported native extractAudio option: ${key}`);
  const { videoSource, audioOutput, audioStreamIndex = 0, force = false, timeoutMs = 120_000, cancelSignal } = options;
  const source = localAbsolutePath(videoSource, "videoSource");
  const output = localAbsolutePath(audioOutput, "audioOutput");
  const extension = extname(output).toLowerCase();
  const muxer = outputFormats.get(extension);
  if (!muxer) throw new Error("extractAudio output must be .m4a, .aac, .mp3, .opus, .ogg, .flac, or .wav");
  if (!Number.isSafeInteger(audioStreamIndex) || audioStreamIndex < 0 || audioStreamIndex > 1023) {
    throw new RangeError("extractAudio audioStreamIndex must be an integer from 0 to 1023");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid extractAudio timeoutMs");
  if (typeof force !== "boolean") throw new TypeError("extractAudio force must be a boolean");
  if (options.signal !== undefined && cancelSignal !== undefined) throw new Error("Pass either signal or cancelSignal, not both");
  const signal = options.signal ?? cancelSignal;
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError("Expected an AbortSignal");
  signal?.throwIfAborted();
  if (source === output) throw new Error("Audio output must differ from video source");
  const input = await lstat(source);
  if (!input.isFile()) throw new Error("Video source must be a regular local file");
  const existing = await lstat(output).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing && !existing.isFile()) throw new Error("Audio output must be a regular file");
  if (existing && (input.dev === existing.dev && input.ino === existing.ino)) throw new Error("Audio output must differ from video source");
  if (existing && !force) throw new Error("Audio output already exists");
  const [track] = await probe(source, { select: audioStreamIndex, timeoutMs, signal });
  if (track?.codec_type !== "audio" || !track.codec_name) throw new Error(`No audio stream at index ${audioStreamIndex}`);
  if (!muxer.codecs.includes(track.codec_name)) {
    throw new Error(`Cannot copy ${track.codec_name} into ${extension} without transcoding`);
  }
  const parent = dirname(output);
  await mkdir(parent, { recursive: true });
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(parent, ".rendrix-extract-"));
  const staged = join(dir, "audio" + extension);
  try {
    await run(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file",
      "-format_whitelist", sourceDemuxers, "-i", source, "-map", `0:a:${audioStreamIndex}`,
      "-map_metadata", "-1", "-map_metadata:s:a", "-1", "-map_chapters", "-1",
      "-c:a", "copy", "-f", muxer.format, staged,
    ], "audio stream copy", timeoutMs, signal);
    const streams = await probe(staged, { verify: true, timeoutMs, signal });
    const [out] = streams;
    if (streams.length !== 1 || out.codec_type !== "audio" || out.codec_name !== track.codec_name ||
        out.channels !== track.channels || out.sample_rate !== track.sample_rate ||
        !(Number(out.nb_read_packets) > 0)) {
      throw new Error("Audio output failed stream verification");
    }
    signal?.throwIfAborted();
    if (force) await rename(staged, output);
    else await link(staged, output); // Publish without clobbering a concurrently created file.
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
