# Rendrix integration audit

Baseline recorded 2026-11-28 UTC (2026-11-29 JST), `origin/main` at `c4828ce`, development v0.1.7. Counts use `git rev-list --left-right --count origin/main...REF`. All six PRs were open at inspection. Their actual bases were the production-ready branch (#3), plugin branch (#4), scene-cache branch (#5 and #6), CPU lifecycle branch (#8), and main (#34).

| Source | Behind / ahead | Integration decision |
| --- | ---: | --- |
| `codex/production-ready-rendrix` at `4a88db9` | 38 / 5 | Reuse the VFR decoder, timeline components and tests. Keep current Composition, scoped Remotion and preview architecture. |
| [PR #3](https://github.com/linkalls/Rendrix/pull/3) at `7268a34` | 38 / 8 | Port export lifecycle and HTML transforms. Audio patches depend on the old per-frame mixer protocol. |
| [PR #4](https://github.com/linkalls/Rendrix/pull/4) at `6cc6964` | 38 / 10 | The CPU export path can opt in to reusing the preceding RGBA buffer for identical eligible markup. Recorded-scene caching and GPU replay remain separate. |
| [PR #5](https://github.com/linkalls/Rendrix/pull/5) at `2e1bd91` | 38 / 11 | Reuse historical stage-isolation protocol on physical AMD DX12/Vulkan. The old replay diagnostic observed divergence; the cause remains open. |
| [PR #6](https://github.com/linkalls/Rendrix/pull/6) at `1fe8e5e` | 38 / 11 | Preserve current default backend and native output staging. Adapt cooperative AbortSignal cancellation. Deadlines and forced process-tree cleanup require further platform tests. |
| [PR #8](https://github.com/linkalls/Rendrix/pull/8) at `599559f` | 38 / 12 | Main already has signed composition-phase PCM and a 59 fps sample-exact unit test. Pass the absolute export frame range into the same mixer and preserve zero-based video output. |
| [PR #34](https://github.com/linkalls/Rendrix/pull/34) at `d75698c` | 0 / 3 | Port canonical-path scoped WAV cache and parity tests. Retain the current package version. |
| [JSON Video](https://github.com/linkalls/rendrix-json-video) at `643da4c` | Separate repo | Loader/schema can run standalone. Native adapter targets the older API and needs an explicit migration. |

| Capability | Baseline classification | Integration status |
| --- | --- | --- |
| Composition, Folder, metadata, props, scoped Remotion entry, local assets | Implemented in main | Existing authoring and native preview interfaces preserved. |
| Sequence, Freeze, interpolation and Easing | Partial | Existing facade covers a subset of Remotion options. |
| Series, Loop, Transition, Captions and SRT | Implemented in old branch | Restored as native APIs with a new plain-text WebVTT parser. Compatibility adapters for the Remotion APIs are separate work. |
| VideoClip and local VFR playback | Implemented in old branch | Decoder port uses the current bounded FFprobe helper and shared layout pipeline. |
| AudioClip and multiple FFmpeg input formats | Implemented in old branch | AudioClip now uses the shared PCM mixer and FFmpeg normalization. The programmatic path retains its two-track limit. Authored clips have bounded source and PCM spool budgets. |
| 48 kHz PCM phase, WAV trim/gain/fade | Implemented in main | Shared clock applied to full and partial native mux. |
| Render start/end and cancellation | Implemented in old branch | Range, export cancellation and opt-in operation deadlines restored. Linux worker/probe recovery is verified. Windows execution and broader recovery remain open. |
| Persistent native preview and Player | Implemented in main | PNG seek and browser canvas playback. Audio synchronization and Studio remain open. |
| External JSON renderer | Compatibility issue | Verified in a separate local adapter branch using named Composition, dynamic metadata, AudioClip, progress and no-overwrite. |
| Image cache | Implemented in main | Retains bounded decoded images for the lifetime of a layout. |
| Static scene and RGBA cache | Implemented in old branch | Opt-in CPU reuse for consecutive eligible frames. GPU and persistent preview reuse are pending. |
| Retained DOM and incremental layout, GPU async readback and zero-copy encode | Unimplemented or investigation required | Profile and validate RGBA/PTS before adding optimizations. |
| H.264 MP4; FFmpeg encoder probes | Implemented in main | H.265, VP9, AV1, WebM output and alpha output remain open. |
| GPU/Hybrid output, HW encoders and GPU replay divergence | Hardware verification pending | Compile/test results and any software driver observations require separate reporting from physical GPU runs. |
| Production job queue, untrusted input isolation, cross-platform release/licenses | Unimplemented or partial | Current TSX and plugins are trusted code. Linux x86_64 is the local test target. See historical Windows reports. macOS and ARM64 require validation. |

The former decoder indexes real frame timestamps and limits each export to four local sources. Old evidence describes Windows and actual media runs at the older commit. It is retained in the source refs as historical evidence. Current integration evidence is listed in [local results](integration-results.md).

The previous adapter targeted a default export configured through render-time dimension overrides. The migrated local branch `codex/current-rendrix-api` at `d5b0cfa` uses named Composition and `calculateMetadata`. Its tests cover real audio, progress and existing-output protection. The adapter branch is based on `643da4c`. [Local migration patch](../artifacts/continuation/json-adapter.patch), [compatibility log](../artifacts/continuation/json-adapter.log)

Next priorities are broader Remotion media adapters, Studio, cross-platform cancellation and sustained multi-job recovery, and the remaining benchmark workloads. Extend audio beyond bounded export spooling and validate physical GPU, Windows and the other pending targets.

## Distribution inventory

The Linux Cargo metadata inventory lists the pinned CPU/GPU dependency licenses and the installed React and Remotion package metadata. The vendor Blitz tree carries upstream licenses, and the bundled Roboto font carries an Apache 2.0 notice. The repository has no selected project license. FFmpeg is an external executable whose redistribution obligations depend on its build, and the pinned Remotion packages are used for local evaluation. Review the distribution license, dependency notices across targets and any redistributed FFmpeg build before packaging. [Local license inventory](../artifacts/integration/license-inventory.json)

## Platform and production boundaries

| Target | Evidence in this branch | Follow-up |
| --- | --- | --- |
| Linux x86_64 CPU | Source builds, real MP4/AAC exports, VFR/preview parity, Japanese minute and local benchmarks | Stress long jobs, resource peaks, output contention and stalled descendants. |
| Linux x86_64 GPU | GPU-feature build, policy checks and SwiftShader Vulkan smoke | Run physical Vulkan tests and repeated-frame diagnostics. |
| Windows x86_64 | PowerShell harness. Historical main/old branch acceptance is documented separately. | Rerun new decoder and cancellation cases, DX12/AMD isolation and forced CPU on a GPU-equipped host. |
| macOS and ARM64 | Pending | Build and test CPU export, codecs, local font shaping and Metal where applicable. |

The FFmpeg runtime probe in the test environment listed NVENC and QSV but only libx264 passed the short encode test on this host. The probe separates encoders listed by the installed binary from encoders that initialize. The current video decoder indexes the source before streaming frames. A 30-second indexing/decode deadline and bounded caches limit resource use, and long or unusually expensive inputs can exceed those limits. TSX, plugins and media paths are trusted-input interfaces.

## Performance investigations

The native encoder currently accepts CPU-visible RGBA over an FFmpeg pipe. A zero-copy GPU path would need GPU-native encoder input and interoperable device ownership, pixel format conversion and synchronization. Candidate paths include D3D11/D3D12 hardware frames on Windows, DRM PRIME/VA-API import on Linux, and VideoToolbox pixel buffers on macOS. Feasibility depends on the backend, driver and encoder and requires platform-specific prototypes and physical tests. The smoke probe here only establishes software rendering and software encoding. [FFmpeg hardware device options](https://ffmpeg.org/ffmpeg.html#Advanced-Video-options), [native export loop](../crates/rendrix-engine/src/main.rs)

Start CPU optimization with the existing render-scoped source caches and profile data. The CPU export shortcut conservatively bypasses assets and authored CSS time. Expanding reuse to the preview or GPU path needs font invalidation and GPU replay coverage. For retained DOM and asynchronous GPU transfer, compare unencoded RGBA and decoded video PTS across repeated seeks and slices. Add exact PCM checks before AAC and decoded cue/drift checks after encode. The current one-frame acknowledgement keeps encoder order and backpressure straightforward. A deeper pipeline needs bounded queues and repeatable cancellation under load.
