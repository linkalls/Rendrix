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

## Checkpoint B: synchronized audio

Implemented AudioClip, native sample-aligned mixing, FFmpeg source resampling,
trim, static/frame-dependent gain, sample fades, mute, overlapping tracks,
leading/tail silence, peak guard counters and post-video AAC muxing. Output is
verified before finalization and spool/mux files are removed. Source sound is
explicitly included using AudioClip with the video's path, not implicit playback.
Limits: 64MiB retained source PCM, 16 assets, 64 simultaneous declarations,
512MiB output PCM spool. Chunked long audio and pitch/speed remain pending.

Verification: 30-second/900-frame small-resolution export twice, decoded A/V
hashes equal. 32kHz mono source converts to 48kHz stereo AAC. Known bursts at
0,0.5,1,29.5 seconds align within one 30fps frame, with decoded leading/tail
silence and no clipped samples. Native overlap/trim/fade/peak-guard/cleanup tests
pass; rational sample boundaries show zero accumulated drift across tested FPS.
Machine-readable evidence is in artifacts/production-audio-validation.json.

## Checkpoint C/D: authoring and developer workflow

Implemented Series/Loop, explicit fade/slide/wipe/scale transition wrappers,
literal SRT parsing and animated multiline captions. No approximate text-width
fitting or custom reconciler. Added input props, ranges preserving media time,
whole-scene draft scaling, PNG frame preview, inspect dependency declarations,
progress, AbortSignal/CLI cancellation and per-response deadlines. Existing
render API/default replacement remains; CLI requires --overwrite. Native
no-clobber hard-link finalization protects against races. Windows forced cleanup
kills descendants and removes only this worker's pending files; Linux /proc
cleanup is implemented but not run here. Existing protocol fields stay omitted
when unused, allowing old benchmark binaries to render nonmedia compositions.

Verification: Series/Loop/SRT/end boundaries/transition declarations pass. Range,
draft pixel content, input props, PNG CLI, inspect missing asset, timeout and
cancel tests pass. Cancellation checks Rust and encoder PIDs are gone and the
previous output hash remains intact. Browser video/audio/canvas/script/iframe
and known unsupported filter/blend/perspective effects fail early. This is not
complete CSS feature validation. See getting-started.md for exact CLI semantics.

Not production-ready: 900-frame vertical showcase has not passed.
Full GPU-stage
investigation, real-media Remotion benchmarks and packaging remain pending.
CPU is the trusted baseline; Compute/Auto repeat differences from the preserved
performance report remain unresolved. Linux and additional GPU vendors are
unverified in this run. No new performance claim is made before release timing.

Next: captions/timeline utilities, developer CLI, showcase, full checks and
controlled Remotion media benchmarks. See media-architecture.md for ownership,
limits and intentional seek/PNG tradeoffs. Existing historical results remain
unchanged under docs/performance.
