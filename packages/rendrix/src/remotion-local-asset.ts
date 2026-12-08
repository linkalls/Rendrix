import { realpathSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

function localPath(source: string, directory: string, operation: string, kind: string) {
  if (typeof source !== "string" || !source.trim() || /[\x00-\x1f]/u.test(source)) {
    throw new Error(`${operation} requires a local ${kind} file`);
  }
  let path: string;
  if (/^file:/i.test(source)) {
    const url = new URL(source);
    if (url.host || url.search || url.hash) throw new Error(`${operation} requires a local file URL`);
    path = fileURLToPath(url);
  } else {
    if ((!isAbsolute(source) && /^[a-z][a-z\d+.-]*:/i.test(source)) || /^[\\/]{2}/.test(source)) {
      throw new Error(`${operation} requires a local ${kind} file; map remote media to a local file first`);
    }
    path = resolve(directory, source);
  }

  return path;
}

export async function localProbePath(source: string, directory: string, operation: string, kind: string) {
  const local = await realpath(localPath(source, directory, operation, kind));
  if (!(await stat(local)).isFile()) throw new Error(`${operation} requires an ordinary ${kind} file`);
  return local;
}

export function localProbePathSync(source: string, directory: string, operation: string, kind: string) {
  const local = realpathSync(localPath(source, directory, operation, kind));
  if (!statSync(local).isFile()) throw new Error(`${operation} requires an ordinary ${kind} file`);
  return local;
}
