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

## Audio and adapter continuation

Linux CPU and GPU-feature Cargo check, Clippy and test commands passed again, along with the release build and Bun typecheck. The full CPU Bun suite had 69 passes, three skips and zero failures. The release acceptance script passed the Japanese 60-second and browser canvas checks. [Cargo status](../artifacts/continuation/cargo-status.tsv), [Bun suite](../artifacts/continuation/bun-tests-final.log), [release acceptance](../artifacts/continuation/acceptance.log)

The new AudioClip acceptance test decodes a 29 fps partial export and checks the active clip against an independent static music bed. It also verifies cleanup and preservation of a previous MP4 and its audio source when a raw-frame destination aliases that source. The scoped Remotion Audio test checks local `staticFile`, trim and Sequence timing from the decoded AAC. Render progress tests verify the acknowledged frame counter and abort at the last acknowledgement. Concurrent no-overwrite tests prove that a second job cannot replace the successful MP4. [Audio tests](../artifacts/continuation/remotion-audio-tests.log), [progress and no-overwrite](../artifacts/continuation/progress.log)

The local JSON adapter patch passed its five tests against the current Rendrix engine. The tests include an AAC soundtrack and MP4 no-overwrite. Its 210-frame example also rendered successfully. [JSON adapter patch](../artifacts/continuation/json-adapter.patch), [adapter log](../artifacts/continuation/json-adapter.log)

A fresh 720p30 Intro comparison after the audio changes measured 2.261 s for Rendrix CPU and 10.431 s for Remotion 4.0.547, the medians of three runs after warmup. Rendrix's 150 decoded RGBA frame hashes and timestamps matched the previous integration checkpoint. [New benchmark samples](../artifacts/continuation/intro-benchmark/results.json), [previous hashes](../artifacts/continuation/before.framemd5), [new hashes](../artifacts/continuation/after.framemd5)

[Download the continuation logs, hashes, benchmark results and adapter patch](../artifacts/continuation-evidence.tar.gz).

## Opt-in static CPU frame reuse

With `RENDRIX_STATIC_CACHE=1`, the release engine reused 119 of 120 frames in a 640×360, 30 fps static clip. The same binary and H.264 settings yielded median end-to-end times of 869.901 ms with reuse off and 646.992 ms with reuse on, from three alternating samples per mode after warmup. The warmup pair matched by pre-encode RGBA SHA-256. This measurement covers one static workload. [Benchmark samples](../artifacts/static-cache/benchmark.json)

A separate 29 fps test compared pre-encode RGBA, decoded video PTS and decoded AAC across static blocks, scene changes and repeated asset-backed HTML. The cache bypassed the asset-backed blocks, and all outputs matched. SwiftShader rendered three frames with reuse disabled even when the environment flag requested it. Physical GPU and Windows validation remain pending. [A/B regression](../artifacts/static-cache/tests.log), [software GPU result](../artifacts/static-cache/software-gpu.json)

Linux CPU and GPU-feature check, Clippy and tests passed. The CPU Bun suite had 70 passes, three skips and zero failures. Release acceptance passed the Japanese-caption and browser preview checks. [Cargo status](../artifacts/static-cache/cargo-status.tsv), [Bun suite](../artifacts/static-cache/full-bun.log), [acceptance log](../artifacts/static-cache/acceptance.log)

## Export deadlines and worker cleanup

A Linux export with a 2,000 ms finalization deadline interrupted an intentionally stalled ffprobe. Both native PIDs were gone when the call returned. The prior MP4 and RGBA bytes remained intact, and temporary outputs were removed. A separate test aborted a worker waiting at startup, verified forced shutdown, and checked staged-file cleanup. [Targeted tests](../artifacts/render-timeout/targeted.log)

CPU and GPU-feature Cargo checks, Clippy and tests passed on Linux. The release build and Bun typecheck passed, and the Bun suite counted 72 passes, three skips and zero failures. This round exercised Linux recovery. The Windows process-tree path and physical GPU tests remain unverified. [Bun suite](../artifacts/render-timeout/bun.log), [Cargo status](../artifacts/render-timeout/cargo-status.tsv)

The release acceptance run also passed the Japanese-caption/audio fixture and the browser canvas parity checks. [Release acceptance](../artifacts/render-timeout/acceptance.log)

## Scoped Remotion video

The native CPU acceptance fixture imported both `Video` and `OffthreadVideo` from the scoped facade. It used one Unicode-named VFR MP4 through `staticFile`, applied a Sequence offset and modern and legacy trim names, and verified the expected pixels on both sides before, during and after the clip. Both instances shared one native source. Unsupported audio and speed options are rejected explicitly. [Targeted video tests](../artifacts/remotion-video/targeted.log)

Linux CPU and GPU-feature Rust checks, Clippy and tests passed, as did the release build and Bun typecheck. The full Bun suite counted 73 passes, three skips and zero failures. [Cargo status](../artifacts/remotion-video/cargo-status.tsv), [Bun suite](../artifacts/remotion-video/bun.log)

### Fractional playback rates

The scoped VFR fixture verified simultaneous 1.5× and 0.5× clips using the modern and legacy trim names, including selection at the exclusive endpoint and absence outside the clip. The adapter converts the authored decimal to a reduced native rational and calculates the output length on the same timebase. Invalid rates and looping reported explicit errors at that checkpoint. The Linux CPU and GPU-feature Cargo checks, Clippy, tests, release build and Bun typecheck passed. The full Bun suite counted 73 passes, three skips and zero failures. [VFR tests](../artifacts/video-speed/targeted.log), [Bun suite](../artifacts/video-speed/bun.log), [Cargo status](../artifacts/video-speed/cargo-status.tsv)

### Trimmed video loops

A real VFR clip at 1.5× wrapped a five-source-frame interval without rounding the loop period to a whole output frame. The first frame after the wrap selected the expected source PTS. Backward and repeated native preview seeks matched export RGBA. Rust tests also covered exact wrap boundaries, a high frame index and a trim end outside the source. [Rust test](../artifacts/video-loop/cargo-test_--locked.log), [Bun suite](../artifacts/video-loop/bun.log)

## Scoped compatibility expansion

Native tests verified timeline offsets and repeats, independent caption parsing, serialization and pagination, interpolation modes and analytic spring options. Native exports verified fade, slide and wipe pixels, local CSS imports, SVG assets and a Tailwind v4 project through its Bun build plugin. URL aliases were resolved to explicitly mapped local files. An unsupported canvas produced a native error and preserved the previous still. [Targeted tests](../artifacts/compatibility/targeted-final.log), [Tailwind native output test](../artifacts/compatibility/tailwind-pixels.log)

The local preview site served real native PNG frames and shut down with its callback. The browser fixture checked imperative seek, play and pause plus event delivery alongside the pre-existing pixel and stale-seek cases. [Browser fixture](../artifacts/compatibility/browser-player.log), [Bun suite](../artifacts/compatibility/final-bun.log)

Linux CPU and GPU-feature Cargo checks, Clippy and tests passed, as did the release build and Bun typecheck. The final Bun suite had 81 passes, three skips and zero failures. Release acceptance passed the Japanese caption and audio fixture and the browser canvas parity checks. [Cargo status](../artifacts/compatibility/final-cargo-status.tsv), [release acceptance](../artifacts/compatibility/acceptance.log)

## Audio preview snapshot and React controls

The loopback site served a native H.264/AAC MP4 with four video frames, zero-start timestamps on both streams and nonzero decoded audio. Tests checked full responses, HEAD and bounded, open-ended, suffix and unsatisfiable byte ranges. The Chromium fixture checked the React Player's seek event and volume/mute controls. CPU and GPU-feature Rust checks, Clippy and tests passed in Linux, as did the release build and Bun typecheck. Bun counted 82 passes, three skips and zero failures. [Native preview tests](../artifacts/preview-audio/targeted.log), [browser fixture](../artifacts/preview-audio/browser.log), [Bun suite](../artifacts/preview-audio/bun.log)

## TransitionSeries overlays and bookends

CPU renders verified that centered and offset overlays paint above both adjacent scenes, use overlay-local frame time and preserve the overall timeline length. An invalid overlay interval preserved the existing output file. The same fixture suite checked the first and last frames of bookend transitions, the enclosing series offset and duration, and the pixels at a `none()` cut. Bun typechecking passed. The targeted suite passed nine tests and the full suite passed 84 tests with three GPU integration skips. Linux Cargo checks, Clippy and tests passed with default and GPU features, and the release build succeeded. [Targeted tests](../artifacts/transition-overlay/targeted-final.log), [Bun suite](../artifacts/transition-overlay/final-bun.log), [Cargo status](../artifacts/transition-overlay/cargo-status.tsv)

## Scoped audio looping

The CPU export fixture decoded AAC from `@remotion/media` with a sequence offset and a trimmed source. The decoded samples showed silence before the sequence and signal after the first repeat. A Rust ramp fixture at 59 fps verified exact PCM indices through a wrap inside a cropped frame and checked the error for an endpoint past the source. Bun passed 84 tests with three GPU integration skips. Formatting, locked Cargo checks, Clippy and tests passed with default and GPU features. The default release build and Bun typecheck passed. [Audio exports](../artifacts/audio-loop/targeted.log), [Bun suite](../artifacts/audio-loop/final-bun.log), [Cargo status](../artifacts/audio-loop/final/retry-status.tsv)

### Scoped loop volume curves

A frame-data assertion verified the default repeating callback, including its reset at the authored trim boundary, and the diagnostic when a repeating callback lacks that boundary. Native AAC decoding verified audible output on the next iteration for `repeat` and silence at the same position for an `extend` curve that falls to zero. Bun typecheck passed and the suite counted 85 passes, three GPU integration skips and zero failures. [Targeted tests](../artifacts/audio-volume/targeted-final.log), [Bun suite](../artifacts/audio-volume/bun-final.log)

### Scoped pitch-preserving tempo

The native CPU fixture exported a trimmed 900 Hz cue at 0.5× and 2× via scoped `@remotion/media`. Decoded AAC preserved sequence onset and the expected range of rising zero crossings at both rates. The faster clip was silent past the configured cutoff while the slower clip remained audible there. The final Bun suite counted 85 passes, three GPU integration skips and zero failures. Frozen install, typecheck, release build, formatting, and locked Cargo checks, Clippy and tests with default and GPU features passed. [Audio exports](../artifacts/audio-tempo/targeted.log), [Bun suite](../artifacts/audio-tempo/bun.log), [Cargo status](../artifacts/audio-tempo/status.tsv)

### Scoped iris and clock wipe

Raw RGB from the native CPU export verified the iris center and hidden corners, the visible right and hidden left sides of the clockwise half turn, and the states before and after the cut. A separate fixture verified the explicit diagnostic for a scoped flip import. Bun typecheck and frozen install passed. The Bun suite counted 86 passes, three GPU integration skips and zero failures. [Targeted tests](../artifacts/transition-shapes/targeted-final.log), [Bun suite](../artifacts/transition-shapes/bun-final.log)

### Component preview host

The Bun host accepted a React component and input props, returned the dimensions and timing expected by the browser adapter, and served a native H.264 snapshot. The test decoded all three frames and verified the prop-driven first frame and the frame-hook-driven color change. It also verified that the URL closed when the callback returned. The existing audio snapshot fixture verified synchronized AAC and byte ranges. Bun typecheck passed and the suite counted 87 passes, three GPU integration skips and zero failures. [Targeted tests](../artifacts/component-preview/targeted.log), [Bun suite](../artifacts/component-preview/bun.log)

### Static migration preflight

The checker fixture verified file and line reporting for unsupported Remotion imports and re-exports, a literal dynamic import, SCSS and browser-only JSX. It skipped type-only imports and dependencies, and the source's top-level throw was never executed. The CLI returned JSON and exit status 1 for findings and 0 for a supported fixture. Frozen install and typecheck passed. [Targeted tests](../artifacts/compatibility-checker/targeted.log), [Bun suite](../artifacts/compatibility-checker/bun.log)

### Matrix regression coverage

The repository Tailwind v4 fixture compiled its source stylesheet through the pinned Bun plugin. The CPU export produced the expected red RGBA pixel. The static checker also reported literal WebGL 2 context acquisition and unsupported Remotion subpaths. The Bun suite counted 89 passes, three GPU integration skips and zero failures. Frozen install and typecheck passed. [Targeted tests](../artifacts/matrix-coverage/targeted.log), [Bun suite](../artifacts/matrix-coverage/bun.log)
