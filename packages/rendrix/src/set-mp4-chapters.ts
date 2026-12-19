import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { localAudioPath, runAudioCommand as run, textOutput } from "./audio-command";
import { chapterMetadata, chapterProbeEntries, isMp4ChapterTrack, mp4ChapterDurationMs, resolveTimedMp4Chapters, verifyMp4Chapters,
  type ProbedMp4Chapter, type TimedMp4Chapter } from "./mp4-chapters";

import { readCaptionFile } from "./preview-captions";
import { mp4FileStatus, publishStagedMp4, sameFileRevision } from "./publish-mp4";
import { parseSrt, type Subtitle } from "./timeline";
import { cropCaptionInterval } from "./retime-captions";

export type { TimedMp4Chapter } from "./mp4-chapters";
type Mp4EditOptions = {
  input: string;
  outputLocation: string;
  force?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type SetMp4ChaptersOptions = Mp4EditOptions & {
  /** Millisecond starts on the existing MP4 clock; [] removes all chapters. */
  chapters: readonly TimedMp4Chapter[];
};
export type Mp4CaptionInput = Readonly<{
  /** One absolute local UTF-8 .srt or .vtt path on the existing MP4 clock. */
  captionsFile: string;
  /** Three lower-case ISO 639-2 letters, e.g. "jpn". Default "und". */
  language?: string;
}>;
export type AddMp4CaptionsOptions = Mp4EditOptions & Mp4CaptionInput & {
  /** Preserve existing selectable mov_text tracks and add one after them. */
  append?: boolean;
  /** Replace the zero-based mov_text track in place in the stream order. */
  replaceTrack?: number;
  /** Replace the unique mov_text track with this existing language tag. */
  replaceLanguage?: string;
  /** Delay (positive) or advance (negative) the new subtitles in integer milliseconds. */
  offsetMs?: number;
};
export type AddMp4CaptionTracksOptions = Mp4EditOptions & {
  tracks: readonly Mp4CaptionInput[];
  append?: boolean;
};
type CheckedCaptionInput = { captionsFile: string; language: string; inheritLanguage: boolean };
type RemoveTrackSelector =
  | { /** Zero-based selectable mov_text track, or "all". */ track: number | "all"; language?: never }
  | { track?: never; /** Unique existing mov_text language tag. */ language: string };
export type RemoveMp4CaptionsOptions = Mp4EditOptions & RemoveTrackSelector;
export type RemoveMp4AudioOptions = Mp4EditOptions & RemoveTrackSelector;
type DefaultTrackSelector =
  | { track: number; language?: never }
  | { track?: never; language: string };
export type SetDefaultMp4CaptionOptions = Mp4EditOptions & DefaultTrackSelector;
export type SetDefaultMp4AudioOptions = Mp4EditOptions & DefaultTrackSelector;
export type AddMp4AudioOptions = Mp4EditOptions & { audioFile: string; language?: string; name?: string };
type Edit =
  | { kind: "add-audio"; audioFile: string; language: string; name?: string }
  | ({ kind: "default-caption" | "default-audio" } & DefaultTrackSelector)
  | ({ kind: "remove-captions" | "remove-audio" } & RemoveTrackSelector)
  | { kind: "chapters"; chapters: readonly TimedMp4Chapter[] }
  | { kind: "captions"; tracks: readonly CheckedCaptionInput[]; append: boolean; replaceTrack?: number; replaceLanguage?: string; offsetMs?: number };
export const maxCaptionTracks = 16;
const maxEditAudioTracks = 16;
type Track = Record<string, unknown>;
type Probe = {
  format?: { start_time?: string; duration?: string };
  streams?: Track[];
  chapters?: ProbedMp4Chapter[];
};
const optionKeys = new Set(["input", "outputLocation", "chapters", "force", "signal", "timeoutMs"]);
const pictureCodecs = new Set(["h264", "hevc", "av1"]);
const streamFields = "codec_type,codec_name,profile,codec_tag_string,time_base,start_time,duration_ts," +
  "width,height,sample_aspect_ratio,color_space,color_range,color_transfer,color_primaries," +
  "sample_rate,channels,channel_layout,extradata_hash";

async function packetDigest(stdout: ReadableStream<Uint8Array>) {
  const digest = new Bun.CryptoHasher("sha256"), dec = new TextDecoder();
  let pending = "", count = 0;
  const add = (line: string) => {
    const row = line.replace(/\r$/u, "");
    if (row.length > 4096 ||
        !/(?:^|\|)pts=-?\d+(?:\||$)/u.test(row) ||
        !/(?:^|\|)dts=-?\d+(?:\||$)/u.test(row) ||
        !/(?:^|\|)data_hash=SHA256:[a-f\d]{64}(?:\||$)/iu.test(row)) {
      throw new Error("Unexpected MP4 packet fingerprint");
    }
    // Include AAC priming/padding as well as compressed bytes and packet clocks.
    digest.update(row + "\n");
    count++;
  };
  for await (const chunk of stdout) {
    const rows = (pending + dec.decode(chunk, { stream: true })).split("\n");
    pending = rows.pop()!;
    if (pending.length > 4096) throw new Error("MP4 packet fingerprint exceeds 4096 characters");
    for (const row of rows) add(row);
  }
  pending += dec.decode();
  if (pending) add(pending);
  return { count, sha256: digest.digest("hex") };
}

function editTracks(meta: Probe, allowCaptions: boolean) {
  const streams = meta.streams ?? [];
  const videos = streams.filter(t => t.codec_type === "video");
  const audios = streams.filter(t => t.codec_type === "audio");
  const captions = streams.filter(t => t.codec_type === "subtitle");
  const picture = videos[0];
  if (videos.length !== 1 || !picture || !pictureCodecs.has(String(picture.codec_name)) ||
      (picture.disposition as { attached_pic?: number } | undefined)?.attached_pic === 1 ||
      Number(picture.start_time) !== 0 || Number(meta.format?.start_time) !== 0 ||
      audios.length > maxEditAudioTracks || audios.some(audio => audio.codec_name !== "aac" || Number(audio.start_time) !== 0) ||
      streams.some(t => t.codec_type !== "video" && t.codec_type !== "audio" &&
        !(allowCaptions && t.codec_type === "subtitle" && t.codec_name === "mov_text") &&
        !(meta.chapters?.length && isMp4ChapterTrack(t)))) {
    throw new Error("Expected a zero-start MP4 with one H.264, HEVC or AV1 video, up to " + maxEditAudioTracks + " AAC audio tracks, " +
      (allowCaptions ? "optional mov_text subtitles and " : "") + "no other media tracks");
  }
  return { picture, audios, captions };
}

function sameTrack(a: Track, b: Track) {
  return streamFields.split(",").every(key => a[key] === b[key]) &&
    JSON.stringify(a.tags ?? {}) === JSON.stringify(b.tags ?? {}) &&
    JSON.stringify(a.disposition ?? {}) === JSON.stringify(b.disposition ?? {}) &&
    JSON.stringify(a.side_data_list ?? []) === JSON.stringify(b.side_data_list ?? []);
}

/** Remove selectable text tracks without touching the encoded media or chapters. */
export function removeMp4Captions(options: RemoveMp4CaptionsOptions) {
  return removeMp4Tracks(options, "remove-captions");
}

/** Remove AAC tracks from a copy while keeping video, captions and chapters. */
export function removeMp4Audio(options: RemoveMp4AudioOptions) {
  return removeMp4Tracks(options, "remove-audio");
}

async function removeMp4Tracks(options: Mp4EditOptions & RemoveTrackSelector, kind: "remove-captions" | "remove-audio") {
  const operation = kind === "remove-audio" ? "removeMp4Audio" : "removeMp4Captions";
  const medium = kind === "remove-audio" ? "audio" : "subtitle";
  const { track, language } = options;
  for (const key of Object.keys(options)) if (key !== "track" && key !== "language" && (key === "chapters" || !optionKeys.has(key))) {
    throw new Error("Unsupported " + operation + " option: " + key);
  }
  if ((track === undefined) === (language === undefined)) {
    throw new Error("Choose an explicit " + medium + " track or a language, not both");
  }
  if (language !== undefined && (typeof language !== "string" || !/^[a-z]{3}$/iu.test(language))) {
    throw new Error("language must be a three-letter MP4 tag, e.g. jpn or eng");
  }
  if (track !== undefined && track !== "all" && (!Number.isSafeInteger(track) || track < 0)) {
    throw new RangeError("Expected a zero-based " + medium + " track or all");
  }
  const selector = track !== undefined ? { track } : { language: language!.toLowerCase() };
  const { captionCount: _captionCount, ...result } = await editMp4(options, { kind, ...selector });
  return result;
}

/** Append an already encoded, full-length AAC-LC M4A without changing existing tracks. */
export async function addMp4Audio(options: AddMp4AudioOptions) {
  for (const key of Object.keys(options)) if (key === "chapters" ||
      (!optionKeys.has(key) && !["audioFile", "language", "name"].includes(key))) {
    throw new Error("Unsupported addMp4Audio option: " + key);
  }
  const { language = "und", name } = options;
  const audioFile = localAudioPath(options.audioFile, "audioFile", "addMp4Audio");
  if (extname(audioFile).toLowerCase() !== ".m4a") throw new Error("addMp4Audio requires a local .m4a input");
  if (typeof language !== "string" || !/^[a-z]{3}$/u.test(language)) throw new Error("Audio language must be a three-letter ISO 639-2 code, e.g. jpn");
  if (name !== undefined && (typeof name !== "string" || !name.trim() ||
      /\p{Cc}/u.test(name) || [...name].length > 100)) throw new Error("Audio name must be plain text, at most 100 characters");
  const { captionCount: _captionCount, ...result } = await editMp4(options, { kind: "add-audio", audioFile, language, name });
  return result;
}

function sameEncodedDuration(a: Track, b: Track) {
  const ticks = (t: Track) => {
    const duration = String(t.duration_ts), scale = /^1\/(\d+)$/u.exec(String(t.time_base))?.[1];
    if (!/^\d+$/u.test(duration) || !scale || !Number.isSafeInteger(Number(duration)) || Number(duration) <= 0 ||
        !Number.isSafeInteger(Number(scale)) || Number(scale) <= 0) return null;
    return { duration: BigInt(duration), scale: BigInt(scale) };
  };
  const x = ticks(a), y = ticks(b);
  return !!x && !!y && x.duration * y.scale === y.duration * x.scale;
}

/** Change only the default subtitle disposition, keeping every track in place. */
export function setDefaultMp4Caption(options: SetDefaultMp4CaptionOptions) {
  return setDefaultMp4Track(options, "default-caption");
}

/** Change only the default audio disposition, keeping every track in place. */
export function setDefaultMp4Audio(options: SetDefaultMp4AudioOptions) {
  return setDefaultMp4Track(options, "default-audio");
}

async function setDefaultMp4Track(options: Mp4EditOptions & DefaultTrackSelector, kind: "default-caption" | "default-audio") {
  const medium = kind === "default-audio" ? "audio" : "subtitle";
  const operation = kind === "default-audio" ? "setDefaultMp4Audio" : "setDefaultMp4Caption";
  for (const key of Object.keys(options)) if (key !== "track" && key !== "language" && (key === "chapters" || !optionKeys.has(key))) {
    throw new Error("Unsupported " + operation + " option: " + key);
  }
  const { track, language } = options;
  if ((track === undefined) === (language === undefined)) throw new Error("Choose a " + medium + " track or a language, not both");
  if (track !== undefined && (!Number.isSafeInteger(track) || track < 0)) throw new RangeError("Expected a zero-based " + medium + " track");
  if (language !== undefined && (typeof language !== "string" || !/^[a-z]{3}$/iu.test(language))) {
    throw new Error("language must be a three-letter MP4 tag, e.g. jpn or eng");
  }
  const selector = track !== undefined ? { track } : { language: language!.toLowerCase() };
  const { captionCount: _captionCount, defaultTrack, ...result } = await editMp4(options, { kind, ...selector });
  return { ...result, defaultTrack: defaultTrack! };
}

/** Remux replacement chapters, verifying existing media and mov_text tracks before publishing. */
export async function setMp4Chapters(options: SetMp4ChaptersOptions) {
  for (const key of Object.keys(options)) if (!optionKeys.has(key)) throw new Error("Unsupported setMp4Chapters option: " + key);
  const { captionCount: _captionCount, ...result } = await editMp4(options, { kind: "chapters", chapters: options.chapters });
  return result;
}

function checkedCaptionInput(track: Mp4CaptionInput, label: string): CheckedCaptionInput {
  const language = track.language === undefined ? "und" : track.language;
  if (typeof language !== "string" || !/^[a-z]{3}$/u.test(language)) {
    throw new Error("Caption language must be a three-letter ISO 639-2 code, e.g. jpn");
  }
  return { captionsFile: localAudioPath(track.captionsFile, "captionsFile", label), language, inheritLanguage: track.language === undefined };
}

/** Validate the manifest shape. Its caller still decides how to resolve local paths. */
export function validateMp4CaptionTracks(value: unknown): asserts value is readonly Mp4CaptionInput[] {
  if (!Array.isArray(value) || !value.length || value.length > maxCaptionTracks) {
    throw new Error("Caption track manifest requires 1 to 16 tracks");
  }
  for (const [i, track] of value.entries()) {
    if (!track || typeof track !== "object" || Array.isArray(track) ||
        Object.keys(track).some(key => key !== "captionsFile" && key !== "language") ||
        typeof track.captionsFile !== "string" || !track.captionsFile.trim() ||
        (track.language !== undefined && (typeof track.language !== "string" || !/^[a-z]{3}$/u.test(track.language)))) {
      throw new Error("Caption track " + (i + 1) + " requires captionsFile and an optional ISO 639-2 language");
    }
  }
}

/** Add one selectable text track, without re-encoding the picture or sound. */
export async function addMp4Captions(options: AddMp4CaptionsOptions) {
  for (const key of Object.keys(options)) {
    if (key === "chapters" || !(optionKeys.has(key) || ["captionsFile", "language", "append", "replaceTrack", "replaceLanguage", "offsetMs"].includes(key))) {
      throw new Error("Unsupported addMp4Captions option: " + key);
    }
  }
  const { append = false, replaceTrack, replaceLanguage, offsetMs } = options;
  if (offsetMs !== undefined && (!Number.isSafeInteger(offsetMs) || Math.abs(offsetMs) > 86_400_000)) {
    throw new RangeError("Caption offsetMs must be an integer from -86400000 to 86400000");
  }
  if (replaceTrack !== undefined && (!Number.isSafeInteger(replaceTrack) || replaceTrack < 0 || replaceTrack >= maxCaptionTracks)) {
    throw new RangeError("replaceTrack must be a zero-based subtitle index from 0 to 15");
  }
  if (replaceLanguage !== undefined && (typeof replaceLanguage !== "string" || !/^[a-z]{3}$/iu.test(replaceLanguage))) {
    throw new Error("replaceLanguage must be a three-letter MP4 tag, e.g. jpn or eng");
  }
  if (replaceTrack !== undefined && replaceLanguage !== undefined) {
    throw new Error("Choose either --replace-track or --replace-language, not both");
  }
  if (append && (replaceTrack !== undefined || replaceLanguage !== undefined)) {
    throw new Error("Cannot append and replace a subtitle track together");
  }
  if (typeof append !== "boolean") throw new TypeError("Invalid addMp4Captions append option");
  const track = checkedCaptionInput(options, "addMp4Captions");
  return editMp4(options, { kind: "captions", tracks: [track], append, replaceTrack, replaceLanguage: replaceLanguage?.toLowerCase(), offsetMs });
}

/** Add several selectable tracks in one verified remux, in this order. */
export function addMp4CaptionTracks(options: AddMp4CaptionTracksOptions) {
  return addMp4CaptionTracksOnMovieClock(options);
}

// Internal: a caller that created the input can preserve its sub-millisecond chapter clock.
export async function addMp4CaptionTracksOnMovieClock(options: AddMp4CaptionTracksOptions, movieTimescale?: number) {
  for (const key of Object.keys(options)) {
    if (key === "chapters" || !(optionKeys.has(key) || key === "tracks" || key === "append")) {
      throw new Error("Unsupported addMp4CaptionTracks option: " + key);
    }
  }
  const { append = false } = options;
  if (typeof append !== "boolean") throw new TypeError("Invalid addMp4CaptionTracks append option");
  validateMp4CaptionTracks(options.tracks);
  const tracks = options.tracks.map(track => checkedCaptionInput(track, "addMp4CaptionTracks"));
  return { ...await editMp4(options, { kind: "captions", tracks, append }, movieTimescale), tracksAdded: tracks.length };
}

export function normalizedCaptions(cues: Subtitle[], durationMs: number) {
  const sorted = cues.toSorted((a, b) => a.startMs - b.startMs);
  let last = 0;
  for (const [i, cue] of sorted.entries()) {
    if (cue.startMs < last || cue.endMs > durationMs) {
      throw new Error("Caption " + (i + 1) + " must not overlap another cue or run past the MP4");
    }
    if (!cue.text.trim() || /[<>{}\u0000-\u0009\u000b-\u001f\u007f]/u.test(cue.text) ||
        cue.text.split("\n").some(line => line !== line.trim()) ||
        Buffer.byteLength(cue.text, "utf8") > 4096 || /\\[Nnh]/u.test(cue.text)) {
      throw new Error("Caption " + (i + 1) + " must be plain text, at most 4096 UTF-8 bytes, without markup, controls or line-edge spacing");
    }
    last = cue.endMs;
  }
  return sorted;
}

function srtText(cues: readonly Subtitle[]) {
  const clock = (ms: number) => {
    const pad = (n: number) => String(n).padStart(2, "0");
    return pad(Math.floor(ms / 3600000)) + ":" + pad(Math.floor(ms / 60000) % 60) + ":" +
      pad(Math.floor(ms / 1000) % 60) + "," + String(ms % 1000).padStart(3, "0");
  };
  return cues.map((cue, i) => (i + 1) + "\n" + clock(cue.startMs) + " --> " + clock(cue.endMs) +
    "\n" + cue.text + "\n\n").join("");
}

async function editMp4(options: Mp4EditOptions, edit: Edit, movieTimescale?: number) {
  const operation = edit.kind === "chapters" ? "setMp4Chapters" : edit.kind === "captions" ? "addMp4Captions" :
    edit.kind === "add-audio" ? "addMp4Audio" : edit.kind === "default-caption" ? "setDefaultMp4Caption" : edit.kind === "default-audio" ? "setDefaultMp4Audio" :
      edit.kind === "remove-audio" ? "removeMp4Audio" : "removeMp4Captions";
  const input = localAudioPath(options.input, "input", operation);
  const outputLocation = localAudioPath(options.outputLocation, "outputLocation", operation);
  if (extname(input).toLowerCase() !== ".mp4" || extname(outputLocation).toLowerCase() !== ".mp4") {
    throw new Error(operation + " requires MP4 input and output");
  }
  const { force = false, timeoutMs = 120_000, signal } = options;
  if (typeof force !== "boolean" || (signal !== undefined && !(signal instanceof AbortSignal))) {
    throw new TypeError("Invalid " + operation + " force or signal");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Invalid " + operation + " timeoutMs");
  }
  signal?.throwIfAborted();
  if (input === outputLocation) throw new Error(operation + " output must differ from the input");
  const sourceStatus = await mp4FileStatus(input);
  if (!sourceStatus?.isFile()) throw new Error("MP4 source must be a regular file");
  const existing = await mp4FileStatus(outputLocation);
  if (existing) {
    if (!existing.isFile()) throw new Error("Output must be a regular file");
    if (existing.dev === sourceStatus.dev && existing.ino === sourceStatus.ino) {
      throw new Error(operation + " output must differ from the input");
    }
    if (!force) throw new Error("Output already exists");
  }
  const inputs = edit.kind === "captions" ? await Promise.all(edit.tracks.map(async track => {
    if (outputLocation === track.captionsFile) throw new Error("Output must differ from the captions file");
    const status = await stat(track.captionsFile, { bigint: true });
    if (existing?.dev === status.dev && existing.ino === status.ino) {
      throw new Error("Output must differ from the captions file");
    }
    return { ...track, status };
  })) : [];
  const altStatus = edit.kind === "add-audio" ? await mp4FileStatus(edit.audioFile) : null;
  if (edit.kind === "add-audio") {
    if (!altStatus?.isFile()) throw new Error("M4A source must be a regular file");
    if (outputLocation === edit.audioFile || (existing?.dev === altStatus.dev && existing.ino === altStatus.ino)) {
      throw new Error("MP4 output must differ from the M4A input");
    }
  }
  const prober = process.env.RENDRIX_FFPROBE || "ffprobe";
  const probe = async (path: string): Promise<Probe> => JSON.parse((await run(prober, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-show_data_hash", "sha256",
    "-show_entries", "format=start_time,duration:stream=" + streamFields +
       ":stream_tags=language,handler_name,title:stream_disposition:stream_side_data=rotation:" + chapterProbeEntries,
    "-of", "json", path,
  ], "MP4 inspection", timeoutMs, signal, textOutput)).stdout);
  const source = await probe(input);
  let replacing = edit.kind === "captions" ? edit.replaceTrack : undefined;
  const byLanguage = edit.kind === "captions" ? edit.replaceLanguage
    : edit.kind === "remove-captions" || edit.kind === "default-caption" ? edit.language : undefined;
  let removing = edit.kind === "remove-captions" ? edit.track : undefined;
  let newDefault = edit.kind === "default-caption" ? edit.track : undefined;
  const { picture, audios, captions } = editTracks(source,
    edit.kind !== "captions" || edit.append || replacing !== undefined || byLanguage !== undefined);
  let alternate: Track | undefined;
  if (edit.kind === "add-audio") {
    if (audios.length >= maxEditAudioTracks) throw new Error("MP4 supports at most 16 audio tracks for add-audio");
    const take = await probe(edit.audioFile);
    alternate = take.streams?.[0];
    if (take.streams?.length !== 1 || !alternate || alternate.codec_type !== "audio" ||
        alternate.codec_name !== "aac" || alternate.profile !== "LC" || Number(alternate.start_time) !== 0 ||
        Number(take.format?.start_time) !== 0 || (take.chapters?.length ?? 0) !== 0 ||
        !sameEncodedDuration(picture, alternate)) {
      throw new Error("Expected one zero-start AAC-LC M4A track with the exact video duration, and no other tracks or chapters");
    }
  }
  if (byLanguage !== undefined) {
    const matches = captions.flatMap((caption, index) =>
      (caption.tags as { language?: string } | undefined)?.language === byLanguage ? [index] : []);
    if (!matches.length) throw new Error("No selectable subtitle track tagged " + byLanguage);
    if (matches.length > 1) {
      throw new Error("Multiple subtitle tracks tagged " + byLanguage + " (" + matches.join(", ") +
        "); choose one with " + (edit.kind === "captions" ? "--replace-track" : "--track"));
    }
    if (edit.kind === "remove-captions") removing = matches[0]!;
    else if (edit.kind === "default-caption") newDefault = matches[0]!;
    else replacing = matches[0]!;
  }
  let defaultAudio: number | undefined, removingAudio: number | "all" | undefined;
  if (edit.kind === "default-audio" || edit.kind === "remove-audio") {
    let selected = edit.track;
    if (selected === undefined) {
      const matches = audios.flatMap((audio, index) =>
        (audio.tags as { language?: string } | undefined)?.language === edit.language ? [index] : []);
      if (!matches.length) throw new Error("No audio track tagged " + edit.language);
      if (matches.length > 1) throw new Error("Multiple audio tracks tagged " + edit.language + " (" +
        matches.join(", ") + "); choose one with --track");
      selected = matches[0]!;
    }
    if (selected === "all" && !audios.length) throw new Error("No audio tracks to remove");
    if (typeof selected === "number" && !audios[selected]) throw new Error("Audio track " + selected + " does not exist");
    if (edit.kind === "remove-audio") removingAudio = selected;
    else if (typeof selected === "number") defaultAudio = selected;
  }
  const keptAudio = audios.flatMap((track, sourceIndex) =>
    removingAudio === "all" || removingAudio === sourceIndex ? [] : [{ track, sourceIndex }]);
  const isDefault = (track: Track | undefined) =>
    (track?.disposition as { default?: number } | undefined)?.default === 1;
  const promoteFirstAudio = typeof removingAudio === "number" && isDefault(audios[removingAudio]) &&
    !keptAudio.some(({ track }) => isDefault(track));
  const expectedAudios = keptAudio.map(({ track, sourceIndex }, i) => {
    const flag = defaultAudio !== undefined ? Number(sourceIndex === defaultAudio)
      : promoteFirstAudio && i === 0 ? 1 : undefined;
    return flag === undefined ? track : { ...track, disposition: { ...track.disposition as object, default: flag } };
  });
  const replaced = replacing === undefined ? undefined : captions[replacing];
  if (replacing !== undefined && !replaced) throw new Error("Subtitle track " + replacing + " does not exist");
  const newCaptionIndex = replacing ?? captions.length;
  if (removing === "all" && !captions.length) throw new Error("No selectable subtitle tracks to remove");
  if (typeof removing === "number" && !captions[removing]) {
    throw new Error("Subtitle track " + removing + " does not exist");
  }
  if (newDefault !== undefined && !captions[newDefault]) throw new Error("Subtitle track " + newDefault + " does not exist");
  const kept = captions.flatMap((caption, i) => removing === "all" || removing === i ? [] : [{ caption, sourceIndex: i }]);
  const surviving = kept.flatMap((item, outputIndex) => item.sourceIndex === replacing ? [] : [{ ...item, outputIndex }]);
  const finalCaptionCount = surviving.length + inputs.length;
  if (edit.kind === "captions" && finalCaptionCount > maxCaptionTracks) {
    throw new Error("MP4 supports at most 16 subtitle tracks for add-captions");
  }
  const durationSeconds = Number(source.format?.duration);
  const durationMs = mp4ChapterDurationMs(durationSeconds);
  const chapters = edit.kind === "chapters" ? resolveTimedMp4Chapters(edit.chapters, durationMs) : [];
  const newCaptions = [];
  for (const track of inputs) {
    const inherited = (replaced?.tags as { language?: string } | undefined)?.language;
    const language = track.inheritLanguage && inherited && /^[a-z]{3}$/u.test(inherited)
      ? inherited : track.language;
    const cues = await readCaptionFile(track.captionsFile, signal, "MP4 captions");
    const offset = edit.kind === "captions" ? edit.offsetMs ?? 0 : 0;
    const shifted = offset === 0 ? normalizedCaptions(cues, durationMs) :
      cropCaptionInterval(normalizedCaptions(cues, Infinity).map(cue => ({
        ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset,
      })), 0, durationMs);
    if (offset !== 0 && shifted.length === 0) throw new Error("Caption offset leaves no cues within the MP4");
    newCaptions.push({ ...track, language, cues: shifted });
  }
  const encoder = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const timescale = Number(/^1\/(\d+)$/u.exec(String(picture.time_base))?.[1]);
  if (!Number.isSafeInteger(timescale) || timescale < 1 || timescale > 2_147_483_647) {
    throw new Error("Unsupported video time base");
  }
  const mediaSelectors = ["v:0", ...keptAudio.map(({ sourceIndex }) => "a:" + sourceIndex)];
  // Without explicit dispositions ffmpeg can mark the first track default when none is authored.
  const disposition = (track: Track) => Object.entries(track.disposition ?? {})
    .filter(([, enabled]) => enabled === 1).map(([name]) => name).join("+") || "0";
  // The MP4 muxer enables a remaining alternate subtitle when all are disabled.
  // Define that case explicitly when deleting the only default.
  const promoteFirst = typeof removing === "number" && isDefault(captions[removing]) &&
    surviving.length > 0 && !surviving.some(({ caption }) => isDefault(caption));
  const expectedSurvivors = surviving.map(item => {
    const flag = newDefault !== undefined ? Number(item.outputIndex === newDefault)
      : promoteFirst && item.outputIndex === 0 ? 1 : undefined;
    return flag === undefined ? item
      : { ...item, caption: { ...item.caption, disposition: { ...item.caption.disposition as object, default: flag } } };
  });
  const captionDispositions = expectedSurvivors.flatMap(({ caption, outputIndex }) =>
    ["-disposition:s:" + outputIndex, disposition(caption)]);
  const fingerprints = (path: string, tracks: string[]) => Promise.all(tracks.map(async stream => (await run(prober, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", stream,
    "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=side_data_type,skip_samples,discard_padding",
    "-of", "compact=p=0:nk=0", path,
  ], "MP4 packet verification", timeoutMs, signal, packetDigest)).stdout));
  const before = await fingerprints(input, [...mediaSelectors, ...surviving.map(({ sourceIndex }) => "s:" + sourceIndex)]);
  if (before.some(value => !value.count)) throw new Error("MP4 contains an empty media track");
  const altBefore = edit.kind === "add-audio" ? (await fingerprints(edit.audioFile, ["a:0"]))[0] : undefined;
  if (edit.kind === "add-audio" && !altBefore?.count) throw new Error("M4A contains no audio packets");
  const parent = dirname(outputLocation);
  await mkdir(parent, { recursive: true });
  signal?.throwIfAborted();
  const work = await mkdtemp(join(parent, edit.kind === "chapters" ? ".rendrix-set-chapters-" : ".rendrix-add-captions-"));
  const staged = join(work, "output.mp4");
  try {
    const ffmeta = join(work, "chapters.txt");
    if (chapters.length) await writeFile(ffmeta, chapterMetadata(chapters, 1000, durationMs), "utf8");
    const sidecars = await Promise.all(newCaptions.map(async (track, i) => {
      const path = join(work, "captions-" + i + ".srt");
      await writeFile(path, srtText(track.cues), { encoding: "utf8", signal });
      return path;
    }));
    await run(encoder, [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-copyts",
      "-protocol_whitelist", "file", "-f", "mov", "-i", input,
      ...(chapters.length ? ["-protocol_whitelist", "file", "-f", "ffmetadata", "-i", ffmeta] : []),
      ...(edit.kind === "add-audio" ? ["-protocol_whitelist", "file", "-f", "mov", "-i", edit.audioFile] : []),
      ...sidecars.flatMap(path => ["-protocol_whitelist", "file", "-f", "srt", "-i", path]),
      ...mediaSelectors.flatMap(selector => ["-map", "0:" + selector]),
      ...(edit.kind === "add-audio" ? ["-map", "1:a:0"] : []),
      ...kept.flatMap(({ sourceIndex }) => ["-map", sourceIndex === replacing ? "1:s:0" : "0:s:" + sourceIndex]),
      ...(replaced ? [] : sidecars.flatMap((_, i) => ["-map", (i + 1) + ":s:0"])),
      "-map_metadata", "0", "-map_chapters", edit.kind !== "chapters" ? "0" : chapters.length ? "1" : "-1",
      "-c", "copy",
      ...expectedAudios.flatMap((track, i) => ["-disposition:a:" + i, disposition(track)]),
      ...(edit.kind === "add-audio" ? [
        "-disposition:a:" + audios.length, audios.length ? "0" : "default",
        "-metadata:s:a:" + audios.length, "language=" + edit.language,
        ...(edit.name === undefined ? [] : ["-metadata:s:a:" + audios.length, "handler_name=" + edit.name]),
      ] : []),
      ...captionDispositions,
      // mov_text extradata already contains the author's tx3g extensions; don't append a second bitrate box.
      ...(captions.length ? ["-write_btrt", "0"] : []),
      ...newCaptions.flatMap(({ language }, i) => {
        const index = newCaptionIndex + i;
        return ["-c:s:" + index, "mov_text", "-metadata:s:s:" + index, "language=" + language,
          "-disposition:s:" + index, replaced ? disposition(replaced) : index === 0 ? "default" : "0"];
      }),
      "-video_track_timescale", String(timescale),
      ...(movieTimescale === undefined ? [] : ["-movie_timescale", String(movieTimescale)]),
      "-movflags", "+faststart", "-f", "mp4", staged,
    ], "MP4 " + edit.kind + " remux", timeoutMs, signal, textOutput);
    const result = await probe(staged), patched = editTracks(result, true);
    if (!sameTrack(picture, patched.picture) || keptAudio.length + Number(!!alternate) !== patched.audios.length ||
        expectedAudios.some((audio, i) => !sameTrack(audio, patched.audios[i]!)) || result.format?.duration !== source.format?.duration) {
      throw new Error("MP4 remux changed a media track or its duration");
    }
    if (edit.kind === "add-audio" && alternate) {
      const track = patched.audios[audios.length]!;
      const tags = track.tags as { language?: string; handler_name?: string } | undefined;
      if (!streamFields.split(",").every(key => alternate[key] === track[key]) ||
          tags?.language !== edit.language || (edit.name !== undefined && tags?.handler_name !== edit.name) ||
          Number((track.disposition as { default?: number } | undefined)?.default) !== Number(audios.length === 0)) {
        throw new Error("MP4 remux changed the added AAC format, duration or requested metadata");
      }
      const [copied] = await fingerprints(staged, ["a:" + audios.length]);
      if (!copied || copied.count !== altBefore?.count || copied.sha256 !== altBefore.sha256) {
        throw new Error("MP4 remux changed the new AAC packets, timing, or padding");
      }
    }
    if (edit.kind === "chapters") {
      if (patched.captions.length !== captions.length || captions.some((track, i) => !sameTrack(track, patched.captions[i]!))) {
        throw new Error("Chapter remux changed a subtitle track or its metadata");
      }
      verifyMp4Chapters(chapters, result.chapters ?? [], 1000, durationMs, .00101, "Chapter remux");
    } else {
      if (JSON.stringify(source.chapters ?? []) !== JSON.stringify(result.chapters ?? [])) {
        throw new Error("Caption remux changed existing chapters");
      }
      const subtitles = patched.captions;
      if (subtitles.length !== finalCaptionCount) {
        throw new Error("Caption remux did not write all requested selectable subtitle tracks");
      }
      if (expectedSurvivors.some(({ caption, outputIndex }) => !sameTrack(caption, subtitles[outputIndex]!))) {
        throw new Error("Caption remux changed an existing subtitle track or its metadata");
      }
      for (const [i, { language, cues }] of newCaptions.entries()) {
        const index = newCaptionIndex + i;
        const track = subtitles[index];
        if ((track?.tags as { language?: string } | undefined)?.language !== language ||
            (replaced ? !track || disposition(track) !== disposition(replaced) :
              (track?.disposition as { default?: number } | undefined)?.default !== Number(index === 0))) {
          throw new Error("Caption remux did not write the requested selectable subtitle track " + index);
        }
        const decoded = (await run(encoder, [
          "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-i", staged,
          "-map", "0:s:" + index, "-c:s", "srt", "-f", "srt", "pipe:1",
        ], "MP4 caption verification", timeoutMs, signal, textOutput)).stdout;
        if (JSON.stringify(parseSrt(decoded)) !== JSON.stringify(cues)) {
          throw new Error("Caption remux did not preserve all subtitle text and millisecond times in track " + index);
        }
      }
    }
    const after = await fingerprints(staged, ["v:0", ...keptAudio.map((_, i) => "a:" + i), ...surviving.map(({ outputIndex }) => "s:" + outputIndex)]);
    if (before.some((packet, i) => packet.count !== after[i]?.count || packet.sha256 !== after[i]?.sha256)) {
      throw new Error("MP4 remux changed media packets, timing, or padding");
    }
    signal?.throwIfAborted();
    if (!sameFileRevision(sourceStatus, await mp4FileStatus(input))) {
      throw new Error("Source MP4 changed during editing");
    }
    for (const { captionsFile, status } of inputs) {
      const current = await stat(captionsFile, { bigint: true }).catch(() => null);
      if (!sameFileRevision(status, current)) throw new Error("Caption file changed during editing");
    }
    if (edit.kind === "add-audio" && (!altStatus || !sameFileRevision(altStatus, await mp4FileStatus(edit.audioFile)))) {
      throw new Error("M4A input changed during editing");
    }
    await publishStagedMp4(staged, outputLocation, existing, signal);
    return { outputLocation, chapterCount: result.chapters?.length ?? 0, captionCount: newCaptions.reduce((total, track) => total + track.cues.length, 0), durationSeconds,
      videoPackets: before[0]!.count, audioPackets: before.slice(1, mediaSelectors.length).reduce((count, packet) => count + packet.count, 0),
      ...(alternate ? { addedTrack: audios.length } : {}),
      ...(removingAudio !== undefined ? { removedTracks: audios.length - keptAudio.length } : {}),
      ...((defaultAudio ?? newDefault) === undefined ? {} : { defaultTrack: defaultAudio ?? newDefault }) };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
