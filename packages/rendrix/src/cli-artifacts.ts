import { mkdir, open, realpath, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { OnArtifact } from "./artifact";

function errno(error: unknown, ...codes: string[]) {
  return error instanceof Error && codes.includes((error as NodeJS.ErrnoException).code ?? "");
}

// Resolve aliases of existing ancestors, even when the final output is new.
async function outputPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const parent = dirname(path);
    if (parent === path || !errno(error, "ENOENT")) throw error;
    return join(await outputPath(parent), basename(path));
  }
}

function includes(root: string, path: string) {
  const child = relative(root, path);
  return child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child);
}

export async function withCliArtifactDirectory<T>(
  directory: string | undefined,
  outputs: { files: readonly (string | undefined)[]; folders?: readonly (string | undefined)[] },
  render: (onArtifact: OnArtifact | undefined) => Promise<T>,
): Promise<T> {
  if (directory === undefined) return render(undefined);
  if (!directory.trim()) throw new Error("--artifacts-dir requires a new directory path");
  const target = resolve(directory);
  const root = join(await realpath(dirname(target)), basename(target));
  for (const [kind, paths] of [["file", outputs.files], ["folder", outputs.folders ?? []]] as const) {
    for (const path of paths) {
      if (path === undefined) continue;
      const abs = resolve(path);
      const actual = await outputPath(abs);
      if ([abs, actual].some(candidate => includes(root, candidate) ||
          (kind === "folder" && includes(candidate, root)))) {
        throw new Error("--artifacts-dir must not overlap a media or stills output");
      }
    }
  }
  try {
    await mkdir(root, { mode: 0o700 });
  } catch (error) {
    if (errno(error, "EEXIST")) throw new Error(`--artifacts-dir already exists: ${directory}; use a new directory`);
    throw error;
  }

  const directories = new Set([root]);
  const files: string[] = [];
  let pending = Promise.resolve();
  const onArtifact: OnArtifact = ({filename, content}) => {
    pending = pending.then(async () => {
      // Artifact has already validated this as a portable, relative file path.
      const segments = filename.split("/");
      const file = join(root, ...segments);
      if (file === root || !includes(root, file)) throw new Error("Artifact file must stay within --artifacts-dir");
      let parent = root;
      for (const segment of segments.slice(0, -1)) {
        parent = join(parent, segment);
        if (!directories.has(parent)) {
          await mkdir(parent, { mode: 0o700 });
          directories.add(parent);
        }
      }
      const handle = await open(file, "wx", 0o600);
      files.push(file);
      try {
        await handle.writeFile(content);
      } finally {
        await handle.close();
      }
    });
    return pending;
  };

  try {
    const result = await render(onArtifact);
    if (files.length === 0) await rmdir(root);
    return result;
  } catch (error) {
    // Cancellation/timeout can resolve before an in-flight disk write does.
    await pending.catch(() => {});
    const cleanup: unknown[] = [];
    const remove = async (path: string, folder: boolean) => {
      try {
        await (folder ? rmdir(path) : unlink(path));
      } catch (failure) {
        if (!errno(failure, "ENOENT") && !(folder && errno(failure, "ENOTEMPTY", "EEXIST"))) cleanup.push(failure);
      }
    };
    for (const file of files.reverse()) await remove(file, false);
    for (const path of Array.from(directories).reverse()) await remove(path, true);
    if (cleanup.length) throw new AggregateError([error, ...cleanup], `Render failed: ${String(error)}; could not clean all artifact paths`);
    throw error;
  }
}
