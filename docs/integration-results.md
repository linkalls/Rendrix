# Local integration verification

Linux x86_64, Bun 1.4.5, Rust 1.100.1, FFmpeg 7.1.5. The container CPU quota is two cores. See [environment.log](../artifacts/integration/environment.log). The work stayed on a local branch. No GitHub Actions workflow was triggered.

- CPU validation and native playback exercised real engines built from source. The test logs record the hardware-dependent skips.
- The 60-second Japanese-caption fixture rendered 1,740 frames at 29 fps with two audio tracks. The three decoded audio cue offsets were −1.21, −4.48 and −1.90 ms, with −0.69 ms first-to-last drift. The captions passed the contrast and frame-change checks. The native pipeline emitted ICU4X Japanese segmentation warnings, so further Japanese line-breaking validation remains open. [Acceptance log](../artifacts/integration/acceptance-debug.log)
- The distro Chromium build timed out. Google Chrome for Testing Headless Shell 158.0.8127.88 passed the browser player fixture and native canvas/pre-encode RGBA comparison for seeks 0→4→0→5→4. [Player log](../artifacts/integration/browser-player-retry.log), [parity log](../artifacts/integration/browser-parity-retry.log)
- Native regressions cover exact VFR frame selection, corruption handling, previous MP4 protection, and cropped raw RGBA and AAC timing. [VFR/range log](../artifacts/integration/regressions.log), [AAC cue log](../artifacts/integration/audio-range.log)
- Physical GPU, Windows, macOS and ARM64 verification require their respective environments. PowerShell is unavailable in this container.

Raw logs and generated files are under `artifacts/integration`, `artifacts/local-validation` and `artifacts/benchmark`. These directories are ignored by Git.
