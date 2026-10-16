# Production readiness — verified CPU media subset, 2026-10-17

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

## Checkpoint E: actual 30-second vertical output

`examples/production-showcase/` produces1080×1920/30fps/900frames, H264 video and
48kHz stereo AAC. One command builds CPU-only release, generates all fixtures
locally and exports: `bun examples/production-showcase/render.ts`. This command
was executed successfully, not just documented. It contains animated opening/
closing titles, Japanese/English captions, two video sources at30/24fps with
crossfade, procedural images, music, source sound and a separate synthesized
voice/formant track. The voice is a synthetic test fixture, **not spoken
narration**. Users can substitute licensed narration/recordings using the same
API; an intelligibly narrated real-world acceptance project is still pending.

The CPU synthetic showcase passes its technical checks: all900 decoded frames
and timestamps, absolute binary frame identities (no missing/duplicate frames),
dimensions/FPS, AAC format, duration, known end sync marker observed exactly at
29.5s, source/voice frequency placement, sampled readable Japanese captions,
correct source-frame selection and repeated full decoded A/V identity. Native
timed runs0/1 and the convenience output/run2 comparisons establish identity
across all measured CPU exports. Clip ROI comparisons select the exact expected
source frame over both neighbors. Missing/corrupt assets are errors, never blank
successes. Windows cancellation and failed jobs preserve existing output and
reap Rust/encoder processes. Standard MP4 is FFmpeg-decoded and probed; a separate
ordinary-player interactive playback test was not performed.

The showcase Japanese/Latin/numeric/punctuation corpus also has no missing
nominal glyphs in the registered local Yu Gothic collection; rendered samples
and repeated frame checks complement this nominal coverage test. No OS font
file is committed or distributed.

Release measurements (one excluded warmup + n3 each): native median12.210s,
Remotion83.448s; sampled tree private commit843.99 vs2361.26MiB. Both engines
receive the same assets/font bytes/timeline/encoder settings; full-stream SSIM
is0.984478, not pixel equivalence. See [performance report](production-performance.md)
and [machine-readable evidence](production-evidence). Historical benchmark
evidence is preserved unchanged.

## GPU investigation and unresolved failures

Three independent Gallery exports per CPU/Compute/Auto capture complete raw
RGBA before encoding and repeated SSR hashes. CPU/HTML are identical. Compute
run1 has3 differing frames, run2 has2; Auto run2 has3. At each first divergent
frame a single pixel differs by one channel level. This reproduces a strict
failure before FFmpeg; it does not explain the full older encoded Gallery
differences or prove a floating-point/driver cause. The raw diagnostic now exits
nonzero when differences occur, rather than relabeling tolerance as determinism.

Additional tests record one immutable Scene (same image/font IDs and bytes),
then replay it20times into each of three fresh CPU/Compute/Hybrid backends.
Frame149's fixed recording passes all180 replays. **Frame105's identical fixed
recording reproduces the failure:** Compute instances differ on11/17/9 of20
replays; CPU/Hybrid remain identical. Thus SSR, DOM/style/layout reconstruction,
media reads and encoding are excluded from this fixed-input reproduction.
The earliest isolated branch is GPU command conversion/raster/readback, not
necessarily the shader itself. Raw results are retained. Animated intermediate command
hashes and driver internals are not yet captured. The root cause is unresolved;
GPU modes remain explicitly experimental. CPU is the trusted production baseline;
no mid-export GPU recovery or asynchronous synchronization rewrite was attempted.

## Checks passed and remaining limits

Latest complete local validation: cargo fmt/check/clippy/test for CPU and GPU
(all-target clippy warnings denied), Bun typecheck, dependency graph isolation,
explicit Japanese-font glyph test, physical AMD Vulkan padded readback, backend
fallback/error policy and CPU-process isolation. Ordinary Rust suites:11passing,
1font/2font+hardware ignored respectively, followed by explicitly executed
hardware/font tests. Bun CPU phase22passing/2policy skips (physical visual test
explicitly enabled); GPU phase24passing/0failures. The skip counts are preserved
in [checks.log](production-evidence/checks.log). GPU repeat diagnostics above are
unresolved failures despite these smaller fixtures passing.

Current limits are intentional and visible: four distinct video sources,
64MiB/128 PNG frame cache,64MiB/16 decoded audio sources,64 simultaneous tracks,
512MiB PCM spool,30-second media-tool/read deadlines. Source metadata has bounded
index/response limits. Large backward video seeks restart from the beginning.
Audio source decoding is whole-source bounded memory, not streaming. Media are
immutable during an export; size/mtime changes fail, but same-size rewrites that
preserve timestamps are not content-hash-detected. There is no configurable
global process-tree memory cap or proven leak freedom for every input.

Unverified/unsupported: Linux execution and cancellation, other GPU vendors,
arbitrary codecs/container edit lists, HDR/color management, rotated source
normalization, text outline/shadow parity and auto-fitting, WebVTT, audio
speed/pitch, full browser CSS/APIs, async/effects/persistent React state,
transparent output, retained DOM and persistent multi-export service. Frame
ranges preserve React/media time; CSS keyframe-animation parity is unverified.
Known filter/blend/perspective and browser-media elements fail early; complete
CSS-property diagnostic coverage is not implemented. Installation is local Bun
workspace + Rust binary + external FFmpeg/fonts; publication/distribution/license
review and broader real-content acceptance remain unfinished.

This is a working, tested CPU media-production subset, **not a declaration that
the entire roadmap or general production-readiness goal is complete**.

## Prioritized remaining work

1. Stabilize GPU output using animated command hashes, texture/cache/reset
   isolation and upstream/driver analysis; keep strict raw failures visible.
2. Stream/chunk long audio, configure resource budgets across all buffers and
   processes, test decoder cancellation and resource plateaus on longer media.
3. Harden broader media metadata/color/edit-list diagnostics and validate
   narration/screen-recording/portrait crop workflows with real licensed content.
4. Improve font fallback, wrapping corpus, native/browser sampling parity,
   outlines/shadows and measured text fitting; add WebVTT if warranted.
5. Run Linux/full output-size media matrices, further codec and out-of-order
   seek workloads, process-tree stress/concurrency/forced termination tests.
6. Replace PNG media bridge only after profiling a direct image path; add
   persistent sessions/overlap only with bounded ownership and complete fidelity.
7. Prepare local platform packaging/license inventory and then a separately
   authorized release. No main merge, push or publication was performed.
