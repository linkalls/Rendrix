import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { parseSrt, parseWebVtt, type Subtitle } from "./timeline";

const maxCaptionBytes = 1024 * 1024;
const maxCues = 10_000;

/** Read one local text file once, before starting the native render. */
export async function readCaptionFile(path: string, signal?: AbortSignal, label = "Preview captions"): Promise<Subtitle[]> {
  signal?.throwIfAborted();
  if (!path || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) throw new Error(label + " require a local file path");
  const ext = extname(path).toLowerCase();
  if (ext !== ".srt" && ext !== ".vtt") throw new Error(label + " must be a .srt or .vtt file");
  const source = await stat(path);
  if (!source.isFile() || source.size > maxCaptionBytes) throw new Error(label + " must be a regular file of at most 1 MiB");
  const bytes = await Bun.file(path).slice(0, maxCaptionBytes + 1).arrayBuffer();
  signal?.throwIfAborted();
  if (bytes.byteLength > maxCaptionBytes) throw new Error(label + " exceed 1 MiB");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(label + " must be valid UTF-8");
  }
  if (text.includes("\0")) throw new Error(label + " cannot contain NUL characters");
  const cues = ext === ".srt" ? parseSrt(text) : parseWebVtt(text);
  if (cues.length < 1 || cues.length > maxCues) throw new Error(label + " require 1–10000 timed cues");
  return cues;
}

export function readPreviewCaptions(path: string, signal?: AbortSignal) {
  return readCaptionFile(path, signal);
}

function clock(ms: number) {
  const two = (n: number) => String(n).padStart(2, "0");
  return two(Math.floor(ms / 3600000)) + ":" + two(Math.floor(ms / 60000) % 60) + ":" +
    two(Math.floor(ms / 1000) % 60) + "." + String(ms % 1000).padStart(3, "0");
}

/** Clip authored cue times and translate them onto the zero-based MP4 clock. */
export function previewCaptionTrack(cues: readonly Subtitle[], fps: number, firstFrame: number, frames: number): string {
  if (!Number.isSafeInteger(fps) || fps < 1 || !Number.isSafeInteger(firstFrame) || firstFrame < 0 ||
      !Number.isSafeInteger(frames) || frames < 1 || !Number.isSafeInteger((firstFrame + frames) * 1000)) {
    throw new Error("Invalid preview caption frame range");
  }
  const offset = firstFrame * 1000 / fps;
  const duration = frames * 1000 / fps;
  const lines = ["WEBVTT", ""];
  for (const cue of [...cues].sort((a, b) => a.startMs - b.startMs)) {
    const start = Math.round(Math.max(0, cue.startMs - offset));
    const end = Math.round(Math.min(duration, cue.endMs - offset));
    if (start >= end) continue;
    // Preserve literal captions, not WebVTT cue tags/settings from input files.
    const text = cue.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    lines.push(clock(start) + " --> " + clock(end), text, "");
  }
  return lines.join("\n") + "\n";
}
