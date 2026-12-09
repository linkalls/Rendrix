import { statSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function engineCandidates(path = process.env.RENDRIX_ENGINE || "target/release/rendrix-engine") {
  const engine = resolve(path.startsWith("file:") ? fileURLToPath(path) : path);
  const candidates = process.platform === "win32" && !engine.toLowerCase().endsWith(".exe")
    ? [engine + ".exe", engine] : [engine];
  const missing = () => new Error(`Engine not found: ${engine}. Run cargo build --release (add --features gpu for GPU/hybrid).`);
  return { candidates, missing };
}

export async function resolveEngine(path?: string) {
  const { candidates, missing } = engineCandidates(path);
  for (const candidate of candidates) if (await Bun.file(candidate).exists()) return candidate;
  throw missing();
}

// Used only for the first visible frame of an animated asset during SSR.
export function resolveEngineSync(path?: string) {
  const { candidates, missing } = engineCandidates(path);
  for (const candidate of candidates) {
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
  }
  throw missing();
}
