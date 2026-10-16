# Rendrix

**A Rust-native video renderer with a React/TSX authoring API, powered by Bun.**

> **Status: design / early prototype.** The renderer, CLI, benchmarks and compatibility features described below are **planned**, not yet implemented.

## Vision

Author frame-based motion graphics in React and render videos without Chromium. Rendrix targets fast, reproducible offline rendering on machines **with or without a supported GPU**.

- **React + TypeScript/TSX:** video definitions and frame-driven animations.
- **Bun:** JavaScript/TypeScript runtime and package manager.
- **Rust:** scene processing, rendering backends and video export orchestration.
- **GPU renderer:** wgpu-backed Vello renderer (exact AnyRender backend and dependency versions to be validated).
- **CPU renderer:** `vello_cpu` through `anyrender_vello_cpu`, without a GPU API dependency.
- **Shared pipeline:** Blitz DOM/layout + `blitz-paint` + AnyRender's `PaintScene` abstraction, where supported.
- **Output:** frames and (planned) MP4/H.264 via FFmpeg.

## Render backend policy

| Mode | Planned behavior |
| --- | --- |
| `auto` (default) | Try supported hardware GPU adapter and renderer; if unavailable or initialization fails, fall back to native CPU rendering. |
| `gpu` | Force GPU; emit an actionable error if no usable adapter/device is available. |
| `cpu` | Force CPU; must work even when wgpu, Vulkan, Metal, or Direct3D GPU devices are unavailable. |

A **wgpu software adapter alone is not an acceptable CPU fallback**, because its availability depends on the environment. The CPU renderer must be independently usable.

Both backends should consume the **same scene/presentation commands**, use consistent fonts and color conventions, and produce equivalent visual output within a defined image-difference tolerance. No claim of pixel-perfect equivalence until measured.

## Planned CLI

The following commands describe the **intended interface** and will not work until implemented:

```bash
bunx rendrix render examples/intro.tsx --out out.mp4 --renderer auto
bunx rendrix render examples/intro.tsx --out out.mp4 --renderer gpu
bunx rendrix render examples/intro.tsx --out out.mp4 --renderer cpu
```

## First milestone

1. Render a single offscreen frame in **forced CPU mode**.
2. Render the same scene with GPU and compare output.
3. Feed frame data from Bun/React to a **persistent** Rust renderer process.
4. Produce 150 frames at 1280x720, 30 fps; verify a real 5-second MP4 with `ffprobe`.
5. Run CPU-mode integration tests on hardware-independent CI; GPU tests run only where a suitable device exists.
6. Benchmark rendering and encoding independently. Never invent speedup figures.

## Initial repository structure (planned)

```text
crates/
  rendrix-core/
  rendrix-render-cpu/
  rendrix-render-gpu/
  rendrix-cli/
packages/
  rendrix/
examples/
tests/
benchmarks/
docs/
```

## Development guidance

See [AGENTS.md](AGENTS.md) for coding agent instructions and [docs/render-backends.md](docs/render-backends.md) for backend selection and fallback invariants.

## Upstream references

- [Blitz](https://github.com/DioxusLabs/blitz)
- [AnyRender](https://github.com/DioxusLabs/anyrender)
- [Vello](https://github.com/linebender/vello)
- [Remotion documentation](https://www.remotion.dev/docs)

Rendrix aims to be an **independent implementation**, not a copy of Remotion source. Before publishing or packaging code, audit dependency licenses, notices, and compatibility with the project's chosen license.

## License

No open-source license selected yet. The repository is private while the architecture is being validated.
