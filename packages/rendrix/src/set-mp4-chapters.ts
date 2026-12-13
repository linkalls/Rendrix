import { link, lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { localAudioPath, runAudioCommand as run, textOutput } from "./audio-command";
import { chapterMetadata, chapterProbeEntries, isMp4ChapterTrack, resolveMp4Chapters, verifyMp4Chapters,
  type ProbedMp4Chapter } from "./mp4-chapters";

export type TimedMp4Chapter = Readonly<{ startMs: number; title: string }>;
export type SetMp4ChaptersOptions = {
  input: string;
  outputLocation: string;
  /** Millisecond starts on the existing MP4 clock; [] removes all chapters. */
  chapters: readonly TimedMp4Chapter[];
  force?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
};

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

function timedChapters(value: unknown, durationMs: number) {
  if (!Array.isArray(value) || value.length > 64) throw new Error("Use a chapter array of up to 64 { startMs, title } entries");
  const frames = value.map((entry, i) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        !Object.hasOwn(entry, "startMs") || !Object.hasOwn(entry, "title") ||
        Object.keys(entry).some(key => key !== "startMs" && key !== "title")) {
      throw new Error("Invalid chapter " + (i + 1) + ": expected { startMs, title }");
    }
    return { startFrame: entry.startMs, title: entry.title };
  });
  try { return resolveMp4Chapters(frames, durationMs, "MP4"); }
  catch (cause) {
    throw new Error(String((cause as Error).message).replaceAll("startFrame", "startMs")
      .replace("within the output frames", "before the end of the MP4"), { cause });
  }
}

function videoAndAudio(meta: Probe) {
  const streams = meta.streams ?? [];
  const videos = streams.filter(t => t.codec_type === "video");
  const audios = streams.filter(t => t.codec_type === "audio");
  const picture = videos[0], audio = audios[0];
  if (videos.length !== 1 || !picture || !pictureCodecs.has(String(picture.codec_name)) ||
      (picture.disposition as { attached_pic?: number } | undefined)?.attached_pic === 1 ||
      Number(picture.start_time) !== 0 || Number(meta.format?.start_time) !== 0 ||
      audios.length > 1 || (audio && (audio.codec_name !== "aac" || Number(audio.start_time) !== 0)) ||
      streams.some(t => t.codec_type !== "video" && t.codec_type !== "audio" &&
        !(meta.chapters?.length && isMp4ChapterTrack(t)))) {
    throw new Error("Expected a zero-start MP4 with one H.264, HEVC or AV1 video, optional AAC audio and no other media tracks");
  }
  return { picture, audio };
}

function sameTrack(a: Track, b: Track) {
  return streamFields.split(",").every(key => a[key] === b[key]) &&
    JSON.stringify(a.disposition ?? {}) === JSON.stringify(b.disposition ?? {}) &&
    JSON.stringify(a.side_data_list ?? []) === JSON.stringify(b.side_data_list ?? []);
}

function isMissing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }

/** Remux replacement chapters, then verify A/V packet bytes and timestamps before publishing. */
export async function setMp4Chapters(options: SetMp4ChaptersOptions) {
  for (const key of Object.keys(options)) if (!optionKeys.has(key)) throw new Error("Unsupported setMp4Chapters option: " + key);
  const input = localAudioPath(options.input, "input", "setMp4Chapters");
  const outputLocation = localAudioPath(options.outputLocation, "outputLocation", "setMp4Chapters");
  if (extname(input).toLowerCase() !== ".mp4" || extname(outputLocation).toLowerCase() !== ".mp4") {
    throw new Error("setMp4Chapters requires MP4 input and output");
  }
  const { force = false, timeoutMs = 120_000, signal } = options;
  if (typeof force !== "boolean" || (signal !== undefined && !(signal instanceof AbortSignal))) {
    throw new TypeError("Invalid setMp4Chapters force or signal");
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError("Invalid setMp4Chapters timeoutMs");
  }
  signal?.throwIfAborted();
  if (input === outputLocation) throw new Error("Chapter output must differ from the input");
  const sourceStatus = await lstat(input);
  if (!sourceStatus.isFile()) throw new Error("MP4 source must be a regular file");
  const existing = await lstat(outputLocation).catch(error => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (existing) {
    if (!existing.isFile()) throw new Error("Output must be a regular file");
    if (existing.dev === sourceStatus.dev && existing.ino === sourceStatus.ino) {
      throw new Error("Chapter output must differ from the input");
    }
    if (!force) throw new Error("Output already exists");
  }
  const prober = process.env.RENDRIX_FFPROBE || "ffprobe";
  const probe = async (path: string): Promise<Probe> => JSON.parse((await run(prober, [
    "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-show_data_hash", "sha256",
    "-show_entries", "format=start_time,duration:stream=" + streamFields +
       ":stream_disposition:stream_side_data=rotation:" + chapterProbeEntries,
    "-of", "json", path,
  ], "MP4 chapter inspection", timeoutMs, signal, textOutput)).stdout);
  const source = await probe(input), { picture, audio } = videoAndAudio(source);
  const durationSeconds = Number(source.format?.duration);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 43_200) {
    throw new Error("MP4 duration is invalid or exceeds 12 hours");
  }
  // Floor the chapter track end to milliseconds so it does not extend the media container.
  const durationMs = Math.floor(durationSeconds * 1000 + 1e-7);
  const chapters = timedChapters(options.chapters, durationMs);
  const timescale = Number(/^1\/(\d+)$/u.exec(String(picture.time_base))?.[1]);
  if (!Number.isSafeInteger(timescale) || timescale < 1 || timescale > 2_147_483_647) {
    throw new Error("Unsupported video time base");
  }
  const tracks = audio ? ["v:0", "a:0"] : ["v:0"];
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
  const work = await mkdtemp(join(parent, ".rendrix-set-chapters-"));
  const staged = join(work, "chapters.mp4");
  try {
    const ffmeta = join(work, "chapters.txt");
    if (chapters.length) await writeFile(ffmeta, chapterMetadata(chapters, 1000, durationMs), "utf8");
    await run(process.env.RENDRIX_FFMPEG || "ffmpeg", [
      "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-copyts",
      "-protocol_whitelist", "file", "-f", "mov", "-i", input,
      ...(chapters.length ? ["-protocol_whitelist", "file", "-f", "ffmetadata", "-i", ffmeta] : []),
      "-map", "0:v:0", ...(audio ? ["-map", "0:a:0"] : []),
      "-map_metadata", "0", "-map_chapters", chapters.length ? "1" : "-1",
      "-c", "copy", "-video_track_timescale", String(timescale), "-movflags", "+faststart", "-f", "mp4", staged,
    ], "MP4 chapter remux", timeoutMs, signal, textOutput);
    const result = await probe(staged), patched = videoAndAudio(result);
    if (!sameTrack(picture, patched.picture) || Boolean(audio) !== Boolean(patched.audio) ||
        (audio && !sameTrack(audio, patched.audio!)) || result.format?.duration !== source.format?.duration) {
      throw new Error("Chapter remux changed a media track or its duration");
    }
    verifyMp4Chapters(chapters, result.chapters ?? [], 1000, durationMs, .00101, "Chapter remux");
    const after = await fingerprints(staged);
    if (before.some((packet, i) => packet.count !== after[i]?.count || packet.sha256 !== after[i]?.sha256)) {
      throw new Error("Chapter remux changed video or audio packets, timing, or padding");
    }
    signal?.throwIfAborted();
    if (force) await rename(staged, outputLocation);
    else await link(staged, outputLocation);
    return { outputLocation, chapterCount: chapters.length, durationSeconds,
      videoPackets: before[0]!.count, audioPackets: before[1]?.count ?? 0 };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
