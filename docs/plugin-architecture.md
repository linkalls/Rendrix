# Rendrix composable plugin boundary (experimental)

## Separation of concerns

Rendrix Core is the independent, browserless native Rust CPU/GPU renderer.
Bun + React/TSX supplies frames, and the native engine encodes video through
FFmpeg. Plugin hooks are **outside** Rust: optional application-level processing
before and during a render. They do not depend on an interactive browser and
cannot change native rasterization or GPU shaders.

Current independent capabilities (video, audio, SRT, timeline) remain in the
workspace until they can be extracted without changing input semantics. This
change introduces a versionable boundary; it does **not** claim those packages
are already separated, nor that Remotion compatibility is complete.

## Authoring

A composition can export `plugins` alongside its default component and config:

```tsx
import { useCurrentFrame, type RendrixPlugin } from "rendrix";

export const config = { width: 640, height: 360, fps: 30, durationInFrames: 90 };

export const plugins: RendrixPlugin[] = [{
  name: "demo/overlay",
  setup(context) {
    // Called once before the native process starts.
    console.error("Rendering", context.endFrame - context.startFrame, "frames");
  },
  transformFrame(frame) {
    // Explicit per-frame cost; omitted entirely when no plugin requests it.
    return {
      html: frame.html.replace("</body>",
        '<div style="position:absolute;bottom:8px;right:8px">demo</div></body>'),
    };
  },
  teardown() {
    // Called on success, error and cancellation.
  },
}];

export default function Video() {
  return <div>Frame {useCurrentFrame()}</div>;
}
```

Run locally with:

```sh
bun run render examples/plugin-overlay.tsx --renderer cpu --out artifacts/plugin-overlay.mp4
```

For programmatic invocation, `render({ input, out, plugins: [...] })` adds
request-local plugins after any composition-exported plugins. Names must be
unique. Hooks run in registration order; teardown runs in reverse order.
A plugin patch may change only HTML and audio declarations, never frame timing.
The input's `--start` and `--end` ranges preserve composition-frame numbering.
Plugin setup errors roll back setup resources, including the failing plugin.

## Performance contract and limits

- **Zero plugin case:** there is no plugin frame callback or async plugin dispatch.
- **Setup-only plugins:** setup runs once per export, not once per frame.
- **Frame transformers:** explicitly opt into a per-frame asynchronous JS
  boundary. Measure `plugin_ms` separately from `js_ms`; the latter remains
  the React SSR/frame authoring time.
- CPU and GPU receive identical transformed frame payloads. Native render
  performance has not been improved or re-benchmarked by this API change.
- All plug-ins are **trusted local Bun code**. There is no permissions sandbox
  or stable Rust dynamic library ABI. Do not execute third-party plugins that
  you have not reviewed.
- Hook failure aborts export through the existing native-process teardown.
  Plugin teardown occurs after native process/FFmpeg cleanup. If post-processing
  must modify the final MP4, it should be implemented as a separate explicit
  command, not as an opaque mutation inside teardown.

## Planned extension boundaries (not implemented)

- Separate optional `@rendrix/media`, `@rendrix/timeline`,
  `@rendrix/captions` and `@rendrix/compat-remotion` packages.
- Typed native filter ABI built on stable RGBA/scene stages, with explicit
  capabilities, CPU/GPU parity and deterministic fallback policies.
- Persistent bounded native render sessions, retained layout, incremental DOM
  updates, command reuse and optional hardware encoder zero-copy paths.
  Each requires independent visual, resource and end-to-end benchmarks.
- Configuration schema/JSON adapters and custom editor UIs as external modules.

The current GPU gallery repeatability issue remains open; CPU is the validated
production path. Any future optimization must preserve forced CPU independence,
frame timestamps, output checks and cancellation/cleanup guarantees.
