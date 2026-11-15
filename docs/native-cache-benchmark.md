# Static-scene native cache acceptance — 2026-11-15

This is a **single-host, release-build, paired benchmark of a static scene**, not
an extrapolation to all TSX, media, 4K or GPU compositions. Original machine-
readable per-export measurements: [native-cache-benchmark.json](native-cache-benchmark.json).

## Host and method

- CPU: Intel Celeron J4125 (4 logical CPUs, x86_64 Linux)
- Rust 1.92.0, Bun 1.4.4, FFmpeg 6.1.1; native engine compiled with
  `cargo build --release --locked -p rendrix-engine` and CPU-only features
- Binary SHA-256: `ff9e8a561869341b0508a31059832e0915c965dfa1709e9d3862c785621272d0`
- Input: `examples/static-scene.tsx`; **640×360, 30fps, 120 frames** (4 seconds)
- Both variants: same engine binary and TSX scene, native CPU, libx264 H264,
  identical settings. The sole variant is `RENDRIX_DISABLE_STATIC_CACHE=1`
  (off) versus unset (on).
- One excluded warmup export per variant with raw RGBA capture and comparison;
  three measured exports per variant, alternating run order to reduce drift.
- End-to-end times include the Bun/engine processes, frame rendering, FFmpeg
  and output verification. `layout_ms` and `raster_ms` describe native subsets,
  not additive wall-clock partitions.

## Result

| Statistic | Cache disabled | Cache enabled |
| --- | ---: | ---: |
| End-to-end median (n=3) | **1712.130 ms** | **1433.518 ms** |
| Individual end-to-end samples | 1719.452 / 1712.130 / 1708.313 ms | 1433.518 / 1451.132 / 1415.192 ms |
| Native layout sample timings | 140.098 / 138.834 / 143.144 ms samples | 5.046 / 5.114 / 5.180 ms samples |
| Native raster sample timings | 323.555 / 309.277 / 313.863 ms samples | 2.536 / 2.470 / 3.378 ms samples |
| Reused static frames per export | 0 | 119 of 120 |

The median end-to-end reduction is **278.612 ms = 16.2728%** (1.1944×
relative speedup). Native layout and rasterization savings are much larger in
proportion, but FFmpeg startup/encoding, Bun authoring, subprocess management
and validation still take time; native phase savings do not translate directly
into total savings.

The raw RGBA output streams of both **warmup** exports matched *byte for byte*
over all 120 frames (SHA-256
`279d73037e839c432bd9edfbe67cbd26797dc7804f6509c8306e586e6d24fc49`).
Measured exports were not separately raw-hashed, so we do not claim the hash
was checked for every timing sample. All exports completed normal FFmpeg/ffprobe
output validation.

## Correctness and limits

- Rust CPU library tests: **14 passed, 1 environment-dependent font test ignored**.
- Rust CPU Clippy and GPU-feature Clippy (all targets, warnings denied): passed.
- GPU-feature `cargo check --all-targets`: passed; **GPU actual rendering and
  GPU hardware repeatability are not established by these checks**.
- Bun full suite with the CPU release engine configured: **29 passed, 3 GPU
  tests skipped, 0 failed**; video/audio/preview/cancellation/plugin integration
  tests executed, not just unit tests.
- The host, thermal behavior, sample count and one synthetic static composition
  limit generalization. Animated React or video-backed frames usually bypass
  the cache entirely. Memory/RSS effects were not measured in this cohort.

Reproduce:

```sh
cargo build --release --locked -p rendrix-engine
bun install --frozen-lockfile
bun benchmarks/static-scene-cache.ts
```

When using a nondefault `CARGO_TARGET_DIR`, set `RENDRIX_ENGINE` to the
matching `rendrix-engine` executable. Keep FFmpeg/ffprobe on PATH.
