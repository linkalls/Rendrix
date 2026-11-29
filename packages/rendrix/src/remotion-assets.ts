import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export function remotionPublicDirectory(entry: string, publicDir?: string): string {
  if (publicDir !== undefined) {
    if (typeof publicDir !== "string" || !publicDir.trim()) throw new Error("publicDir must be a non-empty path");
    return resolve(publicDir);
  }
  const fallback = dirname(entry);
  for (let directory = fallback; ; ) {
    if (existsSync(join(directory, "package.json"))) return join(directory, "public");
    const parent = dirname(directory);
    if (parent === directory) return join(fallback, "public");
    directory = parent;
  }
}

/** Resolve exactly one existing local asset; URL escapes are encoding, not path syntax. */
export function createRemotionStaticFile(directory: string): (name: string) => string {
  return (name) => {
    if (typeof name !== "string" || !name || name.startsWith("//") || /[\\:\x00-\x1f]/u.test(name)) {
      throw new Error("staticFile expects a path inside the public directory");
    }
    const parts = (name[0] === "/" ? name.slice(1) : name).split("/");
    if (parts.some(part => !part || part === "." || part === "..")) {
      throw new Error("staticFile expects a path inside the public directory");
    }
    let root: string;
    let file: string;
    try {
      root = realpathSync(directory);
      file = realpathSync(join(root, ...parts));
    } catch {
      throw new Error(`staticFile could not find ${JSON.stringify(name)} in the public directory`);
    }
    const path = relative(root, file);
    if (!path || path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) {
      throw new Error("staticFile target is outside the public directory");
    }
    if (!statSync(file).isFile()) throw new Error("staticFile target must be a file");
    return pathToFileURL(file).href;
  };
}


/** Map exact remote URLs to explicitly selected local files before rendering. */
export function readRemotionAssetMap(manifest: string): Record<string, string> {
  const mapping: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping))
    throw new Error("Remotion asset map must be a JSON object");
  const assets: Record<string, string> = Object.create(null);
  for (const [url, local] of Object.entries(mapping)) {
    if (!/^https?:\/\//i.test(url) || typeof local !== "string" || !local)
      throw new Error("Remotion asset map entries require HTTP(S) URLs and nonempty local paths");
    const file = realpathSync(resolve(dirname(manifest), local));
    if (!statSync(file).isFile()) throw new Error("Remotion asset map target must be a file");
    assets[url] = pathToFileURL(file).href;
  }
  return assets;
}
