import { readFileSync, statSync } from "node:fs";
import { decodeStillAvif, maxAvifInputBytes } from "./remotion-avif";
import { localProbePathSync } from "./remotion-local-asset";

const maxDecodedBytes = 128 * 1024 * 1024;
const maxFiles = 32;

// Scope conversion to explicit local .avif images. Other Img sources
// take exactly the same path as before and never launch a decoder here.
export function createLocalStillImageAdapter(directory: string, tempDir: string) {
  const assets = new Map<string, string>();
  let decodedBytes = 0;
  return (src: unknown) => {
    if (typeof src !== "string" || !/\.avif$/i.test(src)) return src;
    const existing = assets.get(src);
    if (existing !== undefined) return existing;
    if (assets.size >= maxFiles) throw new Error("Img: at most 32 AVIF sources per entry");
    const local = localProbePathSync(src, directory, "Img", "AVIF");
    if (statSync(local).size > maxAvifInputBytes) throw new Error("Img: AVIF input exceeds 16 MiB");
    const asset = decodeStillAvif(readFileSync(local), tempDir, maxDecodedBytes - decodedBytes);
    assets.set(src, asset.url);
    decodedBytes += asset.decodedBytes;
    return asset.url;
  };
}
