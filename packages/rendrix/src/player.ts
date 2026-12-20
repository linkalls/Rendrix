import { createElement, type ComponentType } from "react";
import { createHash } from "node:crypto";
import { copyFile, link, lstat, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PlayerProps } from "./preview-player";
import { createPreviewController } from "./preview-controller";
import { existingMp4PageBody, maxReviewWavMs, snapshotPageBody } from "./preview-snapshot-page";
import { maxCaptionBytes, previewCaptionCues, readPreviewCaptions } from "./preview-captions";
import { extractMp4Captions, listMp4CaptionTracks } from "./extract-mp4-captions";
import { extractAudio, listAudioTracks } from "./extract-audio";
import { extractMp4Chapters } from "./extract-mp4-chapters";
import { writePlainWebVtt } from "./webvtt-text";
import type { Subtitle } from "./timeline";
import { resolveMp4Chapters, type Mp4Chapter } from "./mp4-chapters";
import { normalizeFrameRanges } from "./frame-range";
import { cropCaptionInterval, retimeCaptions, writeCutSrt } from "./retime-captions";
import { addMp4Captions, addMp4CaptionTracks } from "./set-mp4-chapters";
import { render, renderLoadedComponent, renderLoadedComponentStill, renderStill, withHostPreviewSession, type PreviewSessionOptions, type RenderOptions } from "./render";

export { createPreviewController, type PreviewOutcome, type PreviewSnapshot } from "./preview-controller";

export type PreviewPlayer = ReturnType<typeof createPreviewController<Uint8Array>> & {
  readonly durationInFrames: number;
  readonly fps: number;
};

// Keep generic muxer labels out of the menu. The page escapes all label text.
function reviewTrackLabel(value: string | null | undefined): string {
  const label = value?.trim();
  return label && !/^(?:SoundHandler|SubtitleHandler|TextHandler)$/iu.test(label)
    ? " · " + Array.from(label).slice(0, 100).join("") : "";
}

/**
 * Run a host-side scrubber inside one native preview session. The handle closes
 * when the callback finishes. This is not a browser Player or a playback clock.
 */
export async function withPreviewPlayer<T>(
  options: PreviewSessionOptions,
  use: (player: PreviewPlayer) => Promise<T>,
): Promise<T> {
  return withHostPreviewSession(options, async session => {
    const scratch = session.buffered ? null : await mkdtemp(join(tmpdir(), "rendrix-player-"));
    const path = scratch === null ? null : join(scratch, "frame.png");
    try {
      const controller = createPreviewController<Uint8Array>(session.durationInFrames, async (frame, signal) => {
        signal.throwIfAborted();
        if (path === null) {
          const { buffer } = await session.seekBuffer(frame);
          signal.throwIfAborted();
          return buffer;
        }
        await rm(path, { force: true });
        signal.throwIfAborted();
        await session.seek({ frame, out: path });
        return readFile(path, { signal });
      });
      try {
        return await use(Object.freeze({ ...controller, durationInFrames: session.durationInFrames, fps: session.fps }));
      } finally {
        await controller.dispose();
      }
    } finally {
      if (scratch !== null) await rm(scratch, { recursive: true, force: true });
    }
  });
}


export type PreviewServerOptions = PreviewSessionOptions &
  Pick<RenderOptions, "audioWav" | "audioTracks" | "sourceNarration" | "startFrame" | "endFrame" | "frameRanges" | "chapters" | "sourceChapters"> & {
    audio?: boolean;
    /** Local UTF-8 SRT/WebVTT on the untrimmed composition clock. */
    captionsFile?: string;
    /** Source-clock captions in manifest order. Switch sidecars without regenerating the MP4. */
    subtitleTracks?: Readonly<{
      tracks: readonly Readonly<{ captionsFile: string; language?: string }>[];
      initial: number;
    }>;
    /** Keep the verified H.264 snapshot at a new local MP4 path. */
    saveMp4?: string;
    /** Store one selectable subtitle track in the saved and served MP4. */
    embedCaptionsLanguage?: string;
    /** Zero-based authored frame; changes the starting position, not the range. */
    initialFrame?: number;
    /** Start with the preview loop enabled, without auto-playing. */
    initialLoop?: boolean;
  };

type PreviewSite = { readonly url: URL };
type PreviewRoute = (route: string, request: Request) => Response | Promise<Response>;

async function withLoopbackSite<T>(serve: PreviewRoute, use: (preview: PreviewSite) => Promise<T>): Promise<T> {
  const prefix = "/" + crypto.randomUUID() + "/";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, host) {
      const pathname = new URL(request.url).pathname;
      if (!pathname.startsWith(prefix)) return new Response(null, { status: 404 });
      const route = pathname.slice(prefix.length);
      if (route.startsWith("source-frame/") || route === "section.wav") host.timeout(request, 0);
      return serve(route, request);
    },
  });
  try {
    return await use({ url: new URL(prefix, server.url) });
  } finally {
    await server.stop(true);
  }
}

function previewPage(body: string) {
  return new Response('<!doctype html><html><head><meta charset="utf-8"><title>Rendrix preview</title></head>' +
    '<body><main id="preview">' + body + '</main></body></html>',
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

function serveMp4(file: Bun.BunFile, request: Request) {
  const headers = new Headers({ "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  const size = file.size;
  const range = request.method === "GET" ? request.headers.get("Range") : null;
  if (range === null) {
    headers.set("Content-Length", String(size));
    return new Response(request.method === "HEAD" ? null : file, { headers });
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const invalid = () => {
    headers.set("Content-Range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  };
  if (!match || (!match[1] && !match[2])) return invalid();
  const suffix = match[1] === "";
  const first = Number(match[1]);
  const last = match[2] === "" ? size - 1 : Number(match[2]);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) return invalid();
  const start = suffix ? Math.max(0, size - last) : first;
  const end = suffix ? size - 1 : Math.min(last, size - 1);
  if (start >= size || end < start) return invalid();
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(file.slice(start, end + 1, "video/mp4"), { status: 206, headers });
}

export type Mp4ReviewOptions = {
  input: string;
  /** Optional local SRT or VTT already on this exact file's media clock. */
  captionsFile?: string;
  /** Zero-based mov_text track to display, or the initial track with embeddedCaptions. */
  embeddedCaptionTrack?: number;
  /** Unique three-letter language tag among selectable mov_text tracks. */
  embeddedCaptionLanguage?: string;
  /** Enable in-page selection of local mov_text tracks (FFmpeg and FFprobe). */
  embeddedCaptions?: boolean;
  /** Load editable zero-start MP4 chapter metadata with FFprobe. */
  embeddedChapters?: boolean;
  /** Open paused at the start of this one-based embedded chapter and prepare its range. */
  initialChapter?: number;
  signal?: AbortSignal;
};

function reviewTimeRange(url: string) {
  const params = new URL(url).searchParams;
  const bound = (key: string) => {
    const values = params.getAll(key);
    return values.length === 1 && /^\d{1,12}$/u.test(values[0]!) ? Number(values[0]) : NaN;
  };
  const start = bound("startMs"), end = bound("endMs");
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && end > start ? { start, end } : null;
}

/** Review an already-rendered MP4 without starting the native engine. */
export async function withMp4Review<T>(options: Mp4ReviewOptions, use: (site: PreviewSite) => Promise<T>): Promise<T> {
  const { input, captionsFile, embeddedCaptionTrack, embeddedCaptionLanguage,
    embeddedCaptions = false, embeddedChapters = false, initialChapter, signal } = options;
  signal?.throwIfAborted();
  if (typeof input !== "string" || input.includes("://") || input.includes("\0") ||
      input.startsWith("//") || input.startsWith("\\\\") || extname(input).toLowerCase() !== ".mp4") {
    throw new Error("Review requires a local MP4 path");
  }
  if (embeddedCaptionLanguage !== undefined && (typeof embeddedCaptionLanguage !== "string" ||
      !/^[a-z]{3}$/iu.test(embeddedCaptionLanguage))) {
    throw new Error("--caption-language must be a three-letter MP4 tag, e.g. jpn or eng");
  }
  if (embeddedCaptionLanguage !== undefined && embeddedCaptionTrack !== undefined) {
    throw new Error("Review accepts either --caption-track or --caption-language, not both");
  }
  if (captionsFile !== undefined && (embeddedCaptionTrack !== undefined || embeddedCaptionLanguage !== undefined)) {
    throw new Error("Review accepts either --captions or an embedded subtitle selector, not both");
  }
  if (captionsFile !== undefined && embeddedCaptions) {
    throw new Error("Review accepts either --captions or --embedded-captions, not both");
  }
  if (typeof embeddedCaptions !== "boolean") throw new TypeError("Review embeddedCaptions must be a boolean");
  if (typeof embeddedChapters !== "boolean") throw new TypeError("Review embeddedChapters must be a boolean");
  if (initialChapter !== undefined && (!Number.isSafeInteger(initialChapter) || initialChapter < 1 || initialChapter > 64)) {
    throw new RangeError("Review initialChapter must be a one-based integer from 1 to 64");
  }
  const loadChapters = embeddedChapters || initialChapter !== undefined;
  const path = resolve(input);
  const actual = await lstat(path, { bigint: true });
  if (!actual.isFile() || actual.size === 0n || actual.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Review requires a nonempty regular MP4 file");
  }
  const chapters = loadChapters ? await extractMp4Chapters({ input: path, signal }) : [];
  if (loadChapters && !chapters.length) throw new Error("Review MP4 has no embedded chapters");
  if (initialChapter !== undefined && !chapters[initialChapter - 1]) {
    throw new Error("Review MP4 has no chapter " + initialChapter);
  }
  async function extract(track: number) {
    const { cues } = await extractMp4Captions({ input: path, track, signal });
    if (!cues.length) throw new Error("Embedded subtitle track has no timed cues");
    cues.sort((a, b) => a.startMs - b.startMs);
    const vtt = writePlainWebVtt(cues);
    if (Buffer.byteLength(vtt) > maxCaptionBytes) {
      throw new Error("Review embedded subtitles must fit within 1 MiB of plain WebVTT");
    }
    return { cues, vtt };
  }
  const tracks = embeddedCaptions || embeddedCaptionLanguage !== undefined
    ? (await listMp4CaptionTracks({ input: path, signal })).filter(track => track.codec === "mov_text") : [];
  const language = embeddedCaptionLanguage?.toLowerCase();
  let selectedTrack = embeddedCaptionTrack;
  if (language !== undefined) {
    const matches = tracks.filter(track => track.language === language);
    if (!matches.length) throw new Error("MP4 has no selectable mov_text subtitle track tagged " + language);
    if (matches.length > 1) {
      throw new Error("MP4 has multiple mov_text subtitle tracks tagged " + language +
        " (" + matches.map(track => track.track).join(", ") + "); choose one with --caption-track");
    }
    selectedTrack = matches[0]!.track;
  }
  const initial = embeddedCaptions
    ? (selectedTrack === undefined ? tracks.find(track => track.isDefault) ?? tracks[0]
      : tracks.find(track => track.track === selectedTrack))
    : undefined;
  if (embeddedCaptions && !initial) {
    throw new Error(selectedTrack === undefined ? "MP4 has no selectable mov_text subtitle tracks"
      : "MP4 has no selectable mov_text subtitle track " + selectedTrack);
  }
  const fixed = selectedTrack !== undefined && !embeddedCaptions ? await extract(selectedTrack)
    : captionsFile === undefined ? undefined : await readPreviewCaptions(captionsFile, signal).then(cues => {
      cues.sort((a, b) => a.startMs - b.startMs);
      return { cues, vtt: writePlainWebVtt(cues) };
    });
  // Only the initial track is extracted before startup. Keep a small cache
  // across the browser's independent VTT and search-data requests.
  const cached = new Map<number, Awaited<ReturnType<typeof extract>>>();
  const pending = new Map<number, Promise<Awaited<ReturnType<typeof extract>>>>();
  if (initial) cached.set(initial.track, await extract(initial.track));
  // Track discovery is optional: FFprobe must not become a prerequisite to playback.
  const audioTracks = await listAudioTracks(path, 2_000, signal).then(
    tracks => tracks.filter(track => track.audioStreamIndex <= 1023), () => undefined);
  const body = existingMp4PageBody(fixed !== undefined, chapters, initial && {
    tracks: tracks.map(track => ({
      value: track.track,
      label: (track.language ?? "Unknown language") + " (#" + track.track + ")" +
        reviewTrackLabel(track.handlerName) + (track.isForced ? " (forced)" : ""),
    })),
    initial: initial.track,
  }, audioTracks?.map(track => ({
    value: track.audioStreamIndex,
    label: `Track ${track.audioStreamIndex + 1} · ${track.language ?? "Unknown language"}` +
      reviewTrackLabel(track.title || track.handlerName) + (track.isDefault ? " (default)" : ""),
  })));
  signal?.throwIfAborted();
  async function sameFile() {
    const now = await lstat(path, { bigint: true }).catch(() => null);
    return now?.isFile() && now.dev === actual.dev && now.ino === actual.ino && now.size === actual.size &&
      now.mtimeNs === actual.mtimeNs && now.ctimeNs === actual.ctimeNs;
  }
  if (!await sameFile()) throw new Error("Review source changed before playback");
  const reviewLifetime = new AbortController();
  let audioJob: Promise<Response> | undefined;
  async function downloadAudio(start: number, end: number, audioStreamIndex: number, request: Request) {
    const deadline = AbortSignal.timeout(30_000);
    const jobSignal = AbortSignal.any([deadline, reviewLifetime.signal, request.signal, ...(signal ? [signal] : [])]);
    let scratch: string | undefined;
    try {
      jobSignal.throwIfAborted();
      if (!await sameFile()) return new Response(null, { status: 409 });
      scratch = await mkdtemp(join(tmpdir(), "rendrix-review-wav-"));
      const output = join(scratch, "section.wav");
      await extractAudio({ videoSource: path, audioOutput: output, audioStreamIndex, startMs: start, endMs: end, signal: jobSignal });
      const bytes = await readFile(output, { signal: jobSignal });
      if (!await sameFile()) return new Response(null, { status: 409 });
      return new Response(bytes, { headers: {
        "Content-Type": "audio/wav", "Content-Disposition": 'attachment; filename="retake.wav"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      }});
    } catch {
      if (jobSignal.aborted) return new Response(null, { status: deadline.aborted ? 504 : 503 });
      return new Response(null, { status: await sameFile() ? 422 : 409 });
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }
  return withLoopbackSite(async (route, request) => {
    if (signal?.aborted || reviewLifetime.signal.aborted) return new Response(null, { status: 503 });
    if (route === "" && request.method === "GET") {
      if ((loadChapters || initial) && !await sameFile()) return new Response(null, { status: 409 });
      return previewPage(body);
    }
    if (route === "preview.mp4" && (request.method === "GET" || request.method === "HEAD")) {
      if (!await sameFile()) return new Response(null, { status: 409 });
      return serveMp4(Bun.file(path), request);
    }
    if (route === "section.wav" && request.method === "GET") {
      const range = reviewTimeRange(request.url);
      if (!range || range.end - range.start > maxReviewWavMs || range.end > 43_200_000) {
        return new Response(null, { status: 400 });
      }
      const selected = new URL(request.url).searchParams.getAll("audioTrack");
      if (selected.length > 1 || (selected.length === 1 && !/^(0|[1-9][0-9]{0,3})$/u.test(selected[0]!))) {
        return new Response(null, { status: 400 });
      }
      const index = Number(selected[0] ?? "0");
      if (index > 1023) return new Response(null, { status: 400 });
      if (audioTracks ? !audioTracks.some(track => track.audioStreamIndex === index) : index !== 0) {
        return new Response(null, { status: 404 });
      }
      if (audioJob) return new Response(null, { status: 503 });
      audioJob = downloadAudio(range.start, range.end, index, request).finally(() => { audioJob = undefined; });
      return audioJob;
    }
    const vttHeaders = { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "no-store" };
    if (fixed && route === "captions.vtt" && (request.method === "GET" || request.method === "HEAD")) {
      if (selectedTrack !== undefined && !await sameFile()) return new Response(null, { status: 409 });
      return new Response(request.method === "HEAD" ? null : fixed.vtt, { headers: vttHeaders });
    }
    if (fixed && route === "caption-cues.json" && request.method === "GET") {
      if (selectedTrack !== undefined && !await sameFile()) return new Response(null, { status: 409 });
      return Response.json(fixed.cues, { headers: { "Cache-Control": "no-store" } });
    }
    const match = initial && /^subtitle\/(0|[1-9][0-9]?)\.(vtt|json|srt)$/u.exec(route);
    const download = request.method === "GET" && ((fixed && route === "captions.srt") || (match && match[2] === "srt"));
    const downloadRange = download ? reviewTimeRange(request.url) : undefined;
    if (downloadRange === null) return new Response(null, { status: 400 });
    const srtResponse = (cues: readonly Subtitle[], { start, end }: { start: number; end: number }) =>
      new Response(writeCutSrt(cropCaptionInterval(cues, start, end)), {headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": 'attachment; filename="retake.srt"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      }});
    if (fixed && route === "captions.srt" && downloadRange) {
      if (!await sameFile()) return new Response(null, { status: 409 });
      return srtResponse(fixed.cues, downloadRange);
    }
    if (match && (request.method === "GET" || (match[2] === "vtt" && request.method === "HEAD"))) {
      const track = Number(match[1]);
      if (!tracks.some(item => item.track === track)) return new Response(null, { status: 404 });
      if (!await sameFile()) return new Response(null, { status: 409 });
      try {
        let data = cached.get(track);
        if (data) {
          cached.delete(track);
          cached.set(track, data);
        } else {
          let job = pending.get(track);
          if (!job) {
            if (pending.size >= 4) return new Response(null, { status: 503 });
            job = extract(track).then(result => {
              cached.set(track, result);
              if (cached.size > 4) cached.delete(cached.keys().next().value!);
              return result;
            }).finally(() => { pending.delete(track); });
            pending.set(track, job);
          }
          data = await job;
        }
        if (!await sameFile()) return new Response(null, { status: 409 });
        if (downloadRange) return srtResponse(data.cues, downloadRange);
        return match[2] === "json" ? Response.json(data.cues, { headers: { "Cache-Control": "no-store" } })
          : new Response(request.method === "HEAD" ? null : data.vtt, { headers: vttHeaders });
      } catch {
        return new Response(null, { status: await sameFile() ? 422 : 409 });
      }
    }
    return new Response(null, { status: 404 });
  }, async site => {
    try {
      if (initialChapter === undefined) return await use(site);
      const url = new URL(site.url);
      url.searchParams.set("chapter", String(initialChapter));
      return await use({ ...site, url });
    } finally {
      reviewLifetime.abort();
      await audioJob?.catch(() => {});
    }
  });
}

async function previewSavePath(path: string | undefined, audio: boolean | undefined, signal?: AbortSignal) {
  if (path === undefined) return undefined;
  if (!audio) throw new Error("Saving a preview MP4 requires audio preview mode (--audio)");
  if (typeof path !== "string" || path.includes("\0") || extname(path).toLowerCase() !== ".mp4") {
    throw new Error("Preview save path must be a local .mp4 filename");
  }
  const out = resolve(path);
  signal?.throwIfAborted();
  try {
    await lstat(out);
    throw new Error("Preview MP4 output already exists: " + out);
  } catch (cause) {
    if (!["ENOENT", "ENOTDIR"].includes((cause as NodeJS.ErrnoException).code ?? "")) throw cause;
  }
  const parent = dirname(out);
  try {
    if (!(await stat(parent)).isDirectory()) throw new Error("Preview MP4 needs an existing output directory: " + parent);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT" || (cause as NodeJS.ErrnoException).code === "ENOTDIR") {
      throw new Error("Preview MP4 needs an existing output directory: " + parent, { cause });
    }
    throw cause;
  }
  return out;
}

async function savePreviewMp4(source: string, out: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  // Stage beside the destination, even when the preview scratch directory is
  // on a different volume. Publish the complete file without replacing a path.
  const scratch = await mkdtemp(join(dirname(out), ".rendrix-preview-save-"));
  const staged = join(scratch, "preview.mp4");
  try {
    await copyFile(source, staged);
    signal?.throwIfAborted();
    try { await link(staged, out); } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error("Preview MP4 output already exists: " + out, { cause });
      }
      throw cause;
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function withPreviewSnapshot<T>(
  build: (out: string) => Promise<{ frames: number; chapters?: readonly Mp4Chapter[]; probe: { streams: { r_frame_rate: string }[] } }>,
  use: (preview: PreviewSite, chapters: readonly Mp4Chapter[]) => Promise<T>,
  firstFrame: number,
  signal?: AbortSignal,
  playback: Pick<PreviewServerOptions, "initialFrame" | "initialLoop" | "chapters" | "saveMp4" | "embedCaptionsLanguage" | "timeoutMs"> & {
    cues?: Subtitle[];
    subtitleSources?: readonly { cues: Subtitle[]; label: string; key: string; embedLanguage?: string }[];
    initialSubtitleTrack?: number;
    ranges?: readonly { startFrame: number; endFrame: number }[];
    openFinalRange?: boolean;
    renderSourceFrame?: (frame: number, out: string, signal: AbortSignal) => Promise<unknown>;
  } = {},
): Promise<T> {
  const scratch = await mkdtemp(join(tmpdir(), "rendrix-audio-preview-"));
  const closed = new AbortController();
  let pendingFrame: Promise<Response> | null = null;
  try {
    const out = join(scratch, "preview.mp4");
    const result = await build(out);
    signal?.throwIfAborted();
    // The native MP4 path already verifies an integer frame rate and actual
    // frame count with FFprobe. Use that result, without opening the file again.
    const fps = Number(/^(\d+)\/1$/.exec(result.probe?.streams?.[0]?.r_frame_rate ?? "")?.[1]);
    let ranges = playback.ranges;
    if (ranges && playback.openFinalRange) {
      // The only open interval is last in source order. Derive its exact end
      // from the verified packed frame count, without reopening the entry.
      const earlier = ranges.slice(0, -1);
      const last = ranges.at(-1)!;
      const tail = result.frames - earlier.reduce((n, r) => n + r.endFrame - r.startFrame, 0);
      const endFrame = last.startFrame + tail;
      if (!Number.isSafeInteger(endFrame) || tail < 1 || endFrame > 0xffffffff) {
        throw new RangeError("Could not resolve the final preview range");
      }
      ranges = [...earlier, { startFrame: last.startFrame, endFrame }];
      if (playback.initialFrame !== undefined && playback.initialFrame >= endFrame) {
        throw new RangeError("Initial preview frame must be inside a kept source frame range");
      }
    }
    const packCues = (cues: readonly Subtitle[]) => ranges
      ? previewCaptionCues(retimeCaptions(cues, {
        fps, durationInFrames: ranges.at(-1)!.endFrame, frameRanges: ranges,
      }).cues, fps, 0, result.frames)
      : previewCaptionCues(cues, fps, firstFrame, result.frames);
    const tracks = playback.subtitleSources?.map(({ cues, label, key, embedLanguage }) => {
      const packed = packCues(cues);
      return { cues: packed, label, key, embedLanguage, vtt: writePlainWebVtt(packed) };
    });
    const initial = playback.initialSubtitleTrack ?? 0;
    const selected = tracks?.[initial];
    const captionCues = selected?.cues ?? (playback.cues === undefined ? undefined : packCues(playback.cues));
    const captions = selected?.vtt ?? (captionCues === undefined ? undefined : writePlainWebVtt(captionCues));
    const picker = tracks && tracks.length > 1
      ? { tracks: tracks.map(({ label, key }, value) => ({ label, key, value })), initial } : undefined;
    const chapters = result.chapters ?? playback.chapters ?? [];
    const body = snapshotPageBody(fps, firstFrame, result.frames, playback.initialFrame, playback.initialLoop,
      chapters, captions !== undefined, ranges, playback.renderSourceFrame !== undefined, picker);
    let playable = out;
    const embedded = tracks?.filter(track => track.embedLanguage !== undefined) ?? [];
    if (embedded.length) {
      for (const track of embedded) {
        if (!track.cues.length) throw new Error("No captions are inside the retained preview frames: " + track.embedLanguage);
      }
      const inputs = [];
      for (const [index, track] of embedded.entries()) {
        const captionsFile = join(scratch, "preview-retimed-" + index + ".srt");
        await writeFile(captionsFile, writeCutSrt(track.cues), { encoding: "utf8", signal });
        inputs.push({ captionsFile, language: track.embedLanguage! });
      }
      playable = join(scratch, "preview-captioned.mp4");
      await addMp4CaptionTracks({ input: out, outputLocation: playable, tracks: inputs,
        timeoutMs: playback.timeoutMs, signal });
    } else if (playback.embedCaptionsLanguage !== undefined) {
      if (!captionCues?.length) throw new Error("No captions are inside the retained preview frames");
      const sidecar = join(scratch, "preview-retimed.srt");
      playable = join(scratch, "preview-captioned.mp4");
      await writeFile(sidecar, writeCutSrt(captionCues), { encoding: "utf8", signal });
      // Copy the already rendered A/V and verify the same packed clock
      // before serving or publishing the captioned snapshot.
      await addMp4Captions({ input: out, outputLocation: playable, captionsFile: sidecar,
        language: playback.embedCaptionsLanguage, timeoutMs: playback.timeoutMs, signal });
    }
    if (playback.saveMp4 !== undefined) await savePreviewMp4(playable, playback.saveMp4, signal);
    const file = Bun.file(playable);
    return await withLoopbackSite(async (route, request) => {
      if (!route && request.method === "GET") {
        return previewPage(body);
      }
      if (route === "preview.mp4" && (request.method === "GET" || request.method === "HEAD")) return serveMp4(file, request);
      if (captions !== undefined && route === "captions.vtt" && (request.method === "GET" || request.method === "HEAD")) {
        return new Response(request.method === "HEAD" ? null : captions,
          { headers: { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "no-store" } });
      }
      if (captionCues !== undefined && route === "caption-cues.json" && request.method === "GET") {
        return Response.json(captionCues, { headers: { "Cache-Control": "no-store" } });
      }
      const subtitle = tracks && /^subtitle\/(0|[1-9][0-9]?)\.(vtt|json)$/u.exec(route);
      if (subtitle && (request.method === "GET" || (subtitle[2] === "vtt" && request.method === "HEAD"))) {
        const track = tracks?.[Number(subtitle[1])];
        if (!track) return new Response(null, { status: 404 });
        const headers = { "Cache-Control": "no-store" };
        return subtitle[2] === "json"
          ? Response.json(track.cues, { headers })
          : new Response(request.method === "HEAD" ? null : track.vtt,
            { headers: { ...headers, "Content-Type": "text/vtt; charset=utf-8" } });
      }
      const match = /^source-frame\/(0|[1-9]\d*)\.png$/.exec(route);
      const draw = playback.renderSourceFrame;
      if (match && draw && request.method === "GET") {
        const frame = Number(match[1]);
        const kept = ranges?.some(({ startFrame, endFrame }) => frame >= startFrame && frame < endFrame)
          ?? (frame >= firstFrame && frame < firstFrame + result.frames);
        if (!Number.isSafeInteger(frame) || !kept) return new Response(null, { status: 400 });
        if (pendingFrame !== null) return new Response(null, { status: 409 });
        const frameSignal = AbortSignal.any(signal ? [signal, request.signal, closed.signal] : [request.signal, closed.signal]);
        const pngPath = join(scratch, "source-frame.png");
        const work = (async () => {
          try {
            frameSignal.throwIfAborted();
            await rm(pngPath, { force: true });
            await draw(frame, pngPath, frameSignal);
            const pixels = await readFile(pngPath, { signal: frameSignal });
            return new Response(new Uint8Array(pixels), { headers: {
              "Content-Type": "image/png", "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="rendrix-source-frame-' + frame + '.png"',
            } });
          } catch (cause) {
            if (frameSignal.aborted) return new Response(null, { status: 503 });
            console.error("Could not render preview source frame " + frame, cause);
            return new Response(null, { status: 500 });
          }
        })();
        pendingFrame = work;
        try { return await work; } finally { pendingFrame = null; }
      }
      return new Response(null, { status: 404 });
    }, site => use(site, chapters));
  } finally {
    closed.abort();
    await pendingFrame;
    await rm(scratch, { recursive: true, force: true });
  }
}

type ComponentPlayerProps = Required<Pick<PlayerProps,
  "src" | "fps" | "durationInFrames" | "compositionWidth" | "compositionHeight">> &
  Pick<PlayerProps, "captionTrack" | "captionTracks" | "initialFrame">;

type ComponentCaptionSource = Readonly<{
  file: string;
  label?: string;
  /** Browser language tag, e.g. ja or en-US. */
  language?: string;
  /** With saveMp4, mux this track using the supplied ISO 639-2 code. */
  embedLanguage?: string;
  default?: boolean;
}>;

export type ComponentPreviewOptions<Props extends object> =
  Pick<PreviewServerOptions, "input" | "renderer" | "engine" | "fonts" | "audioWav" | "audioTracks" | "sourceNarration" | "signal" | "timeoutMs" | "startFrame" | "endFrame" | "frameRanges" | "sourceChapters" | "scale" | "saveMp4"> &
  Pick<RenderOptions, "onStart" | "onProgress"> &
  Omit<ComponentPlayerProps, "src" | "captionTrack" | "captionTracks" | "initialFrame"> & {
    component: ComponentType<Props>;
    inputProps: Props;
    /** Open paused on this zero-based source frame. It must survive the cuts. */
    initialSourceFrame?: number;
    /** Local UTF-8 SRT/WebVTT on the untrimmed composition clock. */
    captionsFile?: string;
    /** Selectable local UTF-8 SRT/WebVTT files. Do not combine with captionsFile. */
    captionsFiles?: readonly ComponentCaptionSource[];
    /** Mux one selectable caption track from captionsFile into the saved and served MP4. */
    embedCaptionsLanguage?: string;
  };

/** Both clocks are zero-based; a cut or invalid frame has no match. */
export type ComponentPreviewFrameMap = Readonly<{
  toPackedFrame: (sourceFrame: number) => number | undefined;
  toSourceFrame: (packedFrame: number) => number | undefined;
}>;

function componentPreviewFrameMap(windows: readonly { startFrame: number; endFrame: number }[]) {
  let frameCount = 0;
  const segments = windows.map(({ startFrame, endFrame }) => {
    const offset = frameCount;
    frameCount += endFrame - startFrame;
    return { startFrame, endFrame, offset };
  });
  const frameMap: ComponentPreviewFrameMap = Object.freeze({
    toPackedFrame(sourceFrame: number) {
      if (!Number.isSafeInteger(sourceFrame)) return undefined;
      const span = segments.find(({ startFrame, endFrame }) => sourceFrame >= startFrame && sourceFrame < endFrame);
      return span === undefined ? undefined : span.offset + (sourceFrame - span.startFrame);
    },
    toSourceFrame(packedFrame: number) {
      if (!Number.isSafeInteger(packedFrame) || packedFrame < 0 || packedFrame >= frameCount) return undefined;
      const span = segments.find(({ offset, startFrame, endFrame }) =>
        packedFrame >= offset && packedFrame < offset + (endFrame - startFrame));
      return span === undefined ? undefined : span.startFrame + (packedFrame - span.offset);
    },
  });
  return { frameCount, frameMap };
}

/** Render a component on the Bun host and serve a synchronized video snapshot. */
export async function withComponentPreview<Props extends object, Result>(
  options: ComponentPreviewOptions<Props>,
  use: (preview: PreviewSite & {
    playerProps: ComponentPlayerProps;
    /** Chapters on the same zero-based packed frame clock as playerProps. */
    readonly chapters: readonly Mp4Chapter[];
    /** Convert between the original composition and the packed MP4 / Player. */
    readonly frameMap: ComponentPreviewFrameMap;
  }) => Promise<Result>,
): Promise<Result> {
  const { component, inputProps, fps, durationInFrames, compositionWidth, compositionHeight, captionsFile, captionsFiles,
    saveMp4: savePath, embedCaptionsLanguage, initialSourceFrame, ...renderOptions } = options;
  for (const key of ["onStart", "onProgress"] as const) {
    if (renderOptions[key] !== undefined && typeof renderOptions[key] !== "function") {
      throw new TypeError("Component preview " + key + " must be a function");
    }
  }
  if (embedCaptionsLanguage !== undefined) {
    if (savePath === undefined || captionsFile === undefined || captionsFiles !== undefined) {
      throw new Error("Embedding a component preview subtitle requires saveMp4 and one captionsFile");
    }
    if (typeof embedCaptionsLanguage !== "string" || !/^[a-z]{3}$/u.test(embedCaptionsLanguage)) {
      throw new Error("Embedded preview caption language must use three lowercase ISO 639-2 letters (such as jpn)");
    }
  }
  const saveMp4 = await previewSavePath(savePath, true, renderOptions.signal);
  const { frameRanges, ...exportOptions } = renderOptions;
  if (Array.isArray(frameRanges) && frameRanges.length > 256) {
    throw new RangeError("Component preview accepts at most 256 source ranges");
  }
  const windows = normalizeFrameRanges(renderOptions, durationInFrames);
  const { frameCount: clipFrames, frameMap } = componentPreviewFrameMap(windows);
  const initialFrame = initialSourceFrame === undefined ? undefined : frameMap.toPackedFrame(initialSourceFrame);
  if (initialSourceFrame !== undefined && initialFrame === undefined) {
    throw new RangeError("Initial source frame must be a retained integer frame");
  }
  const packedRanges = frameRanges === undefined ? undefined : windows;
  let sources: ComponentCaptionSource[] | undefined;
  let subtitleSources: { cues: Subtitle[]; label: string; key: string; embedLanguage?: string }[] | undefined;
  if (captionsFiles !== undefined) {
    if (captionsFile !== undefined) throw new Error("Component preview accepts captionsFile or captionsFiles, not both");
    if (!Array.isArray(captionsFiles) || captionsFiles.length < 1 || captionsFiles.length > 16) {
      throw new RangeError("Component preview requires 1–16 caption files");
    }
    sources = [...captionsFiles];
    for (const [index, source] of sources.entries()) {
      if (!source || typeof source.file !== "string" || !source.file ||
          /^[\\/]{2}/u.test(source.file) || source.file.includes("\0") ||
          (source.language !== undefined && (typeof source.language !== "string" || !source.language.trim())) ||
          (source.label !== undefined && (typeof source.label !== "string" || !source.label.trim())) ||
          (source.default !== undefined && typeof source.default !== "boolean")) {
        throw new TypeError("Invalid component preview caption file: " + index);
      }
      if (source.embedLanguage !== undefined) {
        if (saveMp4 === undefined) throw new Error("Embedding component preview caption tracks requires saveMp4");
        if (typeof source.embedLanguage !== "string" || !/^[a-z]{3}$/u.test(source.embedLanguage)) {
          throw new Error("Embedded preview caption language must use three lowercase ISO 639-2 letters: track " + index);
        }
      }
    }
    if (sources.filter(source => source.default).length > 1) {
      throw new Error("Component preview caption files allow only one default");
    }
    sources = sources.map(source => ({ ...source }));
    subtitleSources = [];
    for (const [index, source] of sources.entries()) {
      subtitleSources.push({
        cues: await readPreviewCaptions(source.file, renderOptions.signal),
        label: source.label ?? source.language ?? "Captions " + (index + 1),
        key: String(index),
        embedLanguage: source.embedLanguage,
      });
    }
  }
  const cues = captionsFile === undefined ? undefined : await readPreviewCaptions(captionsFile, renderOptions.signal);
  const Scene = () => createElement(component, inputProps);
  const config = { fps, durationInFrames, width: compositionWidth, height: compositionHeight };
  // Expose the trimmed MP4 clock, but retain the authored layout size even with a scaled snapshot.
  return withPreviewSnapshot(
    out => renderLoadedComponent({ ...exportOptions, frameRanges: packedRanges, out }, Scene, config),
    ({ url }, chapters) => use({ url, chapters, frameMap, playerProps: { src: new URL("preview.mp4", url).href, fps, durationInFrames: clipFrames,
      compositionWidth, compositionHeight,
      ...(initialFrame === undefined ? {} : { initialFrame }),
      ...(cues === undefined ? {} : { captionTrack: { src: new URL("captions.vtt", url).href } }),
      ...(sources === undefined ? {} : { captionTracks: sources.map(({ language, label, default: isDefault }, index) => ({
        src: new URL(`subtitle/${index}.vtt`, url).href,
        ...(language === undefined ? {} : { language }),
        label: label ?? language ?? "Captions " + (index + 1),
        ...(isDefault === undefined ? {} : { default: isDefault }),
      })) }),
    } }),
    windows[0]!.startFrame,
    renderOptions.signal,
    {
      initialFrame: initialSourceFrame, cues, ranges: packedRanges, subtitleSources, initialSubtitleTrack: Math.max(0, sources?.findIndex(source => source.default) ?? 0),
      saveMp4, embedCaptionsLanguage, timeoutMs: renderOptions.timeoutMs,
      renderSourceFrame: (frame, out, signal) => renderLoadedComponentStill({
        input: renderOptions.input, renderer: renderOptions.renderer, engine: renderOptions.engine,
        fonts: renderOptions.fonts, timeoutMs: renderOptions.timeoutMs, scale: renderOptions.scale,
        frame, out, signal,
      }, Scene, config),
    },
  );
}

function validatePreviewInitialFrame(frame: number | undefined, start: number, end?: number) {
  if (frame !== undefined && (!Number.isSafeInteger(frame) || frame < start || (end !== undefined && frame >= end))) {
    throw new RangeError("Initial preview frame must be inside the source frame range");
  }
}

/** Runs a one-player loopback preview site for the lifetime of the callback. */
export async function withPreviewServer<T>(
  options: PreviewServerOptions,
  use: (preview: PreviewSite) => Promise<T>,
): Promise<T> {
  const { initialFrame, initialLoop, chapters: chapterInput, sourceChapters, sourceNarration, captionsFile, subtitleTracks, saveMp4: savePath, embedCaptionsLanguage,
    ...renderOptions } = options;
  if (sourceNarration !== undefined && !options.audio) throw new Error("Narration requires audio preview mode");
  if (sourceChapters !== undefined) {
    if (chapterInput !== undefined) throw new Error("Choose either chapters (output frames) or sourceChapters (composition frames)");
    if (!options.audio) throw new Error("Source chapters require audio preview mode");
  }
  if (subtitleTracks !== undefined) {
    if (!options.audio || captionsFile !== undefined) throw new Error("Subtitle tracks require audio preview without captionsFile");
    const { tracks, initial } = subtitleTracks;
    if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 16 ||
        !Number.isSafeInteger(initial) || initial < 0 || initial >= tracks.length) {
      throw new Error("Audio preview requires 1–16 subtitle tracks and a valid initial track");
    }
    for (let index = 0; index < tracks.length; index++) {
      const track = tracks[index];
      if (!track || typeof track.captionsFile !== "string" ||
          (track.language !== undefined && (typeof track.language !== "string" || !/^[a-z]{3}$/u.test(track.language)))) {
        throw new Error("Invalid preview subtitle track: " + index);
      }
    }
  }
  if (embedCaptionsLanguage !== undefined) {
    if (!options.audio || savePath === undefined || (captionsFile === undefined && subtitleTracks === undefined)) {
      throw new Error("Embedded preview captions require audio preview, saveMp4 and captionsFile");
    }
    if (typeof embedCaptionsLanguage !== "string" || !/^[a-z]{3}$/u.test(embedCaptionsLanguage)) {
      throw new Error("Embedded preview caption language must use three lowercase ISO 639-2 letters (such as jpn)");
    }
    if (subtitleTracks && embedCaptionsLanguage !== (subtitleTracks.tracks[subtitleTracks.initial]?.language ?? "und")) {
      throw new Error("Embedded caption language must match the initial subtitle track");
    }
  }
  const saveMp4 = await previewSavePath(savePath, options.audio, options.signal);
  const start = options.startFrame ?? 0;
  const stop = options.endFrame;
  if (!Number.isSafeInteger(start) || start < 0 ||
      (stop !== undefined && (!Number.isSafeInteger(stop) || stop <= start))) {
    throw new RangeError("Preview range must be nonempty and inside the composition durationInFrames");
  }
  let ranges: { startFrame: number; endFrame: number }[] | undefined;
  let openFinalRange = false;
  if (options.frameRanges !== undefined) {
    if (!Array.isArray(options.frameRanges) || options.frameRanges.length < 1 || options.frameRanges.length > 256 ||
        options.frameRanges.some(range => !range)) {
      throw new Error("Preview accepts 1–256 source ranges");
    }
    openFinalRange = options.frameRanges.some(range => range.endFrame === undefined);
    // Use a provisional maximum only to validate shape and gaps before
    // loading the entry. Overlap rules ensure an open range sorts last.
    ranges = normalizeFrameRanges({ frameRanges: options.frameRanges, startFrame: options.startFrame, endFrame: stop }, 0xffffffff);
    if (initialFrame !== undefined && (!Number.isSafeInteger(initialFrame)
        || !ranges.some(r => initialFrame >= r.startFrame && initialFrame < r.endFrame))) {
      throw new RangeError("Initial preview frame must be inside a kept source frame range");
    }
  } else {
    validatePreviewInitialFrame(initialFrame, start, stop);
  }
  if (options.audio) {
    if (options.transparent !== undefined && options.transparent !== false) {
      throw new Error("Audio preview is opaque H.264 MP4; use the silent PNG preview for transparency");
    }
    const frames = openFinalRange ? undefined : ranges?.reduce((n, range) => n + range.endFrame - range.startFrame, 0);
    const chapters = chapterInput === undefined ? undefined : resolveMp4Chapters(chapterInput, frames ?? (stop === undefined ? 0xffffffff : stop - start), "preview");
    const cues = captionsFile === undefined ? undefined : await readPreviewCaptions(captionsFile, options.signal);
    const subtitleSources: { cues: Subtitle[]; label: string; key: string }[] | undefined = subtitleTracks === undefined ? undefined : [];
    if (subtitleTracks && subtitleSources) for (const [index, track] of subtitleTracks.tracks.entries()) {
      subtitleSources.push({
        cues: await readPreviewCaptions(track.captionsFile, options.signal),
        label: (track.language ?? "Unknown language") + " (#" + index + ")",
        key: createHash("sha256").update(JSON.stringify([resolve(track.captionsFile), track.language ?? null])).digest("hex"),
      });
    }
    // Preview always serves a browser-playable snapshot, not a delivery export.
    // Keep metadata layout/props and compatible sound settings, but don't inherit
    // output-only codec, alpha/chroma or frame-capture defaults into the MP4.
    return withPreviewSnapshot(out => render({
      ...renderOptions,
      out, encoder: "libx264", transparent: false, imageFormat: "png", chapters, sourceChapters, sourceNarration,
    }), use, ranges?.[0]!.startFrame ?? start, options.signal, {
      initialFrame, initialLoop, chapters, cues, ranges, openFinalRange, saveMp4, embedCaptionsLanguage, timeoutMs: options.timeoutMs,
      subtitleSources, initialSubtitleTrack: subtitleTracks?.initial,
      // Render only the selected source frame on demand. It is not decoded
      // from H.264 or painted into the video element's CSS-sized canvas.
      renderSourceFrame: (frame, out, signal) => renderStill({
        ...renderOptions, frame, out, signal, transparent: false, imageFormat: "png",
      }),
    });
  }
  if (chapterInput !== undefined) throw new Error("Chapters require audio preview mode");
  if (captionsFile !== undefined) throw new Error("Captions require audio preview mode");
  if (options.audioWav !== undefined || options.audioTracks !== undefined)
    throw new Error("Audio tracks require preview audio mode");
  const bundle = await Bun.build({
    entrypoints: [fileURLToPath(new URL("./preview-server-client.ts", import.meta.url))],
    target: "browser",
    format: "esm",
  });
  if (!bundle.success || bundle.outputs.length !== 1) throw new Error("Could not bundle the browser preview client");
  const script = await bundle.outputs[0].text();

  return withPreviewPlayer(options, player => {
    const duration = player.durationInFrames;
    const resolved = openFinalRange
      ? normalizeFrameRanges({ frameRanges: options.frameRanges }, duration)
      : ranges;
    if (resolved && resolved.at(-1)!.endFrame > duration) {
      throw new RangeError("Preview ranges must be inside the composition durationInFrames");
    }
    const first = resolved?.[0]!.startFrame ?? start;
    const end = resolved?.at(-1)!.endFrame ?? stop ?? duration;
    if (start >= end || end > player.durationInFrames) {
      throw new RangeError("Preview range must be nonempty and inside the composition durationInFrames");
    }
    validatePreviewInitialFrame(initialFrame, first, end);
    const metadata = { fps: player.fps, durationInFrames: player.durationInFrames,
      ...(first !== 0 || end !== duration ? { startFrame: first, endFrame: end } : {}),
      ...(resolved ? { sourceRanges: resolved } : {}),
      ...(initialFrame !== undefined ? { initialFrame } : {}), ...(initialLoop ? { initialLoop: true } : {}) };
    return withLoopbackSite(async (route, request) => {
      if (request.method !== "GET") return new Response(null, { status: 404 });
      if (!route) return previewPage('<script type="module" src="./client.js"></script>');
      if (route === "client.js") return new Response(script, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
      if (route === "metadata") return Response.json(metadata);
      const match = /^frame\/(\d+)$/.exec(route);
      if (!match) return new Response(null, { status: 404 });
      const frame = Number(match[1]);
      if (!Number.isSafeInteger(frame) || frame < first || frame >= end ||
          (resolved && !resolved.some(range => frame >= range.startFrame && frame < range.endFrame))) {
        return new Response(null, { status: 400 });
      }
      const result = await player.request(frame);
      if (result.status !== "ready") return new Response(null, { status: result.status === "error" ? 500 : 409 });
      return new Response(new Uint8Array(result.value), {
        headers: { "Content-Type": "image/png", "Cache-Control": "no-store" },
      });
    }, use);
  });
}
