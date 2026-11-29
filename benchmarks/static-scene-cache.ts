/**
 * Paired A/B benchmark of the *same native Rust binary*, never different
 * builds, with identical composition/FFmpeg settings and alternating order.
 * Bun is the only JavaScript runtime. A raw RGBA digest checks visual identity.
 *
 * Usage:
 *   cargo build --release --locked
 *   bun benchmarks/static-scene-cache.ts
 */
import "./lock";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { render } from "../packages/rendrix/src/render";

const input = resolve("examples/static-scene.tsx");
const root = await mkdtemp(join(tmpdir(), "rendrix-static-cache-"));
const prior = process.env.RENDRIX_STATIC_CACHE;
type Sample = {
  cache: boolean;
  end_to_end_ms: number;
  js_ms: number;
  layout_ms: number;
  raster_ms: number;
  transfer_ms: number;
  encode_write_ms: number;
  encode_drain_ms: number;
  raster_reuses: number;
  raw_hash?: string;
};

async function sample(cache: boolean, index: number, raw = false): Promise<Sample> {
  // Bun passes an explicit snapshot of process.env to the Rust child.
  process.env.RENDRIX_STATIC_CACHE = cache ? "1" : "0";
  const out = join(root, `sample-${index}.mp4`);
  const rgba = join(root, `sample-${index}.rgba`);
  try {
    const result = await render({ input, out, renderer: "cpu", encoder: "libx264",
      rawFrames: raw ? rgba : undefined, overwrite: false });
    let raw_hash: string | undefined;
    if (raw) {
      // Hash the native RGBA before encoding.
      const bytes = await Bun.file(rgba).arrayBuffer();
      raw_hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    }
    return {
      cache, end_to_end_ms: result.end_to_end_ms,
      js_ms: result.js_ms,
      layout_ms: result.layout_ms,
      raster_ms: result.raster_ms,
      transfer_ms: result.transfer_ms,
      encode_write_ms: result.encode_write_ms,
      encode_drain_ms: result.encode_drain_ms,
      raster_reuses: Number(result.static_cache?.reuses ?? 0), raw_hash,
    };
  } finally {
    await rm(out, { force: true });
    await rm(rgba, { force: true });
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

try {
  // First A/B pair warms up each path and establishes exact raw identity.
  const baseline = await sample(false, 0, true);
  const optimized = await sample(true, 1, true);
  if (baseline.raster_reuses !== 0 || optimized.raster_reuses !== 119) {
    throw new Error("Expected 119 cached frames and zero uncached reuses");
  }
  if (baseline.raw_hash !== optimized.raw_hash) {
    throw new Error(`Native frame mismatch: disabled=${baseline.raw_hash}, enabled=${optimized.raw_hash}`);
  }
  const measured: Sample[] = [];
  // Alternate the order across adjacent pairs to reduce time/thermal drift.
  for (const enabledFirst of [false, true, false]) {
    for (const cache of [enabledFirst, !enabledFirst]) {
      measured.push(await sample(cache, measured.length + 2));
    }
  }
  const without = measured.filter(row => !row.cache);
  const withCache = measured.filter(row => row.cache);
  console.log(JSON.stringify({
    scenario: "static scene, 640x360/30fps/120 frames, CPU, same build and H264 settings",
    samples_per_group: 3,
    warmup_frame_sha256: baseline.raw_hash,
    baseline_median_ms: median(without.map(row => row.end_to_end_ms)),
    optimized_median_ms: median(withCache.map(row => row.end_to_end_ms)),
    baseline: without, optimized: withCache,
    limitations: "single CPU host, tiny static composition, not a general speedup or GPU claim",
  }, null, 2));
} finally {
  if (prior === undefined) delete process.env.RENDRIX_STATIC_CACHE;
  else process.env.RENDRIX_STATIC_CACHE = prior;
  await rm(root, { recursive: true, force: true });
}
