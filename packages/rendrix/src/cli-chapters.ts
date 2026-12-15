import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { type Mp4Chapter } from "./mp4-chapters";

export async function readChapterArray(path: string, flag = "--chapters"): Promise<readonly unknown[]> {
  const limit = 64 * 1024;
  if (!path || path.includes("://") || path.includes("\0") || path.startsWith("//") || path.startsWith("\\\\")) {
    throw new Error(`${flag} requires a local JSON file`);
  }
  const file = resolve(path);
  const info = await stat(file);
  if (!info.isFile() || info.size > limit) throw new Error(`${flag} requires a local regular JSON file up to 64 KiB`);
  const bytes = await Bun.file(file).slice(0, limit + 1).arrayBuffer();
  if (bytes.byteLength > limit) throw new Error(`${flag} JSON exceeds 64 KiB`);
  let value: unknown;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error(`${flag} requires UTF-8 JSON containing an array of chapter objects`); }
  if (!Array.isArray(value)) throw new Error(`${flag} requires a JSON array`);
  return value;
}

export async function readChapters(path: string, flag?: string): Promise<readonly Mp4Chapter[]> {
  return await readChapterArray(path, flag) as readonly Mp4Chapter[];
}
