import { extractMp4Captions, listMp4CaptionTracks } from "./extract-mp4-captions";
import { parseSrt } from "./timeline";
import { runAudioCommand, textOutput } from "./audio-command";
import { chapterProbeEntries, verifyMp4Chapters, type Mp4Chapter, type ProbedMp4Chapter } from "./mp4-chapters";

type ExpectedBatchMp4 = Readonly<{
  out: string;
  codec: string;
  frames: number;
  fps: number;
  dimensions: Readonly<{ width: number; height: number }> | null;
  muted?: true;
  requireAudio?: boolean;
  verifyDecode?: boolean;
  enforceAudioTrack?: true;
  audioSampleRate: number;
  pixelFormat?: string;
  revisionTag?: string;
  chapters?: readonly Mp4Chapter[];
  captionTracks?: readonly { language: string; srt: string }[];
}>;

function positiveRatio(input: unknown): [bigint, bigint] | undefined {
  if (typeof input !== "string" || !/^[1-9]\d{0,15}\/[1-9]\d{0,15}$/u.test(input)) return;
  const [numerator, denominator] = input.split("/");
  return [BigInt(numerator!), BigInt(denominator!)];
}

function unsigned(value: string | undefined) {
  return value !== undefined && /^\d{1,16}$/u.test(value) ? BigInt(value) : undefined;
}

// Packets arrive in decode order. Keep only the small out-of-order portion
// so even hours of video do not make validation accumulate per-frame state.
async function scanMp4(stdout: ReadableStream<Uint8Array>, frames: number) {
  const decoder = new TextDecoder();
  const streams: Record<string, string>[] = [];
  const pending = new Set<number>();
  let tail = "", count = 0, next = 0, tick: bigint | undefined, badClock = false, hasChapters = false;
  let revisionTag: string | undefined;
  function record(line: string) {
    const parts = line.trimEnd().split("|");
    if (parts[0] === "format") {
      revisionTag = parts.find(field => field.startsWith("tag:comment="))?.slice("tag:comment=".length);
      return;
    }
    if (parts[0] === "chapter") { hasChapters = true; return; }
    if (parts[0] !== "stream" && (parts[0] !== "packet" || !parts.includes("codec_type=video"))) return;
    const fields = Object.fromEntries(parts.slice(1).map(field => {
      const at = field.indexOf("=");
      return at < 0 ? [field, ""] : [field.slice(0, at), field.slice(at + 1)];
    }));
    if (parts[0] === "stream") { streams.push(fields); return; }
    count++;
    if (badClock) return;
    const pts = unsigned(fields.pts), duration = unsigned(fields.duration);
    tick ??= duration;
    if (pts === undefined || !tick || duration !== tick || pts % tick !== 0n) { badClock = true; return; }
    const slot = pts / tick;
    if (slot >= BigInt(frames) || slot < BigInt(next) || pending.has(Number(slot))) { badClock = true; return; }
    if (slot === BigInt(next)) {
      next++;
      while (pending.delete(next)) next++;
    } else {
      pending.add(Number(slot));
      if (pending.size > 256) badClock = true;
    }
  }
  for await (const chunk of stdout) {
    const lines = (tail + decoder.decode(chunk, { stream: true })).split("\n");
    tail = lines.pop()!;
    for (const line of lines) record(line);
    if (tail.length > 4096) throw new Error("Unexpected existing MP4 probe metadata");
  }
  record(tail + decoder.decode());
  return { streams, count, tick, hasChapters, revisionTag, badClock: badClock || next !== frames };
}

async function readChapterProbe(stdout: ReadableStream<Uint8Array>): Promise<ProbedMp4Chapter[]> {
  const decoder = new TextDecoder();
  let size = 0, json = "";
  for await (const chunk of stdout) {
    size += chunk.length;
    if (size > 128 * 1024) throw new Error("Existing MP4 chapter metadata exceeds 128 KiB");
    json += decoder.decode(chunk, { stream: true });
  }
  const chapters: unknown = JSON.parse(json + decoder.decode()).chapters;
  if (!Array.isArray(chapters)) throw new Error("Existing MP4 chapter metadata is missing");
  return chapters as ProbedMp4Chapter[];
}

/** Count actual packets, not the frame count claimed by the container header. */
export async function verifyBatchMp4(expected: ExpectedBatchMp4, timeoutMs: number, signal?: AbortSignal) {
  const codec = expected.codec === "h265" ? "hevc"
    : expected.codec === "h264" || expected.codec === "av1" ? expected.codec : undefined;
  if (!codec || !expected.dimensions) {
    throw new Error("Verified resume only supports existing H.264, H.265 and AV1 MP4 outputs");
  }
  const started = performance.now();
  const probe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const localMp4 = ["-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0", "-max_streams", "16"];
  const revisionEntries = expected.revisionTag === undefined ? "" : ":format_tags=comment";
  const { stdout } = await runAudioCommand(probe, [
    ...localMp4,
    "-show_packets", "-show_streams", "-show_chapters",
    ...(revisionEntries ? ["-show_format"] : []), "-show_entries",
    "packet=codec_type,pts,duration:packet_side_data=:stream=codec_type,codec_name,pix_fmt,width,height,sample_rate,avg_frame_rate,time_base,start_pts,duration_ts:stream_disposition=:stream_tags=:chapter=id:chapter_tags=" + revisionEntries,
    "-of", "compact=p=1:nk=0", expected.out,
  ], "Existing MP4 packet check", timeoutMs, signal, output => scanMp4(output, expected.frames));
  const { streams, count, tick, badClock, hasChapters, revisionTag } = stdout;
  if (expected.revisionTag !== undefined && revisionTag !== expected.revisionTag) {
    throw new Error("Existing MP4 batch revision is missing or does not match the requested revision, composition and source ranges");
  }
  const videos = streams.filter(stream => stream.codec_type === "video");
  const video = videos[0];
  if (videos.length !== 1 || video?.codec_name !== codec) {
    throw new Error(`Expected exactly one ${codec} video stream`);
  }
  if (expected.pixelFormat !== undefined && video.pix_fmt !== expected.pixelFormat) {
    throw new Error(`Expected MP4 pixel format ${expected.pixelFormat}, found ${video.pix_fmt ?? "unknown"}`);
  }
  const { width, height } = expected.dimensions;
  if (Number(video.width) !== width || Number(video.height) !== height) {
    throw new Error(`Expected ${width}×${height} video, found ${String(video.width)}×${String(video.height)}`);
  }
  if (count !== expected.frames) {
    throw new Error(`Expected ${expected.frames} video packets, found ${count}`);
  }
  const rate = positiveRatio(video.avg_frame_rate), base = positiveRatio(video.time_base);
  const fps = BigInt(expected.fps);
  if (!rate || rate[0] !== fps * rate[1]) throw new Error(`Expected ${expected.fps} fps, found ${String(video.avg_frame_rate)}`);
  const ticks = unsigned(video.duration_ts);
  if (video.start_pts !== "0" || !base || !ticks ||
      ticks * base[0] * fps !== BigInt(expected.frames) * base[1]) {
    throw new Error("Video start or duration does not match the selected frames");
  }
  if (badClock || !tick || tick * BigInt(count) !== ticks) {
    throw new Error("Video packet timestamps do not follow the planned frame clock");
  }
  const audio = streams.filter(s => s.codec_type === "audio");
  if (expected.muted && audio.length > 0) {
    throw new Error("Expected a muted video, found an audio stream");
  }
  if (expected.enforceAudioTrack && audio.length === 0) {
    throw new Error("Expected an audio stream for --enforce-audio-track");
  }
  if (expected.requireAudio && audio.length === 0) {
    throw new Error("Expected an audio stream for the batch narration");
  }
  if (audio.length > 1) throw new Error("Expected at most one audio stream in the existing MP4");
  if (audio[0] && (audio[0].codec_name !== "aac" || audio[0].sample_rate !== String(expected.audioSampleRate))) {
    throw new Error(`Expected AAC audio at ${expected.audioSampleRate} Hz, found ${audio[0].codec_name ?? "unknown"} at ${audio[0].sample_rate ?? "unknown"} Hz`);
  }
  if (expected.enforceAudioTrack && audio[0]) {
    const track = audio[0];
    const rate = expected.audioSampleRate;
    const samples = unsigned(track.duration_ts);
    const wanted = Math.round(expected.frames / expected.fps * rate);
    const tolerance = Math.ceil(.002 * rate); // MP4 track duration can round on the movie clock.
    if (track.start_pts !== "0" || track.time_base !== `1/${rate}` || samples === undefined || samples <= 0n ||
        Math.abs(Number(samples) - wanted) > tolerance) {
      throw new Error("Expected the enforced audio stream to span the video from time zero");
    }
  }
  if (expected.chapters === undefined && hasChapters) {
    throw new Error("Unexpected chapters in existing MP4; no chapters are requested");
  }
  if (expected.chapters !== undefined) {
    const remaining = Math.floor(timeoutMs - (performance.now() - started));
    if (remaining < 1) throw new Error("Existing MP4 chapter check exhausted the verification timeout");
    const { stdout: chapters } = await runAudioCommand(probe, [
      ...localMp4, "-show_chapters", "-show_entries", chapterProbeEntries, "-of", "json", expected.out,
    ], "Existing MP4 chapter check", remaining, signal, readChapterProbe);
    verifyMp4Chapters(expected.chapters, chapters, expected.fps, expected.frames, 0.0011, "Existing MP4 chapters");
  }
  if (expected.captionTracks === undefined && streams.some(s => s.codec_type === "subtitle")) {
    throw new Error("Unexpected subtitle tracks in existing MP4; no subtitles are requested");
  }
  if (expected.captionTracks !== undefined) {
    const remaining = () => {
      const time = Math.floor(timeoutMs - (performance.now() - started));
      if (time < 1) throw new Error("Existing MP4 subtitle check exhausted the verification timeout");
      return time;
    };
    const tracks = await listMp4CaptionTracks({ input: expected.out, timeoutMs: remaining(), signal });
    if (tracks.length !== expected.captionTracks.length) {
      throw new Error("Existing MP4 subtitle track count does not match");
    }
    for (const [index, track] of expected.captionTracks.entries()) {
      const actual = tracks[index]!;
      if (actual.codec !== "mov_text" || actual.language !== track.language || actual.isDefault !== (index === 0)) {
        throw new Error("Existing MP4 subtitle language, codec or default flag does not match track " + (index + 1));
      }
      // The same format is extracted as used during native render remux verification.
      const extracted = await extractMp4Captions({ input: expected.out, track: index, timeoutMs: remaining(),
        signal: AbortSignal.any([AbortSignal.timeout(remaining()), ...(signal ? [signal] : [])]) });
      if (JSON.stringify(extracted.cues) !== JSON.stringify(parseSrt(track.srt))) {
        throw new Error("Existing MP4 subtitle text or timing does not match track " + (index + 1));
      }
    }
  }
  if (expected.verifyDecode) {
    const remaining = Math.floor(timeoutMs - (performance.now() - started));
    if (remaining < 1) throw new Error("Existing MP4 decode check exhausted the verification timeout");
    const { stdout: progress } = await runAudioCommand(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-nostdin", "-v", "error", "-max_error_rate", "0", "-nostats", "-stats_period", "3600", "-progress", "pipe:1",
      "-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0", "-max_streams", "16", "-err_detect", "explode", "-threads", "2", "-i", expected.out,
      "-map", "0:v:0", "-map", "0:a:0?", "-fps_mode", "passthrough", "-f", "null", "-",
    ], "Existing MP4 decode check", remaining, signal, textOutput);
    const counts = [...progress.matchAll(/^frame=\s*(\d+)\s*$/gmu)];
    if (!/^progress=end\s*$/mu.test(progress) || Number(counts.at(-1)?.[1]) !== expected.frames) {
      throw new Error("Existing MP4 decode check did not produce the expected " + expected.frames + " video frames");
    }
  }
}
