import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { localAudioPath, runAudioCommand as run, textOutput } from "./audio-command";
import { chapterMetadata, chapterProbeEntries, isMp4ChapterTrack, mp4ChapterDurationMs, resolveTimedMp4Chapters, verifyMp4Chapters,
  type ProbedMp4Chapter, type TimedMp4Chapter } from "./mp4-chapters";

import { readCaptionFile } from "./preview-captions";
import { mp4FileStatus, publishStagedMp4, sameFileRevision } from "./publish-mp4";
import { parseSrt, type Subtitle } from "./timeline";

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
export type AddMp4CaptionsOptions = Mp4EditOptions & {
  /** One absolute local UTF-8 .srt or .vtt path on the existing MP4 clock. */
  captionsFile: string;
  /** Three lower-case ISO 639-2 letters, e.g. "jpn". Default "und". */
  language?: string;
  /** Preserve existing selectable mov_text tracks and add one after them. */
  append?: boolean;
};
type Edit =
  | { kind: "chapters"; chapters: readonly TimedMp4Chapter[] }
  | { kind: "captions"; captionsFile: string; language: string; append: boolean };
type Track = Record<string, unknown>;
type Probe = {
  format?: { start_time?: string; duration?: string };
  streams?: Track[];
  chapters?: ProbedMp4Chapter[];
};
const optionKeys = new Set(["input", "outputLocation", "chapters", "force", "signal", "timeoutMs"]);
const pictureCodecs = new Set(["h264", "hevc", "av1"]);
const streamFields = "codec_type,codec_name,codec_tag_string,time_base,start_time,duration_ts," +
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
  const picture = videos[0], audio = audios[0];
  if (videos.length !== 1 || !picture || !pictureCodecs.has(String(picture.codec_name)) ||
      (picture.disposition as { attached_pic?: number } | undefined)?.attached_pic === 1 ||
      Number(picture.start_time) !== 0 || Number(meta.format?.start_time) !== 0 ||
      audios.length > 1 || (audio && (audio.codec_name !== "aac" || Number(audio.start_time) !== 0)) ||
      streams.some(t => t.codec_type !== "video" && t.codec_type !== "audio" &&
        !(allowCaptions && t.codec_type === "subtitle" && t.codec_name === "mov_text") &&
        !(meta.chapters?.length && isMp4ChapterTrack(t)))) {
    throw new Error("Expected a zero-start MP4 with one H.264, HEVC or AV1 video, optional AAC audio, " +
      (allowCaptions ? "optional mov_text subtitles and " : "") + "no other media tracks");
  }
  return { picture, audio, captions };
}

function sameTrack(a: Track, b: Track) {
  return streamFields.split(",").every(key => a[key] === b[key]) &&
    JSON.stringify(a.tags ?? {}) === JSON.stringify(b.tags ?? {}) &&
    JSON.stringify(a.disposition ?? {}) === JSON.stringify(b.disposition ?? {}) &&
    JSON.stringify(a.side_data_list ?? []) === JSON.stringify(b.side_data_list ?? []);
}

/** Remux replacement chapters, verifying existing media and mov_text tracks before publishing. */
export async function setMp4Chapters(options: SetMp4ChaptersOptions) {
  for (const key of Object.keys(options)) if (!optionKeys.has(key)) throw new Error("Unsupported setMp4Chapters option: " + key);
  const { captionCount: _captionCount, ...result } = await editMp4(options, { kind: "chapters", chapters: options.chapters });
  return result;
}

/** Add one selectable text track, without re-encoding the picture or sound. */
export async function addMp4Captions(options: AddMp4CaptionsOptions) {
  for (const key of Object.keys(options)) {
    if (key === "chapters" || !(optionKeys.has(key) || ["captionsFile", "language", "append"].includes(key))) {
      throw new Error("Unsupported addMp4Captions option: " + key);
    }
  }
  const language = options.language === undefined ? "und" : options.language;
  if (typeof language !== "string" || !/^[a-z]{3}$/u.test(language)) {
    throw new Error("Caption language must be a three-letter ISO 639-2 code, e.g. jpn");
  }
  const { append = false } = options;
  if (typeof append !== "boolean") throw new TypeError("Invalid addMp4Captions append option");
  const captionsFile = localAudioPath(options.captionsFile, "captionsFile", "addMp4Captions");
  return editMp4(options, { kind: "captions", captionsFile, language, append });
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

async function editMp4(options: Mp4EditOptions, edit: Edit) {
  const operation = edit.kind === "chapters" ? "setMp4Chapters" : "addMp4Captions";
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
  if (edit.kind === "captions" && outputLocation === edit.captionsFile) {
    throw new Error("Output must differ from the captions file");
  }
  const captionsStatus = edit.kind === "captions" ? await stat(edit.captionsFile, { bigint: true }) : undefined;
  if (captionsStatus && existing?.dev === captionsStatus.dev && existing.ino === captionsStatus.ino) {
    throw new Error("Output must differ from the captions file");
  }
  const prober = process.env.RENDRIX_FFPROBE || "ffprobe";
  const probe = async (path: string): Promise<Probe> => JSON.parse((await run(prober, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-show_data_hash", "sha256",
    "-show_entries", "format=start_time,duration:stream=" + streamFields +
       ":stream_tags=language,handler_name,title:stream_disposition:stream_side_data=rotation:" + chapterProbeEntries,
    "-of", "json", path,
  ], "MP4 inspection", timeoutMs, signal, textOutput)).stdout);
  const source = await probe(input);
  const { picture, audio, captions } = editTracks(source, edit.kind === "chapters" || edit.append);
  const newCaptionIndex = captions.length;
  if (edit.kind === "captions" && newCaptionIndex >= 16) throw new Error("MP4 supports at most 16 subtitle tracks for add-captions");
  const durationSeconds = Number(source.format?.duration);
  const durationMs = mp4ChapterDurationMs(durationSeconds);
  const chapters = edit.kind === "chapters" ? resolveTimedMp4Chapters(edit.chapters, durationMs) : [];
  const cues = edit.kind === "captions"
    ? normalizedCaptions(await readCaptionFile(edit.captionsFile, signal, "MP4 captions"), durationMs)
    : [];
  const encoder = process.env.RENDRIX_FFMPEG || "ffmpeg";
  const timescale = Number(/^1\/(\d+)$/u.exec(String(picture.time_base))?.[1]);
  if (!Number.isSafeInteger(timescale) || timescale < 1 || timescale > 2_147_483_647) {
    throw new Error("Unsupported video time base");
  }
  const captionSelectors = captions.map((_, i) => "s:" + i);
  const tracks = ["v:0", ...(audio ? ["a:0"] : []), ...captionSelectors];
  // Without explicit dispositions ffmpeg can mark the first track default when none is authored.
  const captionDispositions = captions.flatMap((caption, i) => ["-disposition:s:" + i,
    Object.entries(caption.disposition ?? {}).filter(([, enabled]) => enabled === 1)
      .map(([name]) => name).join("+") || "0"]);
  const fingerprints = (path: string) => Promise.all(tracks.map(async stream => (await run(prober, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-select_streams", stream,
    "-show_packets", "-show_data_hash", "sha256",
    "-show_entries", "packet=pts,dts,duration,data_hash:packet_side_data=side_data_type,skip_samples,discard_padding",
    "-of", "compact=p=0:nk=0", path,
  ], "MP4 packet verification", timeoutMs, signal, packetDigest)).stdout));
  const before = await fingerprints(input);
  if (before.some(value => !value.count)) throw new Error("MP4 contains an empty media track");
  const parent = dirname(outputLocation);
  await mkdir(parent, { recursive: true });
  signal?.throwIfAborted();
  const work = await mkdtemp(join(parent, edit.kind === "chapters" ? ".rendrix-set-chapters-" : ".rendrix-add-captions-"));
  const staged = join(work, "output.mp4");
  try {
    const ffmeta = join(work, "chapters.txt");
    const srt = join(work, "captions.srt");
    if (chapters.length) await writeFile(ffmeta, chapterMetadata(chapters, 1000, durationMs), "utf8");
    if (cues.length) await writeFile(srt, srtText(cues), "utf8");
    await run(encoder, [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-copyts",
      "-protocol_whitelist", "file", "-f", "mov", "-i", input,
      ...(chapters.length ? ["-protocol_whitelist", "file", "-f", "ffmetadata", "-i", ffmeta] : []),
      ...(edit.kind === "captions" ? ["-protocol_whitelist", "file", "-f", "srt", "-i", srt] : []),
      "-map", "0:v:0", ...(audio ? ["-map", "0:a:0"] : []),
      ...captionSelectors.flatMap(selector => ["-map", "0:" + selector]),
      ...(edit.kind === "captions" ? ["-map", "1:s:0"] : []),
      "-map_metadata", "0", "-map_chapters", edit.kind === "captions" ? "0" : chapters.length ? "1" : "-1",
      "-c", "copy",
      ...captionDispositions,
      // mov_text extradata already contains the author's tx3g extensions; don't append a second bitrate box.
      ...(captions.length ? ["-write_btrt", "0"] : []),
      ...(edit.kind === "captions" ? [
        "-c:s:" + newCaptionIndex, "mov_text", "-metadata:s:s:" + newCaptionIndex, "language=" + edit.language,
        ...(newCaptionIndex ? ["-disposition:s:" + newCaptionIndex, "0"] : []),
      ] : []),
      "-video_track_timescale", String(timescale), "-movflags", "+faststart", "-f", "mp4", staged,
    ], "MP4 " + edit.kind + " remux", timeoutMs, signal, textOutput);
    const result = await probe(staged), patched = editTracks(result, true);
    if (!sameTrack(picture, patched.picture) || Boolean(audio) !== Boolean(patched.audio) ||
        (audio && !sameTrack(audio, patched.audio!)) || result.format?.duration !== source.format?.duration) {
      throw new Error("MP4 remux changed a media track or its duration");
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
      const track = subtitles[newCaptionIndex];
      if (subtitles.length !== newCaptionIndex + 1 ||
          (track?.tags as { language?: string } | undefined)?.language !== edit.language ||
          (newCaptionIndex > 0 && (track?.disposition as { default?: number } | undefined)?.default !== 0)) {
        throw new Error("Caption remux did not write the requested selectable subtitle track");
      }
      if (captions.some((caption, i) => !sameTrack(caption, subtitles[i]!))) {
        throw new Error("Caption remux changed an existing subtitle track or its metadata");
      }
      const decoded = (await run(encoder, [
        "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-i", staged,
        "-map", "0:s:" + newCaptionIndex, "-c:s", "srt", "-f", "srt", "pipe:1",
      ], "MP4 caption verification", timeoutMs, signal, textOutput)).stdout;
      if (JSON.stringify(parseSrt(decoded)) !== JSON.stringify(cues)) {
        throw new Error("Caption remux did not preserve all subtitle text and millisecond times");
      }
    }
    const after = await fingerprints(staged);
    if (before.some((packet, i) => packet.count !== after[i]?.count || packet.sha256 !== after[i]?.sha256)) {
      throw new Error("MP4 remux changed media packets, timing, or padding");
    }
    signal?.throwIfAborted();
    if (!sameFileRevision(sourceStatus, await mp4FileStatus(input))) {
      throw new Error("Source MP4 changed during editing");
    }
    if (edit.kind === "captions" && captionsStatus) {
      const current = await stat(edit.captionsFile, { bigint: true }).catch(() => null);
      if (!sameFileRevision(captionsStatus, current)) throw new Error("Caption file changed during editing");
    }
    await publishStagedMp4(staged, outputLocation, existing, signal);
    return { outputLocation, chapterCount: result.chapters?.length ?? 0, captionCount: cues.length, durationSeconds,
      videoPackets: before[0]!.count, audioPackets: before[1]?.count ?? 0 };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
