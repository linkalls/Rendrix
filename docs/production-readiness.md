# Production readiness — work in progress

Baseline: main `628b809`, confirmed against origin on 2026-10-17. Work branch:
`codex/production-ready-rendrix`. No push, main merge, package/release publication
or GitHub Actions is authorized/used for this work.

## Checkpoint A: native video slice

Implemented explicit React VideoClip, exact rational source timestamp selection,
actual per-frame VFR PTS indexing, persistent FFmpeg raw-frame decoding,
bounded export-owned PNG cache, backwards seek restart, overlapping local video
elements, CSS image positioning/size/transforms/opacity, Unicode paths and
missing/corrupt input failures. Video is silent at this checkpoint. Unsupported
rotation/ambiguous video endpoints fail, rather than fabricate timestamps.

Verification: pre-change Rust CPU tests 8 passed/1 font test skipped; Bun 13
passed/3 optional hardware tests skipped. New exact VFR/speed/trim unit test
passes; actual lossless RGB H264 fixture verifies all selected raw frame colors,
overlap, reverse seeks, Unicode paths, valid MP4 output and failure cleanup (27
Bun assertions). CPU cargo check/test/clippy and Bun typecheck pass. Source
fixtures are generated locally, no downloaded or unlicensed media.

Not production-ready: 900-frame vertical audio/video showcase has not passed.
Audio/mixing/AAC, captions, expanded CLI, cancellation deadlines, full GPU-stage
investigation, real-media Remotion benchmarks and packaging remain pending.
CPU is the trusted baseline; Compute/Auto repeat differences from the preserved
performance report remain unresolved. Linux and additional GPU vendors are
unverified in this run. No new performance claim is made before release timing.

Next: implement bounded audio source decoding, sample-aligned native mixing,
trim/gain/fades and AAC muxing; validate decoded samples and 30-second sync.
Then captions/timeline utilities, developer CLI, showcase, full checks and
controlled Remotion media benchmarks. See media-architecture.md for ownership,
limits and intentional seek/PNG tradeoffs. Existing historical results remain
unchanged under docs/performance.
