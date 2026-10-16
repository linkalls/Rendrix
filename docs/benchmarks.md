# Measured export comparison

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
