# Production media performance — measurement record

This extends, rather than replaces, docs/performance-results.md and its paired
baseline/raw evidence. Main628b809 has no video/audio feature, so there is no
equivalent pre-media render to claim as a before/after speedup. Compare the new
same-input showcase against Remotion only within the measured configuration.

Reproduction on Windows:

```powershell
cargo build --release --locked
bun examples/production-showcase/generate.ts
$env:REMOTION_BROWSER = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
bun benchmarks/production.ts
bun benchmarks/validate-showcase.ts artifacts/production-benchmark/native-0.mp4 artifacts/production-benchmark/native-1.mp4
```

Use a fresh artifacts/production-benchmark directory; the harness protects its
existing data. No compiler or other rendering benchmark may run concurrently.
Each engine receives one excluded warmup and three measured exports; order
alternates each round. Retain all samples and report median, range, CV and n.
Do not estimate a meaningful p95 from three samples. Full output is1080×1920,
30fps,900frames; shared source components/assets/font bytes; H264 CRF18,
veryfast, yuv420p, two encoder threads, AAC192k/48k/stereo. Assets and native
engine SHA256 are retained in the report. Synthetic voice is formant tones,
not intelligible narration; this is media-pipeline coverage, not content quality.

Native wall is render() including initialization, decode, raster, audio mixing,
H264 encode, AAC mux and final ffprobe. Remotion wall is renderMedia, including
media decode/mix/render/encode but excluding bundle/select/probe. Remotion4.0.536
uses installed Chrome, swangle, three workers, its bundled FFmpeg and
OffthreadVideo/Audio. No Remotion implementation is copied or used in native
exports. Same CRF/encoder settings do not imply identical visual quality.
Native resampling and sample-level fades differ from browser image sampling
and Remotion's audio volume curve; validate complete outputs separately.

The process-tree sampler begins after worker preparation and before export. It
includes the Bun worker, Rust/Chrome, media decoders and encoders, excluding the
controller and monitor. It samples200ms plus CIM-query time, so short-lived
peaks/CPU can be missed. Summed working sets double-count shared pages; summed
private commit is not resident RAM. CPU is last observed cumulative process CPU,
including worker preparation before export and missing unobserved short children;
it is an approximation, not isolated export utilization, normalized to one core100%.
Native exact Rust peakRSS/CPU remains
separately exposed. Sampling itself perturbs host load for both engines.

Correctness checks run after timing: every decoded frame, exact PTS and binary
frame identity, AAC format/duration, known source/voice frequency placement,
29.5s sync marker, repeated native decoded A/V hashes and sampled PNG review.
Native/browser SSIM and audio differences are evidence, not automatic full
compatibility certification. GPU modes remain experimental; raw pre-encoder
repeat diagnostics run separately with gpu-repeat-stages.ts, never during export
timings. Longer-video whole-tree measurements and other hosts remain pending.

## Measured results, 2026-10-17

Same Windows/Ryzen7 8840HS/16GiB-class host as the preserved baseline. CPU-only
release engine SHA256 `4247a8b96fcefb6315f0e81d72996d51d923bd349bb98902685c9bdc492ed1bc`.
No compiler/other rendering benchmark ran during these measurements.

| Metric | Rendrix CPU | Remotion4.0.536 |
|---|---:|---:|
| Export median (n3) | 12.210s | 83.448s |
| Minimum–maximum | 12.207–12.792s | 81.648–84.764s |
| Population CV | 2.22% | 1.53% |
| Median sampled tree private commit | 843.99MiB | 2361.26MiB |
| Median sampled summed working set | 660.27MiB | 2508.09MiB |
| Median sampled CPU, one core100% | 373.42% | 587.62% |

These results are specific to this synthetic project, host and settings.
They are not a causal speedup against628b809 (which cannot render this media)
or evidence of universal superiority. Resource sampling has the limitations
above. The one-command convenience render was additionally executed without
the sampler; its result is acceptance evidence, not another timed sample.

Video decoding starts twice for two sources, selects648 source frames and
reuses72 cached output frames. Cache PNG payload plateaus at66,567,575bytes
below the64MiB budget; the128-entry limit also applies. Audio retains27,652,096
decoded bytes for three sources, with zero clipped samples. Native fine timings
separate video resource work (about1.53s, nested in layout), audio source decode
(about0.17s), native mixing (about0.013s) and AAC muxing (about1.49s). These
inclusive/overlapping phases must not be summed as an exclusive CPU partition.
PNG encoding/re-decoding and backward restart are intentional low-risk tradeoffs;
direct image delivery and chunked audio are the next measured optimizations.

All three native timed outputs plus the convenience output share identical
decoded A/V hashes. All900 frame identifiers/PTS and end markers pass. All three
Remotion exports also pass900-frame/PTS/audio/sync checks and share a decoded
hash with each other. Their AAC stream duration is30.016s versus native30.000s,
within one30fps frame. Source clip placement selects the expected source frame60
at composition120 and168 at composition600; the exact-frame ROI SSIM exceeds
both neighboring-frame candidates (0.992198/0.994568 respectively).

Native/browser full-stream SSIM is0.984478. Sample review shows native/browser
glyph rasterization and image sampling differences; this is not a pixel parity
pass. Native sample-level audio fades and Remotion frame-volume curves also
differ; both pass the marker tolerance. No subjective audio/visual quality
equivalence, HDR fidelity, or narrated real-world project acceptance is claimed.

See [raw measurements and summaries](production-evidence), including per-run
FFmpeg commands, asset/font hashes, process-tree measurements and complete
validation logs. Generated media/raw RGBA and local OS-font copies remain under
ignored artifacts, not distributed in the repository.
