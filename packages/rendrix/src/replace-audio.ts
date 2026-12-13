import { link, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { localAudioPath, runAudioCommand as run, textOutput } from "./audio-command";
import { chapterProbeEntries, isMp4ChapterTrack, type ProbedMp4Chapter } from "./mp4-chapters";

export type ReplaceAudioOptions = {
  videoSource: string;
  outputLocation: string;
  /** Allow shorter replacement audio and pad its tail with silence; never cut a longer input. */
  padShorter?: boolean;
  /** Replace an existing independent output, but never either input. */
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
} & ({ audioWav: string; audioMp3?: never } | { audioWav?: never; audioMp3: string });

const allowed = new Set(["videoSource", "audioWav", "audioMp3", "outputLocation", "padShorter", "force", "timeoutMs", "signal"]);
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
    if (!/^-?\d+,-?\d+,(?:\d+|N\/A),(?:[A-Z_]+,)?SHA256:[\da-f]{64}$/iu.test(row)) {
      throw new Error("Unexpected FFprobe packet fingerprint");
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

/** Replace the soundtrack, copying video and existing mov_text subtitles without re-encoding. */
export async function replaceAudio(options: ReplaceAudioOptions) {
  for (const key of Object.keys(options)) if (!allowed.has(key)) throw new Error("Unsupported replaceAudio option: " + key);
  const video = localAudioPath(options.videoSource, "videoSource", "replaceAudio");
  if ((options.audioWav === undefined) === (options.audioMp3 === undefined)) {
    throw new Error("replaceAudio requires exactly one of audioWav or audioMp3");
  }
  const format = options.audioMp3 === undefined ? "wav" : "mp3";
  const audioLabel = format === "wav" ? "WAV" : "MP3";
  const audioPath = localAudioPath(options.audioWav ?? options.audioMp3, format === "wav" ? "audioWav" : "audioMp3", "replaceAudio");
  const out = localAudioPath(options.outputLocation, "outputLocation", "replaceAudio");
  if (extname(video).toLowerCase() !== ".mp4" || extname(audioPath).toLowerCase() !== "." + format || extname(out).toLowerCase() !== ".mp4") {
    throw new Error("replaceAudio requires an MP4 source, a PCM16 WAV or MP3 replacement and an MP4 output");
  }
  const { force = false, padShorter = false, timeoutMs = 120_000, signal } = options;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid replaceAudio timeoutMs");
  if (typeof force !== "boolean" || (signal !== undefined && !(signal instanceof AbortSignal))) throw new TypeError("Invalid replaceAudio force or signal");
  if (typeof padShorter !== "boolean") throw new TypeError("replaceAudio padShorter must be a boolean");
  signal?.throwIfAborted();
  if (video === out || audioPath === out) throw new Error("Output must differ from both input files");
  const inputs = await Promise.all([lstat(video), lstat(audioPath)]);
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
  // MP3 is inspected, decoded for its actual sample count, then decoded
  // again for muxing. Refuse a replacement changed between those passes.
  async function mp3Identity() {
    const st = await lstat(audioPath, { bigint: true });
    if (!st.isFile()) throw new Error("Replacement MP3 must be a regular local file");
    return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
  }
  const replacementIdentity = format === "mp3" ? await mp3Identity() : undefined;
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const probe = async (path: string, format: "mov" | "wav" | "mp3") => JSON.parse((await run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-f", format, "-show_data_hash", "sha256",
    "-show_entries", "format=start_time,duration:stream=codec_type,codec_name,codec_tag_string,time_base,start_time,duration," +
      "duration_ts,width,height,channels,sample_rate,extradata_hash,sample_aspect_ratio,color_space,color_range,color_transfer,color_primaries:" +
      "stream_disposition:stream_tags=language,handler_name,title:stream_side_data=rotation:" + chapterProbeEntries,
    "-of", "json", path,
  ], "soundtrack stream inspection", timeoutMs, signal, textOutput)).stdout) as Probe;
  const source = await probe(video, "mov");
  const before = (source.streams ?? []).filter(x => x.codec_type === "video");
  const [picture] = before;
  const isMovText = (x: Record<string, unknown>) => x.codec_type === "subtitle" && x.codec_name === "mov_text";
  const captions = (source.streams ?? []).filter(isMovText);
  if (before.length !== 1 || !picture || !codecs.has(String(picture.codec_name)) ||
      (picture.disposition as { attached_pic?: number } | undefined)?.attached_pic === 1 ||
      Number(picture.start_time) !== 0 || Number(source.format?.start_time) !== 0 ||
      (source.streams ?? []).filter(x => x.codec_type === "audio").length > 1 ||
      (source.streams ?? []).some(x => x.codec_type !== "video" && x.codec_type !== "audio" &&
        !isMovText(x) && !(source.chapters?.length && isMp4ChapterTrack(x)))) {
    throw new Error("Expected a zero-start MP4 with one H.264, HEVC or AV1 video, at most one audio track, and optional chapters and mov_text subtitles");
  }
  const timeScale = Number(/^1\/(\d+)$/u.exec(String(picture.time_base))?.[1]);
  if (!Number.isSafeInteger(timeScale) || timeScale < 1 || timeScale > 2_147_483_647) throw new Error("Unsupported video time base");
  const duration = Number(source.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 43_200) throw new Error("MP4 duration is invalid or exceeds 12 hours");
  const audio = (await probe(audioPath, format)).streams ?? [], [track] = audio;
  const sampleRate = Number(track?.sample_rate), channels = Number(track?.channels);
  const supportedRates = format === "wav" ? [24000, 44100, 48000] : [16000, 22050, 24000, 32000, 44100, 48000];
  if (audio.length !== 1 || track?.codec_type !== "audio" || track.codec_name !== (format === "wav" ? "pcm_s16le" : "mp3") ||
      !supportedRates.includes(sampleRate) || ![1, 2].includes(channels) ||
      (format === "wav" && track.time_base !== `1/${sampleRate}`)) {
    throw new Error(format === "wav"
      ? "Replacement audio must be mono/stereo PCM16 WAV at 24, 44.1 or 48 kHz"
      : "Replacement audio must be one mono/stereo MP3 track at 16, 22.05, 24, 32, 44.1 or 48 kHz, without other streams");
  }
  const samples = Math.round(duration * sampleRate);
  const tolerance = Math.ceil(.002 * sampleRate);
  const wrongDuration = (observed: number, lowerBound = false) => {
    const detail = format === "mp3" ? `; decoded ${lowerBound ? "at least " : ""}${(observed / sampleRate).toFixed(3)} s` : "";
    return new Error(padShorter
      ? `Replacement ${audioLabel} is longer than the MP4 (${duration.toFixed(3)} s${detail}); --pad-shorter does not trim audio`
      : `Replacement ${audioLabel} duration must match the MP4 (${duration.toFixed(3)} s${detail})`);
  };
  const originalSamples = format === "wav" ? Number(track.duration_ts) : (await run(ffmpeg, [
    "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file", "-f", "mp3", "-i", audioPath,
    "-map", "0:a:0", "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
  ], "MP3 decoded length inspection", timeoutMs, signal, async stdout => {
    // Count complete PCM sample frames rather than trusting rounded MP3
    // packet duration, which can include encoder delay and end padding.
    const frameBytes = channels * 2;
    const maxBytes = (samples + (padShorter ? 0 : tolerance)) * frameBytes;
    let bytes = 0;
    for await (const chunk of stdout) {
      bytes += chunk.byteLength;
      if (bytes > maxBytes) throw wrongDuration(bytes / frameBytes, true);
    }
    if (bytes % frameBytes) throw new Error("Invalid MP3 decoded PCM frame length");
    return bytes / frameBytes;
  })).stdout;
  if (!Number.isSafeInteger(originalSamples) || originalSamples < 1) {
    throw new Error(format === "wav" ? "Replacement audio must be mono/stereo PCM16 WAV at 24, 44.1 or 48 kHz" : "Replacement MP3 contains no decoded audio");
  }
  if (originalSamples > samples + (padShorter ? 0 : tolerance) ||
      (!padShorter && originalSamples < samples - tolerance)) throw wrongDuration(originalSamples);
  const selectors = captions.map((_, i) => `s:${i}`);
  const tracksDigest = (path: string) => Promise.all(["v:0", ...selectors].map(async selector => (await run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", selector,
    "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=pts,dts,duration," +
      (selector.startsWith("s:") ? "flags," : "") + "data_hash:packet_side_data=",
    "-of", "csv=p=0", path,
  ], "video or subtitle packet verification", timeoutMs, signal, fingerprint)).stdout));
  const original = await tracksDigest(video);
  if (!original[0]?.count) throw new Error("Video contains no packets");
  if (original.slice(1).some(x => !x.count)) throw new Error("A subtitle track contains no packets");
  const subtitleDispositions = captions.flatMap((caption, i) => ["-disposition:s:" + i,
    Object.entries(caption.disposition ?? {}).filter(([, enabled]) => enabled === 1)
      .map(([name]) => name).join("+") || "0"]);
  const parent = dirname(out);
  await mkdir(parent, { recursive: true });
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(parent, ".rendrix-replace-audio-"));
  const staged = join(dir, "replacement.mp4");
  try {
    await run(ffmpeg, [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-copyts",
      "-protocol_whitelist", "file", "-f", "mov", "-i", video,
      "-protocol_whitelist", "file", "-f", format, "-i", audioPath,
      "-map", "0:v:0", "-map", "1:a:0", ...selectors.flatMap(selector => ["-map", "0:" + selector]),
      "-map_metadata", "0", "-map_chapters", "0",
      "-c:v", "copy", "-video_track_timescale", String(timeScale), "-c:a", "aac", "-b:a", channels === 1 ? "96k" : "160k",
      // Copy the existing timed-text sample description, without an extra muxer-generated bitrate box.
      ...(captions.length ? ["-c:s", "copy", "-write_btrt", "0", ...subtitleDispositions] : []),
      // The MP3 stream clock can start above zero even after FFmpeg handles
      // priming. Timestamp its decoded samples from the first output sample.
      "-af", `${format === "mp3" ? "asetpts=N/SR/TB," : ""}apad=whole_len=${samples},atrim=end_sample=${samples}`, "-movflags", "+faststart", "-f", "mp4", staged,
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
        Number(outAudio.sample_rate) !== sampleRate || (format === "mp3" && Number(outAudio.start_time) !== 0) ||
        !Number.isFinite(validDuration) || !Number.isFinite(audioDuration) ||
        Math.abs(validDuration - duration) > .05 || Math.abs(audioDuration - duration) > .05 ||
        (result.streams ?? []).slice(2).some(x => !isMovText(x) && !(result.chapters?.length && isMp4ChapterTrack(x))) ||
        JSON.stringify(comparableChapters(source.chapters)) !== JSON.stringify(comparableChapters(result.chapters))) {
      throw new Error("Replacement MP4 failed timeline, track or chapter verification");
    }
    const newCaptions = (result.streams ?? []).filter(isMovText);
    const captionIdentity = ["codec_name", "codec_tag_string", "time_base", "start_time", "duration_ts", "extradata_hash"];
    if (newCaptions.length !== captions.length || captions.some((s, i) => {
      const t = newCaptions[i]!;
      return !captionIdentity.every(key => s[key] === t[key]) ||
        JSON.stringify(s.tags ?? {}) !== JSON.stringify(t.tags ?? {}) ||
        JSON.stringify(s.disposition ?? {}) !== JSON.stringify(t.disposition ?? {});
    })) throw new Error("Replacement MP4 changed a subtitle track or its metadata");
    const actual = await tracksDigest(staged);
    if (original.some((d, i) => d.count !== actual[i]?.count || d.hash !== actual[i]?.hash)) {
      throw new Error("Replacement MP4 changed video or subtitle packets or timing");
    }
    if (replacementIdentity !== undefined && replacementIdentity !== await mp3Identity()) {
      throw new Error("Replacement MP3 changed between inspection and muxing");
    }
    signal?.throwIfAborted();
    if (force) await rename(staged, out);
    else await link(staged, out);
    return { outputLocation: out, videoPackets: actual[0]!.count, durationSeconds: duration, audioSampleRate: sampleRate, audioChannels: channels,
      chapterCount: result.chapters?.length ?? 0 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
