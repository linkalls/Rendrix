import { open, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { AudioTrackOptions } from "./render";
import { maxExternalAudioTracks } from "./audio-track-limits";

const maxBytes = 512 * 1024;
const maxFileMessage = "--audio-tracks requires a JSON file up to 512 KiB";
const integerFields = ["startFrame", "durationFrames", "trimSamples", "fadeInFrames", "fadeOutFrames"] as const;
const fields = new Set<string>(["path", "normalize", "gain", ...integerFields]);

export async function readAudioTracks(file: string): Promise<AudioTrackOptions[]> {
  const manifest = resolve(file);
  const unreadable = "--audio-tracks requires a readable local JSON file";
  if (!(await stat(manifest).catch(() => undefined))?.isFile()) throw new Error(unreadable);
  const handle = await open(manifest, "r").catch(() => { throw new Error(unreadable); });
  let value: unknown;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) throw new Error(maxFileMessage);
    // Bound the read even if the manifest grows after stat.
    const stream = handle.createReadStream({ end: maxBytes, autoClose: false });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    const bytes = Buffer.concat(chunks);
    if (bytes.length > maxBytes) throw new Error(maxFileMessage);
    try {
      value = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
    } catch {
      throw new Error("--audio-tracks file does not contain valid JSON");
    }
  } finally {
    await handle.close();
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > maxExternalAudioTracks) {
    throw new Error(`--audio-tracks expects a JSON array with 1 to ${maxExternalAudioTracks} tracks`);
  }
  return value.map((track, index) => {
    const reject = (message: string): never => { throw new Error("--audio-tracks track " + (index + 1) + ": " + message); };
    if (!track || typeof track !== "object" || Array.isArray(track)) return reject("expected an object");
    for (const key of Object.keys(track)) if (!fields.has(key)) reject("unknown field " + key);
    const path: unknown = track.path;
    if (typeof path !== "string" || !path.trim() || /[\u0000-\u001f]/u.test(path) ||
        /^[\\/]{2}/u.test(path) || (/^[A-Z][A-Z0-9+.-]*:/iu.test(path) && !/^[A-Z]:[\\/]/iu.test(path))) {
      return reject("path must be a local filesystem path, not a URL");
    }
    if (track.normalize !== undefined && typeof track.normalize !== "boolean") reject("normalize must be a boolean");
    if (track.gain !== undefined && (typeof track.gain !== "number" || !Number.isFinite(track.gain) ||
        track.gain < 0 || track.gain > 8)) reject("gain must be from 0 to 8");
    for (const field of integerFields) {
      const number = track[field];
      if (number !== undefined && (!Number.isSafeInteger(number) || number < (field === "durationFrames" ? 1 : 0) || number > 0xffffffff)) {
        reject(field + " must be an integer inside the native audio range");
      }
    }
    // Preserve the whole authored clock: the native mixer resolves duration,
    // fades and the selected export range only after composition metadata.
    return { ...track, path: resolve(dirname(manifest), path) };
  });
}
