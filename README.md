# Rendrix

A browserless React/TSX → Bun → Rust → MP4 renderer. The initial MVP renders real HTML/CSS with Blitz, records AnyRender commands, and rasterizes with native Vello CPU, Vello compute GPU, or Vello hybrid. Chromium is not used by Rendrix.

Native local video and synchronized audio are implemented for a tested CPU
subset. See [current readiness](docs/production-readiness.md),
[compatibility matrix](docs/compatibility-matrix.md) and
[media design/limits](docs/media-architecture.md). CPU remains the trusted path;
GPU modes have unresolved repeatability differences. The synthetic 30-second
vertical CPU showcase passes frame/audio/sync/repeat checks; broader real-world
production readiness remains incomplete.

For current media APIs, SRT captions, timeline helpers, PNG previews, partial/draft
exports, input props and cancellation, see [getting started](docs/getting-started.md).

Render the complete synthetic media example with one local command:

```bash
bun examples/production-showcase/render.ts
```

This builds CPU-only release and writes1080×1920/30fps/900-frame H264+AAC MP4
under artifacts/production-showcase. Requires a local CJK font (Yu Gothic on
Windows; set RENDRIX_JAPANESE_FONT/FAMILY elsewhere). See
[showcase assets and limitations](examples/production-showcase/README.md) and
[measured media comparison](docs/production-performance.md).

![CPU-rendered Intro frame](docs/intro-preview.png)

## Run

Requires Rust 1.91+, Bun, FFmpeg and ffprobe with libx264. Windows is verified with Rust 1.92.0 MSVC/Bun 1.4.2; earlier Linux validation used Rust 1.99.1/Bun 1.4.3. No Node.js runtime is required. Run from the repository root:

```bash
bun install --frozen-lockfile
cargo build --release
bun run render examples/intro.tsx --out artifacts/intro.mp4 --renderer cpu
```

This produces 1280×720, 30 fps, 150 frames, five seconds of H.264/yuv420p video. Success is reported only after FFmpeg exits successfully and ffprobe verifies codec, dimensions, frame count, frame rate and duration. Output is finalized by renaming a temporary MP4. Errors remove the temporary video and return a nonzero exit status.

To enable both GPU modes:

```bash
cargo build --release --features gpu
bun run render examples/intro.tsx --out artifacts/auto.mp4 --renderer auto
bun run render examples/intro.tsx --out artifacts/gpu.mp4 --renderer gpu
bun run render examples/intro.tsx --out artifacts/hybrid.mp4 --renderer hybrid
```

| Mode | Behavior |
| --- | --- |
| `cpu` | Independent software rasterizer; never discovers or initializes a GPU. Default Cargo build has no wgpu/GPU dependency. |
| `auto` | Prefer a hardware GPU; on adapter/device/renderer initialization or smoke-frame failure, report the reason and select native CPU. A CPU-only build falls back immediately. |
| `gpu` | Vello compute GPU; initialization failure is an error. Software adapters are rejected. |
| `hybrid` | Vello CPU path preparation plus GPU rasterization through `vello_gpu`; requires a GPU and fails clearly without one. |

Windows hardware validation now covers AMD Radeon integrated graphics with both Direct3D 12 and Vulkan. Compute and hybrid pass the shared CPU image comparison. Earlier software Vulkan results remain separate. See [validation results](docs/validation.md).

On Windows use PowerShell and the MSVC Rust toolchain. Engine paths automatically resolve `.exe`, including `--engine target/debug/rendrix-engine`. Unicode paths and file URL inputs are supported. Diagnose adapters and actual encoder availability with:

```powershell
bun run rendrix doctor
bun run render examples/intro.tsx --renderer gpu --encoder libx264 --out artifacts/windows.mp4
# Explicit API selection; otherwise Windows prefers DX12:
$env:WGPU_BACKEND = 'vulkan'
bun run render examples/intro.tsx --renderer hybrid --out artifacts/vulkan.mp4
Remove-Item Env:WGPU_BACKEND
```

`--encoder libx264` is the default. `auto` probes AMF, NVENC, QSV, then libx264 with an actual short encode. An explicit unavailable encoder fails; it never silently changes encoder. Hardware encoder output uses FFmpeg defaults beyond H.264/yuv420p and is not claimed to match x264 CRF 18 quality. Rendering and encoding choices are independent. `RENDRIX_FFMPEG` and `RENDRIX_FFPROBE` can specify executable paths. Frames still travel through CPU RGBA and FFmpeg stdin; zero-copy encoding is not implemented.

## Author a video

```tsx
import { useCurrentFrame, interpolate } from "rendrix";
export const config = {
  width: 1280, height: 720, fps: 30, durationInFrames: 150,
};
export default function Video() {
  const frame = useCurrentFrame();
  return <div style={{ width: 1280, height: 720, background: "#102030" }}>
    <div style={{ position: "absolute", top: 100,
      left: interpolate(frame, [0, 149], [20, 1000]),
      width: 160, height: 160, background: "coral" }} />
  </div>;
}
```

`useVideoConfig()` exposes the configuration. React function components, synchronous hooks, static markup and inline CSS work through React server rendering. Every frame is evaluated independently; animate from the frame index, not effects or wall-clock time. `interpolate` accepts matching arrays of two or more keyframes, clamps endpoints, and supports an optional `easing` function.

`AbsoluteFill`, nested `Sequence` (local frame offsets, duration clipping, optional `layout="none"`), `Easing.linear/quad/cubic/in/out/inOut` and a deterministic analytic `spring({frame,fps,config})` are available. Spring supports mass, stiffness, damping and overshoot clamping; duration fitting, looping and the broader Remotion animation API are planned. These are independent implementations, not full Remotion compatibility. `tests/motion.test.tsx` documents the verified boundaries.

Images use local relative files, file URLs and data URLs. Relative assets resolve beside the TSX entry point. HTTP assets fail with an explicit error; download them beforehand. Roboto is included with its license but has no glyphs for the tested Japanese phrase. Register additional local TTF/TTC fonts **once per export** with a top-level `export const fonts = ["./font.ttf"]` or repeatable `--font PATH`. Exported paths resolve beside the TSX file; CLI font paths resolve from the working directory. Use the font's actual family name in CSS and list fallback families explicitly.

`examples/japanese.tsx` uses the host's Yu Gothic collection on Windows, with verified glyph coverage, explicit Roboto/Yu Gothic fallback, CPU/compute/hybrid MP4s and image comparison. On other hosts set `RENDRIX_JAPANESE_FONT` and adapt the CSS family to the selected font. The OS font is not copied into the repository. CSS `@font-face` failed to load the tested TTC through this pinned Blitz path; use native registration for the verified behavior.

![Japanese rendered with native local font registration](docs/japanese-preview.png)

This is a Blitz-supported HTML/CSS subset, not browser or Remotion API compatibility. Use explicit `VideoClip` and `AudioClip` for native media; ordinary HTML video/audio playback is unsupported. Browser APIs, canvas, client effects, asynchronous/Suspense content and general React application interactivity are outside this subset. CSS filters and advanced blend/color behavior have not been validated across backends. Layout is rebuilt for each frame; retained DOM updates are planned.

```tsx
import { VideoClip, AudioClip } from "rendrix";
// Local paths resolve beside the composition. Timing uses composition frames.
<VideoClip src="./clip.mp4" from={0} durationInFrames={150}
  trimStart={{ numerator: 1, denominator: 2 }}
  style={{ position: "absolute", width: 1280, height: 720 }} />;
<AudioClip src="./music.wav" durationInFrames={150} volume={0.25}
  fadeInFrames={15} fadeOutFrames={30} />;
// Source sound is opt-in: AudioClip can also use ./clip.mp4.
```

CLI options: `--renderer`, `--encoder`, repeatable `--font PATH`, `--engine PATH`, `--frames N`, `--stills DIR` (PNG for each frame), `--raw-frames FILE` (raw RGBA diagnostic stream). `RENDRIX_ENGINE` selects the Rust executable. `bunx rendrix` is not a published package command; use the local commands above.

## Verify

```bash
cargo fmt --check
cargo check --locked
cargo clippy --all-targets -- -D warnings
cargo test
cargo build
bun run typecheck
RENDRIX_ENGINE=target/debug/rendrix-engine bun test tests
cargo check --features gpu --all-targets
cargo clippy --features gpu --all-targets -- -D warnings
cargo test --features gpu
# Requires hardware GPU; fails rather than pretending to pass if unavailable:
cargo run --features gpu --example compare
```

Local CPU validation builds without GPU dependencies and runs actual MP4 integration tests. `scripts/validate.ps1` runs the Windows checks locally; GitHub Actions is not used for this work. Set `RENDRIX_HARDWARE_GPU=1` to include hardware acceptance and `RENDRIX_GPU_ENGINE` to point at a GPU-feature binary for process fallback tests. The image comparison covers text, gradients, image assets, opacity, transforms and clipping; its tolerance is RGB MAE ≤2/255 and at most 2% of pixels with any channel difference >16/255.

The backend policy process test and optional software adapter setup are documented in [validation](docs/validation.md). GPU device loss after initialization stops rendering with an explicit error; automatic CPU replay of a failed frame is phase 2.

## Benchmarks

The current profiling/resource-cache work is described in
[performance results](docs/performance-results.md) and
[architectural decisions](docs/performance-decisions.md). `Layout` retains the
immutable default UA stylesheet and a decoded-image cache bounded to 64MiB/128
entries per export. Author styles and DOM/layout still update every frame.
Structured `layout_profile`, `resource_cache`, `startup_profile` and `gpu_profile`
metrics accompany exports. Set `RENDRIX_GPU_TIMESTAMPS=1` for optional GPU query
diagnostics; those results are measured separately from default exports.

For the local release benchmark suite on Windows, use
`./scripts/performance.ps1 -Stage optimized`, then `-Stage remotion` with
`REMOTION_BROWSER` set. Build and validate before benchmarking; the harnesses
share an exclusive lock. See the report for baseline/paired/diagnostic stages.

```bash
bun run benchmark
bun benchmarks/encode.ts
# Native CPU/compute/hybrid/auto, four sizes/rates, warmup + three exports each:
bun benchmarks/native.ts
# Matching browser benchmark matrix; set REMOTION_BROWSER to installed Chrome:
bun benchmarks/remotion-matrix.ts
```

The first command runs the same Intro component in Rendrix and Remotion 4.0.536, alternating three exports each. It downloads a browser for **Remotion only**. `REMOTION_BROWSER=/path/to/chrome-headless-shell` can use an existing executable. In proxy environments where the Remotion downloader cannot connect, obtain the officially specified browser archive through the configured proxy and use this option. The second command isolates FFmpeg encoding from rendering using the exact generated RGBA frames.

Results include JS, layout/command recording, rasterization, GPU transfer, encoding submission/drain and end-to-end times. Encoding submission/drain overlap with rendering and are not presented as isolated encoding CPU time. [Measured comparison and limitations](docs/benchmarks.md).

## Architecture and licensing

See [backend design](docs/render-backends.md), [verified dependency decisions](docs/dependency-decisions.md), [dependency license metadata](docs/dependency-licenses.json), and [agent rules](AGENTS.md).

No project open-source license has been selected. The repository visibility is unchanged. Upstream libraries retain their licenses. FFmpeg is external; Remotion is a development-only benchmark dependency with its own license terms. No Remotion implementation code is copied into Rendrix.


## Optional plugins (experimental)

Rendrix keeps the native CPU/GPU rasterization core independent of optional
editing workflows. Compositions may export a `plugins` array of trusted
`RendrixPlugin` objects; programmatic `render({ plugins })` also accepts
plugins. Setup runs once, frame transforms are opt-in and teardown runs in
reverse order after engine cleanup. Plugin time is reported separately as
`plugin_setup_ms` and `plugin_ms`. When no frame transform is installed, no
plugin callback is invoked per frame.

See [plugin architecture and API](docs/plugin-architecture.md) and
[working overlay example](examples/plugin-overlay.tsx). This is a Bun-side
extension boundary, **not** an arbitrary Rust GPU shader ABI or a permissions
sandbox. No new rendering-speed claim is made without a fresh benchmark.

## Native scene reuse and GPU replay verification (experimental)

The Rust engine now offers a single-entry static HTML/scene cache and a bounded
RGBA reuse fast path. Time-dependent styles and external resources bypass the
cache. Disable locally using `RENDRIX_DISABLE_STATIC_CACHE=1`; inspect the
`scene_cache` and `raster_cache` result fields. The explicit strict GPU replay
validator `RENDRIX_GPU_VERIFY_REPLAYS=3` compares repeated immutable scene
outputs byte-for-byte and aborts on mismatch. It does **not** fix the known
hardware GPU nondeterminism by itself. See
[native cache and GPU stability](docs/native-cache-gpu-stability.md) for limits,
benchmarks and validation.

## CPU-first stability policy (draft)

The **default renderer is now `cpu`** in both the Bun CLI and the programmatic
`render()` API. GPU, hybrid and auto remain explicit experimental opt-ins while
hardware repeatability is investigated in the separate diagnostic draft PR.
The Rust CPU-only release build has no GPU dependencies by default.

Render options now accept `durationInFrames` to safely override composition
length in addition to width, height and FPS. This is used by external JSON
composition adapters. `--duration-in-frames` exposes the same override via CLI.
Frame-range validation still enforces the final composed duration.

On cancellation, Bun closes Rust stdin first so Rust can reap FFmpeg and clean
up its own partial outputs. A 1.5-second fallback still kills the process tree
if graceful cleanup stalls. Final MP4 files remain untouched until native
completion, probe and atomic finalization.

For adapters in independent repositories, the public package subpath
`rendrix/render` now exposes `render()`, `RenderOptions` and `resolveEngine()`.
The CPU-first JSON adapter consumes this API without importing the internal
workspace-relative render source. The package is still private and is not yet
published to npm; external users must install/link the workspace package.
