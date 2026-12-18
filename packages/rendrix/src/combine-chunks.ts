import { lstat, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, sep } from "node:path";
import { isNarrationWavCodec, isNarrationWavRate, localAudioPath, narrationWavRates, runAudioCommand as runMediaCommand, textOutput } from "./audio-command";
import { chapterMetadata, chapterProbeEntries, isMp4ChapterTrack, packSourceMp4Chapters, resolveMp4Chapters, verifyMp4Chapters, type Mp4Chapter, type ProbedMp4Chapter } from "./mp4-chapters";

import { addMp4CaptionTracksOnMovieClock, validateMp4CaptionTracks, type Mp4CaptionInput } from "./set-mp4-chapters";
import { mp4FileStatus, publishStagedMp4, sameFileRevision } from "./publish-mp4";

export type CombineChunksOptions = {
  videoFiles: readonly string[];
  outputLocation: string;
  codec: "h264" | "h265" | "av1";
  fps: number;
  framesPerChunk: number;
  compositionDurationInFrames: number;
  frameRange?: readonly [number, number | null] | number | null;
  /** One premixed local PCM16 or PCM24 WAV at 16, 22.05, 24, 32, 44.1, 48 or 96 kHz, starting at the first selected frame. */
  audioWav?: string;
  /** Output AAC rate in Hz. Requires audioWav; defaults to 48000. */
  sampleRate?: number;
  /** Optional MP4 navigation chapters, relative to the joined output (not the source composition). */
  chapters?: readonly Mp4Chapter[];
  /** Optional chapter manifest on the original composition, clipped to frameRange. */
  sourceChapters?: readonly Mp4Chapter[];
  /** Selectable local SRT/WebVTT tracks on the joined output clock. */
  captionTracks?: readonly Mp4CaptionInput[];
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
  "frameRange", "audioWav", "sampleRate", "chapters", "sourceChapters", "captionTracks", "audioFiles", "audioCodec", "preferLossless", "everyNthFrame", "force", "timeoutMs", "signal", "cancelSignal"]);
const codecFields = ["codec_name", "codec_tag_string", "profile", "level", "width", "height", "pix_fmt", "sample_aspect_ratio",
  "field_order", "color_range", "color_space", "color_transfer", "color_primaries", "chroma_location", "extradata_hash"] as const;
const videoFormats = {
  h264: { name: "h264", tag: "avc1", pixels: ["yuv420p", "yuv422p", "yuv444p"], label: "H.264 AVC1 yuv420p, yuv422p or yuv444p" },
  h265: { name: "hevc", tag: "hvc1", pixels: ["yuv420p", "yuv420p10le"], label: "H.265 HVC1 yuv420p or yuv420p10le" },
  av1: { name: "av1", tag: "av01", pixels: ["yuv420p", "yuv420p10le"], label: "AV1 AV01 yuv420p or yuv420p10le" },
} as const;
type VideoFormat = typeof videoFormats[keyof typeof videoFormats];
const videoOnlyError = (video: VideoFormat) => `Expected an audio-free MP4 chunk containing only one ${video.label} video track`;
type OutputAudio = { rate: 44_100 | 48_000; samples: number };
const streamEntries = `stream=index,codec_type,${codecFields.join(",")},start_pts,duration_ts,time_base,sample_rate,channels,nb_frames:stream_side_data=rotation:stream_disposition=:stream_tags=`;
const packetEntries = "packet=stream_index,pts,dts,duration,flags,data_hash:packet_side_data=";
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

function selectedFrames(total: number, range: CombineChunksOptions["frameRange"]) {
  if (range == null) return { startFrame: 0, endFrame: total };
  if (typeof range === "number" && integer(range, 0, total - 1)) return { startFrame: range, endFrame: range + 1 };
  if (!Array.isArray(range) || range.length !== 2) throw new Error("Invalid combineChunks frameRange");
  const [start, end] = range;
  const last = end === null ? total - 1 : end;
  if (!integer(start, 0, total - 1) || !integer(last, start, total - 1)) throw new Error("Invalid combineChunks frameRange");
  return { startFrame: start, endFrame: last + 1 };
}

function validateMetadata(streams: Record<string, unknown>[], video: VideoFormat, fps: number, outputFrames?: number, audioOutput?: OutputAudio) {
  const stream = streams[0];
  if (streams.length !== (audioOutput === undefined ? 1 : 2) || stream.codec_type !== "video" || stream.codec_name !== video.name ||
      stream.codec_tag_string !== video.tag || !video.pixels.some(pixel => pixel === stream.pix_fmt) ||
      !integer(stream.width, 2, 8192) || !integer(stream.height, 2, 8192) ||
      (stream.pix_fmt !== "yuv444p" && stream.width % 2 !== 0) ||
      (stream.pix_fmt !== "yuv444p" && stream.pix_fmt !== "yuv422p" && stream.height % 2 !== 0) ||
      typeof stream.extradata_hash !== "string" || !/^SHA256:[\da-f]{64}$/iu.test(stream.extradata_hash)) {
    throw new Error(audioOutput === undefined
      ? videoOnlyError(video)
      : `Expected a combined MP4 with one ${video.label} video track and one audio track`);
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
  if (audioOutput !== undefined) {
    const audio = streams[1];
    if (audio.codec_type !== "audio" || audio.codec_name !== "aac" || audio.channels !== 2 ||
        Number(audio.sample_rate) !== audioOutput.rate || audio.time_base !== `1/${audioOutput.rate}` ||
        audio.start_pts !== 0 || audio.duration_ts !== audioOutput.samples || !(Number(audio.nb_frames) > 0)) {
      throw new Error(`Combined MP4 audio starts at ${String(audio.start_pts)} with duration ${String(audio.duration_ts)} ticks; expected 0 and ${audioOutput.samples} stereo ${audioOutput.rate} Hz AAC samples`);
    }
  }
  return { scale, signature: JSON.stringify([scale, ...codecFields.map(key => stream[key] ?? null)]) };
}

async function outputMetadata(path: string, video: VideoFormat, fps: number, frames: number, audioOutput: OutputAudio | undefined,
  chapters: readonly Mp4Chapter[], timeoutMs: number, signal?: AbortSignal) {
  const { stdout } = await runMediaCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", ...fixedFormat, "-show_entries", streamEntries + ":" + chapterProbeEntries,
    "-show_data_hash", "sha256", "-show_optional_fields", "always", "-of", "json", path,
  ], "MP4 output metadata verification", timeoutMs, signal, textOutput);
  const { streams: tracks = [], chapters: written = [] } = JSON.parse(stdout) as {
    streams?: Record<string, unknown>[]; chapters?: ProbedMp4Chapter[];
  };
  const streams = chapters.length ? tracks.filter(track => !isMp4ChapterTrack(track)) : tracks;
  if (tracks.length - streams.length > 1) throw new Error("Combined MP4 has unexpected chapter tracks");
  verifyMp4Chapters(chapters, written, fps, frames, 0.001001, "Combined MP4");
  return validateMetadata(streams, video, fps, frames, audioOutput);
}

async function probePackets(path: string, video: VideoFormat, fps: number, frames: number, offset: number, digest: Digest,
  timeoutMs: number, signal?: AbortSignal, verifyOutput?: { tick?: number }) {
  const combinedMetadata = verifyOutput?.tick === undefined;
  const { stdout } = await runMediaCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", ...fixedFormat, ...(combinedMetadata ? ["-show_streams"] : ["-select_streams", "v:0"]),
    "-show_packets", "-show_data_hash", "sha256", "-show_entries",
    combinedMetadata ? packetEntries + ":" + streamEntries : packetEntries, "-show_optional_fields", "always", "-of", "compact", path,
  ], "MP4 video verification", timeoutMs, signal, async output => {
    const decoder = new TextDecoder(), present = new Uint8Array(frames);
    const streams: Record<string, unknown>[] = [];
    let pending = "", count = 0, previousDts = -Infinity, reorderDelay = 0, tick = verifyOutput?.tick;
    function record(line: string) {
      if (line.length > 1024) throw new Error("Unexpected MP4 probe metadata");
      const [kind, ...parts] = line.trim().split("|");
      const fields = Object.fromEntries(parts.filter(part => part.includes("=")).map(part => part.split("=", 2)));
      if (kind === "stream" && combinedMetadata) {
        // ffprobe prints streams after packets in the compact writer. Numeric
        // fields are strings here, unlike the JSON writer.
        if (streams.length) throw new Error(videoOnlyError(video));
        const sideData = parts.filter(part => part.startsWith("side_datum") || part === "side_data");
        if (sideData.length && (sideData.length !== 1 || !/(?:^|:)rotation=0$/u.test(sideData[0]!))) {
          throw new Error("Video chunks must not use display rotation or other display transforms");
        }
        streams.push({ ...fields, width: Number(fields.width), height: Number(fields.height), level: Number(fields.level),
          start_pts: Number(fields.start_pts), duration_ts: Number(fields.duration_ts) });
        return;
      }
      if (kind !== "packet") throw new Error("Unexpected MP4 probe record");
      if (fields.stream_index !== "0") throw new Error(videoOnlyError(video));
      const pts = Number(fields.pts), dts = Number(fields.dts), duration = Number(fields.duration);
      // The first packet's duration gives a provisional tick. The actual
      // MP4 time base is required to confirm it below.
      tick ??= duration;
      const local = pts / tick;
      if (!integer(tick, 1, 1_000_000) || !integer(local, 0, frames - 1) || present[local] ||
          !Number.isSafeInteger(dts) || dts <= previousDts || duration !== tick ||
          (count === 0 && (local !== 0 || fields.flags?.[0] !== "K")) ||
          !/^SHA256:[\da-f]{64}$/iu.test(fields.data_hash ?? "")) {
        throw new Error(`MP4 chunk has a nonconstant timeline, missing initial keyframe, or invalid video packets at packet ${count + 1} (PTS ${pts}, DTS ${dts}, duration ${duration}, expected tick ${tick})`);
      }
      present[local] = 1;
      reorderDelay = Math.max(reorderDelay, count - local);
      count++;
      previousDts = dts;
      // Pair each packet hash with its exact destination frame position.
      digest.update(`${offset + local}:${fields.data_hash}\n`);
    }
    for await (const chunk of output) {
      const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
      pending = lines.pop()!;
      for (const line of lines) record(line);
      if (pending.length > 1024) throw new Error("Unexpected MP4 probe metadata");
    }
    pending += decoder.decode();
    if (pending) record(pending);
    if (count !== frames) throw new Error(`Expected ${frames} video packets but found ${count}`);
    const meta = combinedMetadata ? validateMetadata(streams, video, fps, verifyOutput ? frames : undefined) : undefined;
    if (meta && meta.scale / fps !== tick) throw new Error("MP4 packet duration does not match the video time base");
    return { meta, reorderDelay };
  });
  return stdout;
}

function concatPath(path: string) {
  const portable = sep === "\\" ? path.replaceAll("\\", "/") : path;
  return "'file:" + portable.replaceAll("'", "'\\''") + "'";
}

async function validateSoundtrack(path: string, timeoutMs: number, signal?: AbortSignal) {
  const revision = await lstat(path, { bigint: true });
  if (extname(path).toLowerCase() !== ".wav" || !revision.isFile()) {
    throw new Error("combineChunks audioWav requires a regular local .wav file");
  }
  const { stdout } = await runMediaCommand(process.env.RENDRIX_FFPROBE || "ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-f", "wav",
    "-show_entries", "stream=codec_name,codec_type,sample_rate,channels,duration_ts,time_base", "-of", "json", path,
  ], "WAV soundtrack verification", timeoutMs, signal, textOutput);
  const { streams = [] } = JSON.parse(stdout) as { streams?: Record<string, unknown>[] };
  const audio = streams[0];
  if (streams.length !== 1 || audio.codec_type !== "audio" || !isNarrationWavCodec(audio.codec_name) ||
      (audio.channels !== 1 && audio.channels !== 2) || !isNarrationWavRate(audio.sample_rate) ||
      audio.time_base !== `1/${String(audio.sample_rate)}` || !integer(audio.duration_ts, 1, Number.MAX_SAFE_INTEGER)) {
    throw new Error(`combineChunks audioWav requires a nonempty mono or stereo, ${narrationWavRates}, 16- or 24-bit PCM WAV`);
  }
  return revision;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Verify and join already encoded, matching silent AVC, HEVC or AV1 MP4 chunks, with an optional single soundtrack. */
export async function combineChunks(options: CombineChunksOptions): Promise<void> {
  for (const key of Object.keys(options)) if (!keys.has(key)) throw new Error(`Unsupported native combineChunks option: ${key}`);
  const { videoFiles, outputLocation, codec, fps, framesPerChunk, compositionDurationInFrames: total,
    frameRange, audioWav, sampleRate, audioFiles, audioCodec, preferLossless, everyNthFrame = 1, force = false, timeoutMs = 120_000, cancelSignal } = options;
  if ((codec !== "h264" && codec !== "h265" && codec !== "av1") || (audioFiles !== undefined && (!Array.isArray(audioFiles) || audioFiles.length !== 0)) || audioCodec != null ||
      everyNthFrame !== 1 || (preferLossless !== undefined && typeof preferLossless !== "boolean")) {
    throw new Error("Native combineChunks requires H.264, H.265 or AV1 MP4 video chunks without audio chunks or frame sampling; use audioWav for a soundtrack");
  }
  if (!integer(fps, 1, 240) || !integer(total, 1, 1_000_000) || !integer(framesPerChunk, 1, 1_000_000)) {
    throw new RangeError("Invalid combineChunks FPS or frame count");
  }
  if (sampleRate !== undefined && sampleRate !== 44_100 && sampleRate !== 48_000) {
    throw new RangeError("combineChunks sampleRate requires 44100 or 48000 Hz");
  }
  if (sampleRate !== undefined && audioWav === undefined) {
    throw new Error("combineChunks sampleRate requires audioWav");
  }
  const range = selectedFrames(total, frameRange);
  const frames = range.endFrame - range.startFrame;
  if (options.chapters !== undefined && options.sourceChapters !== undefined) {
    throw new Error("Choose either chapters (output frames) or sourceChapters (composition frames)");
  }
  const chapters = options.sourceChapters === undefined
    ? resolveMp4Chapters(options.chapters, frames, "combineChunks")
    : packSourceMp4Chapters(options.sourceChapters, total, [range]);
  const video = videoFormats[codec];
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
  const target = await mp4FileStatus(output);
  if (target && (!target.isFile() || !force)) throw new Error("Video output already exists or is not a regular file");
  const captionTracks = options.captionTracks;
  if (captionTracks !== undefined) validateMp4CaptionTracks(captionTracks);
  const captions = [];
  for (const track of captionTracks ?? []) {
    const captionsFile = localAudioPath(track.captionsFile, "captionsFile", "combineChunks");
    const revision = await stat(captionsFile, { bigint: true });
    if (!revision.isFile()) throw new Error("Captions must be regular local files");
    if (captionsFile === output || (target?.dev === revision.dev && target.ino === revision.ino)) {
      throw new Error("Video output must differ from the captions file");
    }
    captions.push({ captionsFile, language: track.language, revision });
  }
  const soundtrack = audioWav === undefined ? undefined : localAudioPath(audioWav, "audioWav", "combineChunks");
  const soundtrackRevision = soundtrack === undefined ? undefined : await validateSoundtrack(soundtrack, timeoutMs, signal);
  if (soundtrackRevision && target?.dev === soundtrackRevision.dev && target.ino === soundtrackRevision.ino) {
    throw new Error("Video output must differ from the soundtrack file");
  }
  const verifySoundtrackRevision = async () => {
    if (soundtrack !== undefined && soundtrackRevision &&
        !sameFileRevision(soundtrackRevision, await lstat(soundtrack, { bigint: true }).catch(() => null))) {
      throw new Error("Soundtrack changed during chunk joining; the output was not overwritten");
    }
  };
  const rate = sampleRate ?? 48_000;
  const audioOutput: OutputAudio | undefined = soundtrack === undefined ? undefined : { rate, samples: Math.round(frames * rate / fps) };
  const inputs = new Bun.CryptoHasher("sha256");
  let expected: Awaited<ReturnType<typeof validateMetadata>> | undefined;
  let reorderDelay = 0;
  let list = "ffconcat version 1.0\n";
  for (const [i, path] of sources.entries()) {
    const begin = i * framesPerChunk, end = Math.min(begin + framesPerChunk, frames);
    try {
      const info = await lstat(path, { bigint: true });
      if (!info.isFile()) throw new Error("Video chunks must be regular local files");
      if (path === output || (target && info.dev === target.dev && info.ino === target.ino)) throw new Error("Video output must differ from chunks");
      const scanned = await probePackets(path, video, fps, end - begin, begin, inputs, timeoutMs, signal);
      const head = scanned.meta;
      if (!head) throw new Error("No video chunk metadata found");
      if (expected && expected.signature !== head.signature) throw new Error("Video chunks have mismatched encoding parameters");
      expected ??= head;
      reorderDelay = Math.max(reorderDelay, scanned.reorderDelay);
    } catch (error) {
      signal?.throwIfAborted();
      const first = range.startFrame + begin, last = range.startFrame + end - 1;
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Video chunk ${i + 1}/${sources.length} (source frames ${first}-${last}, ${JSON.stringify(path)}): ${reason}`, { cause: error });
    }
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
    const chapterFile = chapters.length ? join(dir, "chapters.ffmeta") : undefined;
    if (chapterFile) await writeFile(chapterFile, chapterMetadata(chapters, fps, frames), { flag: "wx", signal });
    const tick = expected.scale / fps;
    // A short final chunk can have no B-frames, even with identical codec
    // settings. Keep presentation time and packet bytes; assign one continuous
    // decode clock so that its shorter local reorder delay won't extend the MP4.
    const timestamps = `setts=pts=PTS:dts=(N-${reorderDelay})*${tick}:duration=${tick}`;
    // Represent both video frame boundaries and AAC edit-list sample boundaries.
    const movieScale = audioOutput === undefined ? expected.scale : fps / gcd(fps, audioOutput.rate) * audioOutput.rate;
    // Use an integer sample clock: a floating-point N/SR/TB can truncate a PTS by one tick.
    await verifySoundtrackRevision();
    await runMediaCommand(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file", "-format_whitelist", "concat,mov",
      "-f", "concat", "-safe", "0", "-auto_convert", "0", "-i", manifest,
      ...(soundtrack === undefined ? [] : ["-protocol_whitelist", "file", "-err_detect", "explode", "-f", "wav", "-i", soundtrack]),
      ...(chapterFile === undefined ? [] : ["-protocol_whitelist", "file", "-f", "ffmetadata", "-i", chapterFile]),
      "-map", "0:v:0",
      ...(audioOutput === undefined ? [] : [
        "-map", "1:a:0", "-c:a", "aac", "-b:a", "192k", "-af",
        `aformat=sample_rates=${audioOutput.rate}:channel_layouts=stereo,apad=whole_len=${audioOutput.samples},atrim=end_sample=${audioOutput.samples},asettb=1/${audioOutput.rate},asetpts=N`,
      ]),
      // Strip global metadata without dropping the authored chapter titles.
      chapterFile === undefined ? "-map_metadata" : "-map_metadata:g", "-1",
      "-map_chapters", chapterFile === undefined ? "-1" : soundtrack === undefined ? "1" : "2", "-c:v", "copy",
      ...(codec !== "h264" ? ["-tag:v", video.tag] : []),
      "-bsf:v", timestamps, "-avoid_negative_ts", "disabled",
      "-video_track_timescale", String(expected.scale), "-movie_timescale", String(movieScale), "-movflags", "+faststart", staged,
    ], "MP4 chunk joining", timeoutMs, signal, textOutput);
    const digest = new Bun.CryptoHasher("sha256");
    const outputInfo = audioOutput === undefined && chapters.length === 0 ? undefined :
      await outputMetadata(staged, video, fps, frames, audioOutput, chapters, timeoutMs, signal);
    // Metadata has already checked audio and chapter tracks. Read only video
    // packets here so the uninterrupted packet and timestamp checks still apply.
    const scanned = await probePackets(staged, video, fps, frames, 0, digest, timeoutMs, signal,
      { tick: outputInfo ? outputInfo.scale / fps : undefined });
    const result = outputInfo ?? scanned.meta;
    if (result?.signature !== expected.signature) throw new Error("Combined MP4 encoding parameters changed");
    if (inputs.digest("hex") !== digest.digest("hex")) throw new Error("Combined MP4 changed the encoded video packets");
    let ready = staged;
    if (captions.length) {
      ready = join(dir, "captioned.mp4");
      await addMp4CaptionTracksOnMovieClock({ input: staged, outputLocation: ready,
        tracks: captions.map(({ captionsFile, language }) => ({ captionsFile, language })), signal, timeoutMs }, movieScale);
      for (const { captionsFile, revision } of captions) {
        if (!sameFileRevision(revision, await stat(captionsFile, { bigint: true }).catch(() => null))) {
          throw new Error("Caption file changed during chunk joining");
        }
      }
    }
    await verifySoundtrackRevision();
    await publishStagedMp4(ready, output, target, signal);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
