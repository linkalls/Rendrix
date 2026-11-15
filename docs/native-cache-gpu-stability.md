# Native single-entry scene/RGBA cache and strict GPU replay (experimental)

This change is a conservative, export-local optimization, not a rewrite of
Blitz or an upstream Vello determinism fix. It builds on the existing
`codex/rendrix-plugin-core-v2` branch and leaves React/Bun and the CPU/GPU
backend selection untouched.

## Layout/scene reuse

1. A cache-eligible input has **byte-identical HTML** to its predecessor,
   small enough to retain (256 KiB max) and no more than 4096 recorded commands.
2. Rendrix retains **one** AnyRender scene after HTML parsing, DOM creation,
   style/layout resolution and paint command recording. A subsequent identical
   static frame clones this recording instead of rebuilding HTML/layout.
3. If its RGBA size is at most 16 MiB, the engine also retains **one** frame
   and copies its pixels on repeated frames, avoiding CPU rasterization or
   GPU dispatch/readback. Every frame is still written to FFmpeg in order;
   audio is mixed independently at the original frame timestamps.
4. HTML containing image/media/link/SVG elements, resource URLs, font imports,
   animations/transitions and related time-dependent constructs is excluded.
   HTML changes invalidate the single-entry cache. An additional font
   registration invalidates a retained scene.
5. `RENDRIX_DISABLE_STATIC_CACHE=1` disables the optimization for local A/B
   correctness/performance validation. It is not a public CLI toggle yet.

This is **not** a retained DOM implementation for changing HTML. Animated
React/TSX content that changes on every frame is reconstructed normally. The
conservative exclusion list may reject harmless inputs; caching is never used
for frames known to reference mutable external files. There is no global cache
or cross-export reuse. Cache entry limits apply to HTML/command counts; their
heap allocations are not a comprehensive memory cap for the entire process.

Output reports `scene_cache` (hit/miss/bypass/eviction and limits) and
`raster_cache` (reuses/fills/bytes/copy time). Raster time only counts actual
raster work; cached copies have their own timer. Use the existing `layout_ms`
and end-to-end metrics for comparisons, and always inspect decoded-frame
identity, not only H.264 file hashes.

## GPU failure visibility

Historical evidence in `docs/production-readiness.md` and
`docs/production-evidence/gpu-fixed-105.json` reports **intermittent differing
pixels even when an immutable AnyRender command recording was replayed**.
This optimization does **not** claim that driver/shader issue has been solved.

Opt into strict repeated GPU output validation:

```sh
RENDRIX_GPU_VERIFY_REPLAYS=3 bun run render examples/intro.tsx --renderer gpu --out artifacts/gpu-verified.mp4
```

Each GPU-rendered frame is replayed three additional times from an immutable
recording, read back, and compared **byte for byte** against its first output.
On any mismatch, rendering fails and the pending output is discarded rather
than declaring success. Allowed count is 0..8; unset/0 incurs no verification
cost. Normal CPU output does not invoke GPU verification. The static RGBA
shortcut is disabled while GPU verification is active, so it cannot mask
inconsistent repeated GPU draws. Verification is diagnostic, not proof of
cross-device or across-export bitwise determinism. Repeats incur major overhead.

A real hardware acceptance run (including AMD DX12/Vulkan) is still needed to
identify the divergence stage and ultimately fix it. `auto` selection still
falls back to CPU only on GPU initialization failures, not on a mid-export
replay mismatch. No mid-export GPU->CPU switch is attempted.

## Verification steps

```sh
cargo fmt --check
cargo check --locked -p rendrix-engine
cargo test --locked -p rendrix-engine --lib
cargo check --locked -p rendrix-engine --features gpu
cargo test --locked -p rendrix-engine --features gpu --lib
cargo build --release --locked -p rendrix-engine
bun install --frozen-lockfile
bun run typecheck
bun test tests
bun benchmarks/static-scene-cache.ts
```

[Paired CPU release results](native-cache-benchmark.md) record identical raw
RGBA across the two warmup exports, with medians for three measured exports
per variant.

The new unit tests cover static hits, HTML invalidation, excluded time/asset
scenes and native CPU decoded-pixel identity. The paired benchmark alternates
cache-enabled/cache-disabled exports of the same static composition and
checks raw RGBA SHA-256 before reporting median times. General animation,
4K, video and GPU workloads require separate controlled runs.
