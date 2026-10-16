# Rendering backends

Native VideoClip/AudioClip now extend this shared pipeline. See
[media ownership/timestamp design](media-architecture.md),
[compatibility](compatibility-matrix.md) and [current readiness](production-readiness.md).
Video frames enter as explicit native image resources; Rust mixes audio to a
bounded PCM spool and copies verified H264 into a final AAC MP4. No browser is
involved. GPU repeatability remains experimental despite small fixture passes.

## Shared pipeline

Per-export `Layout` state now reuses immutable UA CSS and decoded raster assets
with explicit payload and entry limits. Author DOM, CSS, computed styles and layout
remain frame-owned. Detailed ownership, invalidation and scoped profiling are in
[performance decisions](performance-decisions.md). Malformed local image/CSS/font
resources delivered by the synchronous provider now propagate export errors.

```text
React/TSX evaluated by Bun + React SSR for frame n
  -> HTML + CSS + deterministic timestamp n/fps
  -> Blitz DOM, Stylo styles, Taffy layout, Parley shaping
  -> blitz-paint -> AnyRender recording::Scene
  -> native CPU OR Vello compute GPU OR Vello hybrid GPU
  -> 8-bit RGBA at scale 1, opaque white page background
  -> persistent FFmpeg stdin -> H.264/yuv420p MP4 -> ffprobe verification
```

One Rust process and one FFmpeg process serve the whole export. Bun sends configuration and ordered JSON frame lines over stdin. Rust acknowledges each frame after the encoder pipe accepts its pixels; Bun uses these acknowledgements for bounded backpressure. Rust rejects wrong frame indexes, early EOF and extra frames. EOF after the last frame commits encoding. Process failure returns nonzero, removes the temporary video, and never reports success.

CPU, compute and hybrid use identical layout and command recording. Fonts are fixed; local/data assets are loaded synchronously. No live network, JavaScript inside HTML, window, Chromium, or GPU surface is needed. The default Cargo graph has no GPU API dependencies.

## State selection

`cpu` directly creates `VelloCpuImageRenderer`. It does not enter the GPU constructor, even when compiled with GPU support. The renderer is reset before every frame; this is essential to prevent old image IDs surviving cache eviction.

`auto` tries adapter -> device -> renderer -> empty smoke-frame + readback. Any initialization error/panic is diagnosed and selects CPU. In a CPU-only build it reports that GPU support was not compiled. Later frame failures stop with a message; no implicit renderer switch mid-video is claimed.

`gpu` uses AnyRender's public VelloScenePainter with the compute Vello renderer and an offscreen RGBA8 texture. Adapter discovery rejects software/CPU and unknown adapters. No suitable hardware is an error. Validation and render/readback failures propagate to the caller.

`hybrid` uses AnyRender's VelloHybridScenePainter, CPU sparse-strip path preparation, vello_gpu's GPU renderer, an offscreen color texture and depth texture. It also requires a hardware adapter. It is not the automatic fallback renderer.

GPU-feature builds use wgpu 30 and a Rendrix-owned offscreen target plus one persistent readback buffer with row-padding removal. Rasterization and the following copy are submitted in queue order, then a single completion poll waits for the copy. Mapping and poll failures propagate, with a 30-second GPU completion timeout and one-second callback timeout. Device loss is recorded separately from initialization failure; later failures abort. Textures and pipelines are retained per process. Hybrid image uploads are destroyed after the submitted frame, bounding atlas use. CPU image cache pruning is owned by AnyRender. The layout DOM is reconstructed per frame. Decoded raster pixels and their blob identities are retained in a bounded export-owned cache; retained DOM updates remain planned.

## Failure and test controls

- `RENDRIX_TEST_GPU_FAILURE=adapter|device|renderer` injects an initialization failure at that stage. Only for testing; not a rendering mode.
- `RENDRIX_ALLOW_SOFTWARE_GPU=1` explicitly permits a software adapter for shader QA on CPU CI. Logs and completion metadata append `-software-test`; no such run counts as hardware validation. Default behavior always rejects it.
- `RENDRIX_TEST_GPU_FRAME_FAILURE=1` simulates a failure after initialization, including a successful smoke frame. This tests abort/cleanup rather than a real hardware device-loss event.
- Missing driver, incompatible features, device request failure, renderer validation and initialization smoke-frame failure are errors in explicit GPU/hybrid, and reasons for CPU selection in auto.

## Visual and timing boundaries

The comparison example records one scene once, replays it on all backends and writes PNGs plus numerical differences. RGB mean absolute error must be ≤2 on the 0–255 scale, with ≤2% of pixels having any RGB channel difference >16. Maximum error is reported. This fixture covers opaque page composition, transparency layers, gradients, glyphs, local PNGs, transforms and clipping. It does not establish equivalence for all CSS, HDR/color spaces, filters, wide gamut, custom resources or transparent video export.

CPU raster time includes command replay and software rasterization. GPU `raster_ms` now measures command preparation/submission; `transfer_ms` includes waiting for both the preceding raster work and copy, mapping and row unpack. These are CPU wall timings, not isolated GPU timestamps. Compare their **sum** against the old two-wait implementation; individual phase boundaries changed. Layout time includes document creation, resource decoding, style/layout, shaping and AnyRender command recording. JS time includes React SSR, excluding module startup. End-to-end includes orchestration, initialization and ffprobe. Encoding pipe writes can overlap encoder work; use the separate raw-file encoding benchmark for isolated encoding wall time. Bun exposes Rust-process CPU time and peak RSS where available; those exclude Bun and FFmpeg and are not whole-export utilization.

## Phase 2

- Additional GPU vendors/driver versions and Metal hardware (AMD Windows DX12/Vulkan validated).
- Device-loss recovery: discard GPU resources, instantiate CPU, replay the failed deterministic frame, preserve previous frame order. Currently any such failure aborts.
- Retained DOM, broader CSS corpus, chunked long-media decoding and configurable
  global resource budgets. Local video/audio and native font registration are
  implemented for the subset in the readiness report.
