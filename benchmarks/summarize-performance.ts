import { mkdir, copyFile } from "node:fs/promises";
import { resolve } from "node:path";
export {};
const root = resolve("artifacts/performance");
const destination = resolve("docs/performance");
await mkdir(`${destination}/raw`, { recursive: true });
function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  const variance = sorted.reduce((sum, x) => sum + (x - mean) ** 2, 0) / n;
  return { n, median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    min: sorted[0], max: sorted[n - 1], cv_percent: Math.sqrt(variance) / mean * 100,
    p95: n >= 20 ? sorted[Math.ceil(n * 0.95) - 1] : null };
}
const reports: Record<string, any> = {};
for (const name of ["before", "before-4k-repeat", "after", "paired-cpu", "paired-matrix", "dx12", "timestamps",
  "remotion-intro", ...["typography", "gallery", "dashboard"].flatMap(w => [w === "gallery" ? "before-gallery-valid" : `before-${w}-clean`, `after-${w}`, `remotion-${w}`, `before-gpu-${w}`, `after-gpu-${w}`])]) {
  const directory = name === "after" ? "after-stable" : name === "paired-cpu" ? "paired-stable" : ["dx12", "timestamps"].includes(name) ? `${name}-stable` : name.startsWith("after-") && !name.startsWith("after-gpu-") ? name.replace("after-", "after-stable-") : name;
  const path = `${root}/${directory}/results.json`;
  if (!await Bun.file(path).exists()) continue;
  reports[name] = await Bun.file(path).json();
  await copyFile(path, `${destination}/raw/${name}.json`);
}
if (!reports["paired-matrix"]) throw new Error("Complete the alternating matrix before summarizing");
const primary = reports["paired-matrix"].results;
const before = primary.filter((r: any) => r.workload === "intro" && r.version === "before");
const after = primary.filter((r: any) => r.workload === "intro" && r.version === "after");
function summarize(rows: any[]) {
  rows = rows.filter(r => !r.warmup);
  const groups: Record<string, any[]> = {};
  for (const r of rows) (groups[`${r.width}x${r.height}@${r.fps}/${r.renderer ?? "remotion"}`] ??= []).push(r);
  for (const [key, group] of Object.entries(groups)) if (group.length < 3) throw new Error(`Incomplete measured group: ${key}`);
  return Object.fromEntries(Object.entries(groups).map(([key, group]) => [key, {
    wall_ms: stats(group.map(r => r.wall_ms ?? r.metrics.end_to_end_ms)),
    ...(group[0].metrics ? {
      actual_backends: [...new Set(group.map(r => r.metrics.backend))],
      layout_ms: stats(group.map(r => r.metrics.layout_ms)),
      cpu_percent_one_core: stats(group.map(r => r.engine_cpu_percent_one_core)),
      rust_peak_rss_mib: stats(group.map(r => r.metrics.engine_resources.peak_rss_bytes / 1048576)),
      layout_profile: Object.fromEntries(Object.keys(group[0].metrics.layout_profile ?? {}).map(name =>
        [name, stats(group.map(r => r.metrics.layout_profile[name]))])),
      gpu_profile: Object.fromEntries(Object.keys(group[0].metrics.gpu_profile ?? {}).map(name =>
        [name, stats(group.map(r => r.metrics.gpu_profile[name]))])),
      export_phases: Object.fromEntries(["js_ms","init_ms","raster_ms","transfer_ms","encode_write_ms","encode_drain_ms"].map(name =>
        [name, stats(group.map(r => r.metrics[name]))])),
      startup_profile: Object.fromEntries(Object.keys(group[0].metrics.startup_profile ?? {}).map(name =>
        [name, stats(group.map(r => r.metrics.startup_profile[name]))])),
      resource_cache: group[0].metrics.resource_cache ?? null,
    } : {}),
  } ]));
}
const summary = { date: new Date().toISOString(), baseline_commit: "2cb74da", optimized_rust_commit:"7862824",
  primary_source:"paired-matrix: counterbalanced nearby exports; earlier standalone matrices retained as supporting raw data",
  before: summarize(before), after: summarize(after),
  workloads: Object.fromEntries(["typography","gallery","dashboard"].map(workload => [workload, {
    before:summarize(primary.filter((r:any)=>r.workload===workload&&r.version==="before")),
    after:summarize(primary.filter((r:any)=>r.workload===workload&&r.version==="after")),
  }])),
  additional: Object.fromEntries(Object.entries(reports).filter(([name]) => !["before", "before-4k-repeat", "after", "paired-matrix"].includes(name))
    .map(([name, report]) => [name, summarize(report.results)])),
  excluded: "Initial before/results.json 4K rows overlap another harness and are excluded; before-4k-repeat is a nonconcurrent historical control. Primary comparisons use paired-matrix. Initial before-gallery/ before-gallery-clean/ after-gallery used malformed generated PNGs and are invalid; before-gallery-valid is a valid historical control. Provisional after/after-final/paired-cpu/dx12/timestamps precede stable image IDs; use after-stable/paired-stable/dx12-stable/timestamps-stable as supporting final data. Superseded raw reports remain in artifacts/performance.",
  statistics: "Warmups excluded; medians, min/max, population CV; p95 omitted below 20 measured samples because tail estimates are unstable.",
  resources: "Native Rust process CPU and peak RSS only; Remotion Bun driver fields exclude Chrome/FFmpeg. No whole-tree memory or GPU utilization comparison.",
};
await Bun.write(`${destination}/summary.json`, JSON.stringify(summary, null, 2));
for (const key of Object.keys(summary.before)) {
  const a = summary.before[key].wall_ms, b = summary.after[key].wall_ms;
  console.log(`${key}: ${(a.median/1000).toFixed(3)} -> ${(b.median/1000).toFixed(3)}s; ${(100*(1-b.median/a.median)).toFixed(1)}%; n=${a.n}/${b.n}`);
}
