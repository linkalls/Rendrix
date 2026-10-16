# Rendrix renderer backends: GPU and CPU

> Architecture decision: **both backends are first-class**. GPU is an acceleration path; it is not a prerequisite for rendering.

## Shared pipeline

```text
React/TSX (Bun)
  -> frame-specific serialized content / retained scene (later)
  -> Blitz DOM + style + layout
  -> blitz-paint / AnyRender PaintScene
  -> GPU renderer OR CPU renderer
  -> consistent RGBA frame buffers / export bridge
  -> FFmpeg encoding
```

Validate whether the current Blitz integration supports offscreen `ImageRenderer` and which AnyRender release versions match. Do not design against obsolete crate APIs.

## Candidate implementations

- **GPU:** a currently compatible AnyRender Vello/wgpu backend, using GPU render targets. Confirm headless texture rendering with an actual build. Driver/device discovery and feature checks must precede resource allocation.
- **CPU:** `anyrender_vello_cpu` backed by `vello_cpu`, providing native software rasterization, multithreading/SIMD where supported, and no wgpu dependency in the runtime execution path.
- **Alternative/fallback study:** `anyrender_skia` and `tiny-skia` if the Vello CPU integration is inadequate. Note that `tiny-skia` does not itself support text; any replacement must provide a text shaping and rasterization path.

## Backend state machine

```text
auto:
  TryGpuAdapter -> TryGpuDevice -> TryGpuRenderer
    -> GPU_READY
  on unavailable/unsupported/init failure -> CPU_READY

gpu:
  TryGpuAdapter -> TryGpuDevice -> TryGpuRenderer
    -> GPU_READY
  on failure -> ERROR (with adapter and platform diagnostics)

cpu:
  CPU_READY (do not call GPU adapter discovery)
```

When a device is lost during a render in auto mode, release GPU-specific resources, construct the CPU backend, and **replay the failed frame** from its deterministic scene state. Prior frames must remain valid and ordered. Treat this as a post-MVP feature; until implemented, stop with an explicit, accurate error.

Never describe a software Vulkan/D3D adapter as “native CPU backend” without verification.

## Public interface (planned)

```text
rendrix render INPUT --out FILE --renderer auto|gpu|cpu
```

The selected backend must be logged. A future `rendrix doctor` command can report usable adapters and CPU support.

## Visual consistency

- Keep explicit width, height, pixel format, alpha compositing and color-space conventions.
- Use the same font collection, text shaping, layout, image decoding and asset resolution for both backends.
- Render a set of reference scenes (solid fills, gradients, glyphs, transforms, opacity, clipping).
- Compare CPU and GPU frame PNG outputs using a documented numerical tolerance. Do not promise exact byte-for-byte matches.
- Validate FFmpeg's color conversion and verify output video dimensions, duration and frame count.

## Acceptance criteria for first MVP

1. `--renderer cpu` produces real images on a GPU-less environment.
2. `--renderer auto` falls back to CPU on simulated missing/failed GPU.
3. `--renderer gpu` fails with a useful message if GPU is unavailable.
4. CPU and GPU share their scene/layout path and pass visual regression tests within a stated tolerance.
5. Video export produces a verifiable MP4, not a placeholder.
6. No renderer is reported “finished” without compiled and executed integration tests.

## References

- https://github.com/DioxusLabs/blitz
- https://github.com/DioxusLabs/anyrender
- https://github.com/linebender/vello
- https://github.com/linebender/tiny-skia
- https://docs.rs/wgpu/latest/wgpu/type.RequestAdapterOptions.html
