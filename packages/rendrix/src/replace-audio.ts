import { link, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { isNarrationWavRate, localAudioPath, narrationWavRates, runAudioCommand as run, textOutput } from "./audio-command";
import { chapterProbeEntries, isMp4ChapterTrack, type ProbedMp4Chapter } from "./mp4-chapters";

type AudioFile = { audioWav: string; audioMp3?: never } | { audioWav?: never; audioMp3: string };
export type AudioReplacementEdit = AudioFile & { atSeconds: number };

export type ReplaceAudioOptions = {
  videoSource: string;
  outputLocation: string;
  /** Replace an existing independent output, but never an input. */
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
} & (
  | (AudioFile & { edits?: never; padShorter?: boolean; atSeconds?: number })
  | { edits: readonly AudioReplacementEdit[]; audioWav?: never; audioMp3?: never; atSeconds?: never; padShorter?: never }
);

const allowed = new Set(["videoSource", "audioWav", "audioMp3", "edits", "outputLocation", "padShorter", "atSeconds", "force", "timeoutMs", "signal"]);
const maxEdits = 16;
const mp3Rates = [16000, 22050, 24000, 32000, 44100, 48000];
const invalidWav = `Replacement audio must be mono/stereo PCM16 WAV at ${narrationWavRates}`;

function validateStart(at: unknown): asserts at is number {
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || at > 43_200) {
    throw new RangeError("replaceAudio atSeconds must be from 0 to 43200");
  }
}

/** Also used by the CLI before resolving paths provided by a JSON manifest. */
export function validateAudioEdits(value: unknown): asserts value is readonly AudioReplacementEdit[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxEdits) {
    throw new Error("Audio edits must be an array of 1 to " + maxEdits + " entries");
  }
  for (const [i, edit] of value.entries()) {
    if (!edit || typeof edit !== "object" || Array.isArray(edit) ||
        Object.keys(edit).some(k => !["atSeconds", "audioWav", "audioMp3"].includes(k)) ||
        (Object.hasOwn(edit, "audioWav") === Object.hasOwn(edit, "audioMp3")) ||
        typeof (edit.audioWav ?? edit.audioMp3) !== "string" || !(edit.audioWav ?? edit.audioMp3)) {
      throw new Error(`Audio edit ${i + 1} requires atSeconds and exactly one of audioWav or audioMp3`);
    }
    validateStart(edit.atSeconds);
  }
}

function audioInput(entry: { audioWav?: string; audioMp3?: string; atSeconds?: number }) {
  if ((entry.audioWav === undefined) === (entry.audioMp3 === undefined)) {
    throw new Error("replaceAudio requires exactly one of audioWav or audioMp3");
  }
  const format = entry.audioMp3 === undefined ? "wav" : "mp3";
  const path = localAudioPath(entry.audioWav ?? entry.audioMp3, format === "wav" ? "audioWav" : "audioMp3", "replaceAudio");
  if (extname(path).toLowerCase() !== "." + format) throw new Error("Replacement audio extension must match its format");
  return { path, format, atSeconds: entry.atSeconds } as const;
}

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

async function checkAacClock(output: ReadableStream<Uint8Array>, samples: number) {
  const decoder = new TextDecoder();
  const error = () => new Error("Partial replacement requires a continuous decoded AAC-LC clock");
  let pending = "", end = 0;
  function frame(line: string) {
    const row = line.trim();
    if (!row) return;
    const fields = row.split("|");
    const pts = fields[0] === "frame" && fields.find(field => /^pts=\d+$/u.test(field));
    const size = fields.find(field => /^nb_samples=\d+$/u.test(field));
    if (!pts || !size) throw error();
    const start = Number(pts.slice(4)), count = Number(size.slice(11));
    // Decode rather than inferring sample counts from packet duration: MP4
    // can stretch a packet to bridge a gap. The decoder has already removed
    // priming, but may include up to one frame of padding at the very end.
    if (start !== end || start >= samples || count < 1 || count > 1024) throw error();
    end = start + count;
  }
  for await (const chunk of output) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop()!;
    for (const line of lines) frame(line);
    if (pending.length > 1024) throw error();
  }
  frame(pending + decoder.decode());
  if (end < samples) throw error();
}

type SampleRange = { start: number; end: number };
type TimeRange = { startSeconds: number; endSeconds: number };

export type ReplaceAudioResult = {
  outputLocation: string;
  videoPackets: number;
  durationSeconds: number;
  audioSampleRate: number;
  audioChannels: number;
  chapterCount: number;
  replacedRange?: TimeRange;
  replacedRanges?: readonly TimeRange[];
};

function aacSpliceFilter(patches: readonly SampleRange[], samples: number, replacementFormat: string) {
  const filters: string[] = [], parts: string[] = [];
  let cursor = 0, gapCount = 0;
  for (const { start, end } of patches) {
    if (cursor < start) gapCount++;
    cursor = end;
  }
  if (cursor < samples) gapCount++;
  if (gapCount > 1) filters.push(`[0:a:0]asplit=${gapCount}` + Array.from({ length: gapCount }, (_, i) => `[src${i}]`).join(""));
  const reset = "asetpts=N/SR/TB";
  let gap = 0;
  const keep = (start: number, end: number) => {
    if (start === end) return;
    const input = gapCount === 1 ? "0:a:0" : "src" + gap;
    filters.push(`[${input}]atrim=start_sample=${start}:end_sample=${end},${reset}[keep${gap}]`);
    parts.push(`[keep${gap++}]`);
  };
  cursor = 0;
  for (const [i, { start, end }] of patches.entries()) {
    keep(cursor, start);
    filters.push(`[${i + 1}:a:0]${replacementFormat},atrim=end_sample=${end - start},${reset}[patch${i}]`);
    parts.push(`[patch${i}]`);
    cursor = end;
  }
  keep(cursor, samples);
  filters.push(parts.join("") + (parts.length === 1 ? "anull" : `concat=n=${parts.length}:v=0:a=1,${reset}`) + "[patchedAudio]");
  return filters.join(";");
}

function comparableChapters(chapters: readonly ProbedMp4Chapter[] = []) {
  return chapters.map(c => [c.start_time, c.end_time, c.tags?.title]);
}

/** Replace the soundtrack, copying video and existing mov_text subtitles without re-encoding. */
export async function replaceAudio(options: ReplaceAudioOptions): Promise<ReplaceAudioResult> {
  for (const key of Object.keys(options)) if (!allowed.has(key)) throw new Error("Unsupported replaceAudio option: " + key);
  const video = localAudioPath(options.videoSource, "videoSource", "replaceAudio");
  const { force = false, padShorter = false, atSeconds, edits, timeoutMs = 120_000, signal } = options;
  if (edits !== undefined) {
    if (options.audioWav !== undefined || options.audioMp3 !== undefined || atSeconds !== undefined || options.padShorter !== undefined) {
      throw new Error("--edits cannot be combined with a single replacement, --at or --pad-shorter");
    }
    validateAudioEdits(edits);
  }
  const replacements = (edits ?? [options]).map(audioInput);
  if (atSeconds !== undefined) validateStart(atSeconds);
  if (atSeconds !== undefined && padShorter) throw new Error("--at cannot be combined with --pad-shorter");
  const partial = edits !== undefined || atSeconds !== undefined;
  const out = localAudioPath(options.outputLocation, "outputLocation", "replaceAudio");
  if (extname(video).toLowerCase() !== ".mp4" || extname(out).toLowerCase() !== ".mp4") {
    throw new Error("replaceAudio requires an MP4 source and an MP4 output");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError("Invalid replaceAudio timeoutMs");
  if (typeof force !== "boolean" || (signal !== undefined && !(signal instanceof AbortSignal))) throw new TypeError("Invalid replaceAudio force or signal");
  if (typeof padShorter !== "boolean") throw new TypeError("replaceAudio padShorter must be a boolean");
  signal?.throwIfAborted();
  const paths = [video, ...replacements.map(entry => entry.path)];
  if (paths.includes(out)) throw new Error("Output must differ from both source and replacement inputs");
  const inputs = await Promise.all(paths.map(path => lstat(path, { bigint: true })));
  if (inputs.some(x => !x.isFile())) throw new Error("Inputs must be regular local files");
  const existing = await lstat(out, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    if (!existing.isFile()) throw new Error("Output must be a regular file");
    if (inputs.some(i => i.dev === existing.dev && i.ino === existing.ino)) throw new Error("Output must differ from both source and replacement inputs");
    if (!force) throw new Error("Output already exists");
  }
  const fileIdentity = (st: typeof inputs[number]) => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
  const inputIdentities = inputs.map(fileIdentity);
  const deadline = performance.now() + timeoutMs;
  const remaining = () => {
    if (!partial) return timeoutMs;
    const ms = Math.ceil(deadline - performance.now());
    if (ms < 1) throw new Error("Partial audio replacement timed out");
    return ms;
  };
  const ffmpeg = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const ffprobe = process.env.RENDRIX_FFPROBE || "ffprobe";
  const probe = async (path: string, format: "mov" | "wav" | "mp3") => JSON.parse((await run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-f", format, "-show_data_hash", "sha256",
    "-show_entries", "format=start_time,duration:stream=codec_type,codec_name,profile,codec_tag_string,time_base,start_time,duration," +
      "duration_ts,width,height,channels,sample_rate,extradata_hash,sample_aspect_ratio,color_space,color_range,color_transfer,color_primaries:" +
      "stream_disposition:stream_tags=language,handler_name,title:stream_side_data=rotation:" + chapterProbeEntries,
    "-of", "json", path,
  ], "soundtrack stream inspection", remaining(), signal, textOutput)).stdout) as Probe;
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
  const inspectReplacement = async ({ path, format }: typeof replacements[number]) => {
    const audio = (await probe(path, format)).streams ?? [], [track] = audio;
    const rate = Number(track?.sample_rate), channels = Number(track?.channels);
    const supportedRate = format === "wav" ? isNarrationWavRate(rate) : mp3Rates.includes(rate);
    if (audio.length !== 1 || track?.codec_type !== "audio" || track.codec_name !== (format === "wav" ? "pcm_s16le" : "mp3") ||
        !supportedRate || ![1, 2].includes(channels) || (format === "wav" && track.time_base !== `1/${rate}`)) {
      throw new Error(format === "wav"
        ? invalidWav
        : "Replacement audio must be one mono/stereo MP3 track at 16, 22.05, 24, 32, 44.1 or 48 kHz, without other streams");
    }
    return { rate, channels, track };
  };
  const whole = partial ? undefined : await inspectReplacement(replacements[0]!);
  const format = replacements[0]!.format;
  const [oldAudio] = (source.streams ?? []).filter(x => x.codec_type === "audio");
  const outputRate = whole?.rate ?? Number(oldAudio?.sample_rate);
  const outputChannels = whole?.channels ?? Number(oldAudio?.channels);
  const expectedSamples = Math.round(duration * outputRate);
  const tolerance = Math.ceil(.002 * outputRate);
  const samples = partial ? Number(oldAudio?.duration_ts) : expectedSamples;
  if (partial && (!oldAudio || oldAudio.codec_name !== "aac" || oldAudio.profile !== "LC" || Number(oldAudio.start_time) !== 0 ||
      oldAudio.time_base !== `1/${outputRate}` || ![1, 2].includes(outputChannels) ||
      !isNarrationWavRate(outputRate) ||
      !Number.isSafeInteger(samples) || samples <= 0 || Math.abs(samples - expectedSamples) > tolerance)) {
    throw new Error("Partial replacement requires one zero-start mono/stereo AAC-LC track spanning the MP4");
  }
  const ordered = replacements.map(entry => ({ ...entry, start: Math.round((entry.atSeconds ?? 0) * outputRate) }))
    .sort((a, b) => a.start - b.start);
  if (partial && ordered.some(e => e.start >= samples)) throw new Error("An edit must start before the end of the audio track");
  if (partial) await run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", "a:0",
    "-show_frames", "-show_entries", "frame=pts,nb_samples:frame_side_data=", "-of", "compact", video,
  ], "source AAC time verification", remaining(), signal, stdout => checkAacClock(stdout, samples));
  const replacementFormat = `aresample=${outputRate},aformat=sample_fmts=fltp:sample_rates=${outputRate}:channel_layouts=${outputChannels === 1 ? "mono" : "stereo"}`;
  const ranges: SampleRange[] = [];
  for (const entry of ordered) {
    if (entry.start < (ranges.at(-1)?.end ?? 0)) throw new Error("Audio edits overlap after conversion to the source sample rate");
    const { track } = whole ?? await inspectReplacement(entry);
    const audioLabel = entry.format.toUpperCase(), available = samples - entry.start;
    const wrongDuration = (observed: number, lowerBound = false) => {
      if (partial) return new Error(`Replacement ${audioLabel} does not fit at ${(entry.start / outputRate).toFixed(3)} s (${(available / outputRate).toFixed(3)} s available)`);
      const detail = entry.format === "mp3" ? `; decoded ${lowerBound ? "at least " : ""}${(observed / outputRate).toFixed(3)} s` : "";
      return new Error(padShorter
        ? `Replacement ${audioLabel} is longer than the MP4 (${duration.toFixed(3)} s${detail}); --pad-shorter does not trim audio`
        : `Replacement ${audioLabel} duration must match the MP4 (${duration.toFixed(3)} s${detail})`);
    };
    const maxSamples = available + (padShorter || partial ? 0 : tolerance);
    const originalSamples = entry.format === "wav" && !partial ? Number(track.duration_ts) : (await run(ffmpeg, [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file", "-f", entry.format, "-i", entry.path,
      "-map", "0:a:0", ...(partial ? ["-af", replacementFormat] : []), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
    ], "replacement decoded length inspection", remaining(), signal, async stdout => {
      const frameBytes = outputChannels * 2;
      let bytes = 0;
      for await (const chunk of stdout) {
        bytes += chunk.byteLength;
        if (bytes > maxSamples * frameBytes) throw wrongDuration(bytes / frameBytes, true);
      }
      if (bytes % frameBytes) throw new Error("Invalid replacement decoded PCM frame length");
      return bytes / frameBytes;
    })).stdout;
    if (!Number.isSafeInteger(originalSamples) || originalSamples < 1) {
      throw new Error(partial ? "Replacement audio contains no samples after decoding and conversion" : entry.format === "wav"
        ? invalidWav : "Replacement MP3 contains no decoded audio");
    }
    if (originalSamples > maxSamples || (!padShorter && !partial && originalSamples < samples - tolerance)) throw wrongDuration(originalSamples);
    ranges.push({ start: entry.start, end: entry.start + originalSamples });
  }
  const selectors = captions.map((_, i) => `s:${i}`);
  const tracksDigest = (path: string) => Promise.all(["v:0", ...selectors].map(async selector => (await run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", selector,
    "-show_packets", "-show_data_hash", "sha256", "-show_entries", "packet=pts,dts,duration," +
      (selector.startsWith("s:") ? "flags," : "") + "data_hash:packet_side_data=",
    "-of", "csv=p=0", path,
  ], "video or subtitle packet verification", remaining(), signal, fingerprint)).stdout));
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
      ...ordered.flatMap(entry => ["-protocol_whitelist", "file", "-f", entry.format, "-i", entry.path]),
      ...(partial ? ["-filter_complex", aacSpliceFilter(ranges, samples, replacementFormat)] : []),
      "-map", "0:v:0", "-map", partial ? "[patchedAudio]" : "1:a:0", ...selectors.flatMap(selector => ["-map", "0:" + selector]),
      "-map_metadata", "0", "-map_chapters", "0",
      "-c:v", "copy", "-video_track_timescale", String(timeScale), "-c:a", "aac", "-b:a", outputChannels === 1 ? "96k" : "160k",
      // Copy the existing timed-text sample description, without an extra muxer-generated bitrate box.
      ...(captions.length ? ["-c:s", "copy", "-write_btrt", "0", ...subtitleDispositions] : []),
      // The MP3 stream clock can start above zero even after FFmpeg handles
      // priming. Timestamp its decoded samples from the first output sample.
      ...(!partial ? ["-af", `${format === "mp3" ? "asetpts=N/SR/TB," : ""}apad=whole_len=${samples},atrim=end_sample=${samples}`] : []),
      "-movflags", "+faststart", "-f", "mp4", staged,
    ], "MP4 soundtrack replacement", remaining(), signal, textOutput);
    const result = await probe(staged, "mov");
    const [outVideo, outAudio] = result.streams ?? [];
    const identity = ["codec_name", "codec_tag_string", "time_base", "start_time", "width", "height", "extradata_hash",
      "sample_aspect_ratio", "color_space", "color_range", "color_transfer", "color_primaries"];
    const validDuration = Number(result.format?.duration);
    const audioDuration = Number(outAudio?.duration);
    if (outVideo?.codec_type !== "video" || !identity.every(k => outVideo[k] === picture[k]) ||
        JSON.stringify(outVideo.side_data_list ?? []) !== JSON.stringify(picture.side_data_list ?? []) ||
        outAudio?.codec_type !== "audio" || outAudio.codec_name !== "aac" || Number(outAudio.channels) !== outputChannels ||
        Number(outAudio.sample_rate) !== outputRate || ((format === "mp3" || partial) && Number(outAudio.start_time) !== 0) ||
        (partial && (outAudio.time_base !== oldAudio!.time_base || Number(outAudio.duration_ts) !== samples)) ||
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
    const after = await Promise.all(paths.map(path => lstat(path, { bigint: true })));
    if (after.some((st, i) => !st.isFile() || fileIdentity(st) !== inputIdentities[i])) {
      throw new Error("A source or replacement input changed between inspection and muxing");
    }
    if (partial) remaining();
    signal?.throwIfAborted();
    if (force) await rename(staged, out);
    else await link(staged, out);
    const replacedRanges = ranges.map(({ start, end }) => ({ startSeconds: start / outputRate, endSeconds: end / outputRate }));
    return { outputLocation: out, videoPackets: actual[0]!.count, durationSeconds: duration,
      audioSampleRate: outputRate, audioChannels: outputChannels, chapterCount: result.chapters?.length ?? 0,
      ...(edits !== undefined ? { replacedRanges } : partial ? { replacedRange: replacedRanges[0]! } : {}) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
