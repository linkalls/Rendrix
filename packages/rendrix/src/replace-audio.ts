import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { isNarrationWavCodec, isNarrationWavRate, localAudioPath, narrationWavRates, runAudioCommand as run, textOutput } from "./audio-command";
import { mp4FileStatus, publishStagedMp4, sameFileRevision } from "./publish-mp4";
import { chapterManifestFromProbe } from "./extract-mp4-chapters";
import { chapterProbeEntries, isMp4ChapterTrack, type ProbedMp4Chapter } from "./mp4-chapters";

type AudioFile =
  | { audioWav: string; audioMp3?: never; audioM4a?: never }
  | { audioMp3: string; audioWav?: never; audioM4a?: never }
  | { audioM4a: string; audioWav?: never; audioMp3?: never };
export type AudioReplacementEdit = AudioFile & {
  atSeconds: number;
  /** Replace through this exclusive media time, padding a shorter take with silence. */
  endSeconds?: number;
};

export type ReplaceAudioOptions = {
  videoSource: string;
  outputLocation: string;
  /** Replace an existing independent output, but never an input. */
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
} & (
  | (AudioFile & { edits?: never } & (
    | { chapter?: never; padShorter?: boolean; atSeconds?: number; endSeconds?: number }
    /** One-based embedded chapter number. */
    | { chapter: number; padShorter?: never; atSeconds?: never; endSeconds?: never }
  ))
  | { edits: readonly AudioReplacementEdit[]; chapter?: never; audioWav?: never; audioMp3?: never; audioM4a?: never; atSeconds?: never; endSeconds?: never; padShorter?: never }
);

const audioKeys = ["audioWav", "audioMp3", "audioM4a"] as const;
const requiredAudio = "exactly one of audioWav or audioMp3 or audioM4a";
const allowed = new Set(["videoSource", ...audioKeys, "edits", "chapter", "outputLocation", "padShorter", "atSeconds", "endSeconds", "force", "timeoutMs", "signal"]);
const editKeys = new Set(["atSeconds", "endSeconds", ...audioKeys]);
const maxEdits = 16;
const mp3Rates = [16000, 22050, 24000, 32000, 44100, 48000];
const invalidWav = `Replacement audio must be mono/stereo PCM16 or PCM24 WAV at ${narrationWavRates}`;
const invalidM4a = `Replacement M4A must contain only one zero-start mono/stereo AAC-LC track at ${narrationWavRates}`;

function validateStart(at: unknown): asserts at is number {
  if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || at > 43_200) {
    throw new RangeError("replaceAudio atSeconds must be from 0 to 43200");
  }
}

function validateEnd(end: unknown, at: number | undefined) {
  if (end === undefined) return;
  if (at === undefined) throw new Error("replaceAudio endSeconds (--until) requires atSeconds (--at)");
  if (typeof end !== "number" || !Number.isFinite(end) || end <= at || end > 43_200) {
    throw new RangeError("replaceAudio endSeconds must be greater than atSeconds and at most 43200");
  }
}

/** Also used by the CLI before resolving paths provided by a JSON manifest. */
export function validateAudioEdits(value: unknown): asserts value is readonly AudioReplacementEdit[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > maxEdits) {
    throw new Error("Audio edits must be an array of 1 to " + maxEdits + " entries");
  }
  for (const [i, edit] of value.entries()) {
    if (!edit || typeof edit !== "object" || Array.isArray(edit) || Object.keys(edit).some(k => !editKeys.has(k)) ||
        audioKeys.filter(k => Object.hasOwn(edit, k)).length !== 1 ||
        audioKeys.some(k => Object.hasOwn(edit, k) && (typeof edit[k] !== "string" || !edit[k]))) {
      throw new Error(`Audio edit ${i + 1} requires atSeconds and ${requiredAudio}`);
    }
    validateStart(edit.atSeconds);
    validateEnd(edit.endSeconds, edit.atSeconds);
  }
}

function audioInput(entry: Partial<Record<typeof audioKeys[number], string>> & { atSeconds?: number; endSeconds?: number }) {
  const keys = audioKeys.filter(k => entry[k] !== undefined);
  if (keys.length !== 1) throw new Error("replaceAudio requires " + requiredAudio);
  const key = keys[0]!;
  const format = key === "audioWav" ? "wav" : key === "audioMp3" ? "mp3" : "m4a";
  const path = localAudioPath(entry[key], key, "replaceAudio");
  if (extname(path).toLowerCase() !== "." + format) throw new Error("Replacement audio extension must match its format");
  return { path, format, demuxer: format === "m4a" ? "mov" : format, atSeconds: entry.atSeconds, endSeconds: entry.endSeconds } as const;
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

async function checkAacClock(output: ReadableStream<Uint8Array>, samples: number, label: string) {
  const decoder = new TextDecoder();
  const error = () => new Error(label + " requires a continuous decoded AAC-LC clock");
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
type AudioPatch = SampleRange & { inputFilter: string };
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

function aacSpliceFilter(patches: readonly AudioPatch[], samples: number) {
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
  for (const [i, { start, end, inputFilter }] of patches.entries()) {
    keep(cursor, start);
    filters.push(`[${i + 1}:a:0]${inputFilter}atrim=end_sample=${end - start},${reset}[patch${i}]`);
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
  const { force = false, padShorter = false, atSeconds, endSeconds, edits, chapter, timeoutMs = 120_000, signal } = options;
  if (chapter !== undefined) {
    if (!Number.isInteger(chapter) || chapter < 1 || chapter > 64) {
      throw new RangeError("replaceAudio chapter must be a one-based integer from 1 to 64");
    }
    if (edits !== undefined || atSeconds !== undefined || endSeconds !== undefined || options.padShorter !== undefined) {
      throw new Error("--chapter cannot be combined with --edits, --at, --until or --pad-shorter");
    }
  }
  if (edits !== undefined) {
    if (audioKeys.some(k => options[k] !== undefined) || atSeconds !== undefined || endSeconds !== undefined || options.padShorter !== undefined) {
      throw new Error("--edits cannot be combined with a single replacement, --at, --until or --pad-shorter");
    }
    validateAudioEdits(edits);
  }
  const replacements = (edits ?? [options]).map(audioInput);
  if (atSeconds !== undefined) validateStart(atSeconds);
  validateEnd(endSeconds, atSeconds);
  if (atSeconds !== undefined && padShorter) throw new Error("--at cannot be combined with --pad-shorter");
  const partial = edits !== undefined || atSeconds !== undefined || chapter !== undefined;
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
  const existing = await mp4FileStatus(out);
  if (existing) {
    if (!existing.isFile()) throw new Error("Output must be a regular file");
    if (inputs.some(i => i.dev === existing.dev && i.ino === existing.ino)) throw new Error("Output must differ from both source and replacement inputs");
    if (!force) throw new Error("Output already exists");
  }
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
  const chapters = chapter === undefined ? undefined : chapterManifestFromProbe(source);
  const selectedChapter = chapter === undefined ? undefined : chapters?.[chapter - 1];
  if (chapter !== undefined && !selectedChapter) throw new Error("Source MP4 has no chapter " + chapter);
  const nextChapter = chapter === undefined ? undefined : chapters?.[chapter];
  const inspectReplacement = async ({ path, format, demuxer }: typeof replacements[number]) => {
    const probed = await probe(path, demuxer), audio = probed.streams ?? [], [track] = audio;
    const rate = Number(track?.sample_rate), channels = Number(track?.channels);
    const supportedRate = format === "mp3" ? mp3Rates.includes(rate) : isNarrationWavRate(rate);
    const supportedCodec = format === "wav" ? isNarrationWavCodec(track?.codec_name)
      : track?.codec_name === (format === "mp3" ? "mp3" : "aac");
    if (audio.length !== 1 || track?.codec_type !== "audio" || !supportedCodec ||
        !supportedRate || ![1, 2].includes(channels) || (format !== "mp3" && track.time_base !== `1/${rate}`)) {
      throw new Error(format === "wav" ? invalidWav : format === "m4a" ? invalidM4a
        : "Replacement audio must be one mono/stereo MP3 track at 16, 22.05, 24, 32, 44.1 or 48 kHz, without other streams");
    }
    const sourceSamples = format === "m4a" ? Number(track.duration_ts) : undefined;
    if (sourceSamples !== undefined && (track.profile !== "LC" || Number(track.start_time) !== 0 ||
        Number(probed.format?.start_time) !== 0 || !Number.isSafeInteger(sourceSamples) ||
        sourceSamples <= 0 || sourceSamples > 43_200 * rate)) {
      throw new Error(invalidM4a);
    }
    return { rate, channels, track, sourceSamples };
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
  // The last chapter extends to the last actual AAC sample, not the
  // container duration, which can differ by a fraction of a millisecond.
  const ordered = replacements.map(entry => ({ ...entry,
    start: Math.round((selectedChapter ? selectedChapter.startMs / 1000 : entry.atSeconds ?? 0) * outputRate),
    end: selectedChapter ? (nextChapter ? Math.round(nextChapter.startMs / 1000 * outputRate) : samples)
      : entry.endSeconds === undefined ? undefined : Math.round(entry.endSeconds * outputRate) }))
    .sort((a, b) => a.start - b.start);
  if (partial && ordered.some(e => e.start >= samples)) throw new Error("An edit must start before the end of the audio track");
  if (ordered.some(e => e.end !== undefined && (e.end <= e.start || e.end > samples))) {
    throw new Error("An edit end must be inside the audio track and after its start at the source sample rate");
  }
  const verifyAacClock = (path: string, length: number, label: string) => run(ffprobe, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", "a:0",
    "-show_frames", "-show_entries", "frame=pts,nb_samples:frame_side_data=", "-of", "compact", path,
  ], label + " time verification", remaining(), signal, stdout => checkAacClock(stdout, length, label));
  if (partial) await verifyAacClock(video, samples, "Partial replacement");
  const replacementFormat = `aresample=${outputRate},aformat=sample_fmts=fltp:sample_rates=${outputRate}:channel_layouts=${outputChannels === 1 ? "mono" : "stereo"}`;
  const ranges: AudioPatch[] = [];
  let paddedInterval = false;
  for (const entry of ordered) {
    if (entry.start < (ranges.at(-1)?.end ?? 0)) throw new Error("Audio edits overlap after conversion to the source sample rate");
    const { track, sourceSamples } = whole ?? await inspectReplacement(entry);
    const audioLabel = entry.format.toUpperCase(), available = (entry.end ?? samples) - entry.start;
    const wrongDuration = (observed: number, lowerBound = false) => {
      if (partial) return new Error(`Replacement ${audioLabel} does not fit at ${(entry.start / outputRate).toFixed(3)} s (${(available / outputRate).toFixed(3)} s available)`);
      const detail = entry.format === "mp3" ? `; decoded ${lowerBound ? "at least " : ""}${(observed / outputRate).toFixed(3)} s` : "";
      return new Error(padShorter
        ? `Replacement ${audioLabel} is longer than the MP4 (${duration.toFixed(3)} s${detail}); --pad-shorter does not trim audio`
        : `Replacement ${audioLabel} duration must match the MP4 (${duration.toFixed(3)} s${detail})`);
    };
    const maxSamples = available + (padShorter || partial ? 0 : tolerance);
    if (sourceSamples !== undefined) {
      if (!partial && sourceSamples > maxSamples) throw wrongDuration(sourceSamples);
      await verifyAacClock(entry.path, sourceSamples, "Replacement M4A");
    }
    // The MOV clock excludes priming and tail padding, but the decoder can
    // still produce the padded last frame. Trim before changing sample rates.
    const sourceTrim = sourceSamples === undefined ? "" : `atrim=end_sample=${sourceSamples},`;
    const inputFilter = partial ? sourceTrim + replacementFormat + "," : sourceTrim;
    const originalSamples = !partial && entry.format !== "mp3" ? sourceSamples ?? Number(track.duration_ts) : (await run(ffmpeg, [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file", "-f", entry.demuxer, "-i", entry.path,
      "-map", "0:a:0", ...(partial ? ["-af", inputFilter.slice(0, -1)] : []), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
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
    const end = entry.end ?? entry.start + originalSamples;
    // A shorter take must replace the old tail, not reveal it or move
    // subsequent phrases. Pad only this explicitly bounded interval.
    const pad = entry.end !== undefined && originalSamples < available ? `apad=whole_len=${available},` : "";
    paddedInterval ||= pad !== "";
    ranges.push({ start: entry.start, end, inputFilter: inputFilter + pad });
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
    const primary = ["-hide_banner", "-nostdin", "-v", "error", "-xerror", "-copyts",
      "-protocol_whitelist", "file", "-f", "mov", "-i", video];
    const takes = ordered.flatMap(entry => ["-protocol_whitelist", "file", "-f", entry.demuxer, "-i", entry.path]);
    const splice = partial ? ["-filter_complex", aacSpliceFilter(ranges, samples)] : [];
    const aac = ["-c:a", "aac", "-b:a", outputChannels === 1 ? "96k" : "160k"];
    let audioInputs = [...takes, ...splice], audioSelector = partial ? "[patchedAudio]" : "1:a:0", audioCodec = aac;
    if (paddedInterval) {
      // FFmpeg 8 can stall if the same demuxer supplies copied video and
      // a padded multi-take filter graph. Finish filtered audio first,
      // then copy the encoded AAC exactly once into the final container.
      const patched = join(dir, "patched.m4a");
      await run(ffmpeg, [...primary, ...takes, ...splice, "-map", "[patchedAudio]",
        ...aac, "-f", "mp4", patched], "bounded narration encoding", remaining(), signal, textOutput);
      audioInputs = ["-protocol_whitelist", "file", "-f", "mov", "-i", patched];
      audioSelector = "1:a:0";
      audioCodec = ["-c:a", "copy"];
    }
    await run(ffmpeg, [
      ...primary, ...audioInputs,
      "-map", "0:v:0", "-map", audioSelector, ...selectors.flatMap(selector => ["-map", "0:" + selector]),
      "-map_metadata", "0", "-map_chapters", "0",
      "-c:v", "copy", "-video_track_timescale", String(timeScale), ...audioCodec,
      // Copy the existing timed-text sample description, without an extra muxer-generated bitrate box.
      ...(captions.length ? ["-c:s", "copy", "-write_btrt", "0", ...subtitleDispositions] : []),
      // The MP3 stream clock can start above zero even after FFmpeg handles
      // priming. Timestamp its decoded samples from the first output sample.
      ...(!partial ? ["-af", `${ranges[0]!.inputFilter}${format !== "wav" ? "asetpts=N/SR/TB," : ""}apad=whole_len=${samples},atrim=end_sample=${samples}`] : []),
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
        Number(outAudio.sample_rate) !== outputRate || ((format !== "wav" || partial) && Number(outAudio.start_time) !== 0) ||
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
    const after = await Promise.all(paths.map(mp4FileStatus));
    if (after.some((st, i) => !sameFileRevision(inputs[i]!, st))) {
      throw new Error("A source or replacement input changed between inspection and muxing");
    }
    if (partial) remaining();
    await publishStagedMp4(staged, out, existing, signal);
    const replacedRanges = ranges.map(({ start, end }) => ({ startSeconds: start / outputRate, endSeconds: end / outputRate }));
    return { outputLocation: out, videoPackets: actual[0]!.count, durationSeconds: duration,
      audioSampleRate: outputRate, audioChannels: outputChannels, chapterCount: result.chapters?.length ?? 0,
      ...(edits !== undefined ? { replacedRanges } : partial ? { replacedRange: replacedRanges[0]! } : {}) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
