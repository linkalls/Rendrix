import type { BigIntStats } from "node:fs";
import { link, lstat, rename } from "node:fs/promises";

export function sameFileRevision(before: BigIntStats, after: BigIntStats | null) {
  return after?.isFile() && before.dev === after.dev && before.ino === after.ino &&
    before.size === after.size && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

export async function mp4FileStatus(path: string): Promise<BigIntStats | null> {
  try { return await lstat(path, { bigint: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** A force update applies to the output inspected at the start, not a new file. */
export async function publishStagedMp4(staged: string, output: string, initial: BigIntStats | null, signal?: AbortSignal) {
  if (!initial) {
    signal?.throwIfAborted();
    // Even with --force, never replace a file created while this job was running.
    try { await link(staged, output); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error("Output appeared during MP4 editing; it was not overwritten", { cause: error });
      }
      throw error;
    }
    return;
  }
  const now = await mp4FileStatus(output);
  if (!sameFileRevision(initial, now)) {
    throw new Error("Output changed during MP4 editing; it was not overwritten");
  }
  signal?.throwIfAborted();
  await rename(staged, output);
}
