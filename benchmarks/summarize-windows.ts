// Preserve observations, including warmups, separately from derived medians.
export {};
const sources = {
  environment: "artifacts/windows-environment.json",
  dx12_baseline: "artifacts/windows-baseline/results.json",
  dx12_single_wait: "artifacts/windows-single-wait/results.json",
  vulkan_native: "artifacts/windows-benchmark/results.json",
  remotion_alternating_720p: "artifacts/benchmark/results.json",
  remotion_matrix: "artifacts/remotion-matrix/results.json",
  encoding: "artifacts/encoding/results.json",
  cpu_isolation: "artifacts/cpu-isolation.json",
  japanese_coverage: "artifacts/japanese-font-coverage.json",
  roboto_coverage: "artifacts/roboto-font-coverage.json",
  visual_dx12: "artifacts/compare-dx12.jsonl",
  visual_dx12_baseline: "artifacts/compare-baseline-release-dx12.jsonl",
  visual_vulkan: "artifacts/compare-vulkan.jsonl",
  visual_japanese: "artifacts/japanese-compare.jsonl",
  compute_frame_equality: "artifacts/final-gpu-frame-equality.json",
  hybrid_frame_equality: "artifacts/final-hybrid-frame-equality.json",
};
const observations: Record<string, any> = Object.fromEntries(await Promise.all(
  Object.entries(sources).map(async ([name, path]) => {
    const text = (await Bun.file(path).text()).trim();
    return [name, path.endsWith(".jsonl") ? text.split(/\r?\n/).map(line => JSON.parse(line)) : JSON.parse(text)];
  }),
));
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const native = observations.vulkan_native.results;
const remotion = observations.remotion_matrix.results;
const summary = [];
for (const [width, height, fps] of [[1280,720,30],[1920,1080,30],[1920,1080,60],[3840,2160,30]]) {
  const backends: Record<string, unknown> = {};
  for (const renderer of ["cpu", "gpu", "hybrid", "auto"]) {
    const rows = native.filter((r: any) => r.width === width && r.height === height && r.fps === fps && r.renderer === renderer && !r.warmup);
    if (rows.length !== 3) throw new Error(`Incomplete native observations: ${width}/${fps}/${renderer}`);
    backends[renderer] = { wall_runs_ms: rows.map((r: any) => r.metrics.end_to_end_ms),
      median_wall_ms: median(rows.map((r: any) => r.metrics.end_to_end_ms)),
      median_output_fps: median(rows.map((r: any) => r.output_fps)),
      median_engine_cpu_percent_one_core: median(rows.map((r: any) => r.engine_cpu_percent_one_core)),
      median_engine_peak_rss_bytes: median(rows.map((r: any) => r.metrics.engine_resources.peak_rss_bytes)),
      phase_medians_ms: Object.fromEntries(["js_ms","init_ms","layout_ms","raster_ms","transfer_ms","encode_write_ms","encode_drain_ms"]
        .map(key => [key, median(rows.map((r: any) => r.metrics[key]))])),
    };
  }
  const rows = remotion.filter((r: any) => r.width === width && r.height === height && r.fps === fps && !r.warmup);
  if (rows.length !== 3) throw new Error(`Incomplete Remotion observations: ${width}/${fps}`);
  backends.remotion = { wall_runs_ms: rows.map((r: any) => r.wall_ms), median_wall_ms: median(rows.map((r: any) => r.wall_ms)) };
  summary.push({width,height,fps,frames:fps*5,backends});
}
const report = { recorded_at: new Date().toISOString(),
  timing_model: "Native GPU raster_ms is CPU submission; transfer_ms includes preceding GPU raster completion plus copy/map/unpack. Engine CPU/RSS excludes Bun and FFmpeg. GPU utilization/VRAM are unmeasured.",
  limitations: "Sequential blocks, one excluded warmup and three samples; cache/thermal effects uncontrolled. Native uses system FFmpeg with two encoder threads; Remotion uses bundled FFmpeg, default encoder threading, three browser workers and software ANGLE. Remotion excludes bundle/preview/probe; native includes probe. No general speedup or quality-equivalence claim.",
  sources, summary, observations };
await Bun.write("docs/windows-benchmark-results.json", JSON.stringify(report, null, 2));
for (const row of summary) {
  console.log(`${row.width}x${row.height}@${row.fps}: ` + Object.entries(row.backends)
    .map(([name, value]) => `${name}=${((value as any).median_wall_ms/1000).toFixed(3)}s`).join(" / "));
}
