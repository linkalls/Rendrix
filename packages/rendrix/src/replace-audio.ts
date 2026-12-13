import { link, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { localAudioPath, runAudioCommand as run, textOutput } from "./audio-command";
import { chapterProbeEntries, isMp4ChapterTrack, type ProbedMp4Chapter } from "./mp4-chapters";

export type ReplaceAudioOptions = {
  videoSource: string;
  audioWav: string;
  outputLocation: string;
  /** Replace an existing independent output, but never either input. */
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
};

const allowed = new Set(["videoSource", "audioWav", "outputLocation", "force", "timeoutMs", "signal"]);
const codecs = new Set(["h264", "hevc", "av1"]);

type Probe = {
  format?: { start_time?: string; duration?: string };
  streams?: Array<Record<string, unknown>>;
  chapters?: ProbedMp4Chapter[];
};

async function fingerprint(stdout: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder(), digest = new Bun.CryptoHasher("sha256");
  let pending = "", count = 0;
  function consume(line: string) {
    const row = line.trim();
    if (!/^-?\d+,-?\d+,(?:\d+|N\/A),SHA256:[\da-f]{64}$/iu.test(row)) {
      throw new Error("Unexpected FFprobe video packet fingerprint");
    }
    digest.update(row + "\n");
    count++;
  }
  for await (const chunk of stdout) {
    const rows = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = rows.pop()!;
    for (const row of rows) consume(row);
    if (pending.length > 256) throw new Error("Unexpected FFprobe video packet size");
  }
  pending += decoder.decode();
  if (pending) consume(pending);
  return { count, hash: digest.digest("hex") };
}

function comparableChapters(chapters: readonly ProbedMp4Chapter[] = []) {
  return chapters.map(c => [c.start_time, c.end_time, c.tags?.title]);
}

/** Replace an MP4 soundtrack with same-length PCM16 WAV, without re-encoding video. */
export async function replaceAudio(options: ReplaceAudioOptions) {
  for (const key of Object.keys(options)) if (!allowed.has(key)) throw new Error("Unsupported replaceAudio option: " + key);
  const video = localAudioPath(options.videoSource, "videoSource", "replaceAudio");
  const wav = localAudioPath(options.audioWav, "audioWav", "replaceAudio");
  const out = localAudioPath(options.outputLocation, "outputLocation", "replaceAudio");
  if (extname(video).toLowerCase() !== ".mp4" || extname(wav).toLowerCase() !== ".wav" || extname(out).toLowerCase() !== ".mp4") {
    throw new Error("replaceAudio requires an MP4 source, a PCM16 WAV replacement and an MP4 output");
  }
  const { force = false, timeoutMs = 120_000, signal } = options;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid replaceAudio timeoutMs");
  if (typeof force !== "boolean" || (signal !== undefined && !(signal instanceof AbortSignal))) throw new TypeError("Invalid replaceAudio force or signal");
  signal?.throwIfAborted();
  if (video === out || wav === out) throw new Error("Output must differ from both input files");
  const inputs = await Promise.all([lstat(video), lstat(wav)]);
  if (inputs.some(x => !x.isFile())) throw new Error("Inputs must be regular local files");
  const existing = await lstat(out).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    if (!existing.isFile()) throw new Error("Output must be a regular file");
    if (inputs.some(i => i.dev === existing.dev && i.ino === existing.ino)) throw new Error("Output must differ from both input files");
    if (!force) throw new Error("Output already exists");
  }
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const probe = async (path: string, format: "mov" | "wav") => JSON.parse((await run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-f", format, "-show_data_hash", "sha256",
    "-show_entries", "format=start_time,duration:stream=codec_type,codec_name,codec_tag_string,time_base,start_time,duration," +
      "duration_ts,width,height,channels,sample_rate,extradata_hash,sample_aspect_ratio,color_space,color_range,color_transfer,color_primaries:" +
      "stream_disposition=attached_pic:stream_side_data=rotation:" + chapterProbeEntries,
    "-of", "json", path,
  ], "soundtrack stream inspection", timeoutMs, signal, textOutput)).stdout) as Probe;
  const source = await probe(video, "mov");
  const before = (source.streams ?? []).filter(x => x.codec_type === "video");
  const [picture] = before;
  if (before.length !== 1 || !picture || !codecs.has(String(picture.codec_name)) ||
      (picture.disposition as { attached_pic?: number } | undefined)?.attached_pic === 1 ||
      Number(picture.start_time) !== 0 || Number(source.format?.start_time) !== 0 ||
      (source.streams ?? []).filter(x => x.codec_type === "audio").length > 1 ||
      (source.streams ?? []).some(x => x.codec_type !== "video" && x.codec_type !== "audio" &&
        !(source.chapters?.length && isMp4ChapterTrack(x)))) {
    throw new Error("Expected a zero-start MP4 with one H.264, HEVC or AV1 video, at most one audio track, and optional chapters");
  }
  const timeScale = Number(/^1\/(\d+)$/u.exec(String(picture.time_base))?.[1]);
  if (!Number.isSafeInteger(timeScale) || timeScale < 1 || timeScale > 2_147_483_647) throw new Error("Unsupported video time base");
  const duration = Number(source.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 43_200) throw new Error("MP4 duration is invalid or exceeds 12 hours");
  const audio = (await probe(wav, "wav")).streams ?? [], [track] = audio;
  const sampleRate = Number(track?.sample_rate), channels = Number(track?.channels);
  const originalSamples = Number(track?.duration_ts);
  if (audio.length !== 1 || track?.codec_name !== "pcm_s16le" || ![24000, 44100, 48000].includes(sampleRate) ||
      ![1, 2].includes(channels) || track.time_base !== `1/${sampleRate}` ||
      !Number.isSafeInteger(originalSamples) || originalSamples < 1) {
    throw new Error("Replacement audio must be mono/stereo PCM16 WAV at 24, 44.1 or 48 kHz");
  }
  const samples = Math.round(duration * sampleRate);
  if (Math.abs(originalSamples - samples) > Math.ceil(.002 * sampleRate)) {
    throw new Error(`Replacement WAV duration must match the MP4 (${duration.toFixed(3)} s)`);
  }
  const videoDigest = async (path: string) => (await run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", "v:0",
    "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=",
    "-of", "csv=p=0", path,
  ], "video packet verification", timeoutMs, signal, fingerprint)).stdout;
  const original = await videoDigest(video);
  if (original.count === 0) throw new Error("Video contains no packets");
  const parent = dirname(out);
  await mkdir(parent, { recursive: true });
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(parent, ".rendrix-replace-audio-"));
  const staged = join(dir, "replacement.mp4");
  try {
    await run(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-copyts",
      "-protocol_whitelist", "file", "-f", "mov", "-i", video,
      "-protocol_whitelist", "file", "-f", "wav", "-i", wav,
      "-map", "0:v:0", "-map", "1:a:0", "-map_metadata", "0", "-map_chapters", "0",
      "-c:v", "copy", "-video_track_timescale", String(timeScale), "-c:a", "aac", "-b:a", channels === 1 ? "96k" : "160k",
      "-af", `apad=whole_len=${samples},atrim=end_sample=${samples}`, "-movflags", "+faststart", "-f", "mp4", staged,
    ], "MP4 soundtrack replacement", timeoutMs, signal, textOutput);
    const result = await probe(staged, "mov");
    const [outVideo, outAudio] = result.streams ?? [];
    const identity = ["codec_name", "codec_tag_string", "time_base", "start_time", "width", "height", "extradata_hash",
      "sample_aspect_ratio", "color_space", "color_range", "color_transfer", "color_primaries"];
    const validDuration = Number(result.format?.duration);
    const audioDuration = Number(outAudio?.duration);
    if (outVideo?.codec_type !== "video" || !identity.every(k => outVideo[k] === picture[k]) ||
        JSON.stringify(outVideo.side_data_list ?? []) !== JSON.stringify(picture.side_data_list ?? []) ||
        outAudio?.codec_type !== "audio" || outAudio.codec_name !== "aac" || Number(outAudio.channels) !== channels ||
        Number(outAudio.sample_rate) !== sampleRate ||
        !Number.isFinite(validDuration) || !Number.isFinite(audioDuration) ||
        Math.abs(validDuration - duration) > .05 || Math.abs(audioDuration - duration) > .05 ||
        (result.streams ?? []).slice(2).some(x => !(result.chapters?.length && isMp4ChapterTrack(x))) ||
        JSON.stringify(comparableChapters(source.chapters)) !== JSON.stringify(comparableChapters(result.chapters))) {
      throw new Error("Replacement MP4 failed timeline, track or chapter verification");
    }
    const actual = await videoDigest(staged);
    if (actual.count !== original.count || actual.hash !== original.hash) throw new Error("Replacement MP4 changed video packets or timing");
    signal?.throwIfAborted();
    if (force) await rename(staged, out);
    else await link(staged, out);
    return { outputLocation: out, videoPackets: actual.count, durationSeconds: duration, audioSampleRate: sampleRate, audioChannels: channels,
      chapterCount: result.chapters?.length ?? 0 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
