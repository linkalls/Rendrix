# Development checkpoint, 2026-11-29

The starting main revision for this pass was `2abcdbb`. The remote listed 37 branch heads and six open PRs. The branch review checked reachability, patch equivalence, and the change subjects on branches whose commits were no longer reachable after squash merges. The older release and documentation branches, the composition/preview branches and the two media acceptance branches have matching capabilities on main through PRs #16–#33. Keep the old branches as reference for their historical evidence.

| Source | Main status and remaining work |
| --- | --- |
| `codex/production-ready-rendrix` | PR #35 took the VFR decoder (`6e59bf7`), timeline authoring (`f9db81c`), and audio (`2b5707e`). The current architecture supplies the entry, preview and render lifecycle. |
| [PR #3](https://github.com/linkalls/Rendrix/pull/3) | `2fca0d7` ported opt-in plugin setup, ordered HTML transforms and reverse teardown. Gated overlay export passed in the CPU Bun suite. Broader media/plugin extension contracts remain open. |
| [PR #4](https://github.com/linkalls/Rendrix/pull/4) | `4c1cc61` ported the opt-in consecutive CPU RGBA cache. Current tests cover pixel, PTS and decoded audio parity. Cross-frame recorded AnyRender scene reuse for GPU and a production replay guard are open. The fixed-scene diagnostic exercises replay separately. |
| [PR #5](https://github.com/linkalls/Rendrix/pull/5) | `292cccc` ports stage isolation with a current gallery capture. Compute and hybrid passed the software Vulkan matrix. Physical AMD Vulkan and DX12 runs, and encoder isolation on the reproducing machine, are pending. [Reproduction and results](gpu-stage-isolation.md) |
| [PR #6](https://github.com/linkalls/Rendrix/pull/6) | `a0c4bde`, `3e6a844`, `d15d402` and `7af7f9f` cover cooperative abort, CLI signals, progress, output protection and timeout worker cleanup. `ebd4618` exposes existing-output protection in the CLI. Windows process-tree and prolonged recovery tests remain open. |
| [PR #8](https://github.com/linkalls/Rendrix/pull/8) | `300867e` anchors partial export to the shared 48 kHz clock while rebasing video. `f32ba75` adds decoded AAC cue verification. Native PCM ramp, cropped MP4 and 60-second synchronization tests passed locally. |
| [PR #34](https://github.com/linkalls/Rendrix/pull/34) | `a17522a` supplies render-scoped canonical-path WAV caching. The native cache unit test and decoded mixed-audio equality with two separate inputs both passed locally. |
| `codex/profile-layout-performance` | The branch head is an ancestor of main. Existing per-stage timing and scoped immutable stylesheet/decoded-image caches are already available. `38dbca1` adds sampled Linux process-tree RSS, output FPS and bytes. `cc7ecb2` adds decoded PTS equality before SSIM. |
| [PR #35](https://github.com/linkalls/Rendrix/pull/35) | Merged at `42fbe6a`. Later main revisions added timed video looping, expanded Timeline and Transitions, tempo/volume/loop audio, browser previews and audio snapshots, React Player hosting, scope checking, and Tailwind/native pixels. This pass added three differential-tested animation compatibility increments. [Current matrix](compatibility-matrix.md) |

PR numbers above remain available for historical discussion and stacked branch comparisons. The working changes were ported as small commits directly to main. The workflow trigger review found ordinary `push` and `pull_request` CI, and a separate path-filtered `pull_request` and manual media workflow. This pass used only `[skip ci]` commits and direct fast-forward pushes.

## Native performance

`bc1c7e7` shares the immutable encoded frame allocation already used by Blitz's asset delivery. On the repeated-source fixture, median native time was 2,058 ms before and 1,943 ms after, with identical pre-encode RGBA, decoded PTS, SSIM 1.000000, and the same output size. This A/B measures the selected workload on one Linux host. [Measurements and fixture](performance-results.md)

## Local verification

- Bun frozen install and typecheck passed. The release-native Bun suite passed 95 tests with three GPU-gated skips. The separate GPU-feature backend-policy run passed forced CPU isolation and fallback, with its hardware runtime failure case skipped.
- Rust formatting, locked CPU/GPU checks, Clippy with warnings denied, CPU/GPU tests, and the locked CPU release build passed. CPU Rust tests passed 22 with one ignored custom-font test. GPU Rust tests passed 25 with the physical-GPU padded-readback and custom-font tests ignored. The CPU dependency tree did not contain GPU APIs.
- Software Vulkan compute and hybrid stage isolation ran on the latest renderer. Adapter absence also produced a failing exit with a JSON error.
- The 1280×720 CPU Intro export contained 150 H.264 frames at 30 fps. The separate 60-second Japanese-caption MP4 contained 1,740 frames at 29 fps. The three decoded audio cue offsets were −1.207, −4.483 and −1.897 ms and measured drift was −0.690 ms.
- The browser fixtures passed playback, error/retry, teardown and exact native preview pixel checks. The environment's Chromium blocks file-URL navigation. Local acceptance served the unchanged fixture HTML on loopback and used Chromium's debugging protocol to capture the DOM. Chromium was used only for browser validation and the Remotion benchmark.
- Physical AMD, hardware encoders, Windows, macOS and ARM64 were outside local verification. [Performance measurements](performance-results.md)

## JSON Video

The historical adapter patch referenced by the previous audit was absent from the available JSON repository refs. The migration was reconstructed with the same public interfaces. Local-only `codex/current-rendrix-api` commit `1291f4d` in the separate repository uses a named Composition, dynamic metadata, bounded music fades, and the existing CPU render API. Bun typecheck and all five tests passed, including a seven-frame MP4 with AAC, frame progress and unchanged bytes after a repeated export. The repositories remain independent. No plugin branch or package was published.

## Follow-up: audio embedded in video

Scoped `Video`, `OffthreadVideo` and `@remotion/media` Video now use the shared native PCM mixer for the first embedded audio track during normal, non-looping playback. The audio clock starts at the first decoded video PTS. The local MP4 regression checks delayed audio, an authored trim, a cropped export, and omission of AAC for muted and silent inputs. The release-native Bun suite passed 96 tests with three GPU-gated skips. Locked Rust CPU/GPU checks, Clippy and tests passed. The Japanese 60-second sync and loopback browser acceptance checks also passed. [Supported options](compatibility-matrix.md)

## Follow-up: pitch-preserving video tempo

Unmuted scoped video now supports 0.5×–2× for non-looping playback. The native decoder aligns audio to the video's first PTS before trimming and changing tempo. Linux regression tests decoded AAC from cropped 0.5× and 2× exports, checked the delayed cue windows, and checked the pitch of the slower tone by counting zero crossings. CPU/GPU Rust checks, Clippy and tests, a CPU release build, Bun typecheck, and the related native video/audio tests passed. Physical GPUs and other platforms were outside this pass.

## Follow-up: composition metadata before export

`selectComposition` from `rendrix/render` resolves a named composition's dimensions, FPS and duration for supplied props. It shares the native selector used by export. The related Bun suite passed ten tests, including scoped asynchronous metadata, invalid metadata, and native MP4 exports with prop-dependent pixels.

## Follow-up: normal-speed embedded audio loops

Scoped Video loops with an explicit trim end now restart both media streams on the same composition frame. The mixer computes each restart from the composition sample clock, including at frame rates that do not divide 48 kHz. Shorter embedded audio leaves silence through the video endpoint. PCM regression coverage checks the boundary after 1,000 cycles at 59 fps. A cropped MP4 test decodes AAC and checks three cue repetitions and the intervening silence. Rust CPU/GPU tests and Clippy passed, and the release-native Bun suite passed 97 tests with three GPU-gated skips. [Supported options](compatibility-matrix.md)

## Follow-up: embedded audio tempo with loops

Scoped local video can combine 0.5×–2× pitch-preserving playback with an explicit trim and looping. The mixer derives cycle boundaries from the same rational rate and trim used by the video. At 59 fps a PCM test checks the partial-frame restart after 1,001 cycles. A cropped 1.5× MP4 test checks three repetitions and silence between cues after AAC decoding. The complete release-native Bun suite passed 97 tests with three GPU-gated skips. Rust CPU/GPU checks, Clippy and tests passed. Physical GPU and non-Linux runs were outside this pass. [Supported options](compatibility-matrix.md)

## Follow-up: standalone Audio tempo with loops

Scoped `Audio` and `@remotion/media` Audio can combine an explicit trim end with 0.5×–2× pitch-preserving loops. They share the sample-clock scheduling introduced for video. Regression coverage verifies repeated volume callback timing and the pitch of three AAC repetitions in a cropped 29 fps export at 1.5×. The release-native Bun suite passed 98 tests with three GPU-gated skips. Locked Rust CPU/GPU checks, Clippy, tests, and a CPU release build passed. Physical GPU and non-Linux testing were outside this pass. [Supported options](compatibility-matrix.md)

## Follow-up: scoped spring at high damping

Scoped spring and measureSpring use the reference critical response when damping exceeds the critical value. The pinned Remotion 4.0.547 comparison covers three configurations and 24, 30 and 59 fps. The native spring retains its analytic overdamped response. Oscillating rest measurement remains a separate issue.

## Follow-up: scoped spring duration boundaries

At the exact authored duration, scoped spring evaluates the oscillator. Beyond that duration it uses the endpoint. Reverse playback reflects elapsed time before applying the boundary, including when no duration was authored. Differential tests cover delayed forward and reverse playback, exact and fractional boundary samples, and descending output ranges.

## Follow-up: sampled spring rest duration

The scoped oscillator now finds the last integer frame outside tolerance using a bounded scan from the previous conservative envelope. The default 30 fps rest frame is 28, matching Remotion 4.0.547 in the pinned comparison. Typical damping and threshold inputs agree at 24, 30, 59 and 60 fps. The scan checks at most 256 frames per call and falls back to the envelope when it cannot locate the last violation. The low-damping 120 fps case still differs from Remotion (461 versus 428) because the oscillator crosses the 0.02 threshold again at frame 460.

## Follow-up: CLI render progress

`rendrix render --progress` exposes frame acknowledgements on stderr with a JSON payload and stable line prefix. The native integration tests covered the frame range counters, final stdout JSON, opt-in behavior, cancellation, and worker cleanup. The related Bun suite passed eight tests.

## Follow-up: timeout for silent preview

The CLI and session API pass an optional timeout to the silent preview worker transport. A stalled preview worker fails before the CLI prints a URL, and the default remains 60 seconds per native operation. Bun typecheck and eight related preview and native output tests passed on Linux. The stalled-worker fixture uses a POSIX shell.

## Next work

- Use the GPU stage reports on AMD DX12 and Vulkan, then compare the same raw RGBA through software and hardware encoders and inspect decoded pixels and PTS.
- Resolve repeating standalone Audio volume callbacks without an explicit trim end. Investigate reference rest detection for low damping at high FPS.
- Profile animated and video-heavy compositions before changing DOM or AnyRender caching. Check byte-exact RGBA, output PTS and cache invalidation across preview seeks.
- Continue the optional Studio from the existing native preview and composition discovery. Props editing, reload, live audio, and render job recovery need acceptance cases.
- Evaluate native graphics through constrained plugins or prepared assets. Canvas, GPU APIs, Three.js/R3F and Lottie integrations still need a scoped prototype.
- Extend output codecs, alpha and image sequences with independent MP4/WebM/PNG verification. Production job management and packaging need Windows, macOS and ARM64 coverage. Use process and OS-level resource isolation when designing support for untrusted TSX. Current render and plugin execution assumes trusted author code.

## Production isolation design

Put each untrusted job in a separate OS sandbox with an unprivileged identity, read-only runtime and inputs, a writable per-job work directory, and networking and host credentials excluded. Supervise the Bun authoring process, Rust renderer and FFmpeg as a single job. Enforce wall time, CPU, memory, process count and temporary-storage quotas at the OS boundary. Validate the finished media in the supervisor before atomically publishing it to a destination controlled by the host. A failed job should leave only discardable work files.

For Linux, prototype a container with namespaces, a syscall policy, cgroup v2 and a bounded work volume. For Windows, pair a restrictive execution identity and filesystem/network boundaries with a Job Object for tree termination and resource accounting. On macOS, use a separate VM for the first untrusted deployment. Test shutdown with a blocked renderer and with grandchildren holding pipes or work files. Treat the current in-process TSX loader and loopback preview as trusted-code tools until those controls are implemented and exercised.

## Follow-up: Japanese text segmentation

The native layout build enables Parley's complex-script segmentation. On Linux, the existing 60-second Japanese-caption CPU fixture produced 3,480 missing-segmentation-model diagnostics before and none after. The decoded caption pixel counts, visual cue frames, and audio timing were unchanged for that fixture (1,740 frames, maximum absolute cue offset 4.483 ms). This does not establish line-breaking parity for arbitrary Japanese text. The stripped debug engine grew from 49,271,360 to 53,138,096 bytes with the same toolchain and build options; release size was not measured.


## Follow-up: standalone Audio loops to source end at changed speeds

When no explicit trim end is present, the mixer measures the normalized source sample count before applying tempo. Loop restarts use that length minus the input trim, divided by the exact playback rate. This avoids accumulating FFmpeg tempo-filter output-length rounding. Numeric volumes and extended callbacks work without an explicit trim end; repeating volume callbacks still require a bound.

## Follow-up: cancelling a stalled silent preview

`rendrix preview` now uses its shutdown signal during native startup and frame seeks. Ctrl+C terminates the worker and closes the loopback server without waiting for the per-operation timeout. Linux CLI tests deliberately stall startup and an HTTP frame seek, then verify a clean exit, worker termination, and temporary-file cleanup. The normal timeout still fails when no cancellation was requested. This does not interrupt arbitrary synchronous author code or add Windows process-tree coverage.
