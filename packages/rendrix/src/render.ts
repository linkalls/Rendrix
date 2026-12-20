export { retimeChapters, type RetimeChaptersOptions } from "./retime-chapters";
export { retimeCaptions, type RetimeCaptionsOptions, type RetimedCaptions } from "./retime-captions";
export type { FrameRange } from "./frame-range";
import { renderFrameRange, normalizeFrameRanges, type FrameRange, type RangeOptions } from "./frame-range";
export { extractMp4Chapters, type ExtractMp4ChaptersOptions } from "./extract-mp4-chapters";
export { extractMp4Captions, listMp4CaptionTracks, type ExtractMp4CaptionsOptions,
  type ListMp4CaptionTracksOptions, type Mp4CaptionTrack, type ExtractedMp4Captions } from "./extract-mp4-captions";
export { addMp4Audio, type AddMp4AudioOptions, addMp4Captions, addMp4CaptionTracks, removeMp4Audio, type RemoveMp4AudioOptions, removeMp4Captions, setDefaultMp4Audio, setDefaultMp4Caption, setMp4Chapters, type AddMp4CaptionsOptions, type AddMp4CaptionTracksOptions, type Mp4CaptionInput, type RemoveMp4CaptionsOptions, type SetDefaultMp4AudioOptions, type SetDefaultMp4CaptionOptions, type SetMp4ChaptersOptions, type TimedMp4Chapter } from "./set-mp4-chapters";
export { replaceAudio, type AudioReplacementEdit, type ReplaceAudioOptions, type ReplaceAudioResult } from "./replace-audio";
export { stitchFramesToVideo, type StitchChapter, type StitchFrame, type StitchFramesOptions } from "./stitch-frames";
export { extractAudio, type ExtractAudioOptions } from "./extract-audio";
export { getSilentParts, type GetSilentPartsOptions, type SilentPart, type SilentPartsResult } from "./silent-parts";
export { combineChunks, type CombineChunksOptions } from "./combine-chunks";
import { ArtifactThumbnail, type ArtifactProps, type EmittedArtifact, type OnArtifact } from "./artifact";
import { assertNewCliArtifactDirectory, resolveCliArtifactDirectory, withBatchCliArtifactRoot, withCliArtifactDirectory } from "./cli-artifacts";
import { inspectBatchNarration, readBatchNarrationManifest, type BatchCompositionNarration, type BatchNarrationPlan, type PreparedBatchNarration } from "./batch-narration";
export type { BatchCompositionNarration, BatchNarrationPlan } from "./batch-narration";
import { verifyBatchMp4 } from "./verify-batch-mp4";
import { loadRenderCaptions, prepareMp4CaptionRender, readBatchCompositionCaptions, validateRenderCaptionTrack, type BatchCompositionCaptions, type PreparedRenderCaptionTrack, type RenderCaptionTrack, type RenderedCaptionTrack } from "./render-mp4-captions";
export type { BatchCompositionCaptions, RenderCaptionTrack, RenderedCaptionTrack } from "./render-mp4-captions";
import { packSourceMp4Chapters, resolveMp4Chapters, type Mp4Chapter } from "./mp4-chapters";
export type { Mp4Chapter } from "./mp4-chapters";
import { maxExternalAudioTracks } from "./audio-track-limits";
export type { EmittedArtifact, OnArtifact } from "./artifact";
import { stopRenderWorker } from "./render-process.ts";
import { waitForRenderOperation } from "./render-wait.ts";
import { preparePlugins, type RendrixPlugin } from "./plugins.ts";
import { withPreviewProtocol, type PreviewSeek } from "./preview-session-core.ts";
import { makePreviewReplyReader } from "./preview-reply-reader.ts";
import { launchPreviewTransport } from "./preview-transport.ts";
import { link, lstat, mkdir, mkdtemp, opendir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, resolve, dirname, extname, isAbsolute, join, sep } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { ComponentType } from "react";
import { withRemotionRoot } from "./remotion-entry";
import { resolveEngine } from "./engine-path";
import { discoverRoot, propsObject, listRoot, listResolvedRoot, resolveEntry, selectRoot, validateMetadataTimeout, isProResProfile, type InputProps, type NativeDefaultCodec, type NativePixelFormat, type ProResProfile } from "./compositions";
import { frameData, frameHtml, validateConfig, type Renderer, type VideoConfig } from "./index";

export type Encoder = "auto" | "libx264" | "h264_amf" | "h264_nvenc" | "h264_qsv" | "libvpx" | "libvpx-vp9" | "prores_ks" | "libx265" | "libaom-av1";
export type AvcChromaFormat = "yuv422p" | "yuv444p";
export type ColorSpace = "default" | "bt601" | "bt709";
const av1Presets = ["quality", "balanced", "draft"] as const;
export type Av1Preset = typeof av1Presets[number];
export const isMp4Output = (out: string) => extname(out).toLowerCase() === ".mp4";
export const isMkvOutput = (out: string) => extname(out).toLowerCase() === ".mkv";
export const isTsOutput = (out: string) => extname(out).toLowerCase() === ".ts";
export type HevcPixelFormat = "yuv420p" | "yuv420p10le";
export type Av1PixelFormat = "yuv420p" | "yuv420p10le";
type AudioFormat = "wav" | "mp3" | "aac" | "m4a";
export function audioFormatForOutput(out: string): AudioFormat | undefined {
  const extension = extname(out).slice(1).toLowerCase();
  if (extension === "wav" || extension === "mp3" || extension === "aac" || extension === "m4a") return extension;
}
export type { ProResProfile } from "./compositions";
export type ProResPixelFormat = "yuv422p10le" | "yuv444p10le" | "yuva444p10le";
export function isProResPixelFormat(value: unknown): value is ProResPixelFormat {
  return value === "yuv422p10le" || value === "yuv444p10le" || value === "yuva444p10le";
}
export function isMovOutput(out: string): boolean { return extname(out).toLowerCase() === ".mov"; }
export function proResSettings(profile: ProResProfile | undefined, transparent: boolean) {
  const selected = profile ?? (transparent ? "4444" : "hq");
  if (!isProResProfile(selected)) throw new Error("ProRes profile must be proxy, light, standard, hq, 4444 or 4444-xq");
  const fullChroma = selected === "4444" || selected === "4444-xq";
  if (transparent && !fullChroma) throw new Error("Transparent ProRes needs the 4444 or 4444-xq profile");
  return { profile: selected, fullChroma, pixelFormat: transparent ? "yuva444p10le" : fullChroma ? "yuv444p10le" : "yuv422p10le" };
}
export function isWebmOutput(out: string): boolean { return extname(out).toLowerCase() === ".webm"; }
export function isGifOutput(out: string): boolean { return extname(out).toLowerCase() === ".gif"; }
export type AudioTrackOptions = {
  path: string;
  /** Use FFmpeg to decode the first audio stream to 48 kHz stereo PCM. */
  normalize?: boolean;
  startFrame?: number;
  durationFrames?: number;
  gain?: number;
  /** Samples to skip from the beginning of the 48 kHz stereo WAV. */
  trimSamples?: number;
  fadeInFrames?: number;
  fadeOutFrames?: number;
};
export type RenderProgress = Readonly<{
  completedFrames: number;
  totalFrames: number;
  compositionFrame: number;
  elapsedMs: number;
  fps: number;
}>;
const x264Presets = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow", "placebo"] as const;
export type X264Preset = typeof x264Presets[number];
export type X265Preset = X264Preset;

export type VideoAudioCodec = "aac" | "mp3" | "opus" | "pcm-16";

export type RenderOptions = { input: string; out: string; captionTrack?: RenderCaptionTrack; captionTracks?: readonly RenderCaptionTrack[]; reuseStaticFrames?: boolean; imageFormat?: "png" | "none"; transparent?: boolean; numberOfGifLoops?: number; everyNthFrame?: number; proResProfile?: ProResProfile; proResPixelFormat?: ProResPixelFormat; proResBitsPerMacroblock?: number; hevcPixelFormat?: HevcPixelFormat; avcChromaFormat?: AvcChromaFormat; av1Preset?: Av1Preset; av1PixelFormat?: Av1PixelFormat; colorSpace?: ColorSpace; renderer?: Renderer; encoder?: Encoder; crf?: number; videoBitrate?: string; encodingMaxRate?: string; encodingBufferSize?: string; gopSize?: number; metadata?: Readonly<Record<string, string>>; chapters?: readonly Mp4Chapter[]; sourceChapters?: readonly Mp4Chapter[]; x264Preset?: X264Preset; x265Preset?: X265Preset; scale?: number; engine?: string; fonts?: string[]; stills?: string; frames?: number; startFrame?: number; endFrame?: number; frameRanges?: readonly FrameRange[]; configOverrides?: Partial<VideoConfig>; rawFrames?: string; muted?: boolean; enforceAudioTrack?: boolean; separateAudioTo?: string; audioBitrate?: string; sampleRate?: number; audioCodec?: VideoAudioCodec; audioWav?: string; audioTracks?: AudioTrackOptions[]; sourceNarration?: BatchCompositionNarration; composition?: string; inputProps?: InputProps; remotionEntry?: boolean; publicDir?: string; assetMapFile?: string; signal?: AbortSignal; plugins?: readonly RendrixPlugin[]; overwrite?: boolean; timeoutMs?: number; metadataTimeoutMs?: number; onStart?: (data: OnStartData) => void; onProgress?: (progress: RenderProgress) => void; onArtifact?: OnArtifact };
export { resolveEngine };
function inputPath(input: string) { return resolve(input.startsWith("file:") ? fileURLToPath(input) : input); }
type InputModule = { root?: unknown; default?: unknown; config?: VideoConfig; fonts?: unknown; plugins?: unknown };
type CancelOptions = { cancelSignal?: AbortSignal };
/** Create a single-use cancellation token for Rendrix's local renderer adapters. */
export function makeCancelSignal() {
  const controller = new AbortController();
  return { cancelSignal: controller.signal,
    cancel: () => controller.abort(new DOMException("Rendrix render cancelled", "AbortError")) };
}

function adapterSignal(signal: AbortSignal | undefined, cancelSignal: AbortSignal | undefined) {
  if (cancelSignal === undefined) return signal;
  if (signal !== undefined) throw new Error("Pass either signal or cancelSignal, not both");
  if (!(cancelSignal instanceof AbortSignal)) {
    throw new Error("cancelSignal must be an AbortSignal from Rendrix makeCancelSignal() or AbortController");
  }
  return cancelSignal;
}

type CompositionEntryOptions = { remotionEntry?: boolean; publicDir?: string; assetMapFile?: string; inputProps?: InputProps; signal?: AbortSignal; metadataTimeoutMs?: number };
type ScopedLocalOptions = Pick<RenderOptions, "publicDir" | "assetMapFile">;
function requireNativeEntryOptions(options: ScopedLocalOptions) {
  if (options.publicDir !== undefined) throw new Error("publicDir requires Remotion entry mode");
  if (options.assetMapFile !== undefined) throw new Error("assetMapFile requires Remotion entry mode");
}

async function loadNamedRoot(input: string, options: ScopedLocalOptions): Promise<ComponentType> {
  requireNativeEntryOptions(options);
  const module = await import(pathToFileURL(input).href);
  if (typeof module.root !== "function") throw new Error("Project must export a named Rendrix root component");
  return module.root;
}

export async function listCompositions(file: string, options: CompositionEntryOptions = {}) {
  options.signal?.throwIfAborted();
  validateMetadataTimeout(options.metadataTimeoutMs);
  const input = inputPath(file);
  const list = (root: ComponentType) => listRoot(root, options.inputProps, options.signal, options.metadataTimeoutMs);
  if (options.remotionEntry) return withRemotionRoot(input, list, options);
  return list(await loadNamedRoot(input, options));
}

/** Resolve an export-mode catalog, optionally with the same config overrides as an export. */
export async function getCompositions(options: CompositionEntryOptions & CancelOptions & {
  input: string; compositionId?: string; configOverrides?: Partial<VideoConfig>;
}) {
  const signal = adapterSignal(options.signal, options.cancelSignal);
  signal?.throwIfAborted();
  validateMetadataTimeout(options.metadataTimeoutMs);
  const input = inputPath(options.input);
  const list = async (root: ComponentType) => {
    const entries = await listResolvedRoot(root, options.inputProps, signal, options.metadataTimeoutMs, options.compositionId);
    if (options.configOverrides === undefined) return entries;
    return entries.map(entry => {
      const { width, height, fps, durationInFrames } = entry;
      return { ...entry, ...exportConfig({ width, height, fps, durationInFrames }, options.configOverrides) };
    });
  };
  if (options.remotionEntry) return withRemotionRoot(input, list, { ...options, isRendering: true });
  return list(await loadNamedRoot(input, options));
}

/** Resolve one named composition's metadata for the supplied props before rendering. */
export async function selectComposition(options: CompositionEntryOptions & CancelOptions & {
  input: string; id: string;
}) {
  const signal = adapterSignal(options.signal, options.cancelSignal);
  signal?.throwIfAborted();
  validateMetadataTimeout(options.metadataTimeoutMs);
  const input = inputPath(options.input);
  const select = async (root: ComponentType) => (await selectRoot(root, options.id, options.inputProps, signal, options.metadataTimeoutMs)).info;
  if (options.remotionEntry) return withRemotionRoot(input, select, { ...options, isRendering: true });
  return select(await loadNamedRoot(input, options));
}

function resolveAudioBitrate(options: RenderOptions) {
  const value = options.audioBitrate;
  if (value === undefined) return undefined;
  const format = audioFormatForOutput(options.separateAudioTo ?? options.out);
  const embeddedPcm = options.separateAudioTo === undefined &&
    (isMp4Output(options.out) && options.audioCodec === "pcm-16" ||
      isMkvOutput(options.out) && options.audioCodec !== "opus" ||
      isMovOutput(options.out) && options.audioCodec !== "aac");
  if (options.muted || isGifOutput(options.out) || embeddedPcm || format === "wav") {
    throw new Error("--audio-bitrate requires compressed audio; it cannot be used with --muted, GIF or PCM");
  }
  const bps = bitrateInBits(value);
  if (!Number.isSafeInteger(bps) || bps < 8000 || bps > 512000) {
    throw new Error("--audio-bitrate requires 8k to 512k (for example, 128k or 128000)");
  }
  if ((format === "mp3" || options.audioCodec === "mp3") && ![32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320].includes(bps / 1000)) {
    throw new Error("MP3 requires a standard 32k–320k bitrate at 48 kHz");
  }
  return bps;
}

function bitrateInBits(value: unknown) {
  const match = typeof value === "string" ? /^(\d+)(?:\.(\d+))?([kKmM]?)$/.exec(value) : null;
  const unit = match?.[3]?.toLowerCase();
  const precision = unit === "k" ? 3 : unit === "m" ? 6 : 0;
  const fraction = match?.[2]?.replace(/0+$/, "") ?? "";
  return match && fraction.length <= precision ? Number(match[1] + fraction.padEnd(precision, "0")) : NaN;
}

function supportsVideoRateControl(options: RenderOptions) {
  const webm = isWebmOutput(options.out);
  const encoder = options.encoder ?? (webm ? "libvpx-vp9" : "libx264");
  return ((isMp4Output(options.out) || isMkvOutput(options.out)) &&
    (encoder === "libx264" || encoder === "libx265" || encoder === "libaom-av1"))
    || (isTsOutput(options.out) && encoder === "libx264")
    || (webm && (encoder === "libvpx" || encoder === "libvpx-vp9" || encoder === "libaom-av1"));
}

function resolveVideoBitrate(options: RenderOptions) {
  if (options.videoBitrate === undefined) return undefined;
  if (!supportsVideoRateControl(options)) {
    throw new Error("--video-bitrate requires MP4/MKV output with libx264, libx265 or libaom-av1, MPEG-TS with libx264, or WebM with libvpx, libvpx-vp9 or libaom-av1");
  }
  if (options.crf !== undefined) throw new Error("--video-bitrate cannot be combined with --crf");
  const bps = bitrateInBits(options.videoBitrate);
  if (!Number.isSafeInteger(bps) || bps < 64000 || bps > 200000000) {
    throw new Error("--video-bitrate requires 64k to 200M (for example, 2500k or 2.5M)");
  }
  return bps;
}

function resolveVideoRateControl(options: RenderOptions) {
  const videoBitrate = resolveVideoBitrate(options);
  if (options.encodingMaxRate === undefined && options.encodingBufferSize === undefined) {
    return { videoBitrate };
  }
  if (options.encodingMaxRate === undefined || options.encodingBufferSize === undefined) {
    throw new Error("Use --max-rate and --buffer-size together");
  }
  if (!supportsVideoRateControl(options)) {
    throw new Error("--max-rate and --buffer-size require MP4/MKV output with libx264, libx265 or libaom-av1, MPEG-TS with libx264, or WebM with libvpx, libvpx-vp9 or libaom-av1");
  }
  if ((isWebmOutput(options.out) || options.encoder === "libaom-av1") && videoBitrate === undefined) {
    throw new Error(`${options.encoder === "libaom-av1" ? "AV1" : "WebM"} --max-rate and --buffer-size require --video-bitrate`);
  }
  const maxRate = bitrateInBits(options.encodingMaxRate);
  if (!Number.isSafeInteger(maxRate) || maxRate < 64000 || maxRate > 200000000) {
    throw new Error("--max-rate requires 64k to 200M bits per second");
  }
  const bufferSize = bitrateInBits(options.encodingBufferSize);
  if (!Number.isSafeInteger(bufferSize) || bufferSize < 64000 || bufferSize > 1000000000) {
    throw new Error("--buffer-size requires 64k to 1000M bits");
  }
  if (videoBitrate !== undefined && videoBitrate > maxRate) {
    throw new Error("--video-bitrate must not exceed --max-rate");
  }
  return { videoBitrate, maxRate, bufferSize };
}

function validateMultipleRangeOutput(options: Pick<RenderOptions, "out" | "frameRanges">) {
  const { out, frameRanges } = options;
  if (frameRanges !== undefined &&
      !(isMp4Output(out) || isMkvOutput(out) || isMovOutput(out) || isWebmOutput(out) || isTsOutput(out) || audioFormatForOutput(out))) {
    throw new Error("Multiple video frame ranges require MP4, MKV, MOV or WebM output, MPEG-TS, or audio-only export");
  }
}

function validateEncoderOptions(options: RenderOptions) {
  if (options.reuseStaticFrames !== undefined && typeof options.reuseStaticFrames !== "boolean") {
    throw new TypeError("reuseStaticFrames must be a boolean");
  }
  if (options.reuseStaticFrames &&
      (!(isMp4Output(options.out) || isMkvOutput(options.out) || isMovOutput(options.out) ||
        isWebmOutput(options.out) || isTsOutput(options.out)) ||
        !["auto", "cpu"].includes(options.renderer ?? "auto"))) {
    throw new Error("--reuse-static-frames requires MP4, MKV, MOV, WebM, or MPEG-TS video output with the CPU or auto renderer");
  }
  const transport = isTsOutput(options.out);
  if (transport && (options.encoder ?? "libx264") !== "libx264") {
    throw new Error("MPEG-TS output requires libx264");
  }
  if (options.colorSpace !== undefined && !["default", "bt601", "bt709"].includes(options.colorSpace)) {
    throw new Error("--color-space expects default, bt601 or bt709 (SDR)");
  }
  if (options.colorSpace === "bt709") {
    const encoder = options.encoder ?? (isWebmOutput(options.out) ? "libvpx-vp9" : "libx264");
    const avcOrHevc = ((isMp4Output(options.out) || isMkvOutput(options.out)) &&
      (encoder === "libx264" || encoder === "libx265")) || (transport && encoder === "libx264");
    const av1 = (isMp4Output(options.out) || isMkvOutput(options.out) || isWebmOutput(options.out)) && encoder === "libaom-av1";
    const vp9 = isWebmOutput(options.out) && encoder === "libvpx-vp9";
    if (options.transparent || !(avcOrHevc || av1 || vp9)) {
      throw new Error("--color-space bt709 requires opaque software H.264/H.265 MP4/MKV, H.264 MPEG-TS, AV1 MP4/MKV, or AV1/VP9 WebM");
    }
  }
  if (options.av1Preset !== undefined) {
    if (options.encoder !== "libaom-av1" || !(isMp4Output(options.out) || isMkvOutput(options.out) || isWebmOutput(options.out))) {
      throw new Error("--av1-preset requires AV1 MP4, MKV or WebM output");
    }
    if (!av1Presets.includes(options.av1Preset)) {
      throw new Error("--av1-preset requires quality, balanced or draft");
    }
  }
  validateMultipleRangeOutput(options);
  if (options.gopSize !== undefined) {
    if (!Number.isInteger(options.gopSize) || options.gopSize < 1 || options.gopSize > 0x7fffffff) {
      throw new Error("--gop requires an integer from 1 to 2147483647 frames");
    }
    if (!supportsVideoRateControl(options)) {
      throw new Error("--gop requires software H.264, H.265, AV1, VP8 or VP9 video");
    }
  }
  if (options.metadata !== undefined) {
    const tags = options.metadata;
    if (!tags || typeof tags !== "object" || ![Object.prototype, null].includes(Object.getPrototypeOf(tags))) {
      throw new Error("metadata requires an object of string key/value pairs");
    }
    const entries = Object.entries(tags);
    if (entries.length && !isMp4Output(options.out) && !isMkvOutput(options.out) && !isWebmOutput(options.out) && !isMovOutput(options.out)) {
      throw new Error("--metadata requires MP4, MKV, MOV or WebM video output");
    }
    const keys = new Set(["encoder", "major_brand", "minor_version", "compatible_brands", "duration", "creation_time"]);
    for (const [key, value] of entries) {
      const normalized = key.toLowerCase();
      if (!/^[a-z][a-z0-9_.-]{0,63}$/i.test(key) || keys.has(normalized)) {
        throw new Error(`Invalid, reserved or duplicate metadata key: ${key}`);
      }
      if (typeof value !== "string" || !value || value.includes("\0")) {
        throw new Error(`Metadata value for ${key} must be nonempty text without NUL`);
      }
      keys.add(normalized);
    }
  }
  const webm = isWebmOutput(options.out);
  const gif = isGifOutput(options.out);
  if (options.separateAudioTo !== undefined) {
    if (typeof options.separateAudioTo !== "string" || !audioFormatForOutput(options.separateAudioTo)) {
      throw new Error("--separate-audio-to requires a .wav, .mp3, .aac or .m4a destination");
    }
    if (!(isMp4Output(options.out) || isMkvOutput(options.out) || webm || isMovOutput(options.out)) || options.muted) {
      throw new Error("--separate-audio-to requires an unmuted MP4, MKV, MOV or WebM render");
    }
    if (options.audioCodec !== undefined || options.stills !== undefined || options.rawFrames !== undefined) {
      throw new Error("--separate-audio-to uses the audio filename for codec selection and cannot be combined with audio-codec, stills or raw-frames");
    }
  }
  if (options.audioCodec !== undefined) {
    const choices: readonly VideoAudioCodec[] = webm ? ["opus"] : isMovOutput(options.out) ? ["pcm-16", "aac"] : transport ? ["aac"]
      : isMkvOutput(options.out) ? ["pcm-16", "opus"] : isMp4Output(options.out)
        ? (options.encoder === "libaom-av1" ? ["aac"] : options.encoder === "libx265" ? ["aac", "pcm-16"] : ["aac", "mp3", "pcm-16"]) : [];
    if (!choices.includes(options.audioCodec)) {
      throw new Error(choices.length ? `--audio-codec for this video output must be ${choices.join(" or ")}`
        : "--audio-codec only selects audio embedded in MP4, MKV, WebM or ProRes MOV; use --codec for audio-only output");
    }
  }
  validateOutputSampleRate(options, options.sampleRate);
  if (options.enforceAudioTrack !== undefined && typeof options.enforceAudioTrack !== "boolean") {
    throw new Error("enforceAudioTrack must be a boolean");
  }
  if (gif && options.enforceAudioTrack && !options.muted) throw new Error("GIF cannot contain an audio track");
  if (options.everyNthFrame !== undefined) {
    if (!gif) throw new Error("Frame sampling requires a .gif output filename");
    if (!Number.isSafeInteger(options.everyNthFrame) || options.everyNthFrame < 1 || options.everyNthFrame > 0xffffffff) {
      throw new Error("--every-nth-frame must be a positive 32-bit integer");
    }
  }
  if (options.numberOfGifLoops !== undefined) {
    if (!gif) throw new Error("GIF loop count requires a .gif output filename");
    if (!Number.isInteger(options.numberOfGifLoops) || options.numberOfGifLoops < 0 || options.numberOfGifLoops > 65535) {
      throw new Error("GIF loop count must be an integer from 0 to 65535");
    }
  }
  if (options.transparent !== undefined && typeof options.transparent !== "boolean") throw new Error("Transparent must be a boolean");
  const mov = isMovOutput(options.out);
  if (isMkvOutput(options.out) && options.encoder !== undefined &&
      options.encoder !== "libx264" && options.encoder !== "libx265" && options.encoder !== "libaom-av1") {
    throw new Error("MKV output requires libx264, libx265 or libaom-av1");
  }
  if (options.avcChromaFormat !== undefined) {
    if ((!isMp4Output(options.out) && !isMkvOutput(options.out)) || options.transparent) throw new Error("H.264 4:2:2/4:4:4 requires opaque .mp4 or .mkv output");
    if (options.encoder !== undefined && options.encoder !== "libx264") throw new Error("H.264 4:2:2/4:4:4 requires the libx264 encoder");
    if (options.avcChromaFormat !== "yuv422p" && options.avcChromaFormat !== "yuv444p") throw new Error("H.264 chroma format must be yuv422p or yuv444p");
  }
  if (options.x265Preset !== undefined) {
    if (options.encoder !== "libx265" || (!isMp4Output(options.out) && !isMkvOutput(options.out))) {
      throw new Error("--x265-preset requires H.265 MP4 or MKV with libx265");
    }
    if (!(x264Presets as readonly string[]).includes(options.x265Preset)) {
      throw new Error(`Invalid x265 preset: ${options.x265Preset}`);
    }
  }
  if (options.encoder === "libx265") {
    if (!isMp4Output(options.out) && !isMkvOutput(options.out)) throw new Error("H.265 requires a .mp4 or .mkv output filename");
    if (options.transparent) throw new Error("H.265 export does not support transparency");
    if (options.x264Preset !== undefined) throw new Error("H.265 does not accept an x264 preset");
  }
  if (options.encoder === "libaom-av1") {
    if (!isMp4Output(options.out) && !isMkvOutput(options.out) && !isWebmOutput(options.out)) throw new Error("AV1 requires a .mp4, .mkv or .webm output filename");
    if (options.transparent) throw new Error("AV1 export does not support transparency");
    if (options.x264Preset !== undefined) throw new Error("AV1 does not accept an x264 preset");
  }
  if (options.av1PixelFormat !== undefined) {
    if (options.encoder !== "libaom-av1") throw new Error("AV1 pixel format requires the libaom-av1 encoder");
    if (options.av1PixelFormat !== "yuv420p" && options.av1PixelFormat !== "yuv420p10le") {
      throw new Error("AV1 pixel format must be yuv420p or yuv420p10le");
    }
  }
  if (options.hevcPixelFormat !== undefined) {
    if (options.encoder !== "libx265") throw new Error("HEVC pixel format requires the libx265 encoder");
    if (options.hevcPixelFormat !== "yuv420p" && options.hevcPixelFormat !== "yuv420p10le") {
      throw new Error("H.265 pixel format must be yuv420p or yuv420p10le");
    }
  }
  if (options.proResBitsPerMacroblock !== undefined) {
    const bits = options.proResBitsPerMacroblock;
    if (!mov) throw new Error("proResBitsPerMacroblock requires a ProRes .mov output filename");
    if (!Number.isInteger(bits) || bits < 128 || bits > 8192) {
      throw new Error("proResBitsPerMacroblock must be an integer from 128 to 8192");
    }
  }
  if (!mov && (options.proResProfile !== undefined || options.proResPixelFormat !== undefined || options.encoder === "prores_ks")) {
    throw new Error("ProRes requires a .mov output filename");
  }
  if (mov) {
    if (options.proResPixelFormat !== undefined && !isProResPixelFormat(options.proResPixelFormat)) {
      throw new Error("ProRes pixelFormat must be yuv422p10le, yuv444p10le or yuva444p10le");
    }
    // An explicit profile can be validated before loading the project.
    if (options.proResProfile !== undefined) checkedProResSettings(options.proResProfile, options);

    if (options.encoder !== undefined && options.encoder !== "prores_ks") throw new Error("MOV output requires the prores_ks encoder");
    if (options.crf !== undefined || options.x264Preset !== undefined) throw new Error("ProRes does not accept CRF or x264 preset");
    return;
  }
  if (options.transparent && !webm && !gif) throw new Error("Transparent video output requires a .webm, .gif or ProRes .mov output filename");
  if (gif) {
    if (options.encoder !== undefined || options.crf !== undefined || options.x264Preset !== undefined) {
      throw new Error("GIF output does not accept video encoder or quality options");
    }
    if (options.audioWav !== undefined || options.audioTracks !== undefined) throw new Error("GIF output does not accept audio inputs");
    return;
  }
  const minCrf = webm && options.encoder === "libvpx" ? 4 : 0;
  const maxCrf = webm || options.encoder === "libaom-av1" ? 63 : 51;
  if (options.crf !== undefined && (!Number.isInteger(options.crf) || options.crf < minCrf || options.crf > maxCrf)) {
    throw new Error(`--crf requires an integer from ${minCrf} to ${maxCrf}`);
  }
  if (options.x264Preset !== undefined && !(x264Presets as readonly string[]).includes(options.x264Preset)) {
    throw new Error("--x264-preset requires a standard x264 preset");
  }
  if (webm) {
    if (options.encoder !== undefined && options.encoder !== "libvpx-vp9" && options.encoder !== "libvpx" && options.encoder !== "libaom-av1") {
      throw new Error("WebM output requires libvpx-vp9, libvpx or libaom-av1");
    }
    if (options.x264Preset !== undefined) throw new Error("WebM output does not accept an x264 preset");
  } else {
    if (options.encoder === "libvpx-vp9" || options.encoder === "libvpx") throw new Error(`${options.encoder} requires a .webm output filename`);
    if ((options.crf !== undefined || options.x264Preset !== undefined) && (options.encoder ?? "libx264") !== "libx264" && options.encoder !== "libx265" && options.encoder !== "libaom-av1") {
      throw new Error("--crf and --x264-preset require the libx264 encoder");
    }
  }
}

function validateOutputSampleRate(options: RenderOptions, rate: number | undefined, inherited = false) {
  if (rate === undefined) return;
  if (rate !== 44100 && rate !== 48000) throw new Error("--sample-rate requires 44100 or 48000 Hz");
  if (options.muted || isGifOutput(options.out)) throw new Error("--sample-rate cannot be used with --muted or GIF");
  const separateOrAudioOnly = audioFormatForOutput(options.separateAudioTo ?? options.out);
  if (rate === 44100 && separateOrAudioOnly === undefined
      && !((isMp4Output(options.out) || isTsOutput(options.out)) && options.audioCodec !== "pcm-16"
          || isMovOutput(options.out) && options.audioCodec === "aac")) {
    const guidance = inherited ? " (from calculateMetadata defaultSampleRate; explicitly use 48000 for this output)" : "";
    throw new Error("44100 Hz requires AAC or MP3 output, or a standalone WAV; embedded PCM and Opus stay at 48000 Hz" + guidance);
  }
}

// Metadata may fill an unspecified encoder, never change the output
// container or override an encoder explicitly selected by the caller.
function compositionEncoder(codec: NativeDefaultCodec | undefined, out: string): Encoder | undefined {
  if (codec === undefined) return;
  if (isMp4Output(out)) {
    if (codec === "h264") return "libx264";
    if (codec === "h265") return "libx265";
    if (codec === "av1") return "libaom-av1";
  }
  if (isMkvOutput(out)) {
    if (codec === "h264-mkv") return "libx264";
    if (codec === "h265") return "libx265";
    if (codec === "av1") return "libaom-av1";
  }
  if (isWebmOutput(out)) {
    if (codec === "vp8") return "libvpx";
    if (codec === "vp9") return "libvpx-vp9";
    if (codec === "av1") return "libaom-av1";
  }
  // MOV, TS, GIF and the audio-only suffixes already select their only native
  // codec. Their container-derived options require no encoder override.
}
function resolveRenderEncoding(options: RenderOptions) {
  validateMediaImageFormat(options.imageFormat, audioFormatForOutput(options.out) !== undefined, "imageFormat");
  validateEncoderOptions(options);
  const audioBitrate = resolveAudioBitrate(options);
  return { ...resolveVideoRateControl(options), audioBitrate };
}
type RenderEncoding = ReturnType<typeof resolveRenderEncoding>;

export function render(options: RenderOptions) {
  return renderWithProfileFallback(options);
}

async function renderWithProfileFallback(options: RenderOptions, proResFallback?: ProResProfile) {
  validateRenderCaptionTrack(options);
  // Remotion codecs with no explicit encoder must be validated after the
  // composition metadata is resolved. All other requests still preflight.
  const canInherit = options.remotionEntry && options.encoder === undefined &&
    (isMp4Output(options.out) || isMkvOutput(options.out) || isWebmOutput(options.out));
  const encoding = canInherit ? undefined : resolveRenderEncoding(options);
  if (options.onStart !== undefined && typeof options.onStart !== "function") throw new Error("onStart must be a function");
  options.signal?.throwIfAborted();
  const input = inputPath(options.input);
  const started = performance.now();
  if (options.remotionEntry) {
    return withRemotionRoot(input, root => renderInput(options, input, { root }, started, encoding, proResFallback), { ...options, isRendering: true });
  }
  requireNativeEntryOptions(options);
  return renderInput(options, input, await import(pathToFileURL(input).href), started, encoding, proResFallback);
}
// The auto-named CLI path is explicit about where project-authored data is
// allowed: only the filename stem, never a directory or a destination URL.
const exportSuffix: Record<NativeDefaultCodec, string> = {
  h264: ".mp4", "h264-mkv": ".mkv", "h264-ts": ".ts", h265: ".mp4", av1: ".mp4",
  vp8: ".webm", vp9: ".webm", prores: ".mov", gif: ".gif", wav: ".wav", mp3: ".mp3", aac: ".aac",
};
function implicitEncoderCodec(encoder: string | undefined): NativeDefaultCodec | undefined {
  if (encoder === undefined) return undefined;
  switch (encoder) {
    case "libvpx": return "vp8";
    case "libvpx-vp9": return "vp9";
    case "libx265": return "h265";
    case "libaom-av1": return "av1";
    case "prores_ks": return "prores";
    default: return "h264";
  }
}

type ResolvedScene = Awaited<ReturnType<typeof selectRenderScene>>;

async function defaultDestination(outDir: string, scene: ResolvedScene, suffix: string): Promise<string> {
  const name = scene.defaultOutName ?? scene.compositionId ?? "";
  const firstNamePart = name.split(".", 1)[0]!.trimEnd();
  if (!name || name !== name.trim() || name.endsWith(".") || Buffer.byteLength(name, "utf8") > 240 ||
    /[\u0000-\u001f\u007f<>:"/\\|?*]/u.test(name) ||
    /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/iu.test(firstNamePart)) {
    throw new Error("calculateMetadata defaultOutName must be a filename stem, not a path; use --out to select the destination explicitly");
  }
  const existing = await lstat(outDir).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) {
    throw new Error("The default out directory must be a real directory; use --out to select the destination explicitly");
  }
  return join(outDir, name + suffix);
}

type DefaultOutputRequest = SceneOptions & Pick<RenderOptions, "input" | "publicDir" | "assetMapFile"> & { codec?: string; encoder?: string };

export async function renderWithDefaultOutput(
  request: DefaultOutputRequest,
  makeRenderOptions: (out: string, codec: NativeDefaultCodec) => RenderOptions,
  artifactDir?: string,
) {
  const outDir = resolve("out");
  const input = inputPath(request.input);
  const started = performance.now();
  return withRemotionRoot(input, async root => {
    const module = { root };
    const scene = await selectRenderScene(request, module);
    const codec = request.codec ?? implicitEncoderCodec(request.encoder) ?? scene.defaultCodec ?? "h264";
    if (!Object.hasOwn(exportSuffix, codec)) throw new Error(`Unsupported output codec: ${codec}`);
    const out = await defaultDestination(outDir, scene, exportSuffix[codec as NativeDefaultCodec]);
    const options = makeRenderOptions(out, codec as NativeDefaultCodec);
    // Use the exact scene already evaluated for filename/codec metadata rather
    // than listing and reevaluating the project before exporting.
    return withCliArtifactDirectory(artifactDir, {
      files: [out, options.separateAudioTo, options.rawFrames], folders: [options.stills],
    }, onArtifact => renderInput({
      ...options, out, onArtifact: onArtifact ?? options.onArtifact, overwrite: options.overwrite ?? false,
    }, input, module, started, undefined, undefined, scene));
  }, { ...request, isRendering: true });
}

export type BatchExport = Readonly<{ id: string; out: string; codec: NativeDefaultCodec; frames: number }>;
export type BatchSkippedExport = Readonly<Pick<BatchExport, "id" | "out"> & { verification?: "mp4-packets" | "mp4-decoded" }>;
type BatchSourceRange = Readonly<{ startFrame: number; endFrameExclusive: number }>;
export type BatchPlannedExport = BatchExport & Readonly<{
  fps: number;
  durationSeconds: number;
  dimensions: Readonly<{ width: number; height: number }> | null;
  status: "ready" | "exists";
  /** Planned location for video frame artifacts; exists only if files were emitted. */
  artifactsDir?: string;
  /** Explicit encoder controls resolved by the batch; not a measured output bitrate. */
  encoding?: Readonly<{ targetVideoBitrateBps?: number; x264Preset?: X264Preset; targetAudioBitrateBps?: number }>;
  /** Present only after an existing MP4 passes a packet and metadata check. */
  verification?: "mp4-packets" | "mp4-decoded";
  /** Present only when sound was explicitly disabled for the batch. */
  muted?: true;
  /** Present only when all video outputs must have an audio track. */
  enforceAudioTrack?: true;
  /** Present for a single requested interval. Source indices are zero-based. */
  sourceRange?: BatchSourceRange;
  /** Present for a requested list of intervals, ordered by source frame. */
  sourceRanges?: readonly BatchSourceRange[];
  /** Chapter markers mapped onto the output frame clock, not source time. */
  chapters?: readonly Mp4Chapter[];
  /** Embedded tracks after applying the selected cut; paths are not included. */
  captions?: readonly RenderedCaptionTrack[];
  /** WAV layout and coverage on the selected source clock, without a local path. */
  narration?: BatchNarrationPlan;
}>;
/** Source ranges for an individual batch composition, with exclusive optional ends. */
export type BatchCompositionRanges = Readonly<{ id: string; ranges: readonly FrameRange[] }>;

/** Shallow input-prop overrides for one composition in a batch. */
export type BatchCompositionProps = Readonly<{ id: string; props: InputProps }>;

/** Source-clock chapters for one composition in a batch. */
export type BatchCompositionChapters = Readonly<{ id: string; chapters: readonly Mp4Chapter[] }>;

export type RenderBatchOptions = CompositionEntryOptions & Pick<RenderOptions,
  "renderer" | "engine" | "fonts" | "timeoutMs" | "configOverrides" | "scale" | "muted" | "enforceAudioTrack" | "reuseStaticFrames" | "crf" | "videoBitrate" | "x264Preset" | "av1Preset" | "sampleRate" | "audioBitrate"> & RangeOptions & {
  input: string;
  outDir: string;
  /** New directory, separate from outDir, with a subdirectory per video filename. */
  artifactsDir?: string;
  /** Shared time limit for batch preparation and all exports, before cleanup. */
  totalTimeoutMs?: number;
  /** Opt in to two independent native CPU exports. Default 1. */
  concurrency?: 1 | 2;
  /** Omit to render every registered composition in registration order. */
  compositionIds?: readonly string[];
  /** Shared source intervals, as in render(): zero-based with an exclusive end. */
  frameRanges?: readonly FrameRange[];
  /** Per-composition cuts. Unlisted compositions retain their full timeline. */
  compositionRanges?: readonly BatchCompositionRanges[];
  /** Per-composition props layered over shared inputProps. */
  compositionProps?: readonly BatchCompositionProps[];
  /** Per-composition chapter markers on the original composition clock. */
  compositionSourceChapters?: readonly BatchCompositionChapters[];
  /** Selectable source-clock subtitle files per composition. */
  compositionCaptions?: readonly BatchCompositionCaptions[];
  /** One supplemental WAV per composition, on the original source clock. */
  compositionNarration?: readonly BatchCompositionNarration[];
  /** Override each composition's declared codec. Otherwise use its own codec, or H.264. */
  codec?: NativeDefaultCodec;
  /** Explicit opaque pixel format, overriding composition metadata for each export. */
  pixelFormat?: "yuv420p" | "yuv422p" | "yuv444p" | "yuv420p10le";
  /** Leave existing non-empty regular files untouched. Does not validate their contents. */
  skipExisting?: boolean;
  /** With skipExisting, inspect existing MP4 outputs before starting any render. */
  verifyExisting?: boolean;
  /** Also decode the existing picture and sound, discarding the decoded output. */
  verifyDecode?: boolean;
  /** Caller-defined immutable revision label, recorded as a digest in MP4 batches. */
  revision?: string;
  onCompositionProgress?: (id: string, progress: RenderProgress) => void;
  onCompositionComplete?: (result: BatchExport) => void;
  onCompositionSkipped?: (result: BatchSkippedExport) => void;
};
const maxBatchCompositions = 64;

function batchManifestRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
}

export function resolveBatchCompositionProps(input: unknown): ReadonlyMap<string, InputProps> {
  const result = new Map<string, InputProps>();
  if (input === undefined) return result;
  if (!Array.isArray(input) || !input.length || input.length > maxBatchCompositions) {
    throw new Error("compositionProps requires a list of 1–64 composition prop sets");
  }
  for (const entry of input) {
    if (!batchManifestRecord(entry) || Object.keys(entry).some(key => key !== "id" && key !== "props") ||
      typeof entry.id !== "string" || !/^[A-Za-z0-9-]+$/u.test(entry.id) || !batchManifestRecord(entry.props)) {
      throw new Error("Each batch prop set requires an id and a plain props object");
    }
    if (result.has(entry.id)) throw new Error("Duplicate batch prop set: " + entry.id);
    result.set(entry.id, { ...entry.props });
  }
  return result;
}

export function mergeBatchCompositionProps(inputProps: InputProps | undefined, overrides: InputProps | undefined) {
  return overrides === undefined ? inputProps : { ...propsObject(inputProps, "inputProps"), ...overrides };
}

export function resolveBatchSourceChapters(input: unknown): ReadonlyMap<string, readonly Mp4Chapter[]> {
  const result = new Map<string, readonly Mp4Chapter[]>();
  if (input === undefined) return result;
  if (!Array.isArray(input) || !input.length || input.length > maxBatchCompositions) {
    throw new Error("compositionSourceChapters requires a list of 1–64 composition chapter sets");
  }
  for (const entry of input) {
    if (!batchManifestRecord(entry) || Object.keys(entry).some(key => key !== "id" && key !== "chapters") ||
      typeof entry.id !== "string" || !/^[A-Za-z0-9-]+$/u.test(entry.id) ||
      !Array.isArray(entry.chapters) || !entry.chapters.length) {
      throw new Error("Each batch chapter set requires an id and nonempty chapters");
    }
    if (result.has(entry.id)) throw new Error("Duplicate batch chapter set: " + entry.id);
    // Copy and validate before awaiting project metadata. Duration checks follow discovery.
    result.set(entry.id, resolveMp4Chapters(entry.chapters, 0xffffffff, "source for " + entry.id));
  }
  return result;
}

export function resolveBatchCompositionRanges(input: unknown): ReadonlyMap<string, readonly FrameRange[]> {
  const result = new Map<string, readonly FrameRange[]>();
  if (input === undefined) return result;
  if (!Array.isArray(input) || input.length < 1 || input.length > maxBatchCompositions) {
    throw new Error("compositionRanges requires a list of 1–64 composition cuts");
  }
  for (const cut of input) {
    if (!batchManifestRecord(cut) || Object.keys(cut).some(key => key !== "id" && key !== "ranges") ||
      typeof cut.id !== "string" || !/^[A-Za-z0-9-]+$/u.test(cut.id) ||
      !Array.isArray(cut.ranges) || !cut.ranges.length || cut.ranges.length > 256) {
      throw new Error("Each composition cut requires an id and 1–256 ranges");
    }
    if (result.has(cut.id)) throw new Error("Duplicate batch composition cut: " + cut.id);
    result.set(cut.id, Array.from(cut.ranges, (range: unknown): FrameRange => {
      if (!batchManifestRecord(range) || Object.keys(range).some(key => key !== "startFrame" && key !== "endFrame") ||
        typeof range.startFrame !== "number" || !Number.isSafeInteger(range.startFrame) ||
        range.startFrame < 0 || range.startFrame >= 0xffffffff ||
        (range.endFrame !== undefined && (typeof range.endFrame !== "number" ||
          !Number.isSafeInteger(range.endFrame) || range.endFrame <= range.startFrame || range.endFrame > 0xffffffff))) {
        throw new Error("Invalid source frame range for " + cut.id + "; use startFrame and optional exclusive endFrame");
      }
      return { startFrame: range.startFrame, endFrame: range.endFrame };
    }));
  }
  return result;
}

type BatchJob = { result: BatchExport; planned: BatchPlannedExport; request: RenderOptions; scene: ResolvedScene; mp4PixelFormat?: string; audioSampleRate: number; preparedCaptions?: readonly PreparedRenderCaptionTrack[]; narration?: PreparedBatchNarration; revisionTag?: string; verifiedFile?: string };

/** Report resolved filenames and timings without starting the renderer or writing output. */
export function planBatch(options: Omit<RenderBatchOptions, "onCompositionProgress" | "onCompositionComplete" | "onCompositionSkipped">): Promise<BatchPlannedExport[]> {
  return withPreparedBatch(options, true, jobs => Promise.resolve(jobs.map(job => job.planned)));
}

/** Discover one catalog and export in order, optionally with two CPU workers. */
export function renderBatch(options: RenderBatchOptions): Promise<BatchExport[]> {
  const concurrency = options.concurrency ?? 1;
  return withPreparedBatch(options, false, async (jobs, input, module, deadline) => {
    const completed: (BatchExport | undefined)[] = [];
    // Only the opt-in parallel path needs a separate cancellation source.
    const siblingFailure = concurrency > 1 ? new AbortController() : undefined;
    const stopFinalizing = siblingFailure && deadline
      ? AbortSignal.any([deadline, siblingFailure.signal]) : siblingFailure?.signal ?? deadline;
    let next = 0;
    let failure: { id: string; cause: unknown } | undefined;
    const siblingCleanupErrors: unknown[] = [];
    const worker = async () => {
      while (!failure && next < jobs.length) {
        const index = next++;
        const job = jobs[index]!;
        const { request, scene, result } = job;
        const { id } = result;
        const signal = siblingFailure && request.signal
          ? AbortSignal.any([request.signal, siblingFailure.signal]) : siblingFailure?.signal ?? request.signal;
        try {
          signal?.throwIfAborted();
          if (job.planned.status === "exists") {
            const existing = await findBatchOutput(result.out, true, true);
            signal?.throwIfAborted();
            if (job.verifiedFile !== undefined && (!existing || batchFileIdentity(existing) !== job.verifiedFile)) {
              throw new Error("Verified MP4 changed during the batch; rerun verification: " + result.out);
            }
            if (!existing && options.artifactsDir !== undefined) {
              throw new Error("Output disappeared after batch artifact planning; rerun the batch: " + result.out);
            }
            if (existing) {
              options.onCompositionSkipped?.({ id, out: result.out,
                ...(job.planned.verification === undefined ? {} : { verification: job.planned.verification }) });
              continue;
            }
          }
          await job.narration?.ensureUnchanged();
          signal?.throwIfAborted();
          await withCliArtifactDirectory(job.planned.artifactsDir, { files: [result.out] }, async onArtifact => {
            const renderJob = (mediaStage?: string) =>
              renderInput({ ...request, signal, onArtifact }, input, module, performance.now(), undefined,
                undefined, scene, stopFinalizing, job.preparedCaptions, job.revisionTag, mediaStage);
            if (!onArtifact) return renderJob();
            await publishBatchArtifactVideo(result.out, stopFinalizing, renderJob);
          });
          completed[index] = result;
          options.onCompositionComplete?.(result);
        } catch (cause) {
          if (!failure) {
            failure = { id, cause };
            // Keep ordinary caller cancellation separate from publication. A
            // batch deadline already reaches active finalization independently.
            if (!request.signal?.aborted) siblingFailure?.abort(new Error("Another batch composition failed: " + id));
          } else if (cause instanceof AggregateError) {
            siblingCleanupErrors.push(cause);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    const outputs = completed.filter((result): result is BatchExport => result !== undefined);
    if (failure) {
      const { id, cause } = failure;
      const previous = outputs.length ? "; finished: " + outputs.map(result => result.id).join(", ") : "";
      const message = "Batch stopped at " + id + previous + ". " +
        (cause instanceof Error ? cause.message : String(cause));
      if (siblingCleanupErrors.length) {
        throw new AggregateError([cause, ...siblingCleanupErrors], message + "; another worker failed during cleanup");
      }
      throw new Error(message, { cause });
    }
    return outputs;
  });
}

async function publishBatchArtifactVideo(out: string, signal: AbortSignal | undefined,
  render: (staged: string) => Promise<unknown>) {
  signal?.throwIfAborted();
  const parent = dirname(out);
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, ".rendrix-batch-artifact-"));
  const staged = join(dir, "video" + extname(out));
  const cleanup = () => rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 });
  try {
    // Only the destination is shared with the rest of the batch. If the
    // callback fails while FFmpeg is closing a Windows handle, all engine
    // partials still belong to this directory. Never scan for or unlink
    // any other job's output or partials.
    await render(staged);
    signal?.throwIfAborted();
    await link(staged, out);
  } catch (error) {
    try { await cleanup(); } catch (failure) {
      throw new AggregateError([error, failure], "Batch artifact render and media cleanup failed: " + String(error));
    }
    throw error;
  }
  await cleanup();
}

async function findBatchOutput(out: string, allowExisting: boolean, requireData: boolean) {
  const existing = await lstat(out, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (existing && (!allowExisting || !existing.isFile())) throw new Error("Batch output already exists: " + out);
  if (existing && requireData && existing.size === 0n) throw new Error("Cannot skip empty batch output: " + out);
  return existing;
}

function batchFileIdentity(file: NonNullable<Awaited<ReturnType<typeof findBatchOutput>>>) {
  return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":");
}

async function withPreparedBatch<T>(
  options: RenderBatchOptions,
  dryRun: boolean,
  use: (jobs: BatchJob[], input: string, module: InputModule, deadline?: AbortSignal) => Promise<T>,
): Promise<T> {
  const { totalTimeoutMs, signal } = options;
  if (totalTimeoutMs === undefined) return prepareBatch(options, dryRun, use);
  if (!Number.isSafeInteger(totalTimeoutMs) || totalTimeoutMs < 1 || totalTimeoutMs > 2_147_483_647) {
    throw new RangeError("Invalid batch totalTimeoutMs: expected an integer from 1 to 2147483647");
  }
  signal?.throwIfAborted();
  const deadline = new AbortController();
  const combined = signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(new Error(`Batch exceeded its total timeout of ${totalTimeoutMs} ms`)), totalTimeoutMs);
  try {
    return await prepareBatch({ ...options, signal: combined }, dryRun, use, deadline.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function prepareBatch<T>(
  options: RenderBatchOptions,
  dryRun: boolean,
  use: (jobs: BatchJob[], input: string, module: InputModule, deadline?: AbortSignal) => Promise<T>,
  deadline?: AbortSignal,
): Promise<T> {
  const { input: entry, signal, metadataTimeoutMs, inputProps, codec, compositionIds, muted, enforceAudioTrack, skipExisting, verifyExisting, verifyDecode, revision,
    onCompositionProgress, onCompositionComplete, onCompositionSkipped } = options;
  signal?.throwIfAborted();
  validateMetadataTimeout(metadataTimeoutMs);
  if (typeof options.outDir !== "string" || !options.outDir.trim() ||
      options.outDir.includes("://") || options.outDir.includes("\0") ||
      options.outDir.startsWith("//") || options.outDir.startsWith("\\\\")) {
    throw new Error("renderBatch requires a local output directory");
  }
  if (codec !== undefined && !Object.hasOwn(exportSuffix, codec)) throw new Error("Unsupported output codec: " + String(codec));
  if (muted !== undefined && typeof muted !== "boolean") throw new TypeError("Batch muted must be a boolean");
  if (skipExisting !== undefined && typeof skipExisting !== "boolean") throw new TypeError("Batch skipExisting must be a boolean");
  if (verifyExisting !== undefined && typeof verifyExisting !== "boolean") throw new TypeError("Batch verifyExisting must be a boolean");
  if (verifyExisting && !skipExisting) throw new Error("Batch --verify-existing requires --skip-existing");
  if (verifyDecode !== undefined && typeof verifyDecode !== "boolean") throw new TypeError("Batch verifyDecode must be a boolean");
  if (verifyDecode && !verifyExisting) throw new Error("Batch --verify-decode requires --verify-existing");
  if (enforceAudioTrack !== undefined && typeof enforceAudioTrack !== "boolean") throw new TypeError("Batch enforceAudioTrack must be a boolean");
  if (enforceAudioTrack && muted) throw new Error("Batch --enforce-audio-track cannot be used with --muted");
  if (enforceAudioTrack && skipExisting && !verifyExisting) {
    throw new Error("Batch --enforce-audio-track with --skip-existing requires --verify-existing");
  }
  if (revision !== undefined) {
    if (typeof revision !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(revision)) {
      throw new Error("Batch revision must be a 1–128 character label (letters, digits, dot, underscore or hyphen)");
    }
    if (skipExisting && !verifyExisting) throw new Error("Batch revision with --skip-existing requires --verify-existing");
  }

  if (compositionIds !== undefined && (!Array.isArray(compositionIds) || !compositionIds.length ||
      compositionIds.length > maxBatchCompositions || compositionIds.some(id => typeof id !== "string" || !/^[A-Za-z0-9-]+$/u.test(id)) ||
      new Set(compositionIds).size !== compositionIds.length)) {
    throw new Error("renderBatch requires 1–64 unique composition IDs when specified");
  }
  if ((onCompositionProgress !== undefined && typeof onCompositionProgress !== "function") ||
      (onCompositionComplete !== undefined && typeof onCompositionComplete !== "function") ||
      (onCompositionSkipped !== undefined && typeof onCompositionSkipped !== "function")) {
    throw new TypeError("Batch progress, completion and skip handlers must be functions");
  }
  const input = inputPath(entry), outDir = resolve(options.outDir);
  const artifactsRoot = options.artifactsDir === undefined ? undefined :
    await resolveCliArtifactDirectory(options.artifactsDir, { files: [], folders: [outDir] });
  if (artifactsRoot !== undefined) await assertNewCliArtifactDirectory(artifactsRoot);
  const selection = compositionIds?.slice();
  const configOverrides = { ...options.configOverrides };
  const rangeOptions = { startFrame: options.startFrame, endFrame: options.endFrame, frames: options.frames,
    frameRanges: Array.isArray(options.frameRanges) ? options.frameRanges.map(range => range && { ...range }) : options.frameRanges };
  const hasRange = Object.values(rangeOptions).some(value => value !== undefined);
  if (hasRange && options.compositionRanges !== undefined) throw new Error("Choose either shared frame options or compositionRanges");
  const compositionRanges = resolveBatchCompositionRanges(options.compositionRanges);
  const compositionProps = resolveBatchCompositionProps(options.compositionProps);
  const compositionChapters = resolveBatchSourceChapters(options.compositionSourceChapters);
  const compositionCaptions = new Map(readBatchCompositionCaptions(options.compositionCaptions).map(({id, tracks}) => [id, tracks]));
  const compositionNarration = new Map(readBatchNarrationManifest(options.compositionNarration).map(entry => [entry.id, entry]));
  const renderer = previewRenderer(options.renderer);
  if (options.concurrency !== undefined && options.concurrency !== 1 && options.concurrency !== 2) {
    throw new RangeError("Batch concurrency must be 1 or 2");
  }
  if (options.concurrency === 2 && renderer !== "cpu") throw new Error("Batch concurrency 2 requires renderer cpu");
  const run = async (module: InputModule) => {
    if (options.concurrency === 2 && module.plugins !== undefined) {
      throw new Error("Batch concurrency 2 does not support entry plugins");
    }
    if (typeof module.root !== "function") throw new Error("renderBatch requires a named Rendrix root or a Remotion entry");
    const catalog = discoverRoot(module.root as ComponentType);
    const ids = selection ?? [...catalog.keys()];
    if (ids.length > maxBatchCompositions) throw new Error("Select no more than 64 compositions in one batch");
    for (const id of ids) if (!catalog.has(id)) throw new Error("Unknown composition: " + id);
    for (const id of compositionProps.keys()) {
      if (!catalog.has(id)) throw new Error("Unknown composition in batch props: " + id);
    }
    for (const id of compositionRanges.keys()) {
      if (!catalog.has(id)) throw new Error("Unknown composition in batch cuts: " + id);
    }
    for (const id of compositionChapters.keys()) {
      if (!catalog.has(id)) throw new Error("Unknown composition in batch chapters: " + id);
    }
    for (const id of compositionCaptions.keys()) {
      if (!catalog.has(id)) throw new Error("Unknown composition in batch captions: " + id);
    }
    for (const id of compositionNarration.keys()) {
      if (!catalog.has(id)) throw new Error("Unknown composition in batch narration: " + id);
    }
    let captionBytes = 0;
    const jobs: BatchJob[] = [];
    const outputs = new Set<string>();
    // All IDs, names and existing destination collisions are checked before any worker starts.
    for (const id of ids) {
      const overrides = compositionProps.get(id);
      const wrapperProps = mergeBatchCompositionProps(inputProps, overrides);
      const scene = sceneFromRootEntry(await resolveEntry(catalog.get(id)!, true, wrapperProps, signal, metadataTimeoutMs));
      const selectedCodec = codec ?? scene.defaultCodec ?? "h264";
      const out = await defaultDestination(outDir, scene, exportSuffix[selectedCodec]);
      if (artifactsRoot !== undefined && audioFormatForOutput(out)) {
        throw new Error("Batch --artifacts-dir requires video output: " + id);
      }
      if (revision !== undefined && !isMp4Output(out)) throw new Error("Batch revision requires MP4 output: " + id);
      const nameKey = out.normalize("NFC").toLowerCase();
      if (outputs.has(nameKey)) throw new Error("Duplicate batch output filename: " + out);
      outputs.add(nameKey);
      const existing = await findBatchOutput(out, dryRun || skipExisting === true, skipExisting === true);
      const assignedRanges = compositionRanges.get(id);
      const selection = assignedRanges === undefined ? rangeOptions : assignedRanges.length === 1
        ? { ...assignedRanges[0]! } : { frameRanges: assignedRanges };
      let request: RenderOptions = { input, out, composition: id, renderer, engine: options.engine,
        encoder: compositionEncoder(selectedCodec, out), fonts: options.fonts, overwrite: false, signal,
        scale: options.scale, configOverrides, timeoutMs: options.timeoutMs, muted, enforceAudioTrack, reuseStaticFrames: options.reuseStaticFrames,
        crf: options.crf, videoBitrate: options.videoBitrate, x264Preset: options.x264Preset,
        av1Preset: options.av1Preset, sampleRate: options.sampleRate, audioBitrate: options.audioBitrate, ...selection,
        onProgress: onCompositionProgress && (progress => onCompositionProgress(id, progress)) };
      const config = exportConfig(scene.config, request.configOverrides);
      let windows;
      try {
        validateMultipleRangeOutput(request);
        windows = normalizeFrameRanges(selection, config.durationInFrames);
        if (request.frameRanges !== undefined) request.frameRanges = windows;
      } catch (cause) {
        throw new Error("Batch frame range for " + id + " (" + config.durationInFrames + " frames): " +
          (cause instanceof Error ? cause.message : String(cause)), { cause });
      }
      const audioOnly = audioFormatForOutput(out) !== undefined;
      if (audioOnly && muted) throw new Error("Batch --muted cannot export audio-only composition " + id + "; select video compositions or use a video codec");
      let dimensions, mp4PixelFormat: string | undefined, resolvedSampleRate: number | undefined;
      let encoding: BatchPlannedExport["encoding"];
      let chapters: readonly Mp4Chapter[] | undefined;
      let preparedCaptions: PreparedRenderCaptionTrack[] | undefined;
      let narration: PreparedBatchNarration | undefined;
      try {
        // Plan the same resolved output as a single render, without loading
        // the engine. A problem in the last scene must not start the first.
        if (enforceAudioTrack && audioOnly) throw new Error("--enforce-audio-track requires video output");
        if (enforceAudioTrack && skipExisting && !isMp4Output(out)) {
          throw new Error("--enforce-audio-track with verified resume requires MP4 output");
        }
        if (options.pixelFormat !== undefined) request = withBatchPixelFormat(request, options.pixelFormat);
        const authoredChapters = compositionChapters.get(id);
        if (authoredChapters !== undefined) {
          if (!isMp4Output(out)) throw new Error("Source chapters require MP4 video output");
          chapters = packSourceMp4Chapters(authoredChapters, config.durationInFrames, windows);
          request.chapters = chapters;
        }
        const tracks = compositionCaptions.get(id);
        if (tracks !== undefined) {
          request.captionTracks = tracks;
          preparedCaptions = await loadRenderCaptions(request, {
            fps: config.fps, durationInFrames: config.durationInFrames, frameRanges: windows,
          });
          for (const track of preparedCaptions) captionBytes += Buffer.byteLength(track.srt);
          if (captionBytes > 32 * 1024 * 1024) throw new Error("Retimed batch captions exceed 32 MiB");
        }
        const narrationEntry = compositionNarration.get(id);
        if (narrationEntry !== undefined) {
          if (muted || isGifOutput(out)) throw new Error("Batch narration requires an audio-capable output without --muted");
          const { wav, startFrame = 0 } = narrationEntry;
          narration = await inspectBatchNarration(wav, config.fps, windows, startFrame, signal);
          if (startFrame === 0) request.audioWav = narration.wav;
          else request.audioTracks = [{ path: narration.wav, startFrame }];
        }
        const output = resolveSceneRenderOptions(request, scene);
        const { videoBitrate, audioBitrate } = resolveRenderEncoding(output);
        if (videoBitrate !== undefined || audioBitrate !== undefined || output.x264Preset !== undefined) {
          encoding = {
            ...(videoBitrate === undefined ? {} : { targetVideoBitrateBps: videoBitrate }),
            ...(output.x264Preset === undefined ? {} : { x264Preset: output.x264Preset }),
            ...(audioBitrate === undefined ? {} : { targetAudioBitrateBps: audioBitrate }),
          };
        }
        ({ dimensions, sampleRate: resolvedSampleRate } = validateResolvedRenderOutput(output, scene, config));
        if (isMp4Output(out)) {
          mp4PixelFormat = output.av1PixelFormat ?? output.hevcPixelFormat ?? output.avcChromaFormat ?? "yuv420p";
        }
      } catch (cause) {
        throw new Error("Batch output for " + id + ": " +
          (cause instanceof Error ? cause.message : String(cause)), { cause });
      }
      const frames = windows.reduce((total, range) => total + range.endFrame - range.startFrame, 0);
      const sourceRanges = windows.map(({ startFrame, endFrame }) => ({ startFrame, endFrameExclusive: endFrame }));
      const result = { id, out, codec: selectedCodec, frames } as const;
      // Keep previous stamps for jobs without the new delivery controls.
      // Use the normalized target so e.g. 192k and 0.192M resume the same job.
      const stampFields = encoding === undefined ? [revision, id, sourceRanges] : [revision, id, sourceRanges, encoding];
      // No project text, paths, or unresolved input props are written to the file.
      const revisionTag = revision === undefined ? undefined : "rendrix-batch-v1:" +
        new Bun.CryptoHasher("sha256").update(JSON.stringify(stampFields)).digest("hex");
      jobs.push({ result, request, scene, revisionTag, mp4PixelFormat, audioSampleRate: resolvedSampleRate ?? 48_000, preparedCaptions, narration, planned: { ...result, fps: config.fps,
        durationSeconds: frames / config.fps, dimensions, status: existing ? "exists" : "ready",
        ...(artifactsRoot === undefined || (existing && skipExisting) ? {} : { artifactsDir: join(artifactsRoot, basename(out)) }),
        ...(encoding === undefined ? {} : { encoding }),
        ...(chapters === undefined ? {} : { chapters }),
        ...(narration === undefined ? {} : { narration: narration.plan }),
        ...(preparedCaptions === undefined ? {} : { captions: preparedCaptions.map(({ language, cueCount }) => ({ language, cueCount })) }),
        ...(muted ? { muted: true as const } : {}),
        ...(enforceAudioTrack ? { enforceAudioTrack: true as const } : {}),
        ...(request.frameRanges !== undefined ? { sourceRanges } : hasRange || assignedRanges !== undefined ? { sourceRange: sourceRanges[0]! } : {}) } });
    }
    for (const job of jobs) {
      if (job.narration && outputs.has(job.narration.wav.normalize("NFC").toLowerCase())) {
        throw new Error("A batch narration source cannot also be a batch destination: " + job.result.id);
      }
    }
    if (verifyExisting) {
      const requestedTimeout = options.timeoutMs ?? (verifyDecode ? 120_000 : 30_000);
      if (!Number.isSafeInteger(requestedTimeout) || requestedTimeout < 1 || requestedTimeout > 2_147_483_647) {
        throw new Error("Invalid batch verification timeoutMs");
      }
      const timeout = verifyDecode ? requestedTimeout : Math.min(requestedTimeout, 30_000);
      for (const job of jobs) {
        if (job.planned.status !== "exists") continue;
        const { id, out } = job.result;
        try {
          const before = await findBatchOutput(out, true, true);
          if (!before) throw new Error("Existing output disappeared");
          const identity = batchFileIdentity(before);
          await verifyBatchMp4({ ...job.planned, pixelFormat: job.mp4PixelFormat, captionTracks: job.preparedCaptions, revisionTag: job.revisionTag, verifyDecode, requireAudio: job.narration !== undefined, audioSampleRate: job.audioSampleRate }, timeout, signal);
          const after = await findBatchOutput(out, true, true);
          if (!after || batchFileIdentity(after) !== identity) throw new Error("Output changed during verification");
          job.verifiedFile = identity;
          job.planned = { ...job.planned, verification: verifyDecode ? "mp4-decoded" : "mp4-packets" };
        } catch (cause) {
          throw new Error("Cannot verify existing batch output for " + id + ": " +
            (cause instanceof Error ? cause.message : String(cause)) + ". File left untouched: " + out, { cause });
        }
      }
    }
    signal?.throwIfAborted();
    return withBatchCliArtifactRoot(dryRun || jobs.every(job => !job.planned.artifactsDir) ? undefined : artifactsRoot,
      () => use(jobs, input, module, deadline));
  };
  if (options.remotionEntry) return withRemotionRoot(input, root => run({ root }), { ...options, isRendering: true });
  requireNativeEntryOptions(options);
  const module = await waitForRenderOperation(() => import(pathToFileURL(input).href), undefined, "batch entry", signal);
  signal?.throwIfAborted();
  return run(module);
}

type InclusiveFrameRange = readonly [number, number | null];
type VideoRateOptions = Pick<RenderOptions, "videoBitrate" | "encodingMaxRate" | "encodingBufferSize">;
type NoVideoRateOptions = { [K in keyof VideoRateOptions]?: never };
type AudioOutputRate = 44100 | 48000;
type RenderMediaAudio<Embedded> = (Embedded & { separateAudioTo?: never })
  | { separateAudioTo: string; audioCodec?: never; audioBitrate?: string; sampleRate?: AudioOutputRate };
type Mp4AudioOptions<Compressed extends "aac" | "mp3"> =
  | { audioCodec?: Compressed; audioBitrate?: string; sampleRate?: AudioOutputRate }
  | { audioCodec: "pcm-16"; audioBitrate?: never; sampleRate?: 48000 };
type MkvAudioOptions = { audioCodec?: "pcm-16"; audioBitrate?: never; sampleRate?: 48000 }
  | { audioCodec: "opus"; audioBitrate?: string; sampleRate?: 48000 };
type ProResAudioOptions = { audioCodec?: "pcm-16"; audioBitrate?: never; sampleRate?: 48000 }
  | { audioCodec: "aac"; audioBitrate?: string; sampleRate?: AudioOutputRate };
/** The actual frame count and scheduling of the prepared native export. */
export type OnStartData = Readonly<{ frameCount: number; parallelEncoding: boolean; resolvedConcurrency: 1 }>;

/** Native export progress, including the boundary before output finalization. */
export type RenderMediaProgress = Readonly<{
  progress: number;
  renderedFrames: number;
  phase: "rendering" | "finalizing" | "complete";
  /** Milliseconds from native export setup to the last visual frame acknowledgement. */
  renderedDoneIn: number | null;
}>;
type NullableMediaEncodingKey = "crf" | "videoBitrate" | "encodingMaxRate" | "encodingBufferSize"
  | "audioBitrate" | "metadata" | "gopSize" | "x264Preset" | "x265Preset" | "colorSpace" | "sampleRate";
// Preserve the codec discriminants: null can mean unset, but non-null values
// still have to be legal for the selected codec and audio destination.
type WithNullableMediaEncodingDefaults<T> = {
  [K in keyof T]: K extends NullableMediaEncodingKey ? T[K] | null : T[K];
};

type BaseRenderMediaOptions = WithNullableMediaEncodingDefaults<Pick<RenderOptions,
  "input" | "inputProps" | "publicDir" | "assetMapFile" | "renderer" | "engine" | "scale" | "muted" | "reuseStaticFrames" |
  "overwrite" | "signal" | "timeoutMs" | "metadataTimeoutMs" | "onStart" | "onArtifact" | "colorSpace" | "configOverrides" | "audioTracks" | "audioWav" | "chapters" | "sourceChapters"> & CancelOptions & {
  composition: { id: string };
  outputLocation?: string | null;
  /** Prefer embedded PCM16 when supported; an explicit audioCodec wins. */
  preferLossless?: boolean | null;
  /** Reports native frame progress; 1 means the requested artifact is ready. */
  onProgress?: (progress: RenderMediaProgress) => void;
  /** Reports native frame acknowledgements. The render promise signals file completion. */
  onNativeProgress?: (progress: RenderProgress) => void;
  frameRange?: number | InclusiveFrameRange | readonly InclusiveFrameRange[] | null;
} & (
  | (({ codec: "wav"; audioBitrate?: never; sampleRate?: AudioOutputRate }
      | { codec: "mp3" | "aac"; audioBitrate?: string; sampleRate?: AudioOutputRate })
      & NoVideoRateOptions & { imageFormat?: "none"; scale?: never; metadata?: never; gopSize?: never; audioCodec?: never; separateAudioTo?: never;
        pixelFormat?: never; x264Preset?: never; crf?: never; enforceAudioTrack?: never;
        proResProfile?: never; proResBitsPerMacroblock?: never; numberOfGifLoops?: never; everyNthFrame?: never; transparent?: never })
  | ({ codec: "h264"; x264Preset?: X264Preset; pixelFormat?: "yuv420p" | AvcChromaFormat } & VideoRenderMediaOptions & VideoRateOptions
      & RenderMediaAudio<Mp4AudioOptions<"aac" | "mp3">>)
  | ({ codec: "h264-mkv"; x264Preset?: X264Preset; pixelFormat?: "yuv420p" | AvcChromaFormat }
      & RenderMediaAudio<MkvAudioOptions> & VideoRenderMediaOptions & VideoRateOptions)
  | ({ codec: "h264-ts"; x264Preset?: X264Preset; pixelFormat?: "yuv420p"; audioCodec?: "aac";
       audioBitrate?: string; sampleRate?: AudioOutputRate; metadata?: never; separateAudioTo?: never }
      & VideoRenderMediaOptions & VideoRateOptions)
  | ({ codec: "h265"; x264Preset?: never; x265Preset?: X265Preset; pixelFormat?: HevcPixelFormat } & VideoRenderMediaOptions & VideoRateOptions
      & (RenderMediaAudio<Mp4AudioOptions<"aac">>
        | (Extract<MkvAudioOptions, { audioCodec: "opus" }> & { outputLocation: string; separateAudioTo?: never })))
  | ({ codec: "av1"; av1Preset?: Av1Preset; x264Preset?: never; pixelFormat?: Av1PixelFormat } & VideoRenderMediaOptions & VideoRateOptions
      & (RenderMediaAudio<{ audioCodec?: "aac"; audioBitrate?: string; sampleRate?: AudioOutputRate }>
        | (MkvAudioOptions & { outputLocation: string; separateAudioTo?: never })))
  | ({ codec: "vp8" | "vp9"; x264Preset?: never; pixelFormat?: "yuv420p" | "yuva420p" } & VideoRenderMediaOptions & VideoRateOptions
      & RenderMediaAudio<{ audioCodec?: "opus"; audioBitrate?: string; sampleRate?: 48000 }>)
  | (NoVideoRateOptions & RenderMediaAudio<ProResAudioOptions> & { codec: "prores"; metadata?: RenderOptions["metadata"]; gopSize?: never; proResProfile?: ProResProfile; proResBitsPerMacroblock?: number | null; imageFormat?: "png";
      pixelFormat?: ProResPixelFormat; enforceAudioTrack?: boolean;
      x264Preset?: never; crf?: never; numberOfGifLoops?: never; everyNthFrame?: never; transparent?: never })
  | (NoVideoRateOptions & { codec: "gif"; metadata?: never; gopSize?: never; x264Preset?: never; pixelFormat?: never; crf?: never; enforceAudioTrack?: never;
      audioBitrate?: never; audioCodec?: never; sampleRate?: never; separateAudioTo?: never; proResProfile?: never; proResBitsPerMacroblock?: never; imageFormat?: "png"; numberOfGifLoops?: number | null;
      everyNthFrame?: number; transparent?: boolean })
)>;

/** Rendrix extension: selectable subtitles on the original composition clock. */
type CaptionedRenderMediaOptions = Extract<BaseRenderMediaOptions, { codec: "h264" | "h265" | "av1" }> & (
  { captionTrack: RenderCaptionTrack; captionTracks?: never } |
  { captionTrack?: never; captionTracks: readonly RenderCaptionTrack[] }
) & {
  audioCodec?: "aac";
  separateAudioTo?: never;
  metadata?: null;
};
export type RenderMediaOptions = (BaseRenderMediaOptions & { captionTrack?: never; captionTracks?: never }) | CaptionedRenderMediaOptions;

type VideoRenderMediaOptions = Pick<RenderOptions, "crf" | "enforceAudioTrack" | "metadata" | "gopSize"> & {
  numberOfGifLoops?: never; everyNthFrame?: never; transparent?: never;
  proResProfile?: never; proResBitsPerMacroblock?: never; imageFormat?: "png";
};

// Native video feeds uncompressed RGBA to its encoder (and GIF palette builder).
// The migration option describes lossless capture, not an extra PNG encode.
// Audio-only export already omits visual rendering.
export function validateMediaImageFormat(format: unknown, audioOnly: boolean, option: string): asserts format is "png" | "none" | undefined {
  if (format === undefined || format === (audioOnly ? "none" : "png")) return;
  throw new Error(`${option} accepts png for video or none for audio-only output`);
}

const renderMediaKeys = new Set<string>([
  "input", "inputProps", "publicDir", "assetMapFile", "renderer", "engine", "scale", "muted", "reuseStaticFrames",
  "enforceAudioTrack", "crf", "x264Preset", "x265Preset", "overwrite", "signal", "cancelSignal", "timeoutMs", "metadataTimeoutMs",
  "composition", "codec", "outputLocation", "frameRange", "pixelFormat", "onStart", "onProgress", "onNativeProgress", "onArtifact",
  "numberOfGifLoops", "everyNthFrame", "transparent", "proResProfile", "proResBitsPerMacroblock", "imageFormat",
  "audioBitrate", "audioCodec", "sampleRate", "separateAudioTo", "videoBitrate", "encodingMaxRate", "encodingBufferSize", "audioTracks", "audioWav",
  "metadata", "gopSize", "av1Preset", "colorSpace", "preferLossless", "configOverrides", "chapters", "sourceChapters", "captionTrack", "captionTracks",
]);

function nativeRenderMediaRange(tuple: unknown): FrameRange {
  if (!Array.isArray(tuple) || tuple.length !== 2 ||
    !Number.isSafeInteger(tuple[0]) || tuple[0] < 0 ||
    (tuple[1] !== null && (!Number.isSafeInteger(tuple[1]) || tuple[1] < tuple[0] || tuple[1] >= 0xffffffff))) {
    throw new Error("frameRange must use nonnegative integer frames and inclusive range endpoints");
  }
  return { startFrame: tuple[0], endFrame: tuple[1] === null ? undefined : tuple[1] + 1 };
}

function nativeRenderMediaRanges(frameRange: RenderMediaOptions["frameRange"]): Pick<RenderOptions,
  "startFrame" | "endFrame" | "frameRanges"> {
  if (frameRange == null) return {};
  if (typeof frameRange === "number") return nativeRenderMediaRange([frameRange, frameRange]);
  if (!Array.isArray(frameRange) || frameRange.length === 0) throw new Error("frameRange requires a nonempty range");
  if (!Array.isArray(frameRange[0])) return nativeRenderMediaRange(frameRange);
  const ranges: FrameRange[] = [];
  // Preserve the caller's source order rather than rely on native render sorting.
  for (const tuple of frameRange) {
    const range = nativeRenderMediaRange(tuple);
    const prev = ranges.at(-1);
    if (prev) {
      if (prev.endFrame === undefined) throw new Error("An open-ended range must be last");
      if (range.startFrame < prev.endFrame) throw new Error("frameRange ranges must be ordered and must not overlap");
    }
    ranges.push(range);
  }
  // A singleton list uses the contiguous path, with identical frame semantics.
  return ranges.length === 1 ? ranges[0]! : { frameRanges: ranges };
}

const mediaContentTypes = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".ts": "video/mp2t",
  ".mov": "video/quicktime",
  ".gif": "image/gif",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".aac": "audio/aac",
  ".m4a": "audio/mp4",
} as const;

/** Native wall time from evaluating one source frame through worker acknowledgement. */
export type SlowestFrame = Readonly<{ frame: number; time: number }>;
export type RenderMediaContentType = typeof mediaContentTypes[keyof typeof mediaContentTypes];
type RenderMediaFileResult = Awaited<ReturnType<typeof render>> & { buffer: null; contentType: RenderMediaContentType };
type RenderMediaBufferResult = {
  buffer: Buffer;
  contentType: RenderMediaContentType;
  slowestFrames: readonly SlowestFrame[];
  embeddedCaptions?: RenderedCaptionTrack;
  embeddedCaptionTracks?: readonly RenderedCaptionTrack[];
};
const maxMediaBufferBytes = 256 * 1024 * 1024;

/** Migrate a local video or audio server export without a browser bundle. */
export function renderMedia(options: RenderMediaOptions & { outputLocation: string }): Promise<RenderMediaFileResult>;
export function renderMedia(options: RenderMediaOptions & { outputLocation?: null }): Promise<RenderMediaBufferResult>;
export function renderMedia(options: RenderMediaOptions): Promise<RenderMediaFileResult | RenderMediaBufferResult>;
export async function renderMedia(options: RenderMediaOptions) {
  for (const key of Object.keys(options)) {
    if (!renderMediaKeys.has(key)) throw new Error(`Unsupported native renderMedia option: ${key}`);
  }
  const { codec, composition, outputLocation, frameRange, pixelFormat, av1Preset, numberOfGifLoops, preferLossless,
    everyNthFrame, transparent, proResProfile, proResBitsPerMacroblock, imageFormat, onProgress, onNativeProgress, cancelSignal,
    crf, videoBitrate, encodingMaxRate, encodingBufferSize, audioBitrate, metadata, gopSize, x264Preset, x265Preset, colorSpace, sampleRate, ...rest
  } = options as RenderMediaOptions & { av1Preset?: Av1Preset; x265Preset?: X265Preset | null };
  // The Remotion-style adapter accepts explicit unset encoding defaults.
  // Normalize before any validation, without changing the stricter render API.
  const native = { ...rest, crf: crf ?? undefined, videoBitrate: videoBitrate ?? undefined,
    encodingMaxRate: encodingMaxRate ?? undefined, encodingBufferSize: encodingBufferSize ?? undefined,
    audioBitrate: audioBitrate ?? undefined, metadata: metadata ?? undefined, gopSize: gopSize ?? undefined,
    x264Preset: x264Preset ?? undefined, x265Preset: x265Preset ?? undefined, colorSpace: colorSpace ?? undefined, sampleRate: sampleRate ?? undefined };
  const signal = adapterSignal(native.signal, cancelSignal);
  if (preferLossless != null && typeof preferLossless !== "boolean") {
    throw new Error("Native renderMedia preferLossless must be a boolean or null");
  }
  if (onProgress !== undefined && typeof onProgress !== "function") {
    throw new Error("onProgress must be a function");
  }
  if (onNativeProgress !== undefined && typeof onNativeProgress !== "function") {
    throw new Error("onNativeProgress must be a function");
  }
  if (native.onArtifact !== undefined && typeof native.onArtifact !== "function") {
    throw new Error("onArtifact must be a function");
  }
  const audioOnly = codec === "wav" || codec === "mp3" || codec === "aac";
  if (!audioOnly && codec !== "h264" && codec !== "h264-mkv" && codec !== "h264-ts" && codec !== "h265" && codec !== "av1" && codec !== "vp8" && codec !== "vp9" && codec !== "prores" && codec !== "gif") {
    throw new Error("Native renderMedia supports codecs h264, h264-mkv, h264-ts, h265, av1, vp8, vp9, prores, gif, wav, mp3 and aac");
  }
  const gif = codec === "gif";
  const webm = codec === "vp8" || codec === "vp9" ||
    (codec === "av1" && typeof outputLocation === "string" && isWebmOutput(outputLocation));
  const mov = codec === "prores";
  const hevc = codec === "h265";
  const av1 = codec === "av1";
  if (native.x265Preset !== undefined && !hevc) throw new Error("Native renderMedia x265Preset requires codec h265");
  if (av1Preset !== undefined && !av1) throw new Error("Native renderMedia av1Preset requires codec av1");
  const mkv = codec === "h264-mkv" || ((hevc || av1) && typeof outputLocation === "string" && isMkvOutput(outputLocation));
  if (native.audioCodec === "opus" && !mkv && !webm && (hevc || av1)) {
    throw new Error(`Native renderMedia ${hevc ? "H.265" : "AV1"} with Opus requires a local ${av1 ? ".mkv or .webm" : ".mkv"} outputLocation`);
  }
  const transport = codec === "h264-ts";
  const extension: keyof typeof mediaContentTypes = audioOnly ? `.${codec}` : gif ? ".gif" : webm ? ".webm" : mov ? ".mov" : mkv ? ".mkv" : transport ? ".ts" : ".mp4";
  if (outputLocation != null && (typeof outputLocation !== "string" || outputLocation.includes("://") ||
      (extname(outputLocation).toLowerCase() !== extension && !(codec === "aac" && audioFormatForOutput(outputLocation) === "m4a")))) {
    throw new Error(`Native renderMedia requires a local ${codec === "aac" ? ".aac or .m4a" : av1 ? ".mp4, .mkv or .webm" : hevc ? ".mp4 or .mkv" : extension} outputLocation`);
  }
  if (audioOnly && [native.scale, native.crf, native.x264Preset, native.enforceAudioTrack,
    native.videoBitrate, native.encodingMaxRate, native.encodingBufferSize, pixelFormat, proResProfile, numberOfGifLoops, everyNthFrame, transparent].some(value => value !== undefined)) {
    throw new Error("Native renderMedia audio-only output does not accept video options");
  }
  if ((audioOnly || gif) && native.metadata !== undefined) {
    throw new Error("Native renderMedia metadata requires MP4, MKV, MOV or WebM video output");
  }
  if (native.separateAudioTo !== undefined &&
      (typeof native.separateAudioTo !== "string" || native.separateAudioTo.includes("://"))) {
    throw new Error("Native renderMedia separateAudioTo requires a local file path");
  }
  if (proResBitsPerMacroblock != null && !mov) throw new Error("Native renderMedia proResBitsPerMacroblock is ProRes-only");
  if (proResProfile !== undefined && !mov) throw new Error("Native renderMedia proResProfile is ProRes-only");
  validateMediaImageFormat(imageFormat, audioOnly, "Native renderMedia imageFormat");
  if (hevc && pixelFormat !== undefined && pixelFormat !== "yuv420p" && pixelFormat !== "yuv420p10le") {
    throw new Error("Native renderMedia H.265 supports opaque pixelFormat yuv420p or yuv420p10le");
  }
  if (pixelFormat !== undefined) {
    if (mov && !isProResPixelFormat(pixelFormat)) throw new Error("Native renderMedia ProRes supports only pixelFormat yuv422p10le, yuv444p10le or yuva444p10le");
    if (transport && pixelFormat !== "yuv420p") throw new Error("Native renderMedia MPEG-TS supports only pixelFormat yuv420p");
    if (av1 && pixelFormat !== "yuv420p" && pixelFormat !== "yuv420p10le") {
      throw new Error("Native renderMedia AV1 supports opaque pixelFormat yuv420p or yuv420p10le");
    }
    if ((codec === "h264" || codec === "h264-mkv") && pixelFormat !== "yuv420p" && pixelFormat !== "yuv422p" && pixelFormat !== "yuv444p") {
      throw new Error("Native renderMedia H.264 supports opaque pixelFormat yuv420p, yuv422p or yuv444p");
    }
    if (webm && !av1 && pixelFormat !== "yuv420p" && pixelFormat !== "yuva420p") {
      throw new Error("Native renderMedia WebM pixelFormat accepts yuv420p or yuva420p");
    }
    if (gif) throw new Error("Native renderMedia GIF does not accept pixelFormat; use transparent for binary alpha");
  }
  if (!gif && (numberOfGifLoops !== undefined || everyNthFrame !== undefined || transparent !== undefined)) {
    throw new Error("Native renderMedia numberOfGifLoops, everyNthFrame and transparent are GIF-only options");
  }
  if (gif && ((transparent !== undefined && typeof transparent !== "boolean") || native.enforceAudioTrack !== undefined)) {
    throw new Error("Native renderMedia GIF requires boolean transparent and does not accept enforceAudioTrack");
  }
  if (typeof native.input !== "string" || !/\.[cm]?[jt]sx?$/iu.test(native.input)
    || (!native.input.startsWith("file:") && native.input.includes("://"))) {
    throw new Error("Native renderMedia requires a trusted local JS/TS input entry, not a browser bundle URL");
  }
  if (typeof composition?.id !== "string" || !composition.id) {
    throw new Error("Native renderMedia requires a composition id");
  }
  let selectedAudioCodec = native.audioCodec;
  if (preferLossless === true && selectedAudioCodec === undefined && !native.muted && !gif) {
    if (native.separateAudioTo !== undefined) {
      if (audioFormatForOutput(native.separateAudioTo) !== "wav") {
        throw new Error("Native renderMedia preferLossless requires a WAV sidecar for separateAudioTo");
      }
    } else if (codec === "h264" || codec === "h264-mkv" || hevc || mov || (av1 && mkv)) {
      selectedAudioCodec = "pcm-16";
    } else if (codec !== "wav") {
      throw new Error("Native renderMedia cannot prefer lossless audio for this output format; use WAV or a supported PCM16 video format");
    }
  }
  if (native.captionTrack !== undefined || native.captionTracks !== undefined) {
    validateRenderCaptionTrack({ ...native, audioCodec: selectedAudioCodec, out: outputLocation ?? "buffer" + extension });
  }
  // Resolve from the actual container, not merely the selected codec: AAC
  // from memory is ADTS, but an explicit .m4a file wraps AAC in MP4.
  const contentType = mediaContentTypes[codec === "aac" && typeof outputLocation === "string" &&
    audioFormatForOutput(outputLocation) === "m4a" ? ".m4a" : extension];
  // Route both destinations through exactly the same codec and range pipeline.
  let renderedFrames = 0;
  let renderedDoneIn: number | null = null;
  const acknowledge = onProgress && !audioOnly
    ? (event: RenderProgress) => {
      onNativeProgress?.(event);
      renderedFrames = event.completedFrames;
      const lastFrame = renderedFrames === event.totalFrames;
      if (lastFrame) renderedDoneIn = event.elapsedMs;
      // The finalizing event signals the handoff, not encoder or mux progress.
      // Callers can still cancel from this callback before the worker publishes.
      onProgress({ renderedFrames, renderedDoneIn, phase: lastFrame ? "finalizing" : "rendering",
        progress: 0.95 * renderedFrames / event.totalFrames });
    }
    : onNativeProgress;
  const complete = () => onProgress?.({ renderedFrames, renderedDoneIn, phase: "complete", progress: 1 });
  const common = { ...native, audioCodec: selectedAudioCodec, imageFormat, signal, remotionEntry: true, composition: composition.id,
    ...nativeRenderMediaRanges(frameRange), onProgress: acknowledge };
  let args: Omit<RenderOptions, "out"> = common;
  if (gif) args = { ...common, numberOfGifLoops: numberOfGifLoops ?? undefined, everyNthFrame, transparent };
  if (mov) {
    const alpha = pixelFormat === "yuva444p10le";
    args = { ...common, encoder: "prores_ks", proResProfile, proResPixelFormat: pixelFormat as ProResPixelFormat | undefined,
      proResBitsPerMacroblock: proResBitsPerMacroblock ?? undefined, transparent: pixelFormat === undefined ? undefined : alpha };
  } else if (hevc) {
    args = { ...common, encoder: "libx265",
      hevcPixelFormat: pixelFormat === "yuv420p10le" || pixelFormat === "yuv420p" ? pixelFormat : undefined };
  } else if (av1) {
    args = { ...common, encoder: "libaom-av1", av1Preset, av1PixelFormat: pixelFormat as Av1PixelFormat | undefined };
  } else if (codec === "h264" || mkv || transport) {
    args = { ...common, encoder: "libx264",
      avcChromaFormat: pixelFormat === "yuv422p" || pixelFormat === "yuv444p" ? pixelFormat : undefined,
      transparent: pixelFormat === undefined ? undefined : false };
  } else if (webm) {
    args = { ...common, encoder: codec === "vp8" ? "libvpx" : "libvpx-vp9",
      transparent: pixelFormat === undefined ? undefined : pixelFormat === "yuva420p" };
  }
  // Preserve the adapter's prior HQ default when no composition/explicit
  // profile supplies one. Native render and the CLI keep their own alpha default.
  const proResFallback = mov ? "hq" : undefined;
  if (outputLocation != null) {
    const result = await renderWithProfileFallback({ ...args, out: outputLocation }, proResFallback);
    complete();
    return { ...result, buffer: null, contentType };
  }

  // Separate audio is a paired file export, not an in-memory artifact.
  if (native.separateAudioTo !== undefined) {
    throw new Error("Native renderMedia separateAudioTo requires a file outputLocation");
  }
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "rendrix-media-buffer-"));
  try {
    // AAC buffers use the .aac output format, not the optional .m4a container.
    const out = join(dir, `media${extension}`);
    const { slowestFrames, embeddedCaptions, embeddedCaptionTracks } = await renderWithProfileFallback({ ...args, out }, proResFallback);
    signal?.throwIfAborted();
    if ((await stat(out)).size > maxMediaBufferBytes) {
      throw new Error("Native renderMedia buffer exceeds 256 MiB; specify a file outputLocation");
    }
    const buffer = await readFile(out, { signal });
    complete();
    return { buffer, contentType, slowestFrames,
      ...(embeddedCaptions === undefined ? {} : { embeddedCaptions }),
      ...(embeddedCaptionTracks === undefined ? {} : { embeddedCaptionTracks }) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Render an already loaded scene, using input as its local asset base. */
export async function renderLoadedComponent(
  options: Omit<RenderOptions, "composition" | "inputProps" | "remotionEntry" | "publicDir" | "assetMapFile">,
  component: ComponentType,
  config: VideoConfig,
) {
  options.signal?.throwIfAborted();
  const encoding = resolveRenderEncoding(options);
  return renderInput(options, inputPath(options.input), { default: component, config }, performance.now(), encoding);
}

/** @internal Render one frame of an already loaded component with the native still pipeline. */
export async function renderLoadedComponentStill(
  options: Pick<RenderStillOptions, "input" | "out" | "renderer" | "engine" | "fonts" | "signal" | "timeoutMs" | "frame" | "scale">,
  component: ComponentType,
  config: VideoConfig,
) {
  const still = { ...options, imageFormat: "png" as const, transparent: false };
  validateStillWorker(still);
  return renderStillInput(still, inputPath(still.input), { default: component, config }, false);
}

type SceneOptions = Pick<RenderOptions, "composition" | "inputProps" | "signal" | "metadataTimeoutMs">;
function sceneFromRootEntry(entry: Awaited<ReturnType<typeof resolveEntry>>) {
  const { width, height, fps, durationInFrames, defaultSampleRate, defaultCodec, defaultProResProfile,
    defaultPixelFormat, defaultOutName, defaultVideoImageFormat, id: compositionId } = entry.info;
  return { Component: entry.component, config: { width, height, fps, durationInFrames }, props: entry.props,
    defaultSampleRate, defaultCodec, defaultProResProfile, defaultPixelFormat, defaultOutName, defaultVideoImageFormat, compositionId };
}

async function selectRenderScene(options: SceneOptions, module: InputModule) {
  options.signal?.throwIfAborted();
  validateMetadataTimeout(options.metadataTimeoutMs);
  if (module.root !== undefined) {
    if (typeof module.root !== "function") throw new Error("Input root export must be a React component");
    return sceneFromRootEntry(await selectRoot(module.root as ComponentType, options.composition,
      options.inputProps, options.signal, options.metadataTimeoutMs));
  }
  if (options.composition !== undefined || options.inputProps !== undefined) {
    throw new Error("composition and inputProps require a named Rendrix root export");
  }
  const Component = module.default as ComponentType<InputProps>;
  if (typeof Component !== "function") throw new Error("Input must export a default React component");
  const config = { ...module.config } as VideoConfig;
  for (const key of ["width", "height", "fps", "durationInFrames"] as const) {
    if (config[key] === undefined) throw new Error(`Input config is missing ${key}`);
  }
  validateConfig(config, false);
  return { Component, config, props: {} as InputProps, defaultSampleRate: undefined, defaultCodec: undefined,
    defaultProResProfile: undefined, defaultPixelFormat: undefined, defaultOutName: undefined,
    defaultVideoImageFormat: undefined, compositionId: undefined };
}
// Apply per-job overrides after calculateMetadata, without altering the authored config.
function exportConfig(authored: VideoConfig, overrides?: Partial<VideoConfig>): VideoConfig {
  const config = { ...authored };
  for (const key of ["width", "height", "fps", "durationInFrames"] as const) {
    const value = overrides?.[key];
    if (value !== undefined) config[key] = value;
  }
  validateConfig(config, false);
  return config;
}

function renderFonts(options: Pick<RenderOptions, "fonts">, input: string, module: InputModule) {
  const authoredFonts: unknown = module.fonts ?? [];
  if (!Array.isArray(authoredFonts) || authoredFonts.some(font => typeof font !== "string")) throw new Error("Input fonts export must be an array of local paths");
  return [...new Set([...authoredFonts.map(font => font.startsWith("file:") ? fileURLToPath(font) : resolve(dirname(input), font)),
    ...(options.fonts ?? []).map(font => font.startsWith("file:") ? fileURLToPath(font) : resolve(font))])];
}

async function resolveStillDestination(path: string, protectedPaths: string[], format: StillFormat = "png"): Promise<string> {
  const out = resolve(path);
  const extension = extname(out).toLowerCase();
  if (format === "jpeg" ? ![".jpg", ".jpeg"].includes(extension) : extension !== `.${format}`) {
    throw new Error(format === "jpeg" ? "JPEG output must use a .jpg or .jpeg extension" :
      format === "webp" ? "WebP output must use a .webp extension" : "Still output must use a .png extension");
  }
  const existing = await stat(out).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    for (const path of protectedPaths) {
      const source = await stat(path);
      if (source.ino !== 0 && source.dev === existing.dev && source.ino === existing.ino) {
        throw new Error("Still output must not replace the composition input or a font");
      }
    }
  }
  return out;
}

function previewRenderer(requested: Renderer | undefined): Renderer {
  const renderer = requested ?? "auto";
  if (!["auto", "cpu", "gpu", "hybrid"].includes(renderer)) throw new Error(`Unknown renderer: ${renderer}`);
  return renderer;
}

export type PreviewSessionOptions = Omit<RenderStillOptions, "out" | "frame" | "imageFormat" | "jpegQuality" | "overwrite" | "onArtifact">;
type ImageSessionPolicy = { opaqueBlack?: boolean; noOverwrite?: boolean; binaryImages?: true | "prefer"; collectArtifact?: (artifact: ArtifactProps) => void };
type ImageFrame<Format extends StillFormat> = { readonly frame: number; readonly format: Format; readonly out: string };
type ImageSession<Format extends StillFormat> = {
  readonly durationInFrames: number;
  readonly fps: number;
  seek(input: PreviewSeek): Promise<ImageFrame<Format>>;
};
type InternalImageSession<Format extends StillFormat> = ImageSession<Format> & {
  readonly buffered: boolean;
  seekBuffer(frame: number): Promise<{ frame: number; format: Format; buffer: Buffer }>;
};
export type PreviewFrame = ImageFrame<"png">;
export type PreviewSession = ImageSession<"png">;

/** Opens a local engine for serial PNG seeks. Do not retain the handle after use completes. */
export async function withPreviewSession<T>(
  options: PreviewSessionOptions,
  use: (session: PreviewSession) => Promise<T>,
): Promise<T> {
  return withImageSession(options, "png", undefined, use);
}

/** @internal The host Player can fall back to filenames if an older worker cannot stream PNGs. */
export function withHostPreviewSession<T>(options: PreviewSessionOptions, use: (session: InternalImageSession<"png">) => Promise<T>): Promise<T> {
  return withImageSession(options, "png", undefined, use, { binaryImages: "prefer" });
}

async function withImageSession<T, Format extends StillFormat>(
  options: PreviewSessionOptions,
  format: Format,
  jpegQuality: number | undefined,
  use: (session: InternalImageSession<Format>) => Promise<T>,
  policy: ImageSessionPolicy = {},
): Promise<T> {
  validateImageOptions(format, jpegQuality, options.transparent);
  options.signal?.throwIfAborted();
  const input = inputPath(options.input);
  if (options.remotionEntry) {
    return withRemotionRoot(input, root => imageSessionInput(options, input, { root }, format, jpegQuality, use, policy), { ...options, isRendering: true });
  }
  requireNativeEntryOptions(options);
  return imageSessionInput(options, input, await import(pathToFileURL(input).href), format, jpegQuality, use, policy);
}

async function imageSessionInput<T, Format extends StillFormat>(
  options: PreviewSessionOptions, input: string, module: InputModule,
  format: Format, jpegQuality: number | undefined,
  use: (session: InternalImageSession<Format>) => Promise<T>,
  policy: ImageSessionPolicy,
): Promise<T> {
  const { Component, config: authored, props } = await selectRenderScene(options, module);
  const config = exportConfig(authored, options.configOverrides);
  const duration = config.durationInFrames;
  if (!Number.isSafeInteger(duration) || duration < 1 || duration > 0xffffffff) {
    throw new Error("Preview durationInFrames must fit the native engine");
  }
  const scale = options.scale ?? 1;
  validateScale(scale);
  scaledDimensions(config, scale);
  const renderer = previewRenderer(options.renderer);
  const fonts = renderFonts(options, input, module);
  const engine = await resolveEngine(options.engine);
  const request = {
    width: config.width, height: config.height, fps: config.fps,
    duration_in_frames: duration, renderer, fonts,
    ...(policy.noOverwrite ? { no_overwrite: true } : {}),
    ...(policy.binaryImages ? { binary_images: true as const } : {}),
    ...(scale === 1 ? {} : { scale }),
    ...(options.transparent ? { transparent: true } : {}),
    ...(format !== "png" ? { image_format: format, jpeg_quality: jpegQuality } : {}),
    base_url: pathToFileURL(dirname(input) + sep).href,
  };
  options.signal?.throwIfAborted();
  return withPreviewProtocol(launchPreviewTransport(engine, ["preview"], options.timeoutMs), request, format, async ({frame, out}) => ({
    out: out === null ? null : await resolveStillDestination(out, [input, ...fonts], format),
    html: frameHtml(Component, config, frame, props, {
      transparent: options.transparent, opaqueBlack: policy.opaqueBlack, collectArtifact: policy.collectArtifact, pixelDensity: scale,
    }),
  }), use, options.signal, policy.binaryImages === "prefer");
}

function validateScale(scale: number) {
  if (typeof scale !== "number" || !(scale > 0 && scale <= 16)) {
    throw new Error("Scale must be greater than 0 and at most 16");
  }
}

function scaledDimensions(config: VideoConfig, scale: number) {
  const width = config.width * scale, height = config.height * scale;
  if ([width, height].some(size => !Number.isInteger(size) || size < 1 || size > 8192)) {
    throw new Error("Scaled output dimensions must be whole pixels between 1 and 8192");
  }
  return { width, height };
}

export type StillFormat = "png" | "jpeg" | "webp";
function validateImageOptions(format: StillFormat, jpegQuality: number | undefined, transparent: boolean | undefined) {
  if (format !== "png" && format !== "jpeg" && format !== "webp") throw new Error("Still image format must be png, jpeg, or webp");
  if (transparent !== undefined && typeof transparent !== "boolean") throw new Error("Transparent must be a boolean");
  if (transparent && format === "jpeg") throw new Error("Transparent output requires PNG or WebP");
  if (jpegQuality !== undefined) {
    if (format !== "jpeg") throw new Error("JPEG quality requires JPEG image format");
    if (!Number.isInteger(jpegQuality) || jpegQuality < 0 || jpegQuality > 100) {
      throw new Error("JPEG quality must be an integer from 0 to 100");
    }
  }
}

type ImageOptions = { imageFormat?: StillFormat; jpegQuality?: number };
export type RenderStillOptions = Pick<RenderOptions, "input" | "out" | "renderer" | "engine" | "fonts" | "composition" | "inputProps" | "remotionEntry" | "publicDir" | "assetMapFile" | "overwrite" | "timeoutMs" | "metadataTimeoutMs" | "signal" | "configOverrides" | "onArtifact"> & ImageOptions & { frame?: number; scale?: number; transparent?: boolean };
/** Local-entry counterpart of the Remotion server-side still API. */
export type RenderStillCompositionOptions = Omit<RenderStillOptions, "composition" | "out" | "remotionEntry"> & CancelOptions & {
  composition: { id: string };
  output?: string | null;
};

const stillCompositionKeys = new Set([
  "input", "composition", "output", "renderer", "engine", "fonts", "inputProps", "publicDir", "assetMapFile",
  "overwrite", "timeoutMs", "metadataTimeoutMs", "signal", "cancelSignal", "configOverrides", "imageFormat", "jpegQuality", "frame", "scale", "transparent", "onArtifact",
]);
const stillContentType = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;
type StillBufferResult = { buffer: Buffer | null; contentType: typeof stillContentType[StillFormat] };

export function renderStill(options: RenderStillCompositionOptions): Promise<StillBufferResult>;
export function renderStill(options: RenderStillOptions): ReturnType<typeof renderNativeStill>;
export async function renderStill(options: RenderStillOptions | RenderStillCompositionOptions) {
  // Preserve the original string-ID/out-path API and return report.
  if (!Object.hasOwn(options, "output") && !Object.hasOwn(options, "serveUrl") &&
      (options.composition === undefined || typeof options.composition === "string")) {
    return renderNativeStill(options as RenderStillOptions);
  }
  const shaped = options as RenderStillCompositionOptions;
  for (const key of Object.keys(shaped)) {
    if (!stillCompositionKeys.has(key)) throw new Error(`Unsupported native renderStill option: ${key}`);
  }
  const { composition, output, imageFormat = "png", transparent = imageFormat !== "jpeg", cancelSignal, ...native } = shaped;
  const signal = adapterSignal(native.signal, cancelSignal);
  if (typeof composition?.id !== "string" || !composition.id) {
    throw new Error("Native renderStill requires a composition id");
  }
  if (typeof native.input !== "string" || !/\.[cm]?[jt]sx?$/iu.test(native.input) ||
      (!native.input.startsWith("file:") && native.input.includes("://"))) {
    throw new Error("Native renderStill requires a trusted local JS/TS input entry, not a browser bundle URL");
  }
  if (output != null && (typeof output !== "string" || !output || output.includes("://"))) {
    throw new Error("Native renderStill output must be a local path or null");
  }
  signal?.throwIfAborted();
  validateImageOptions(imageFormat, native.jpegQuality, transparent);
  const args = { ...native, signal, composition: composition.id, remotionEntry: true, imageFormat, transparent };
  const contentType = stillContentType[imageFormat];
  if (output != null) {
    await renderNativeStill({ ...args, out: output }, true);
    return { buffer: null, contentType };
  }
  const { buffer } = await renderStillWorker({ ...args, out: null }, true);
  return { buffer, contentType };
}

type StillWorkerOptions = Omit<RenderStillOptions, "out"> & { out: string | null };

async function renderNativeStill(options: RenderStillOptions, opaqueBlack = false) {
  const { report } = await renderStillWorker(options, opaqueBlack);
  return { ...report, out: resolve(options.out) };
}

function validateStillWorker(options: Omit<StillWorkerOptions, "out">) {
  const timeout = options.timeoutMs;
  if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647)) {
    throw new Error("Invalid still timeoutMs");
  }
  options.signal?.throwIfAborted();
  validateScale(options.scale ?? 1);
  validateImageOptions(options.imageFormat ?? "png", options.jpegQuality, options.transparent);
  if (options.onArtifact !== undefined && typeof options.onArtifact !== "function") throw new Error("onArtifact must be a function");
}

async function renderStillWorker(options: StillWorkerOptions, opaqueBlack: boolean) {
  validateStillWorker(options);
  const input = inputPath(options.input);
  if (options.remotionEntry) {
    return withRemotionRoot(input, root => renderStillInput(options, input, { root }, opaqueBlack), { ...options, isRendering: true });
  }
  requireNativeEntryOptions(options);
  return renderStillInput(options, input, await import(pathToFileURL(input).href), opaqueBlack);
}
/** @internal Use the same scoped scene for the output name and the native frame. */
export async function renderStillWithDefaultOutput(
  options: Omit<RenderStillOptions, "out" | "remotionEntry" | "onArtifact">, artifactDir?: string,
) {
  validateStillWorker(options);
  const outDir = resolve("out");
  const input = inputPath(options.input);
  return withRemotionRoot(input, async root => {
    const module = { root };
    const scene = await selectRenderScene(options, module);
    const out = await defaultDestination(outDir, scene, `.${options.imageFormat ?? "png"}`);
    return withCliArtifactDirectory(artifactDir, { files: [out] }, async onArtifact => {
      const { report } = await renderStillInput({
        ...options, out, onArtifact, overwrite: options.overwrite ?? false,
      }, input, module, false, scene);
      return { ...report, out };
    });
  }, { ...options, isRendering: true });
}

function artifactAtFrame(declaration: ArtifactProps, frame: number, thumbnail?: Uint8Array | null): EmittedArtifact {
  const { filename, content } = declaration;
  if (content !== ArtifactThumbnail) return { filename, content, frame };
  if (!thumbnail) throw new Error(`No captured thumbnail for frame ${frame}`);
  // Several declarations can reuse one encoding without exposing one mutable buffer to multiple consumers.
  return { filename, content: Uint8Array.from(thumbnail), frame };
}

async function renderStillInput(options: StillWorkerOptions, input: string, module: InputModule, opaqueBlack: boolean, resolvedScene?: ResolvedScene) {
  const { Component, config: authored, props } = resolvedScene ?? await selectRenderScene(options, module);
  const config = exportConfig(authored, options.configOverrides);
  const scale = options.scale ?? 1;
  const { width, height } = scaledDimensions(config, scale);
  const requested = options.frame ?? 0;
  const { durationInFrames } = config;
  const frame = requested < 0 ? durationInFrames + requested : requested;
  if (!Number.isSafeInteger(requested) || frame < 0 || frame >= durationInFrames || frame > 0xffffffff) {
    throw new Error("Still frame must be a valid index within the resolved composition duration");
  }
  const fonts = renderFonts(options, input, module);
  const format = options.imageFormat ?? "png";
  const out = options.out === null ? null : await resolveStillDestination(options.out, [input, ...fonts], format);
  const onArtifact = options.onArtifact;
  const emittedNames = onArtifact ? new Set<string>() : undefined;
  const artifacts: ArtifactProps[] = [];
  const html = frameHtml(Component, config, frame, props, {
    transparent: options.transparent, opaqueBlack, pixelDensity: scale,
    collectArtifact: emittedNames && ((artifact: ArtifactProps) => {
      if (emittedNames.has(artifact.filename)) throw new Error(`Artifact filename was already emitted: ${artifact.filename}`);
      emittedNames.add(artifact.filename);
      artifacts.push(artifact);
    }),
  });
  const renderer = previewRenderer(options.renderer);
  const request = {
    width: config.width, height: config.height, fps: config.fps, frame, html, renderer, fonts, out,
    ...(out !== null && options.overwrite === false ? { no_overwrite: true } : {}),
    ...(scale !== 1 ? { scale } : {}),
    ...(options.transparent ? { transparent: true } : {}),
    ...(format !== "png" ? { image_format: format, jpeg_quality: options.jpegQuality } : {}),
    base_url: pathToFileURL(dirname(input) + sep).href,
  };
  if (!onArtifact || artifacts.length === 0) return renderStillFrame(options, request, format, width, height);

  // Keep existing images intact if a callback fails. Stage the new image on the
  // destination filesystem so publishing remains atomic and no-overwrite stays race-safe.
  if (out !== null && options.overwrite === false) {
    const exists = await lstat(out).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (exists) throw new Error(`Still output already exists: ${out}`);
  }
  if (out !== null) await mkdir(dirname(out), { recursive: true });
  const staging = out === null ? null : await mkdtemp(join(dirname(out), ".rendrix-still-"));
  const stagedOut = staging === null ? null : join(staging, `image.${format}`);
  try {
    const result = await renderStillFrame(options, { ...request, out: stagedOut }, format, width, height);
    const thumbnail = artifacts.some(artifact => artifact.content === ArtifactThumbnail)
      ? (stagedOut === null ? result.buffer : await waitForRenderOperation(() => readFile(stagedOut),
        options.timeoutMs, `still frame ${frame} thumbnail`, options.signal))
      : undefined;
    for (const artifact of artifacts) {
      await waitForRenderOperation(async () => { await onArtifact(artifactAtFrame(artifact, frame, thumbnail)); },
        options.timeoutMs, `still frame ${frame} artifact callback`, options.signal);
    }
    options.signal?.throwIfAborted();
    if (out !== null && stagedOut !== null) {
      if (options.overwrite === false) await link(stagedOut, out);
      else await rename(stagedOut, out);
    }
    return { ...result, report: { ...result.report, out } };
  } finally {
    if (staging !== null) await rm(staging, { recursive: true, force: true });
  }
}

async function renderStillFrame(options: StillWorkerOptions, request: { out: string | null; frame: number },
  format: StillFormat, width: number, height: number) {
  const { out, frame } = request;
  const engine = await resolveEngine(options.engine);
  options.signal?.throwIfAborted();
  const child = Bun.spawn([engine, out === null ? "still-buffer" : "still"], {
    detached: process.platform !== "win32", env: { ...process.env }, stdin: "pipe",
    stdout: "pipe", stderr: "inherit",
  });
  function checkResult(result: unknown) {
    if (typeof result !== "object" || result === null) throw new Error("Invalid still-render acknowledgement");
    const data = result as Record<string, unknown>;
    if (data.complete !== true || data.format !== format || data.frame !== frame || data.width !== width || data.height !== height) {
      throw new Error("Invalid still-render acknowledgement");
    }
    return { ...data, complete: true as const, frame, format, width, height };
  }
  type StillOutput = { raw: string } | { data: ReturnType<typeof checkResult>; buffer: Buffer };
  async function readOutput(): Promise<StillOutput> {
    if (out !== null) return { raw: await new Response(child.stdout).text() };
    const reader = makePreviewReplyReader(child.stdout);
    try {
      const reply = await reader.read();
      const data = checkResult(reply);
      if (typeof reply.byte_length !== "number") throw new Error("Missing still image byte length");
      const buffer = await reader.readBytes(reply.byte_length);
      return { data, buffer };
    } finally {
      await reader.dispose();
    }
  }
  let content: StillOutput | { error: unknown }, exitCode: number;
  try {
    [content, exitCode] = await waitForRenderOperation(() => {
      const read = readOutput().catch((error: unknown) => ({ error }));
      const write = (async () => {
        try {
          child.stdin.write(JSON.stringify(request) + "\n");
          await child.stdin.flush();
        } finally {
          await child.stdin.end();
        }
      })();
      return Promise.all([read, child.exited, write]);
    }, options.timeoutMs, "still engine completion", options.signal);
  } catch (error) {
    try {
      await stopRenderWorker(child, out, undefined, undefined, format);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `Still render failed and worker cleanup failed: ${String(error)}`);
    }
    throw error;
  }
  if (exitCode !== 0) throw new Error(`Still render failed (exit ${exitCode}); see diagnostics above`);
  if ("error" in content) throw content.error;
  const data = "raw" in content ? checkResult(JSON.parse(content.raw)) : content.data;
  return { report: { ...data, out }, buffer: "buffer" in content ? content.buffer : null };
}

export type RenderFramesOptions = PreviewSessionOptions & RangeOptions & ImageOptions & Pick<RenderOptions, "out" | "onProgress" | "onArtifact"> & {
  /** Render every Nth source frame, anchored at each range start. */
  everyNthFrame?: number;
  /** Disjoint ranges with an exclusive end. Omit the last end to use the composition duration. */
  frameRanges?: readonly FrameRange[];
  /** Portable basename pattern using [frame] and optionally [ext]. */
  imageSequencePattern?: string;
  /** Allow adding distinct frames to an existing real directory, never replacing an entry. */
  reuseOutputDir?: boolean;
};

function imageSequenceFilename(pattern: string | undefined, format: StillFormat, lastFrame: number) {
  if (pattern === undefined) {
    const extension = format === "jpeg" ? "jpg" : format;
    return (frame: number) => `frame-${String(frame).padStart(6, "0")}.${extension}`;
  }
  const digits = String(lastFrame).length;
  if (typeof pattern !== "string" || !pattern.includes("[frame]")) {
    throw new Error("Image sequence pattern must contain [frame]");
  }
  const name = (frame: number) => pattern.replaceAll("[frame]", String(frame).padStart(digits, "0")).replaceAll("[ext]", format);
  const example = name(lastFrame);
  if (!/^[A-Za-z0-9._-]{1,240}$/.test(example) || example.startsWith(".") ||
    /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])\./i.test(example) ||
    !(example.toLowerCase().endsWith("." + format) || (format === "jpeg" && example.toLowerCase().endsWith(".jpg")))) {
    throw new Error("Image sequence pattern must be a portable filename with the matching image extension");
  }
  return name;
}

type FrameBuffer = (buffer: Buffer, compositionFrame: number) => void | Promise<void>;
type FrameUpdate = (completed: number, compositionFrame: number, renderMs: number) => void | Promise<void>;

export type RenderFramesCompositionOptions = Omit<RenderFramesOptions,
  "composition" | "out" | "remotionEntry" | "startFrame" | "endFrame" | "frames" | "frameRanges" | "everyNthFrame"> & CancelOptions & {
  composition: { id: string };
  concurrency?: 1;
  onFrameUpdate?: FrameUpdate;
  /** Called once just before the first image is rendered. */
  onStart?: (data: OnStartData) => void;
} & (
  | { outputDir: string; onFrameBuffer?: never }
  | { outputDir: null; onFrameBuffer: FrameBuffer }
) & (
  | { frames: readonly number[]; frameRange?: never; everyNthFrame?: never }
  | { frames?: never; frameRange?: RenderMediaOptions["frameRange"]; everyNthFrame?: number }
);

const frameCompositionKeys = new Set([
  "input", "composition", "outputDir", "frames", "frameRange", "everyNthFrame", "concurrency", "onFrameUpdate", "onStart", "onFrameBuffer",
  "renderer", "engine", "fonts", "inputProps", "publicDir", "assetMapFile", "timeoutMs", "metadataTimeoutMs", "signal", "cancelSignal", "configOverrides",
  "imageFormat", "jpegQuality", "imageSequencePattern", "scale", "transparent", "onProgress", "onArtifact",
]);

function sparseFrameRanges(frames: readonly number[]): FrameRange[] {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error("frames must be a nonempty array");
  const ordered = Array.from(frames);
  if (ordered.some(frame => !Number.isSafeInteger(frame) || frame < 0 || frame >= 0xffffffff)) {
    throw new Error("frames must contain only nonnegative integer frame numbers");
  }
  ordered.sort((a, b) => a - b);
  if (ordered.some((frame, i) => i > 0 && frame === ordered[i - 1])) throw new Error("frames must not contain duplicates");
  return ordered.map(startFrame => ({ startFrame, endFrame: startFrame + 1 }));
}

type FrameSequenceAdapter = {
  packed: boolean;
  onFrameUpdate?: FrameUpdate;
  onStart?: (data: OnStartData) => void;
  onFrameBuffer?: FrameBuffer;
};
type DiskFrameReport = Awaited<ReturnType<typeof renderNativeFrames>> & { frameCount: number };

export function renderFrames(options: RenderFramesCompositionOptions & { outputDir: string }): Promise<DiskFrameReport>;
export function renderFrames(options: RenderFramesCompositionOptions & { outputDir: null }):
  Promise<Omit<DiskFrameReport, "out"> & { out: null }>;

export function renderFrames(options: RenderFramesCompositionOptions):
  Promise<Omit<DiskFrameReport, "out"> & { out: string | null }>;
export function renderFrames(options: RenderFramesOptions): ReturnType<typeof renderNativeFrames>;
/** Deliver selected image frames to a directory or serial buffer callback, without a video encoder. */
export async function renderFrames(options: RenderFramesOptions | RenderFramesCompositionOptions) {
  if (!Object.hasOwn(options, "outputDir") && !Object.hasOwn(options, "serveUrl") &&
      (options.composition === undefined || typeof options.composition === "string")) {
    return renderNativeFrames(options as RenderFramesOptions);
  }
  const shaped = options as RenderFramesCompositionOptions;
  for (const key of Object.keys(shaped)) {
    if (!frameCompositionKeys.has(key)) throw new Error(`Unsupported native renderFrames option: ${key}`);
  }
  const { composition, outputDir, frames, frameRange, everyNthFrame, concurrency, onFrameUpdate, onStart, onFrameBuffer, cancelSignal,
    imageFormat = "jpeg", transparent = imageFormat !== "jpeg", imageSequencePattern = "element-[frame].[ext]", ...native } = shaped;
  if (typeof composition?.id !== "string" || !composition.id) throw new Error("Native renderFrames requires a composition id");
  if (typeof native.input !== "string" || !/\.[cm]?[jt]sx?$/iu.test(native.input) ||
      (!native.input.startsWith("file:") && native.input.includes("://"))) {
    throw new Error("Native renderFrames requires a trusted local JS/TS input entry, not a browser bundle URL");
  }
  if (outputDir === null) {
    if (typeof onFrameBuffer !== "function") throw new Error("outputDir: null requires an onFrameBuffer function");
  } else {
    if (typeof outputDir !== "string" || !outputDir || outputDir.includes("://")) {
      throw new Error("Native renderFrames requires a local outputDir path or null");
    }
    if (onFrameBuffer !== undefined) throw new Error("Pass either a directory or onFrameBuffer, not both");
  }
  if (concurrency !== undefined && concurrency !== 1) throw new Error("Native renderFrames is serial; concurrency must be 1");
  if (onStart !== undefined && typeof onStart !== "function") throw new Error("onStart must be a function");
  if (onFrameUpdate !== undefined && typeof onFrameUpdate !== "function") throw new Error("onFrameUpdate must be a function");
  if (frames !== undefined && frameRange !== undefined) throw new Error("Choose frames or frameRange, not both");
  if (frames !== undefined && everyNthFrame !== undefined) throw new Error("Do not combine frames with everyNthFrame");
  const selection = frames !== undefined ? { frameRanges: sparseFrameRanges(frames) } : nativeRenderMediaRanges(frameRange);
  const packed = (everyNthFrame ?? 1) > 1 || (Array.isArray(frameRange) && Array.isArray(frameRange[0]));
  const signal = adapterSignal(native.signal, cancelSignal);
  const report = await renderFrameSequence({
    ...native, ...selection, signal, everyNthFrame, remotionEntry: true, composition: composition.id,
    out: outputDir, imageFormat, transparent, imageSequencePattern,
  }, { packed, onFrameUpdate, onStart, onFrameBuffer });
  return { ...report, frameCount: report.frames };
}

async function frameDestinationExists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function isEmptyFrameDirectory(path: string) {
  if (!(await lstat(path)).isDirectory()) return false;
  const dir = await opendir(path);
  try {
    return await dir.read() === null;
  } finally {
    await dir.close();
  }
}

async function renderNativeFrames(options: RenderFramesOptions) {
  const report = await renderFrameSequence(options);
  return { ...report, out: resolve(options.out) };
}

// The buffer path needs to publish disk frames itself. Stage one image at a
// time so a failed write cannot leave a partial PNG/JPEG/WebP at the output path.
async function publishSequenceImage(path: string, buffer: Buffer, signal: AbortSignal | undefined) {
  signal?.throwIfAborted();
  const staging = await mkdtemp(join(dirname(path), ".rendrix-frame-"));
  const temporary = join(staging, "image");
  try {
    await writeFile(temporary, buffer, { flag: "wx", signal });
    signal?.throwIfAborted();
    await link(temporary, path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function renderFrameSequence(options: Omit<RenderFramesOptions, "out"> & { out: string | null }, adapter?: FrameSequenceAdapter) {
  const step = options.everyNthFrame === undefined ? 1 : options.everyNthFrame;
  if (!Number.isSafeInteger(step) || step < 1 || step > 0xffffffff) {
    throw new Error("everyNthFrame must be a positive integer up to 4294967295");
  }
  const out = options.out === null ? null : resolve(options.out);
  if (options.reuseOutputDir !== undefined && typeof options.reuseOutputDir !== "boolean") {
    throw new Error("reuseOutputDir must be a boolean");
  }
  const reuseOutputDir = !adapter && options.reuseOutputDir === true;
  const started = performance.now();
  const format = options.imageFormat ?? "png";
  const { onArtifact } = options;
  if (onArtifact !== undefined && typeof onArtifact !== "function") throw new Error("onArtifact must be a function");
  const emittedNames = onArtifact ? new Set<string>() : undefined;
  const artifacts: ArtifactProps[] = [];
  let reserved = false;
  let completedFrames = 0;
  return withImageSession(options, format, options.jpegQuality, async session => {
    const ranges = normalizeFrameRanges(options, session.durationInFrames);
    const { startFrame } = ranges[0]!;
    const { endFrame } = ranges.at(-1)!;
    const totalFrames = ranges.reduce((total, range) => total + Math.ceil((range.endFrame - range.startFrame) / step), 0);
    const lastRange = ranges.at(-1)!;
    const lastSource = lastRange.startFrame + step * Math.floor((endFrame - 1 - lastRange.startFrame) / step);
    const filename = imageSequenceFilename(options.imageSequencePattern, format,
      reuseOutputDir ? session.durationInFrames - 1 : adapter?.packed ? totalFrames - 1 : lastSource);
    if (out !== null) {
      // File mode keeps the non-clobber guarantees of the existing directory API.
      options.signal?.throwIfAborted();
      await mkdir(dirname(out), { recursive: true });
      options.signal?.throwIfAborted();
      try {
        await mkdir(out);
        reserved = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (reuseOutputDir) {
          if (!(await lstat(out)).isDirectory()) throw new Error("Image sequence output must be a real directory, not a file or symlink");
          // Check the existing batch before publishing any new frames. The engine
          // still uses a hard link for each image to cover races after this check.
          for (const range of ranges) {
            for (let frame = range.startFrame; frame < range.endFrame; frame += step) {
              options.signal?.throwIfAborted();
              const path = join(out, filename(frame));
              if (await frameDestinationExists(path)) throw new Error("Image sequence output already exists: " + path);
            }
          }
        } else if (!adapter || !(await isEmptyFrameDirectory(out))) {
          throw new Error(adapter
            ? "Image sequence output directory must not already exist unless it is an empty regular directory"
            : "Image sequence output directory must not already exist", { cause: error });
        }
      }
    }
    options.signal?.throwIfAborted();
    adapter?.onStart?.({ frameCount: totalFrames, parallelEncoding: false, resolvedConcurrency: 1 });
    options.signal?.throwIfAborted();
    const onFrameUpdate = adapter?.onFrameUpdate;
    const onFrameBuffer = adapter?.onFrameBuffer;
    for (const range of ranges) {
      for (let frame = range.startFrame; frame < range.endFrame; frame += step) {
        const frameStarted = onFrameUpdate ? performance.now() : 0;
        const image = out === null ? null : join(out, filename(adapter?.packed ? completedFrames : frame));
        if (image !== null && !onArtifact) {
          await session.seek({ frame, out: image });
        } else {
          const { buffer } = await session.seekBuffer(frame);
          if (onArtifact) {
            for (const artifact of artifacts) {
              await waitForRenderOperation(async () => {
                await onArtifact(artifactAtFrame(artifact, frame, buffer));
              }, options.timeoutMs, `frame ${frame} artifact callback`, options.signal);
            }
            artifacts.length = 0;
          }
          if (image !== null) await publishSequenceImage(image, buffer, options.signal);
          else {
            await waitForRenderOperation(async () => {
              await onFrameBuffer!(buffer, frame);
            }, options.timeoutMs, `onFrameBuffer for frame ${frame}`, options.signal);
          }
        }
        completedFrames++;
        if (onFrameUpdate) await waitForRenderOperation(async () => {
          await onFrameUpdate(completedFrames, frame, performance.now() - frameStarted);
        }, options.timeoutMs, `onFrameUpdate for frame ${frame}`, options.signal);
        const elapsedMs = performance.now() - started;
        options.onProgress?.({ completedFrames, totalFrames, compositionFrame: frame, elapsedMs,
          fps: elapsedMs > 0 ? completedFrames * 1000 / elapsedMs : 0 });
      }
    }
    return { out, format, frames: totalFrames, startFrame, endFrame, fps: session.fps };
  }, {
    opaqueBlack: adapter !== undefined,
    noOverwrite: out !== null && (reuseOutputDir || adapter !== undefined),
    binaryImages: out === null || onArtifact !== undefined ? true : undefined,
    collectArtifact: emittedNames && (artifact => {
      if (emittedNames.has(artifact.filename)) throw new Error(`Artifact filename was already emitted: ${artifact.filename}`);
      emittedNames.add(artifact.filename);
      artifacts.push(artifact);
    }),
  }).catch(async error => {
    // The worker has closed. Drop only our own empty reservation, so a
    // failed first frame can be retried without removing any published files.
    if (out !== null && reserved && completedFrames === 0) await rmdir(out).catch(() => undefined);
    throw error;
  });
}

function checkedProResSettings(profile: ProResProfile | undefined, options: RenderOptions) {
  const selected = proResSettings(profile, options.transparent ?? false);
  if (options.proResPixelFormat !== undefined && options.proResPixelFormat !== selected.pixelFormat) {
    throw new Error(`ProRes profile ${selected.profile} requires pixelFormat ${selected.pixelFormat}`);
  }
  return selected;
}

/** Set an explicit format before metadata resolution in both planning and rendering. */
function withBatchPixelFormat(options: RenderOptions, format: NonNullable<RenderBatchOptions["pixelFormat"]>): RenderOptions {
  const { out, encoder } = options;
  if (format === "yuv420p" && (isMp4Output(out) || isMkvOutput(out) || isWebmOutput(out) || isTsOutput(out))) {
    // Even the default format is explicit: do not inherit metadata's depth or alpha.
    return { ...options, transparent: false };
  }
  if (format === "yuv420p10le") {
    if (encoder === "libx265") return { ...options, hevcPixelFormat: format };
    if (encoder === "libaom-av1") return { ...options, av1PixelFormat: format };
  }
  if ((format === "yuv422p" || format === "yuv444p") && encoder === "libx264") {
    return { ...options, avcChromaFormat: format };
  }
  throw new Error(`--pixel-format ${format} is incompatible with ${encoder ?? extname(out)} batch export`);
}

/** Apply a composition default only when the export has no explicit pixel choice. */
function withCompositionPixelFormat(options: RenderOptions, format: NativePixelFormat | undefined): RenderOptions {
  if (format === undefined || options.transparent !== undefined || options.avcChromaFormat !== undefined ||
      options.hevcPixelFormat !== undefined || options.av1PixelFormat !== undefined || options.proResPixelFormat !== undefined ||
      isGifOutput(options.out) || audioFormatForOutput(options.out) !== undefined) return options;
  const { out, encoder } = options;
  if (encoder === "libaom-av1" && format === "yuv420p10le" &&
      (isMp4Output(out) || isMkvOutput(out) || isWebmOutput(out))) return { ...options, av1PixelFormat: format };
  if (isMovOutput(out)) {
    if (isProResPixelFormat(format)) return { ...options, proResPixelFormat: format, transparent: format === "yuva444p10le" };
  } else if (isWebmOutput(out)) {
    if (format === "yuv420p") return options;
    if (format === "yuva420p") return { ...options, transparent: true };
  } else if (isMp4Output(out) || isMkvOutput(out) || isTsOutput(out)) {
    if (format === "yuv420p") return options;
    if (encoder === "libx265" && format === "yuv420p10le") return { ...options, hevcPixelFormat: format };
    if (!isTsOutput(out) && (encoder === undefined || encoder === "libx264") && (format === "yuv422p" || format === "yuv444p")) {
      return { ...options, avcChromaFormat: format };
    }
  } else {
    return options;
  }
  throw new Error(`calculateMetadata defaultPixelFormat ${format} is incompatible with ${encoder ?? extname(out)} export; specify a compatible pixelFormat (--pixel-format on the CLI)`);
}

function resolveSceneRenderOptions(requested: RenderOptions, scene: ResolvedScene): RenderOptions {
  const encoder = requested.encoder ?? compositionEncoder(scene.defaultCodec, requested.out);
  return withCompositionPixelFormat(encoder === requested.encoder ? requested : { ...requested, encoder }, scene.defaultPixelFormat);
}

function validateResolvedRenderOutput(options: RenderOptions, scene: ResolvedScene, config: VideoConfig, proResFallback?: ProResProfile) {
  const { defaultSampleRate, defaultProResProfile, defaultVideoImageFormat } = scene;
  const audioFormat = audioFormatForOutput(options.out);
  const audioOnly = audioFormat !== undefined;
  const webm = isWebmOutput(options.out);
  const gif = isGifOutput(options.out);
  // Audio destinations do not capture images. For video, keep the PNG
  // capture contract without inserting a PNG/JPEG round-trip in the engine.
  if (!audioOnly && options.imageFormat === undefined && defaultVideoImageFormat !== undefined && defaultVideoImageFormat !== "png") {
    throw new Error(`calculateMetadata defaultVideoImageFormat ${defaultVideoImageFormat} is not supported for native video output; specify imageFormat: "png" (--image-format png on the CLI)`);
  }
  // Metadata participates only when the destination can carry sound. Explicit
  // options are already validated before loading the project and override it.
  const sampleRate = options.sampleRate ?? (options.muted || gif ? undefined : defaultSampleRate);
  if (options.sampleRate === undefined) validateOutputSampleRate(options, sampleRate, true);
  const prores = isMovOutput(options.out)
    ? checkedProResSettings(options.proResProfile ?? defaultProResProfile ?? proResFallback, options)
    : undefined;
  if (audioOnly && options.scale !== undefined) throw new Error("Audio-only output does not accept scale");
  if (audioOnly && (options.stills !== undefined || options.rawFrames !== undefined ||
    options.encoder !== undefined || options.crf !== undefined || options.x264Preset !== undefined)) {
    throw new Error("Audio-only output does not accept video encoder or frame output options");
  }
  const step = options.everyNthFrame ?? 1;
  if (gif && config.fps > 50 * step) throw new Error("GIF output requires fps 1..50 before sampling, or at most 50 fps after sampling");
  const scale = options.scale ?? 1;
  validateScale(scale);
  const dimensions = audioOnly ? null : scaledDimensions(config, scale);
  if (dimensions && !gif) {
    const { width, height } = dimensions;
    if (prores) {
      if (!prores.fullChroma && width % 2) throw new Error("ProRes 4:2:2 requires even width after scaling");
    } else if (options.avcChromaFormat) {
      if (options.avcChromaFormat === "yuv422p" && width % 2) throw new Error("H.264 4:2:2 requires even width after scaling");
    } else if (width % 2 || height % 2) throw new Error(`${options.encoder === "libaom-av1" ? "AV1" : webm ? (options.encoder === "libvpx" ? "VP8" : "VP9") : options.encoder === "libx265" ? "H.265" : "H.264"} requires even width and height after scaling`);
    if (options.encoder === "libx265" && (width < 64 || height < 64)) throw new Error("H.265 requires at least 64×64 after scaling");
  }
  return { audioFormat, audioOnly, webm, gif, sampleRate, prores, step, scale, dimensions };
}

async function renderInput(requested: RenderOptions, input: string, module: InputModule, started: number, encoding?: RenderEncoding,
  proResFallback?: ProResProfile, resolvedScene?: ResolvedScene, batchDeadline?: AbortSignal,
  preparedCaptions?: readonly PreparedRenderCaptionTrack[], batchRevisionTag?: string, batchMediaStage?: string) {
  const scene = resolvedScene ?? await selectRenderScene(requested, module);
  const { Component, config: authored, props } = scene;
  const options = resolveSceneRenderOptions(requested, scene);
  const { audioBitrate, videoBitrate, maxRate, bufferSize } =
    options === requested && encoding !== undefined ? encoding : resolveRenderEncoding(options);
  // Resolve authored metadata first; overrides affect this export, not the catalog.
  const config = exportConfig(authored, options.configOverrides);
  const { audioFormat, audioOnly, webm, gif, sampleRate, prores, step, scale } =
    validateResolvedRenderOutput(options, scene, config, proResFallback);
  const multiRanges = options.frameRanges === undefined ? undefined : normalizeFrameRanges(options, config.durationInFrames);
  const { startFrame, endFrame } = multiRanges
    ? { startFrame: multiRanges[0]!.startFrame, endFrame: multiRanges.at(-1)!.endFrame }
    : renderFrameRange(options, config.durationInFrames);
  const sourceFrames = multiRanges
    ? multiRanges.reduce((total, range) => total + range.endFrame - range.startFrame, 0)
    : endFrame - startFrame;
  const frames = Math.ceil(sourceFrames / step);
  if (options.sourceChapters !== undefined && options.chapters !== undefined) {
    throw new Error("Choose either chapters (output frames) or sourceChapters (composition frames)");
  }
  if (options.sourceChapters !== undefined && !isMp4Output(options.out)) {
    throw new Error("Source chapters require MP4 video output");
  }
  const chapters = options.sourceChapters === undefined ? resolveMp4Chapters(options.chapters, frames, "render")
    : packSourceMp4Chapters(options.sourceChapters, config.durationInFrames, multiRanges ?? [{ startFrame, endFrame }]);
  if (chapters.length && !isMp4Output(options.out)) throw new Error("Chapters require MP4 video output");
  const captioned = options.captionTrack === undefined && options.captionTracks === undefined
    ? undefined : await prepareMp4CaptionRender(batchMediaStage === undefined ? options : { ...options, out: batchMediaStage }, {
      fps: config.fps, durationInFrames: config.durationInFrames,
      ...(multiRanges ? { frameRanges: multiRanges } : { startFrame, endFrame }),
    }, preparedCaptions);
  if (gif && 100 * Math.min(sourceFrames, step) > 65535 * config.fps) {
    throw new Error("GIF frame delay exceeds 655.35 seconds; lower --every-nth-frame or shorten the range");
  }
  const separateAudioTo = options.separateAudioTo === undefined ? undefined : resolve(options.separateAudioTo);
  const renderer = options.renderer ?? "auto";
  const fonts = audioOnly ? [] : renderFonts(options, input, module);
  if (!["auto", "cpu", "gpu", "hybrid"].includes(renderer)) throw new Error(`Unknown renderer: ${renderer}`);
  // Mute before declaring or opening any soundtrack; video frames still render.
  const narration = options.sourceNarration;
  if (narration !== undefined && (options.audioWav !== undefined || options.audioTracks !== undefined ||
      options.muted || gif)) {
    throw new Error("Source narration requires unmuted audio output and cannot be combined with other external audio inputs");
  }
  const narrationStart = narration?.startFrame ?? 0;
  const preparedNarration = narration === undefined ? undefined : await inspectBatchNarration(
    narration.wav, config.fps, multiRanges ?? [{ startFrame, endFrame }], narrationStart, options.signal);
  const wavInput = options.muted ? undefined : narrationStart === 0 && preparedNarration
    ? preparedNarration.wav : options.audioWav;
  const tracksInput = options.muted ? undefined : narrationStart > 0 && preparedNarration
    ? [{ path: preparedNarration.wav, startFrame: narrationStart } as AudioTrackOptions] : options.audioTracks;
  const audioWav = wavInput === undefined ? undefined
    : wavInput.startsWith("file:") ? fileURLToPath(wavInput) : resolve(wavInput);
  if (tracksInput !== undefined && wavInput !== undefined) {
    throw new Error("Choose either audioWav or audioTracks");
  }
  if (tracksInput !== undefined && (!Array.isArray(tracksInput) || tracksInput.length > maxExternalAudioTracks)) {
    throw new Error(`audioTracks must contain at most ${maxExternalAudioTracks} tracks`);
  }
  const audioTracks = tracksInput?.map(({
    path, normalize = false, startFrame = 0, durationFrames, gain = 1, trimSamples = 0, fadeInFrames = 0, fadeOutFrames = 0,
  }) => {
    const duration = durationFrames ?? config.durationInFrames - startFrame;
    if (typeof path !== "string" || path.length === 0 || typeof normalize !== "boolean" || !Number.isSafeInteger(startFrame) || startFrame < 0
      || !Number.isSafeInteger(duration) || duration < 1 || startFrame + duration > 0xffffffff
      || !Number.isFinite(gain) || gain < 0 || gain > 8) {
      throw new Error("Invalid audio track path, frame range, or gain");
    }
    if (!Number.isInteger(trimSamples) || trimSamples < 0 || trimSamples > 0xffffffff
      || !Number.isInteger(fadeInFrames) || fadeInFrames < 0 || fadeInFrames > duration
      || !Number.isInteger(fadeOutFrames) || fadeOutFrames < 0 || fadeOutFrames > duration) {
      throw new Error("Invalid audio source trim or timeline fades");
    }
    return { path: path.startsWith("file:") ? fileURLToPath(path) : resolve(path),
      ...(normalize ? { normalize: true } : {}), start_frame: startFrame, duration_frames: duration, gain,
      trim_samples: trimSamples, fade_in_frames: fadeInFrames, fade_out_frames: fadeOutFrames };
  });
  const engine = await resolveEngine(options.engine);
  options.signal?.throwIfAborted();
  if (module.plugins !== undefined && !Array.isArray(module.plugins)) {
    throw new Error("Input plugins export must be an array");
  }
  const plugins = [...(module.plugins ?? []), ...(options.plugins ?? [])];
  if (multiRanges && plugins.length) throw new Error("Multiple video frame ranges do not support render plugins");
  const pipeline = plugins.length ? await preparePlugins(plugins, Object.freeze({
    input, out: resolve(options.out), config: Object.freeze({ ...config }),
    inputProps: Object.freeze({ ...props }), startFrame, endFrame, renderer, signal: options.signal,
  })) : undefined;
  let closedForPublication = false;
  try {
    if (captioned) {
      const { rendered, out, ...subtitles } = await captioned(async staged => {
        const result = await renderNative(staged);
        await pipeline?.close();
        closedForPublication = true;
        return result;
      });
      return { ...rendered, out, ...subtitles, end_to_end_ms: performance.now() - started };
    }
    const result = await renderNative(batchMediaStage);
    await pipeline?.close();
    return result;
  } catch (error) {
    try {
      if (!closedForPublication) await pipeline?.close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Rendrix render and plugin teardown failed");
    }
    throw error;
  }

  async function renderNative(stagedOutput?: string) {
    // Snapshot current values explicitly: Bun on Windows can otherwise inherit the
    // startup environment instead of later process.env updates.
    const timeout = options.timeoutMs;
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647)) {
      throw new Error("Invalid render timeoutMs");
    }
    const onArtifact = options.onArtifact;
    if (onArtifact !== undefined && typeof onArtifact !== "function") {
      throw new Error("onArtifact must be a function");
    }
    const emittedNames = onArtifact ? new Set<string>() : undefined;
    const out = stagedOutput ?? resolve(options.out);
    const rawFrames = options.rawFrames ? resolve(options.rawFrames) : undefined;
    const env = { ...process.env };
    if (options.reuseStaticFrames !== undefined) env.RENDRIX_STATIC_CACHE = options.reuseStaticFrames ? "1" : "0";
    const child = Bun.spawn([engine], { detached: process.platform !== "win32", env, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    async function* lines() {
      let pending = "";
      const decoder = new TextDecoder();
      for await (const chunk of child.stdout) {
        pending += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end); pending = pending.slice(end + 1);
          yield JSON.parse(line);
        }
      }
      if (pending.trim()) throw new Error("Incomplete engine response");
    }
    // The frame protocol only carries binary data when requested by an artifact.
    // Leave the established text-only path untouched for ordinary exports.
    const artifactReader = onArtifact ? makePreviewReplyReader(child.stdout, 256 * 1024) : undefined;
    const responses = artifactReader ? undefined : lines();
    let finalizing = false;
    const wait = <T>(work: () => Promise<T>, description: string) =>
      // Keep ordinary cancellation disabled during publication. An explicit
      // batch deadline can time out finalization, just like the worker timeout.
      waitForRenderOperation(work, timeout, description, finalizing ? batchDeadline : options.signal);
    async function next(description: string) {
      if (artifactReader) return wait(() => artifactReader.read(), description);
      const { value, done } = await wait(() => responses!.next(), description);
      if (done) throw new Error(`Engine exited before completing render (exit ${await wait(() => child.exited, "engine exit")}); see diagnostics above`);
      return value;
    }
    async function send(value: unknown) {
      await wait(async () => {
        child.stdin.write(JSON.stringify(value) + "\n");
        await child.stdin.flush();
      }, "engine input");
    }
    try {
      await preparedNarration?.ensureUnchanged();
      await send({ width: config.width, height: config.height, fps: config.fps, frames, ...(startFrame ? { start_frame: startFrame } : {}),
        ...(multiRanges ? { source_ranges: multiRanges.map(({ startFrame, endFrame }) => ({ start: startFrame, end: endFrame })) } : {}),
        ...(scale !== 1 ? { scale } : {}),
        ...(options.transparent ? { transparent: true } : {}),
        renderer, ...(!gif ? { encoder: options.encoder ?? (prores ? "prores_ks" : webm ? "libvpx-vp9" : "libx264") } : {}),
        ...(prores ? { prores_profile: prores.profile } : {}),
        ...(options.proResBitsPerMacroblock === undefined ? {} : { prores_bits_per_macroblock: options.proResBitsPerMacroblock }),
        ...(options.hevcPixelFormat ? { hevc_pixel_format: options.hevcPixelFormat } : {}),
        ...(options.av1Preset === undefined ? {} : { av1_preset: options.av1Preset }),
        ...(options.av1PixelFormat === undefined ? {} : { av1_pixel_format: options.av1PixelFormat }),
        ...(options.avcChromaFormat ? { avc_chroma_format: options.avcChromaFormat } : {}),
        ...(options.colorSpace === "bt709" ? { color_space: "bt709" } : {}),
        ...(options.numberOfGifLoops === undefined ? {} : { gif_loops: options.numberOfGifLoops }),
        ...(step === 1 ? {} : { gif_sampling: { step, source_frames: sourceFrames } }),
        ...(audioFormat ? { audio_format: audioFormat } : {}),
        ...(separateAudioTo === undefined ? {} : { separate_audio_to: separateAudioTo }),
        ...(audioBitrate !== undefined ? { audio_bitrate: audioBitrate } : {}),
        ...(sampleRate === undefined ? {} : { sample_rate: sampleRate }),
        ...(options.audioCodec !== undefined ? { audio_codec: options.audioCodec } : {}),
        ...(options.enforceAudioTrack && !options.muted && !audioOnly ? { enforce_audio_track: true } : {}),
        ...(options.crf === undefined ? {} : { crf: options.crf }),
        ...(videoBitrate === undefined ? {} : { video_bitrate: videoBitrate }),
        ...(maxRate === undefined ? {} : { encoding_max_rate: maxRate, encoding_buffer_size: bufferSize }),
        ...(options.gopSize === undefined ? {} : { gop_size: options.gopSize }),
        // Use MP4's standard comment field so the verified caption/audio remux paths keep it.
        ...(batchRevisionTag !== undefined ? { metadata: { comment: batchRevisionTag } }
          : options.metadata === undefined ? {} : { metadata: options.metadata }),
        ...(chapters.length ? { chapters } : {}),
        ...(options.x264Preset === undefined ? {} : { x264_preset: options.x264Preset }),
        ...(options.x265Preset === undefined ? {} : { x265_preset: options.x265Preset }),
        ...(fonts.length ? { fonts } : {}), out, base_url: pathToFileURL(dirname(input) + sep).href,
        ...(audioWav === undefined ? {} : { audio_wav: audioWav }),
        ...(audioTracks === undefined ? {} : { audio_tracks: audioTracks }),
        ...(options.overwrite === false ? { no_overwrite: true } : {}),
        raw_frames: rawFrames ?? null,
        stills: options.stills ? resolve(options.stills) : null });
      const ready = await next("engine configuration");
      if (!ready.ready) throw new Error("Engine did not acknowledge configuration");
      options.signal?.throwIfAborted();
      // Video frames stream to a separate FFmpeg process. GIF encodes inline and audio
      // finalization does not use the streaming video encoder.
      options.onStart?.({ frameCount: frames, parallelEncoding: !audioOnly && !gif, resolvedConcurrency: 1 });
      let js_ms = 0;
      const slowestFrames: SlowestFrame[] = [];
      const declarations: ArtifactProps[] = [];
      const markupOptions = { transparent: options.transparent, pixelDensity: scale, collectArtifact: emittedNames && ((artifact: ArtifactProps) => {
        if (emittedNames.has(artifact.filename)) {
          throw new Error(`Artifact filename was already emitted: ${artifact.filename}`);
        }
        emittedNames.add(artifact.filename);
        declarations.push(artifact);
      }) };
      // Opt-in experiment: keep one draft in Bun while the worker paints the
      // current frame. Observable progress, artifacts, plugins, and explicit
      // worker deadlines retain their original strictly serial behavior.
      const lookahead = process.env.RENDRIX_FRAME_LOOKAHEAD === "1" && renderer === "cpu" &&
        !audioOnly && !gif && !pipeline && !onArtifact && !options.onProgress && timeout === undefined;
      let preparedFrames = 0;
      let rangeIndex = 0;
      let nextSourceFrame = startFrame;
      function prepareFrame(frame: number) {
        options.signal?.throwIfAborted();
        const t = performance.now();
        // The worker gets densely numbered frames; the React timeline keeps the
        // original composition indices, including gaps between selected ranges.
        const compositionFrame = multiRanges ? nextSourceFrame : startFrame + frame * step;
        if (multiRanges && ++nextSourceFrame === multiRanges[rangeIndex]!.endFrame) {
          nextSourceFrame = multiRanges[++rangeIndex]?.startFrame ?? nextSourceFrame;
        }
        const { html, audio } = (options.muted || gif)
          ? { html: frameHtml(Component, config, compositionFrame, props, markupOptions), audio: [] }
          : frameData(Component, config, compositionFrame, props, markupOptions);
        js_ms += performance.now() - t;
        return { html, audio, compositionFrame, t };
      }
      let draft: { value: ReturnType<typeof prepareFrame> } | { error: unknown } | undefined;
      for (let frame = 0; frame < frames; frame++) {
        options.signal?.throwIfAborted();
        if (draft && "error" in draft) throw draft.error;
        const { html: markup, audio, compositionFrame, t } = draft?.value ?? prepareFrame(frame);
        draft = undefined;
        let html = markup;
        if (pipeline?.transformFrame) {
          ({ html } = await pipeline.transformFrame({ html, compositionFrame, outputFrame: frame }));
          options.signal?.throwIfAborted();
        }
        const clips = audio.map(({ src, ...clip }) => {
          if (!isAbsolute(src) && /^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith("file:")) {
            throw new Error("AudioClip supports local paths and file URLs");
          }
          return { ...clip, path: src.startsWith("file:") ? fileURLToPath(src) : resolve(dirname(input), src) };
        });
        const captureThumbnail = onArtifact !== undefined && declarations.some(artifact => artifact.content === ArtifactThumbnail);
        if (captureThumbnail && audioOnly) throw new Error("Artifact.Thumbnail requires visual output, not an audio-only render");
        await send({ frame, html: audioOnly ? "" : html, ...(clips.length ? { audio: clips } : {}),
          ...(captureThumbnail ? { artifact_thumbnail: true } : {}) });
        const pendingAck = next(`frame ${compositionFrame} acknowledgement`);
        if (lookahead && frame + 1 < frames) {
          try {
            draft = { value: prepareFrame(frame + 1) };
            preparedFrames++;
          } catch (error) {
            // Process the previous acknowledgement first. A failing draft
            // is never sent, and is raised on its own iteration.
            draft = { error };
          }
        }
        const acknowledgement = await pendingAck;
        if (acknowledgement.frame !== frame) throw new Error(`Invalid acknowledgement for frame ${frame}`);
        if (!captureThumbnail && acknowledgement.byte_length !== undefined) throw new Error(`Unexpected thumbnail for frame ${frame}`);
        const thumbnail = captureThumbnail
          ? await wait(() => artifactReader!.readBytes(acknowledgement.byte_length), `frame ${compositionFrame} thumbnail`)
          : undefined;
        const acknowledgedAt = !audioOnly || options.onProgress ? performance.now() : 0;
        if (!audioOnly) {
          const time = acknowledgedAt - t;
          // Keep at most ten timings rather than storing a row for every frame.
          if (slowestFrames.length < 10 || time > slowestFrames[9]!.time) {
            slowestFrames.push({ frame: compositionFrame, time });
            slowestFrames.sort((a, b) => b.time - a.time || a.frame - b.frame);
            if (slowestFrames.length > 10) slowestFrames.pop();
          }
        }
        if (onArtifact && declarations.length) {
          for (const artifact of declarations) {
            await wait(async () => { await onArtifact(artifactAtFrame(artifact, compositionFrame, thumbnail)); },
              `frame ${compositionFrame} artifact callback`);
          }
          declarations.length = 0;
        }
        if (options.onProgress) {
          const elapsedMs = acknowledgedAt - started;
          options.onProgress({
            completedFrames: frame + 1, totalFrames: frames, compositionFrame, elapsedMs,
            fps: (frame + 1) * 1000 / Math.max(elapsedMs, 1),
          });
        }
      }
      options.signal?.throwIfAborted();
      finalizing = true;
      await wait(async () => { await child.stdin.end(); }, "engine input close");
      const container = audioOnly ? "audio" : gif ? "GIF" : prores ? "ProRes MOV" :
        webm ? "WebM" : isMkvOutput(out) ? "Matroska" : isTsOutput(out) ? "MPEG-TS" : "MP4";
      const result = await next(`${container} finalization`);
      if (!result.complete || await wait(() => child.exited, "engine exit") !== 0) throw new Error("Render did not complete successfully");
      const usage = child.resourceUsage();
      // Bun's Windows implementation returns bigint CPU times despite its typings.
      const engine_resources = usage ? { cpu_user_us: Number(usage.cpuTime.user),
        cpu_system_us: Number(usage.cpuTime.system), cpu_total_us: Number(usage.cpuTime.total),
        peak_rss_bytes: Number(usage.maxRSS) } : null;
      return { ...result, js_ms, slowestFrames, engine_resources, end_to_end_ms: performance.now() - started, out: resolve(options.out),
        ...(options.sourceChapters === undefined ? {} : { chapters }),
        ...(preparedFrames === 0 ? {} : { lookahead_frames: preparedFrames }),
        ...(separateAudioTo === undefined ? {} : { separateAudioTo }) };
    } catch (error) {
      if (!finalizing && child.exitCode === null) {
        // Queue the abort control record before EOF so even an export with all frames acknowledged is discarded.
        try {
          child.stdin.write('{"abort":true}\n');
          void Promise.resolve(child.stdin.end()).catch(() => undefined);
        } catch { /* Pipe may already be closed. */ }
      }
      try {
        await stopRenderWorker(child, out, rawFrames, separateAudioTo, undefined, chapters.length > 0);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], `Render failed and worker cleanup failed: ${String(error)}`);
      }
      throw error;
    } finally {
      await artifactReader?.dispose().catch(() => undefined);
    }
  }
}
