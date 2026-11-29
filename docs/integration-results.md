# Local integration verification

Linux x86_64, Bun 1.4.5, Rust 1.100.1, FFmpeg 7.1.5. The container CPU quota is two cores. See [environment.log](../artifacts/integration/environment.log). The work stayed on a local branch. No GitHub Actions workflow was triggered.

- `bun install --frozen-lockfile`, TypeScript typecheck, Rust formatting, CPU check/Clippy/tests, release build, and GPU-feature check/Clippy/tests passed. The CPU dependency graph excludes the GPU APIs. Rust counted 20 passed and one ignored on CPU, and 20 passed and two ignored with GPU enabled. [Cargo status](../artifacts/integration/cargo-status.tsv), [CPU tests](../artifacts/integration/final-cargo-test.log), [GPU tests](../artifacts/integration/cargo-test_--locked_--features_gpu.log), [release build](../artifacts/integration/build-release.log)
- The full Bun suite against the CPU binary counted 64 passed, three skipped and zero failed. The GPU-feature binary passed the forced-CPU and simulated initialization fallback check. Two four-frame exports selected `gpu-software-test` with the SwiftShader Vulkan adapter and produced identical RGBA bytes. [Bun tests](../artifacts/integration/final-bun-tests.log), [backend policy](../artifacts/integration/gpu-policy.log), [software GPU repeats](../artifacts/integration/software-gpu-repeat.log)
- The 60-second Japanese-caption fixture rendered 1,740 frames at 29 fps with two audio tracks. The three decoded audio cue offsets were −1.21, −4.48 and −1.90 ms, with −0.69 ms first-to-last drift. The captions passed the contrast and frame-change checks. The native pipeline emitted ICU4X Japanese segmentation warnings, so further Japanese line-breaking validation remains open. [Release acceptance log](../artifacts/integration/acceptance-release.log)
- The distro Chromium build timed out. Google Chrome for Testing Headless Shell 158.0.8127.88 passed the browser player fixture and native canvas/pre-encode RGBA comparison for seeks 0→4→0→5→4. [Player log](../artifacts/integration/browser-player-retry.log), [parity log](../artifacts/integration/browser-parity-retry.log)
- The VFR fixture checked exact MP4 PTS choices and reverse PNG seeks against export RGBA. Additional MOV and WebM sources decoded correctly. MP3, AAC and FLAC audio decoded from 32 kHz mono to 48 kHz stereo and produced audible signal in the native AAC output. Cancellation and invalid sources preserved the previous output. [Video formats/preview](../artifacts/integration/video-formats.log), [audio formats](../artifacts/integration/audio-formats.log), [range and cancellation](../artifacts/integration/regressions.log), [AAC cue](../artifacts/integration/audio-range.log)
- A static checker fixture reported the expected findings for Video, interpolation options, `@remotion/media`, a CSS import and browser canvas. [Checker output](../artifacts/integration/compatibility-smoke.jsonl)
- Physical GPU, Windows, macOS and ARM64 verification require their respective environments. PowerShell is unavailable in this container.

## Remotion 4.0.547

The comparison executes both engines in Bun, with Chrome Headless Shell 158.0.8127.88 for the Remotion path. One complete warmup per engine is excluded. Three measured runs alternate order. Both use the same authored scene and assets per case and target H.264, yuv420p, CRF 18, x264 veryfast and two encoder threads. FFmpeg builds and frame transport differ. The Remotion bundle and diagnostic first still are outside the timed exports.

| Workload | Frames | Rendrix CPU median | Remotion median | Decoded SSIM | Video PTS |
| --- | ---: | ---: | ---: | ---: | --- |
| Intro, 720p30 | 150 | 2.306 s | 10.838 s | 0.997308 | Matched |
| Gallery, 1080p60 | 300 | 12.049 s | 107.683 s | 0.990653 | Matched |
| Typography, 4K30 | 60 | 8.592 s | 44.258 s | 0.998410 | Matched |

All six measured Intro renders completed. Native wall samples were 2.579, 2.306 and 2.028 s. Remotion wall samples were 11.112, 10.838 and 10.316 s. Native engine peak RSS estimates were 141–150 MiB. The Remotion driver reported a 1,202 MiB process-lifetime peak, and its CPU measurements cover the Bun driver. These resource boundaries differ. Matched process-tree CPU and memory comparisons remain pending. [Comparison data](../artifacts/benchmark/results.json), [decoded visual metrics](../artifacts/performance/visual/integration-intro/metrics.json), [Rendrix PTS](../artifacts/integration/rendrix-0.pts), [Remotion PTS](../artifacts/integration/remotion-1.pts)

All six measured Gallery renders completed. Native wall samples were 11.548, 12.049 and 12.077 s. Remotion wall samples were 109.088, 104.989 and 107.683 s. [Gallery comparison data](../artifacts/benchmark/gallery-1920x1080@60/results.json), [decoded visual metrics](../artifacts/performance/visual/integration-gallery/metrics.json)

All six measured 4K renders completed. The two-second case limited compute time. Native wall samples were 8.592, 8.300 and 8.843 s. Remotion wall samples were 44.184, 44.258 and 45.039 s. Comparison of the first measured pair in each case used exact rational PTS and found all timestamps equal. [4K comparison data](../artifacts/benchmark/typography-3840x2160@30-60f/results.json), [decoded visual metrics](../artifacts/performance/visual/integration-4k/metrics.json), [machine-readable summary](../artifacts/integration/benchmark-summary.json)

Run `bun run benchmark` with `RENDRIX_ENGINE` set to a release engine and `REMOTION_BROWSER` set to the comparison Chrome executable. For visual workload selection, set `RENDRIX_WORKLOAD` to `Intro`, `typography`, `gallery`, or `dashboard`, with `RENDRIX_BENCH_SIZE` such as `1920x1080@60`. Set `RENDRIX_BENCH_FRAMES=60` to reproduce the bounded 4K case. The measured cases are silent. Matched dashboard, video-source, Japanese audio and long-duration performance measurements remain pending.

Raw logs and generated files are under `artifacts/integration`, `artifacts/local-validation` and `artifacts/benchmark`. These directories are ignored by Git.

[Download the raw logs and machine-readable results](../artifacts/integration-evidence.tar.gz).
