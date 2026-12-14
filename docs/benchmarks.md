# Latest optimization measurements

The subsequent layout/resource optimization, expanded workloads and current
Remotion comparison are in [performance results](performance-results.md), with
[raw reports](performance/raw) and [decisions](performance-decisions.md).
The earlier Windows/Linux measurements below are retained as historical reports.

# Measured export comparison

## Windows native results — 2026-10-16

Windows 11 Home 10.0.26300, Ryzen 7 8840HS (8 cores/16 logical CPUs), 15.3 GiB visible RAM, AMD Radeon integrated adapter 0x1002/0x1900. Windows driver 32.0.31041.1004; Vulkan driver reports 26.8.1 (LLPC). Rust 1.92.0 MSVC, Bun 1.4.2, system FFmpeg N-118281-gb76053d8bf-20250111. Release builds, physical GPU only; no compiler or other render job ran during the measurements.

All cases use the same Intro TSX with its 1280×720 scene scaled proportionally for larger outputs, five seconds of deterministic frames, H.264/yuv420p, CRF 18 and veryfast. Native encoding uses two FFmpeg threads. Each backend/size has one excluded full warmup and three measured exports. Every native output is checked by ffprobe inside the measured export. The **64 native exports** comprise 16 warmups and 48 measurements.

The matching Remotion matrix uses the same scaled Intro, PNG/font assets and frame configuration. Remotion 4.0.536 runs under Bun with installed Chrome 155.0.8059.41, software ANGLE (`swangle`), three browser workers, PNG intermediate frames and its bundled encoder. Font readiness and browser errors are checked. All **16 Remotion exports** (four warmups plus twelve measurements) pass ffprobe.

Median export wall time in seconds; full individual observations, phases, probe data and warmups are retained in [Windows raw results](windows-benchmark-results.json):

| Size / rate | Frames | CPU | Compute (Vulkan) | Hybrid (Vulkan) | Auto (Vulkan Compute) | Remotion |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1280×720 / 30 | 150 | 1.238 | 1.823 | 1.756 | 1.789 | 14.935 |
| 1920×1080 / 30 | 150 | 1.863 | 2.518 | 2.384 | 2.397 | 16.726 |
| 1920×1080 / 60 | 300 | 3.290 | 4.353 | 4.045 | 4.223 | 31.451 |
| 3840×2160 / 30 | 150 | 6.732 | 7.442 | 7.131 | 6.630 | 44.415 |

CPU is faster than explicit GPU modes on this small scene. GPU initialization and synchronous RGBA readback can outweigh raster benefits. Auto still selects a hardware GPU according to policy; its 4K difference from explicit Compute reflects separate samples, cache/thermal/order effects, not another renderer. This is a small sequential sample, not a general speed ranking. Power and thermal state were not controlled.

The native matrix times the `render()` API in a persistent Bun process, with warmed module imports; each export starts fresh Rust and FFmpeg processes. Remotion wall time covers `renderMedia`, including browser launch/render/encode, but excludes bundle preparation, composition selection, preview, warmup and final ffprobe. Native includes its probe. Remotion encoder threading is left at its default and its FFmpeg build differs from the system build. Matching CRF/preset does not establish identical quality. These are architecture-level export observations, not an isolated raster algorithm comparison or a universal speedup claim.

A separate alternating 720p CLI comparison (without the scale wrapper) gives native CPU **1.176 / 1.191 / 1.342 s** versus Remotion **15.034 / 15.033 / 14.999 s**, with one warmup per implementation. Its bundling alone took **31.812 s**, excluded from render timing. The older Linux 3.60× result below is a separate host, browser and methodology and must not be substituted for these Windows observations.

### Phase and resource observations

720p30 native medians in milliseconds, with a fresh renderer per export:

| Phase | CPU | Compute Vulkan | Hybrid Vulkan | Auto Vulkan |
| --- | ---: | ---: | ---: | ---: |
| React SSR | 55.70 | 59.72 | 51.13 | 47.67 |
| Backend initialization | 0.43 | 229.43 | 148.73 | 210.76 |
| DOM/style/layout/shaping/recording | 398.81 | 423.83 | 381.15 | 396.39 |
| Raster / GPU command preparation | 228.02 | 141.87 | 188.49 | 133.35 |
| Transfer + GPU completion | 0.00 | 326.32 | 288.72 | 354.03 |
| Encoder pipe write/backpressure | 90.47 | 79.32 | 79.46 | 79.70 |
| Encoder drain | 99.16 | 94.90 | 95.84 | 65.01 |

For GPU, `raster_ms` is CPU preparation/submission and `transfer_ms` includes waiting for preceding raster work plus texture copy, mapping and unpacking. They are not GPU timestamp-query measurements and do not independently isolate GPU raster versus PCI/shared-memory copy time. CPU raster is actual software rasterization. Phase medians need not sum to wall time; orchestration, external processes and overlap remain outside the individual spans.

Rust-process average CPU time normalized to one core is **134.0% / 52.3% / 49.9% / 49.5%** (CPU/Compute/Hybrid/Auto). Median peak Rust RSS is **21.5 / 590.7 / 320.1 / 591.1 MiB**. These measured process values exclude Bun, FFmpeg and browser children; they are not whole-system CPU/RAM utilization or VRAM. GPU utilization, GPU memory consumption and isolated GPU timestamps are **unmeasured**. Per-size output throughput and process observations are in the raw report.

Isolated encoding of the exact generated 720p RGBA stream: excluded warmup **554.590 ms**, then **543.171 / 542.270 / 551.388 ms**, median **543.171 ms**. This includes FFmpeg startup, cached raw-file reads, conversion, x264 and muxing; it excludes rendering and final probe. All four outputs are verified. Pipe write/drain measurements above are not isolated encoding time.

### Readback experiment and API choice

DX12 baseline was measured before changing waits. Compute/Hybrid each have one excluded warmup and three measurements:

| Metric (720p30) | Baseline | Single-wait experiment |
| --- | ---: | ---: |
| Compute wall median | 5236.932 ms | 4923.464 ms |
| Compute raster + transfer median | 508.496 ms | 458.221 ms |
| Hybrid wall median | 2224.285 ms | 2226.720 ms |
| Hybrid raster + transfer median | 518.685 ms | 494.685 ms |

Hybrid end-to-end did not improve in this sample. Compute startup also varied (baseline median 3676.659 ms versus 3378.889 ms), so the wall difference cannot all be attributed to the changed wait. The retained change waits once for ordered render+copy, checks map errors, bounds completion waits and reuses one staging buffer. The valid comparable phase is raster + transfer; its individual boundaries changed. No broad performance multiplier is claimed.

Final Compute and Hybrid exports decode to exactly the same 150 frames and PTS as the baseline; the shared release fixture also has unchanged comparison metrics. The final implementation removes the experiment's redundant upstream staging allocation. Visual CPU/GPU tolerances and the higher local DX12 release difference are documented in [validation](validation.md).

DX12 was evaluated first and remains the Windows default preference. Vulkan initialized much faster on this AMD/driver combination, so the full resolution matrix explicitly sets `WGPU_BACKEND=vulkan`. This is a host-specific observation, not a default preference change for every GPU.

### Reproduce locally

```powershell
cargo build --locked --release --features gpu
$env:WGPU_BACKEND = 'vulkan'
bun benchmarks/native.ts
$env:REMOTION_BROWSER = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
bun benchmarks/remotion-matrix.ts
Remove-Item Env:WGPU_BACKEND
bun run benchmark
bun benchmarks/encode.ts
bun benchmarks/summarize-windows.ts
```

Use an installed compatible Chrome path on your host. Raw source reports/MP4s remain under `artifacts/windows-benchmark`, `artifacts/remotion-matrix`, `artifacts/benchmark` and `artifacts/encoding`. The summarizer additionally expects the saved DX12 before/after and validation observations listed in its `sources` map. The engine baseline is commit `5f8446e`; use the current Bun benchmark harness and point `RENDRIX_ENGINE` at that separately built baseline executable. Do not run compilers or other render jobs concurrently with benchmarks. No GitHub Actions is used.

Font files are now registered once per export, with native TTC rendering verified. A retained DOM, decoded-image identity cache and persistent GPU pipeline cache remain planned. The measured layout cost and DX12 initialization cost justify profiling those separately before adopting a custom reconciler or a larger asynchronous rendering pipeline.

## Historical Linux result

The following measurements and original reproduction notes refer to commit `b941b0d`; current scripts now include explicit warmups. They are retained as historical observations.

Measured 2026-10-16T09:59:15.076Z on Debian 13 x86_64, AMD EPYC 9V74, 3 visible logical CPUs, 2 effective parallel workers (cgroup CPU quota 200000/100000), approximately 9.7 GiB RAM. Rust 1.99.1, Bun 1.4.3, FFmpeg 7.1.5, Remotion 4.0.536, Chrome Headless Shell 157.0.8080.0 using software ANGLE. Rendrix is a release build with the GPU feature compiled, explicitly selecting native CPU. No build/compiler or other render job ran during the final measurements.

## Same composition, actual MP4s

Both execute `examples/intro.tsx`, using the same local PNG and Roboto font, 1280×720, 30fps, 150 frames, H.264, CRF 18, veryfast preset, yuv420p. First-frame PNGs were visually inspected side by side. Remotion uses a static asset URL for the same PNG and a local @font-face; missing browser resources fail the benchmark. The h1 explicitly requests normal weight to avoid synthetic-bold differences.

Three sequential exports per implementation, alternating order (Rendrix, Remotion, Remotion, Rendrix, Rendrix, Remotion), all outputs verified with ffprobe. No warm-up export is excluded from these three observations. Asset/browser caches may warm across runs. Raw observations and metadata: [benchmark-results.json](benchmark-results.json).

| Renderer | Three export wall times (seconds) | Median (seconds) |
| --- | --- | ---: |
| Rendrix CPU | 1.646 / 1.500 / 1.447 | 1.500 |
| Remotion | 5.409 / 5.340 / 5.402 | 5.402 |

The median Remotion/Rendrix wall-time ratio is **3.60× for this one scene and host**. This is not a general speedup claim, a GPU benchmark, or a quality-equivalence claim for all content. The sample size is three and no confidence interval is asserted.

## Boundaries and caveats

- Rendrix wall time includes a new Bun CLI process, TSX import/SSR, Rust startup, layout, rasterization, FFmpeg encoding, MP4 finalization and ffprobe validation.
- Remotion export wall time includes renderMedia browser launch, screenshots and encoding, but excludes dependency/browser download, webpack bundling, selectComposition and the first-frame preview. Final ffprobe is outside that timer. This exclusion favors Remotion on startup cost. Bundle preparation alone took 2219.0 ms and is separately recorded.
- Remotion concurrency is 2; Rendrix uses Vello CPU's native worker pool. Both share the same container CPU quota. Remotion uses lossless PNG intermediate screenshots; Rendrix streams raw RGBA and avoids intermediate frame files. These are the tested architectures, not a controlled comparison of rasterization algorithms alone.
- The system FFmpeg and Remotion's bundled encoder are different builds. Matching CRF/preset/pixel format does not guarantee byte-identical encoding, bitrates or decoded pixels. Remotion may overlap rendering/encoding. No comparison is claimed for other codecs, complex CSS, audio/video sources, GPU hardware, or user concurrency settings.
- Production Rendrix does not launch a browser. Chromium is installed only for the optional Remotion benchmark, which runs under Bun as well. No Node.js process is the project runtime.

## Rendrix phases

Medians over the same three Rendrix exports, milliseconds:

| Metric | Median ms |
| --- | ---: |
| `js_ms` | 90.805 |
| `layout_ms` | 241.844 |
| `raster_ms` | 449.212 |
| `transfer_ms` | 0.000 |
| `encode_write_ms` | 313.732 |
| `encode_drain_ms` | 33.429 |
| `init_ms` | 0.280 |
| `end_to_end_ms` | 1479.743 |

`layout_ms` includes HTML parsing, synchronous asset decode, style/layout/shaping and command recording. `raster_ms` includes AnyRender replay and CPU rasterization. Transfer is zero for CPU. JS is React frame evaluation/SSR only. `end_to_end_ms` is measured inside the Bun process; table wall times additionally include its launch. Phase timings need not sum to wall time because orchestration/startup are outside them and FFmpeg runs concurrently.

`encode_write_ms` is pipe submission/backpressure, and `encode_drain_ms` waits after final EOF. Neither is isolated encoder work. To isolate encoding wall time, `bun benchmarks/encode.ts` first exports the exact 150 RGBA frames, then launches FFmpeg three times on that raw stream. Those runs were **682.080 / 787.849 / 692.626 ms**, median **692.626 ms**. They include FFmpeg startup, cached raw-file reads, RGBA-to-yuv420p conversion, H.264 and muxing; they exclude all JS/layout/raster work. File reads and encoding overlap.

GPU transfer timings are instrumented and actual software-adapter exports were executed, but no GPU hardware speed results are available. Software Vulkan results are visual/API QA only.

## Reproduce

```bash
cargo build --release --features gpu
bun install --frozen-lockfile
bun run benchmark
bun benchmarks/encode.ts
```

Set `REMOTION_BROWSER` to an existing compatible Chrome Headless Shell if automatic download is unavailable through your proxy. The benchmark writes MP4s, a first-frame PNG, phase data and probe metadata to `artifacts/benchmark/`. Run without competing builds or render jobs. Timing will vary across hosts, cache state and library versions; keep lockfiles and report all measured runs.

### Buffered frame delivery

Compare two built CPU checkouts with the same Bun version:

```sh
bun benchmarks/buffered-frames.ts /path/to/baseline /path/to/baseline/rendrix-engine target/release/rendrix-engine
```

This times a 60-frame 1280×720 PNG sequence delivered to `onFrameBuffer`.
It checks encoded frame order and exact bytes, then compares the median of
five alternating trials after warming up both builds. It does not benchmark
video encoding or rendering through a browser.

# CPU frame lookahead experiment

Use `RENDRIX_FRAME_LOOKAHEAD=1` with an explicit `--renderer cpu` to opt in.
Bun prepares one additional React frame while the native worker renders its
current frame, without sending frames out of order or adding a renderer.
Audio-only/GIF outputs, progress callbacks, artifacts, plugins and explicit
worker timeouts retain the serial path. The default is also serial.

Run `RENDRIX_ENGINE=target/release/rendrix-engine bun benchmarks/frame-lookahead.ts`
to compare the two modes on the same executable. The benchmark alternates the
order, includes render setup, and checks identical pre-encode RGBA, decoded
audio and final MP4 bytes. Compare end-to-end time; individual frame latencies
can include time waiting behind a previously sent frame in lookahead mode.

## Paired WAV window-read benchmark

Run `bun benchmarks/windowed-pcm.ts` with Bun, FFmpeg and FFprobe available.
It compares 30 unique window reads on one generated 10-minute stereo PCM16 WAV,
including the initial probe and a late seek. Five alternating measured pairs
follow one warmup pair. Both paths must have identical data offsets and decoded
Float32 samples. Set `RENDRIX_DIRECT_PCM_WINDOWS=0` to use the prior FFmpeg
window path; the program toggles that setting on the same build and host.
Source generation is excluded. The time includes sample verification hashing,
not React rendering, rasterization, audio mixing or export. A
`bench/windowed-pcm-*` branch records the results in CPU-first CI.

## Paired full WAV waveform-load benchmark (Linux)

Run `bun benchmarks/whole-pcm.ts`. It loads a generated four-minute stereo
48 kHz PCM16 WAV in a fresh Bun process per trial, first using FFmpeg, then the
direct reader (alternating the order each pair). The five measured pairs follow
one warmup pair. All channel samples must have the same byte-level SHA-256.
`RENDRIX_DIRECT_PCM_WHOLE=0` forces the old reader; the windowed sampler has its
own switch. Timing covers the waveform load, not process startup, source
creation, hashing or rendering. RSS is the Bun reader process's peak at the
end of the load, not the process tree or the FFmpeg child's memory.
A `bench/whole-pcm-*` branch saves the results to CPU-first CI.

## Paired FLAC duration metadata benchmark

Run `bun benchmarks/flac-duration.ts`. It measures 24 generated FLACs across
four rates, mono and stereo, in five alternating pairs plus one warmup.
`RENDRIX_DIRECT_FLAC_DURATION=0` uses FFprobe on the same build. Every reported
duration must match. The benchmark excludes source generation and rendering.
A `bench/flac-duration-*` branch captures the output in CPU-first CI.
