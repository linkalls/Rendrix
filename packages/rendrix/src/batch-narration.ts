import { stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { readWavSampleLayout } from "./remotion-wav-clock";
import { sameFileRevision } from "./publish-mp4";

export type BatchCompositionNarration = Readonly<{ id: string; wav: string; startFrame?: number }>;
export type BatchNarrationPlan = Readonly<{
  startFrame: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  sourceDurationSeconds: number;
  retainedSourceSeconds: number;
}>;

const maxBytes = 64 * 1024 * 1024;
const maxPcmBytes = 32 * 1024 * 1024;
const nativeRates = new Set([16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 96_000]);

export function readBatchNarrationManifest(value: unknown, baseDir = process.cwd()): BatchCompositionNarration[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length || value.length > 64) {
    throw new Error("compositionNarration requires a list of 1–64 composition WAVs");
  }
  const ids = new Set<string>();
  return Array.from(value, (entry: BatchCompositionNarration) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        Object.keys(entry).some(key => key !== "id" && key !== "wav" && key !== "startFrame") ||
        typeof entry.id !== "string" || !/^[A-Za-z0-9-]+$/u.test(entry.id) ||
        typeof entry.wav !== "string" || !entry.wav.trim() || /[\u0000-\u001f]/u.test(entry.wav) ||
        /^[\\/]{2}/u.test(entry.wav) || (/^[a-z][a-z0-9+.-]*:/iu.test(entry.wav) && !/^[a-z]:[\\/]/iu.test(entry.wav)) ||
        extname(entry.wav).toLowerCase() !== ".wav") {
      throw new Error("Each batch narration entry requires an id and a local .wav path");
    }
    if (entry.startFrame !== undefined && (!Number.isSafeInteger(entry.startFrame) || entry.startFrame < 0 || entry.startFrame > 0xffffffff)) {
      throw new Error("Batch narration startFrame must be a nonnegative source frame");
    }
    if (ids.has(entry.id)) throw new Error("Duplicate batch narration entry: " + entry.id);
    ids.add(entry.id);
    return { id: entry.id, wav: resolve(baseDir, entry.wav), startFrame: entry.startFrame ?? 0 };
  });
}

export async function inspectBatchNarration(wav: string, fps: number,
  windows: readonly { startFrame: number; endFrame: number }[], startFrame: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const prior = await stat(wav, { bigint: true });
  if (!prior.isFile()) throw new Error("Narration WAV must be a regular file");
  const layout = readWavSampleLayout(wav);
  if (!layout || !nativeRates.has(layout.rate)) {
    throw new Error("Narration requires a complete PCM16/PCM24 RIFF WAV at a supported rate (16–96 kHz), mono or stereo");
  }
  if (!sameFileRevision(prior, layout.revision)) throw new Error("Narration WAV changed during preflight");
  if (layout.rate !== 48_000 && (prior.size > BigInt(maxBytes) || layout.samples * layout.stride > maxPcmBytes ||
      Math.ceil(layout.samples * 48_000 / layout.rate) > maxBytes / 8)) {
    throw new Error("Narration WAV exceeds the native resampling limit; use a 48 kHz WAV");
  }
  signal?.throwIfAborted();
  const sourceDurationSeconds = layout.samples / layout.rate;
  const sourceStartSeconds = startFrame / fps;
  const retainedSourceSeconds = windows.reduce((total, { startFrame, endFrame }) =>
    total + Math.max(0, Math.min(sourceStartSeconds + sourceDurationSeconds, endFrame / fps) - Math.max(sourceStartSeconds, startFrame / fps)), 0);
  if (retainedSourceSeconds === 0) throw new Error(startFrame === 0
    ? "Narration WAV ends before any retained source frames"
    : "Narration WAV does not overlap any retained source frames");
  const plan: BatchNarrationPlan = { startFrame, sampleRate: layout.rate, channels: layout.channels,
    bitDepth: layout.sampleBytes * 8, sourceDurationSeconds, retainedSourceSeconds };
  return {
    wav, plan,
    async ensureUnchanged() {
      if (!sameFileRevision(layout.revision, await stat(wav, { bigint: true }).catch(() => null))) {
        throw new Error("Narration WAV changed after batch preflight");
      }
    },
  };
}
export type PreparedBatchNarration = Awaited<ReturnType<typeof inspectBatchNarration>>;
