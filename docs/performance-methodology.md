# Reproducing the optimization measurements

All commands run locally. GitHub Actions is not used. Use Bun for the JavaScript
tools and release builds for exports. Do not compile or run another rendering
benchmark alongside these harnesses. They share `.rendrix-benchmark.lock`; after
a crash inspect the recorded PID before removing a stale lock.

## Baseline and final build

The implementation baseline is `2cb74da`. The measured baseline binary adds only
timing hooks, with no caching or rendering changes. Its SHA-256 is recorded in
the paired reports. `benchmarks/baseline-profile.patch` preserves those hooks;
`git apply --check --ignore-space-change` was verified against an archived copy
of the baseline and the original registry crate. Formatting differences do not
change the instrumentation. Keep that executable separate from the final one.

To rebuild it, check out `2cb74da` in a separate directory, run `cargo fetch`, and
copy the downloaded **blitz-dom-0.3.0-beta.3** registry package into
`vendor/blitz-dom` there. Apply the patch from this checkout:

```powershell
git -C ../Rendrix-before apply --ignore-space-change "$PWD/benchmarks/baseline-profile.patch"
cargo build --manifest-path ../Rendrix-before/Cargo.toml --release --features gpu
```

The first baseline build updates its lockfile to refer to the local patch while
retaining the same resolved release lines. Subsequent builds can use `--locked`.
No Remotion source is included in the renderer or the patch.

Build and validate the optimized checkout before starting measurements:

```powershell
$env:WGPU_BACKEND = 'vulkan'
$env:RENDRIX_HARDWARE_GPU = '1' # only on a physical GPU host
$env:RENDRIX_TEST_JAPANESE_FONT = 'C:/Windows/Fonts/YuGothM.ttc' # optional
./scripts/validate.ps1
cargo build --release --locked --features gpu
./scripts/performance.ps1 -Stage optimized
./scripts/performance.ps1 -Stage paired -BaselineEngine ../Rendrix-before/target/release/rendrix-engine.exe
./scripts/performance.ps1 -Stage diagnostics
./scripts/performance.ps1 -Stage workloads-gpu -BaselineEngine ../Rendrix-before/target/release/rendrix-engine.exe
$env:REMOTION_BROWSER = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
./scripts/performance.ps1 -Stage remotion
bun benchmarks/memory-soak.ts
bun benchmarks/summarize-performance.ts
bun benchmarks/asset-manifest.ts
bun benchmarks/verify-optimization-frames.ts artifacts/performance/paired-matrix/results.json artifacts/performance/before-gpu-typography/results.json artifacts/performance/after-gpu-typography/results.json artifacts/performance/before-gpu-gallery/results.json artifacts/performance/after-gpu-gallery/results.json artifacts/performance/before-gpu-dashboard/results.json artifacts/performance/after-gpu-dashboard/results.json
# The strict validator currently exits 1 for Compute/Auto differences; retain it.
bun benchmarks/qualify-frame-differences.ts
# For each workload: compare-visuals.ts NATIVE.mp4 REMOTION.mp4 WORKLOAD
bun benchmarks/validate-exports.ts artifacts/performance/paired-matrix/results.json artifacts/performance/remotion-intro/results.json artifacts/performance/remotion-typography/results.json artifacts/performance/remotion-gallery/results.json artifacts/performance/remotion-dashboard/results.json
bun benchmarks/archive-validation.ts
```

For CPU-only hosts build without `--features gpu`, run the CPU checks, and set
`RENDRIX_BENCH_MODES=cpu` when invoking `benchmarks/native.ts` directly. Hardware
tests must remain skipped when hardware is unavailable, rather than counted as
successful GPU validations. The local validation script checks the default CPU
dependency graph and tests forced CPU even in a GPU-feature executable.

## Inputs and sampling

- Intro is unchanged: the same 1280x720 scene, five seconds, proportionally scaled
  to 720p30, 1080p30, 1080p60 and 4K30. No elements are removed for speed.
- Typography has 48 changing text elements with transforms and opacity.
- Gallery has 12 positioned/resized images from four deterministic 512x512 PNGs,
  labels, transforms and opacity.
- Dashboard has repeated nested flex layouts and animated elements over 15 seconds.
- Rendrix and Remotion use the same component source, font bytes, assets, frame
  indexes and configuration. Browser images use Remotion's `Img` adapter to wait
  for loading. Browser font readiness is awaited. `asset-manifest.ts` checks
  byte-identical assets across every browser workload.
- H.264, yuv420p, CRF18, veryfast and two encoder threads are explicit. Remotion
  uses three browser workers and software ANGLE, preserving the earlier worker
  configuration. Its actual FFmpeg argument lists are retained. The FFmpeg builds
  differ; matching settings do not establish identical encoded pixels or optimal
  performance of either system.

The primary before/after matrix alternates the two executables in AB/BA order
within each configuration. It excludes one full warmup per executable, then
measures three pairs, extending both versions to five pairs if either CV exceeds
10% after three samples. All samples are retained, including outliers. A separate
720p CPU series has 21 measured pairs for a more useful distribution observation.
Standalone final runs have five samples plus a warmup; supplementary GPU workload
cohorts have three samples plus a warmup. Read exact counts from raw reports.

Median, min/max, population coefficient of variation and sample size are reported.
Nearest-rank sample p95 is omitted below 20 samples; even the longer series is an
observed sample percentile, not a latency guarantee. Uncontrolled host activity
and clock/power variation remain limitations. Nearby alternating comparisons
are the primary evidence; measurements taken hours apart are not treated as
causal speedup evidence.

Native wall time is `render()` including orchestration, fresh Rust/FFmpeg
processes and final ffprobe. Remotion wall time is `renderMedia`, including fresh
browser rendering and encoding, excluding bundling, composition selection,
preview and final ffprobe. Native Rust CPU time and peak RSS exclude Bun and
FFmpeg. Remotion driver measurements exclude Chrome and FFmpeg. They must not be
compared as whole-export CPU/RAM totals. GPU utilization and VRAM are unmeasured.

## Timing definitions

The profiler accumulates scoped spans into structured completion JSON. Many
spans are inclusive/nested; do not sum them as an additive wall-clock breakdown.

| Field | Boundary |
| --- | --- |
| `document_init_css_ms` | Empty document/device/font-context setup and UA CSS |
| `html_dom_construction_ms` | HTML parser/mutator, including nested CSS/asset work |
| `css_parse_ms` | UA/author stylesheets and inline declaration parsing |
| `style_resolution_ms` | Stylo cascade/style resolution |
| `layout_tree_ms` | Constructing the layout tree from styled DOM |
| `text_construction_shaping_ms` | Inline text/style flattening and Parley shaping |
| `text_shaping_ms` | Parley builder's final build/shaping call, nested above |
| `layout_calculation_ms` | Taffy layout, including text measurement/line breaking |
| `asset_read_ms` | Local reads or data-URL byte decoding, before typed handlers |
| `image_lookup_decode_rgba_ms` | Decoded-cache lookup plus decoder on misses |
| `image_decode_rgba_ms` | Image decoding and RGBA conversion on actual misses |
| `drawing_commands_ms` | Blitz paint to the AnyRender command recording |
| `resolve_first_ms`, `resolve_second_ms` | Resolution passes, containing subphases |
| `layout_ms` | Whole scene call, including teardown not covered by inner spans |

The baseline's `document_html_css_ms` combines document initialization and HTML
construction; the final implementation splits them using the same Blitz parser
and mutator entry points. There is no standalone image resize buffer in this
pipeline: resizing is backend texture sampling during rasterization. It is not
reported as a fictitious separate zero-cost layout pass.

GPU `raster_ms` remains CPU replay/preparation/submission. `transfer_ms` includes
completion wait, copy, mapping and unpacking. New CPU GPU-profile spans separate
command replay, renderer API preparation/submission, copy setup/submission,
completion wait, map request-to-ready and unpacking. Map request-to-ready overlaps
completion wait. With `RENDRIX_GPU_TIMESTAMPS=1`, Hybrid measures the GPU render
commands directly and both backends measure texture-copy execution. Compute's
render **queue interval includes CPU submission gaps** and is not isolated kernel
time. Timestamp diagnostics add work and are separate from default benchmarks.

`encode_write_ms` is pipe-write/backpressure wall time; `encode_drain_ms` waits
for encoder exit after EOF. Both interact with overlapping FFmpeg work. Font
registration and tool/encoder probes are additionally exposed in startup metrics.

## Correctness and exclusions

Every timed export validates codec, dimensions, frame count, FPS and duration
with ffprobe. Post-measurement validation checks all presentation timestamps for
representative exports, compares every decoded frame before/after, and compares
full streams plus first/middle/final samples with Remotion. These extra decodes
run only after export timing has finished.

CPU/Hybrid frame hashes match. Compute/Auto currently have repeat differences,
including baseline-to-baseline variation. The hash validator must keep failing
strictly; `qualify-frame-differences.ts` reports full-stream SSIM/PSNR and RGB
differences without replacing this failure with a pass. See the results report
for the observed Gallery tolerance exceedance and production limitation.

An early 4K cohort overlapped another harness and is excluded. Initial Gallery
PNGs used an incorrect deflate wrapper; those cohorts are invalid and excluded.
The new resource-error propagation detected the malformed assets. The generator
was corrected and all four PNGs pass an independent FFmpeg decoder test; valid
Gallery baselines were remeasured. A pixel-only cache prototype increased RSS
through image-ID churn; its measurements are superseded by the stable-ID build.
All superseded raw reports remain under `artifacts/performance`; accepted raw
reports are copied to `docs/performance/raw`, with exclusions in `summary.json`.

The memory soak is a separate correctness test, not a throughput benchmark:
12,000 CPU frames, changing text/styles and four rotating images. Sampling adds
overhead. It checks the decoded-cache counters and a private-memory plateau
guard after 1,000 frames; it is not a heap-sanitizer proof of every possible leak.

The paired Intro/workload benchmark in `benchmarks/run.ts` reports wall time, output FPS, MP4 bytes and Linux process-tree peak RSS. The sampler sums current RSS for the benchmark Bun driver and its live descendants at roughly 100 ms intervals, including the native engine, Chromium or FFmpeg when they are live. The reported peak can miss short-lived spikes and can count shared pages in multiple processes. Use the same environment and sampling interval for comparisons. On other platforms the memory field has no samples.


## Scoped numeric interpolation

Use a specific revision as the baseline when measuring Remotion-compatible numeric interpolation:

```sh
git show BASE_REV:packages/rendrix/src/interpolation.ts > /tmp/rendrix-before-interpolation.ts
bun benchmarks/numeric-interpolation.tsx /tmp/rendrix-before-interpolation.ts
```

This reports nine timed rounds with rotated order after three warmups, comparing
the baseline, the current implementation and Remotion 4.0.547. The arithmetic
cases time calculation and validation with no options, one curve, or a curve per
segment. The 150-frame scene verifies the full generated HTML for both default
and per-segment easing before measuring that stage; it does not rasterize or encode. Use
a paired native CPU export with decoded-frame checks before claiming an
end-to-end improvement.
