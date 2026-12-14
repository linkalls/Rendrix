import type { BigIntStats } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { mp4FileStatus, publishStagedMp4, sameFileRevision } from "./publish-mp4";
import { maxCaptionBytes, readCaptionFile } from "./preview-captions";
import { retimeCaptions, writeCutSrt, type RetimeCaptionsOptions } from "./retime-captions";
import { addMp4CaptionTracks, maxCaptionTracks, normalizedCaptions } from "./set-mp4-chapters";

export type RenderCaptionTrack = Readonly<{
  /** Local UTF-8 SRT/WebVTT, on the original composition clock before cuts. */
  file: string;
  /** Three lowercase ISO 639-2 letters. */
  language: string;
}>;

export type RenderedCaptionTrack = Readonly<{ language: string; cueCount: number }>;

type Request = {
  captionTrack?: RenderCaptionTrack;
  captionTracks?: readonly RenderCaptionTrack[];
  out: string;
  metadata?: Readonly<Record<string, string>>;
  audioCodec?: string;
  separateAudioTo?: string;
  stills?: string;
  rawFrames?: string;
  signal?: AbortSignal;
  overwrite?: boolean;
  timeoutMs?: number;
};

function checkTrack(track: RenderCaptionTrack) {
  if (!track || typeof track !== "object" || Array.isArray(track) ||
      Object.keys(track).some(key => key !== "file" && key !== "language") ||
      typeof track.file !== "string" || !track.file.trim() || track.file.includes("://") || track.file.includes("\0") ||
      track.file.startsWith("//") || track.file.startsWith("\\\\") ||
      typeof track.language !== "string" || !/^[a-z]{3}$/u.test(track.language)) {
    throw new Error("A rendered captionTrack requires one local SRT/WebVTT file and an ISO 639-2 language such as jpn");
  }
}
export function validateRenderCaptionTrack(options: Request) {
  const { captionTrack, captionTracks } = options;
  if (captionTrack !== undefined && captionTracks !== undefined) {
    throw new Error("Choose either captionTrack or captionTracks");
  }
  if (captionTrack === undefined && captionTracks === undefined) return;
  if (captionTracks !== undefined) {
    if (!Array.isArray(captionTracks) || !captionTracks.length || captionTracks.length > maxCaptionTracks) {
      throw new Error("Rendered captionTracks requires 1 to 16 tracks");
    }
    // Iterate by index so a sparse array cannot skip validation.
    for (let i = 0; i < captionTracks.length; i++) checkTrack(captionTracks[i]!);
  } else checkTrack(captionTrack!);
  if (extname(options.out).toLowerCase() !== ".mp4" || (options.audioCodec !== undefined && options.audioCodec !== "aac")) {
    throw new Error("Embedded render captions require MP4 video with AAC audio or no audio");
  }
  // There is one final publication transaction, and no side media file is
  // exposed before its late subtitle verification has succeeded.
  if (options.separateAudioTo !== undefined || options.stills !== undefined || options.rawFrames !== undefined ||
      (options.metadata && Object.keys(options.metadata).length)) {
    throw new Error("Embedded render captions cannot be combined with separate audio, frame exports or custom MP4 tags");
  }
}

export async function prepareMp4CaptionRender(options: Request, timeline: RetimeCaptionsOptions) {
  validateRenderCaptionTrack(options);
  const { captionTrack, captionTracks, signal, timeoutMs } = options;
  const tracks = captionTracks ?? (captionTrack === undefined ? [] : [captionTrack]);
  if (!tracks.length) return;
  signal?.throwIfAborted();
  const out = resolve(options.out);
  const prior = await mp4FileStatus(out);
  if (prior && (!prior.isFile() || options.overwrite === false)) {
    throw new Error("Captioned render output already exists or is not a regular file: " + out);
  }
  const prepared: Array<RenderedCaptionTrack & { file: string; sourceStatus: BigIntStats; srt: string }> = [];
  for (const [index, track] of tracks.entries()) {
    const file = resolve(track.file);
    const language = track.language;
    const sourceStatus = await stat(file, { bigint: true });
    if (prior?.dev === sourceStatus.dev && prior.ino === sourceStatus.ino) {
      throw new Error("Captioned render output must differ from the captions file");
    }
    const cut = retimeCaptions(await readCaptionFile(file, signal, "Render captions"), timeline);
    if (!cut.cues.length) {
      throw new Error("No captions are inside the retained render frames" +
        (captionTracks ? " for track " + (index + 1) + " (" + language + ")" : ""));
    }
    const cues = normalizedCaptions(cut.cues, Math.round(cut.frames * 1000 / cut.fps));
    const srt = writeCutSrt(cues);
    if (Buffer.byteLength(srt) > maxCaptionBytes) throw new Error("Retimed render captions exceed 1 MiB");
    prepared.push({ file, sourceStatus, srt, language, cueCount: cues.length });
  }
  const summaries: readonly RenderedCaptionTrack[] = prepared.map(({ language, cueCount }) => ({ language, cueCount }));
  return async function renderAndEmbed<T>(renderNative: (out: string) => Promise<T>) {
    await mkdir(dirname(out), { recursive: true });
    const scratch = await mkdtemp(join(dirname(out), ".rendrix-render-captions-"));
    try {
      const video = join(scratch, "video.mp4"), staged = join(scratch, "captioned.mp4");
      const sidecars = [];
      for (const [index, track] of prepared.entries()) {
        const captionsFile = join(scratch, "captions-" + index + ".srt");
        await writeFile(captionsFile, track.srt, { encoding: "utf8", signal });
        sidecars.push({ captionsFile, language: track.language });
      }
      const rendered = await renderNative(video);
      await addMp4CaptionTracks({ input: video, outputLocation: staged, tracks: sidecars, signal, timeoutMs });
      for (const { file, sourceStatus } of prepared) {
        if (!sameFileRevision(sourceStatus, await stat(file, { bigint: true }).catch(() => null))) {
          throw new Error("Caption file changed during rendering");
        }
      }
      await publishStagedMp4(staged, out, prior, signal);
      return captionTracks
        ? { rendered, out, embeddedCaptionTracks: summaries }
        : { rendered, out, embeddedCaptions: summaries[0]! };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };
}
