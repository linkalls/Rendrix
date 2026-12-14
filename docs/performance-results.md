# Performance optimization and production readiness — 2026-10-17

The bounded image cache and immutable stylesheet reuse improve measured CPU
exports without changing their decoded frames. Gallery is the largest gain:
3.041s → 1.566s (48.5% less wall time), with Rust peak RSS 58.20 → 32.66MiB
(43.9% lower). Dashboard improves 8.7%. Intro and typography gains are smaller;
4K does not show a useful wall-time improvement. Compute GPU repeatability and
browser typography parity remain production-readiness limitations.

Baseline code: `2cb74da` plus timing-only patch. Optimized production Rust:
`7862824`. Engine SHA256s, individual samples, phase timings, CPU usage, memory,
backend identities and ffprobe results are retained in [summary.json](performance/summary.json)
and [raw reports](performance/raw). See [reproduction methodology](performance-methodology.md),
[architectural decisions](performance-decisions.md), and [asset hashes](performance/assets.json).
No GitHub Actions, repository publication, push or deployment was used.

Changed implementation files are concentrated in `crates/rendrix-engine/src/{lib,
main,gpu,gpu_timestamps}.rs`, `vendor/blitz-dom/src/{profile,resources,document,
html,resolve,stylo,layout/inline}.rs` and the Bun render/benchmark integration.
The vendor directory also contains unchanged upstream release files and licenses;
its patch provenance is recorded in `vendor/blitz-dom/RENDRIX.md`. The complete
changed-file inventory is [changed-files.txt](performance/changed-files.txt).

## Environment and sampling

Windows 11 Home 10.0.26300; Ryzen 7 8840HS (8 cores/16 threads), 15.3GiB RAM;
AMD integrated Radeon (vendor 0x1002, device 0x1900); Vulkan driver 26.8.1 LLPC,
DX12 driver 32.0.31041.1004. Rust 1.92 MSVC, Bun 1.4.2, Remotion 4.0.536,
installed Chrome 155.0.8059.41, FFmpeg N-118281-gb76053d8bf-20250111.
These are single-machine measurements, not estimates or cross-platform claims.

Release builds only. The primary matrix alternates adjacent baseline/optimized
exports (AB/BA), excludes one warmup per version/configuration, and retains
three measured samples per version. It increases to five if either wall-time
CV exceeds 10%; none of these primary groups required extension. No compiler
or second rendering benchmark ran concurrently. Small differences should not
be interpreted as statistically established improvements. p95 is omitted for
n=3; a separate 21-pair CPU cohort provides descriptive tail measurements.

All encoders use H264/libx264, CRF18, veryfast, yuv420p, two encoder threads.
Remotion uses three render workers and swangle. Its bundle/preview setup and
post-render probing are excluded from export wall time; Rendrix export includes
validation. Chrome/FFmpeg child memory is not included in Remotion driver
resource measurements. Rust-only RSS and driver-only RSS cannot establish a
whole-process-tree memory advantage. CPU percentages use one logical core as
100%, so native multithreaded values can exceed 100%.

## Intro: same five-second composition before and after

Seconds, median n=3 per cell. Auto selected hardware compute in these runs.

| Output | CPU before → after | Compute before → after | Hybrid before → after | Auto before → after | Remotion |
|---|---:|---:|---:|---:|---:|
| 1280×720 30fps | 1.081 → 1.051 | 1.504 → 1.405 | 1.433 → 1.308 | 1.538 → 1.371 | 15.020 |
| 1920×1080 30fps | 1.737 → 1.743 | 2.235 → 2.098 | 2.393 → 2.351 | 2.849 → 2.458 | 16.620 |
| 1920×1080 60fps | 3.777 → 3.693 | 4.108 → 4.006 | 4.137 → 3.991 | 4.215 → 4.213 | 29.043 |
| 3840×2160 30fps | 7.433 → 7.375 | 7.763 → 7.690 | 6.866 → 6.843 | 6.784 → 6.823 | 41.561 |

1080p30 CPU is 0.4% slower and 4K Auto 0.6% slower in this cohort. GPU/Auto
cohort differences do not indicate different compute implementations. The
user-supplied historical baseline (CPU 1.238/1.863/3.290/6.732s) remains in the
older Windows report; the nearby measured controls above are the comparison
used for optimization claims. Comparing against old numbers alone would mix
host conditions and profiling overhead.

The separate 21-pair 720p CPU series has median 1.155 → 1.096s (5.2% lower),
sample p95 1.480 → 1.292s and CV13.7% → 10.8%. Its raw min/max are
in `summary.json` → `additional.paired-cpu`. Median paired wall reduction is
65.47ms; paired layout reduction is 146.15ms. Wall gains are smaller than the
layout savings because other work and encoder backpressure overlap.

## Representative shared workloads

Shared React components, frame hook values, font files, image bytes, dimensions,
timing and encoder settings; 720p30, median n=3. Native CPU columns use paired
controls. The GPU/Hybrid/Auto workload cohorts are retained separately in raw
reports; their wider temporal separation makes causal wall-time comparisons
less reliable than the CPU pairs.

| Workload | Frames | CPU before | CPU after | Wall reduction | Rust RSS before → after | Remotion |
|---|---:|---:|---:|---:|---:|---:|
| Typography: 48 animated texts | 150 | 1.531s | 1.505s | 1.8% | 22.80 → 22.96MiB | 15.054s |
| Gallery: 12 images, 4 unique assets | 150 | 3.041s | 1.566s | 48.5% | 58.20 → 32.66MiB | 15.387s |
| Dashboard: nested/repeated flex, rotation, bars | 450 | 3.591s | 3.279s | 8.7% | 22.20 → 22.00MiB | 40.817s |

These exports are faster than the measured Remotion configurations, but output
is not pixel-equivalent between engines. Typography's small improvement is
within sample variability; it is not evidence of a text-shaping optimization.
Longer output is covered by the 15-second dashboard and the separate 400-second
memory soak, rather than changing the Intro workload.

## Profiling findings and implemented changes

720p CPU phase medians over 150 frames, milliseconds:

| Span | Before | After |
|---|---:|---:|
| DOM/style/layout/shaping/recording aggregate | 357.55 | 237.60 |
| CSS parsing | 133.96 | 24.21 |
| Style resolution | 78.19 | 36.64 |
| Image decode/RGBA | 8.67 | 0.16 |
| Inline text construction/shaping | 31.67 | 39.87 |
| Layout calculation | 13.84 | 16.54 |
| Drawing command generation | 12.26 | 15.57 |

Spans are inclusive/nested and phase medians are not additive wall durations.
HTML parsing/DOM construction, document setup, stylesheet parsing, style
resolution, layout tree/computation, text construction/Parley building,
image lookup/decode/RGBA and command recording are independently exposed.
Image resizing is backend texture sampling, not a separate decoded-image
resize buffer. Some spans become slower in this cohort; no uniform per-phase
speedup is claimed. SSR is 48.85 → 55.47ms and CPU raster 169.52 → 219.84ms.

The narrow vendored Blitz patch shares one immutable default UA stylesheet and
up to 128 image entries/64MiB encoded+decoded payload per Layout/export. Exact
encoded bytes determine reuse. It retains stable raster Blob IDs as well as
decoded pixels, allowing downstream renderer reuse; changed file contents
receive new IDs. Author CSS, computed styles, DOM and layout still rebuild per
frame, preserving normal React SSR and time-dependent output. Font registrations,
backend device/pipelines, surfaces, staging/pixel buffers already live across
frames. Public rendering APIs and CPU-only dependency isolation are preserved.

Gallery layout falls 1683.43 → 437.17ms; four cached assets produce 596 hits,
four misses and 5,703,812 payload bytes. Dashboard layout falls 1666.42 →
1380.26ms. Resource errors now propagate instead of silently producing missing
images. Caches are export-owned, bounded, synchronized, and dropped with their
owner. This is not a persistent multi-export daemon or a retained React DOM.

The 12,000-frame CPU soak retained four entries, 11,996 hits/four misses,
constant 135 process handles and a private-memory plateau: 13,664,256 bytes at
frame1000, 14,594,048 at4000, 14,589,952 at12000 (0.883MiB growth after1000).
The 16MiB growth guard passes. This bounds observed behavior, not every possible
heap leak or GPU VRAM allocation. See [soak evidence](performance/validation/memory-soak.json).

## GPU instrumentation and Windows backend comparison

CPU replay, renderer API preparation/submission, copy setup/submission,
completion wait, mapping and CPU unpacking are exposed. Timestamp queries are
opt-in, feature-detected, and gracefully omitted when unsupported. GPU
`raster_ms` remains CPU work; `transfer_ms` includes GPU completion. Mapping
request-to-ready overlaps completion wait and must not be summed with it.

Vulkan timestamp diagnostics, median n=3, totals across 150 frames:

| Span | Compute | Hybrid |
|---|---:|---:|
| Render GPU queue interval / render execution | 262.81ms queue interval | 56.15ms execution |
| GPU texture copy execution | 24.32ms | 24.73ms |
| CPU completion wait | 204.20ms | 170.71ms |
| Map request-to-ready | 204.52ms | 171.02ms |
| CPU unpack | 60.25ms | 56.50ms |

Compute's render timestamp bracket includes CPU submission gaps; it is not
isolated GPU execution time. Hybrid brackets render commands in one encoder.
Pinned Vello's profiler interface does not expose a supported public callback
for isolated compute execution. Diagnostic wall medians are 1.417s compute and
1.316s hybrid; do not use these as query-free optimization results.

DX12 720p diagnostic exports measure 3.942s compute (2.743s initialization) and
1.753s hybrid (0.533s initialization), n=3. Vulkan primary query-free medians
are 1.405s and 1.308s. This machine favors Vulkan, especially initialization;
other adapters/drivers may differ. Existing reusable readback buffers remain;
no asynchronous readback, reduced-fidelity output, or direct hardware encoder
interop was introduced. CPU remains the best small Intro option here.

## Correctness, compatibility and remaining failures

All timed exports pass ffprobe checks. Additional validation of 45 movies covers every PTS
and dimensions in representative native/Remotion exports; all start at zero
and match frame index/fps. The before/after frame-hash validation decodes
168 measured native movies / 36,000 frames. **CPU and Hybrid are bit-identical
across all their before/after and repeated exports.**

The strict hash validator exits nonzero: 32 Compute/Auto movies differ from
their first baseline reference. Baseline-to-baseline repeat variation is also
present; its cause is not isolated. Fifteen unique changed sequences are
qualified by full-stream SSIM/PSNR and sampled RGB metrics in
[GPU quality evidence](performance/validation/gpu-quality.json).
Gallery optimized/reference SSIM is 0.996418 (compute) / 0.996495 (auto).
At minimum-SSIM frame149, compute RGB MAE is 2.1819/255 and 0.9903% of pixels
have any channel difference >16; baseline repeats reach MAE2.1805/255.
This slightly exceeds the existing generic MAE2 tolerance. Visual inspection
shows the same scene/layout, but this does **not** establish deterministic GPU
production output or a clean strict GPU regression pass. The strict failure
is retained, not relabeled successful. Where FFmpeg rounds every SSIM to one,
the qualifier samples the first hash-different frame and labels this limitation.

Remotion comparison, decoded complete stream plus frame0/middle/final PNGs:

| Composition | Full-stream SSIM (CPU vs Remotion) |
|---|---:|
| Intro | 0.968401 |
| Typography | 0.970773 |
| Gallery | 0.983684 |
| Dashboard | 0.968878 |

[Sampled PNGs and metrics](performance/validation) preserve visible font
weight, glyph rasterization/baseline and image resampling differences. Shared
positions, text content, changing frame counters, transforms/opacity and nested
layout are exercised; SSIM alone is not a blanket compatibility pass. Chrome
and native text rendering remain distinguishable despite identical font bytes.
The Gallery uses Remotion Img for asset readiness and native img for the same
bytes. Browser-dependent canvas/WebGL, arbitrary browser APIs, full web CSS,
video/audio feature parity and arbitrary Remotion libraries are not established
by these fixtures; unsupported features must be reported rather than replaced.

Executed checks: cargo fmt/check, CPU and GPU clippy with warnings denied,
CPU/GPU Rust suites, explicit Japanese glyph and padded-GPU readback tests,
Bun typecheck and suites (GPU build:16 passing), forced CPU on this GPU machine,
GPU fallback/error/abort cleanup, CPU-only dependency graph, independent PNG
decode, cache invalidation/eviction/corruption, 40-frame changing-file regression,
16-frame stable-ID regression, CPU/GPU visual fixture and memory soak. See
`scripts/validate.ps1` for exact commands. Linux portability is maintained in
code but was not executed on this Windows host. The strict full-stream compute
hash failure above remains outstanding despite the smaller fixture passing.

Invalid initial PNG cohorts (raw deflate rather than PNG zlib), an overlapped
4K cohort, and a pixel-only cache prototype are explicitly excluded. Corrected
assets were independently decoded and baseline Gallery remeasured. All raw
superseded data remains local; accepted reports are committed for review.

## Prioritized next milestone

1. Isolate Compute/Auto repeat variation with raw pre-encoder frame captures,
   fixed-input repetition and Vello image-resampling tests. Establish bounded
   deterministic fidelity before further GPU synchronization changes.
2. Improve native/browser typography and image sampling parity with focused
   glyph/baseline/transform fixtures; expand compatibility coverage, including
   unsupported-feature diagnostics. Do not trade fidelity for benchmark speed.
3. Profile remaining HTML/author-style/text work after cache reuse. Cache text
   only with complete font/style/width/content keys and a measured benefit;
   retain ordinary React semantics. Retained DOM is still planned.
4. Measure startup/tool probes (~123ms in one diagnostic cohort) and design an
   optional bounded multi-export session with font isolation, cancellation,
   device loss and ownership rules. Preserve the current public API.
5. After fidelity is stable, prototype double-buffered readback plus encoding
   overlap; validate complete end-to-end output and memory before speed claims.
   Direct GPU/hardware encoder interop remains platform-specific investigation.
6. Repeat the matrix on Linux and discrete GPUs, add whole-process-tree resource
   accounting and longer noisy workloads. No universal backend recommendation
   or complete Remotion replacement claim is supported by this host alone.

## Native video cache allocation reuse (2026-11-29)

Linux x86_64, two CPU cores of quota, Bun 1.4.5, Rust 1.100.1, FFmpeg 7.1.5. Both locked release builds rendered the same 1280×720 60 fps composition with libx264 and a 6 fps, two-second local source. The source was generated with `testsrc2=size=1280x720:rate=6:duration=2` and encoded with `libx264 -threads 2 -preset veryfast -pix_fmt yuv420p`. Each export decoded 12 source frames and had 108 PNG cache hits. One raw RGBA warmup was excluded per build, followed by three alternating measured pairs.

| Median | Previous PNG buffer clones | Shared PNG buffers |
| --- | ---: | ---: |
| Render wall time | 2,058 ms | 1,943 ms |
| Output throughput | 58.3 fps | 61.8 fps |
| Profiled video decode and lookup | 360 ms | 296 ms |
| Sampled process-tree peak RSS | 439,746,560 B | 426,770,432 B |
| MP4 size | 305,668 B | 305,668 B |

The warmups produced identical raw RGBA SHA-256 digests (`b238d025a702c7a2668f3c71d7cd11ddb8f9a42f1c610ebe5fd0eee8f430d30d`). The first measured pair had SSIM 1.000000 and exact agreement on all 120 decoded video timestamps. The fixture is silent. The decode/lookup phase includes decoding, PNG creation and cache lookup. This small sample is specific to repeated source frames.

### Paired Remotion reference

The same source and 720p/60 fps/120-frame composition were also rendered through an identical scoped `OffthreadVideo muted` entry on Rendrix and Remotion 4.0.547. Both used software H.264, two encoder threads, CRF 18, the veryfast preset and yuv420p. Remotion used Chromium 156 with software rendering, PNG capture and concurrency two. One warmup per engine was excluded and three pairs were measured in alternating order. The Rendrix time includes the scoped entry build. Remotion's initial webpack bundle and composition selection are outside the timed samples.

| Median | Rendrix CPU | Remotion 4.0.547 |
| --- | ---: | ---: |
| Render wall time | 1,988 ms | 15,597 ms |
| Output throughput | 60.4 fps | 7.7 fps |
| Sampled process-tree peak RSS | 533,073,920 B | 1,484,431,360 B |
| MP4 size | 305,668 B | 308,303 B |

The first measured pair agreed on all 120 decoded timestamps. Decoded SSIM was 0.978291. This comparison uses a silent local video fixture and provides no A/V synchronization measurement. In the Rendrix samples, rasterization was the largest profiled stage (median 539 ms), followed by native layout (465 ms) and encoder pipe writes (416 ms). The video lookup timer (270 ms) is part of layout. JS frame preparation was 98 ms. Future work should repeat this comparison for animated DOM, graphics and audio-heavy workloads.

### Bilingual MP4 caption remux

Run `bun benchmarks/mp4-caption-manifest.ts` to compare adding Japanese and
English subtitles in two successive edits with the single manifest edit.
Both paths use the same 63-second, 720p30 H.264/AAC input, generated once
before timing. Take one warm-up and alternate the order across five measured
pairs. The script independently checks both tracks' cue text, clocks and
dispositions plus the original video and AAC packet hashes. The timing
includes validating and publishing each edit, not generating the input or
rendering new frames. This is not a Remotion or an encoding-speed comparison.
