# Rendrix

A browserless React/TSX → Bun → Rust → MP4 renderer. The initial MVP renders real HTML/CSS with Blitz, records AnyRender commands, and rasterizes with native Vello CPU, Vello compute GPU, or Vello hybrid. Chromium is not used by Rendrix.

![CPU-rendered Intro frame](docs/intro-preview.png)

## Run

Requires Rust 1.91+ (1.99.1 tested), Bun 1.4.3, FFmpeg and ffprobe with libx264. No Node.js runtime is required. Run from the repository root:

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

Hardware GPU execution remains unverified in the current CPU-only development environment. Compute and hybrid shaders have been executed on an explicitly enabled software Vulkan adapter and compared with CPU images. This does not establish hardware GPU performance. See [validation results](docs/validation.md).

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

`useVideoConfig()` exposes the configuration. React function components, synchronous hooks, static markup and inline CSS work through React server rendering. Every frame is evaluated independently; animate from the frame index, not effects or wall-clock time. `interpolate` clamps a two-point linear range.

Images and CSS font sources can use local relative files, file URLs and data URLs. Relative assets resolve beside the TSX entry point. HTTP assets fail with an explicit error; download them beforehand. A fixed Roboto font is included with its license; use `fontFamily: "Roboto"` or supply a local `@font-face` for additional glyph coverage.

This is a Blitz-supported HTML/CSS subset, not browser or Remotion API compatibility. Browser APIs, canvas, audio, embedded video, client effects, asynchronous/Suspense content and general React application interactivity are outside this MVP. CSS filters and advanced blend/color behavior have not been validated across backends. Layout is rebuilt for each frame; retained DOM updates are planned.

CLI options: `--renderer`, `--engine PATH`, `--frames N`, `--stills DIR` (PNG for each frame), `--raw-frames FILE` (raw RGBA diagnostic stream). `RENDRIX_ENGINE` selects the Rust executable. `bunx rendrix` is not a published package command; use the local commands above.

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

CPU CI builds without GPU dependencies and runs actual MP4 integration tests. The image comparison covers text, gradients, image assets, opacity, transforms and clipping; its tolerance is RGB MAE ≤2/255 and at most 2% of pixels with any channel difference >16/255.

The backend policy process test and optional software adapter setup are documented in [validation](docs/validation.md). GPU device loss after initialization stops rendering with an explicit error; automatic CPU replay of a failed frame is phase 2.

## Benchmarks

```bash
bun run benchmark
bun benchmarks/encode.ts
```

The first command runs the same Intro component in Rendrix and Remotion 4.0.536, alternating three exports each. It downloads a browser for **Remotion only**. `REMOTION_BROWSER=/path/to/chrome-headless-shell` can use an existing executable. In proxy environments where the Remotion downloader cannot connect, obtain the officially specified browser archive through the configured proxy and use this option. The second command isolates FFmpeg encoding from rendering using the exact generated RGBA frames.

Results include JS, layout/command recording, rasterization, GPU transfer, encoding submission/drain and end-to-end times. Encoding submission/drain overlap with rendering and are not presented as isolated encoding CPU time. [Measured comparison and limitations](docs/benchmarks.md).

## Architecture and licensing

See [backend design](docs/render-backends.md), [verified dependency decisions](docs/dependency-decisions.md), [dependency license metadata](docs/dependency-licenses.json), and [agent rules](AGENTS.md).

No project open-source license has been selected. The repository visibility is unchanged. Upstream libraries retain their licenses. FFmpeg is external; Remotion is a development-only benchmark dependency with its own license terms. No Remotion implementation code is copied into Rendrix.
