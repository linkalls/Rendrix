# Remotion compatibility

Reference target is the public Remotion 4.0.547 release. Rendrix's scoped Bun facade is activated with `--remotion-entry`. For project assessment, run `bun scripts/check-remotion.ts /path/to/project` to emit JSON lines with file, line, API and migration guidance. It inspects static imports, literal dynamic imports, and selected JSX tags. Property calls, plugin-generated code and runtime CSS behavior require separate review.

| API or feature | Rendrix support and migration |
| --- | --- |
| Composition, Folder, registerRoot | Scoped façade supports named composition discovery and registration. [Composition](https://www.remotion.dev/docs/composition), [Folder](https://www.remotion.dev/docs/folder), [registerRoot](https://www.remotion.dev/docs/register-root) |
| calculateMetadata | Local asynchronous metadata and props selection. Check the supported callback inputs and result fields in the current Rendrix API. [calculateMetadata](https://www.remotion.dev/docs/calculate-metadata) |
| Sequence, Freeze | Mapped. Check layout, trimBefore and Freeze's local-frame behavior. Browser premounting and lifecycle behavior are outside the facade. [Sequence](https://www.remotion.dev/docs/sequence), [Freeze](https://www.remotion.dev/docs/freeze) |
| Series, Loop | Rendrix exports native implementations; migrate imports and use `Series.Item`. Remotion's compound API and extra props require adaptation. [Series](https://www.remotion.dev/docs/series), [Loop](https://www.remotion.dev/docs/loop) |
| interpolate, spring, Easing | Basic functions mapped. Rendrix clamps interpolation endpoints and implements a subset of easing/spring options; compare frame outputs. [interpolate](https://www.remotion.dev/docs/interpolate), [spring](https://www.remotion.dev/docs/spring), [Easing](https://www.remotion.dev/docs/easing) |
| staticFile, Img, external assets | Local public-directory assets through `staticFile`. `Img` maps to an image element. External assets need local preprocessing. [staticFile](https://www.remotion.dev/docs/staticfile), [Img](https://www.remotion.dev/docs/img) |
| Audio | Scoped local sources, mute, volume and frame-based trim. Normal playback speed; loop and browser-specific props are outside this subset. [Audio](https://www.remotion.dev/docs/html5-audio) |
| Video, OffthreadVideo | Scoped local sources, inline style and frame-based trim with explicit `muted={true}`. Positive playback rates within the native rational range. Looping requires an explicit trim end within the source. Add an AudioClip separately to include sound. [Video](https://www.remotion.dev/docs/video), [OffthreadVideo](https://www.remotion.dev/docs/offthreadvideo) |
| @remotion/media | Adapter pending. Use Rendrix `VideoClip` and `AudioClip` for local video and sound. [Media](https://www.remotion.dev/docs/media) |
| @remotion/transitions | Migrate to overlapping Sequences and native Transition wrappers. [Transitions](https://www.remotion.dev/docs/transitions) |
| @remotion/captions | Use native parseSrt and Captions for simple timed text. Remotion caption objects and pagination require adaptation. [Captions](https://www.remotion.dev/docs/captions) |
| @remotion/player | Persistent native PNG preview and optional browser canvas player under Rendrix APIs. Media playback, controls and events need integration. [Player](https://www.remotion.dev/docs/player/player) |
| CSS imports, Tailwind, SVG | Native layout accepts supported CSS in authored markup. CSS bundling and Tailwind are outside the facade. SVG feature coverage needs pixel validation. [Tailwind](https://www.remotion.dev/docs/tailwind) |
| Canvas, WebGL and browser APIs | Use precalculated assets or CSS/SVG features supported by native rasterization. Browser canvas may display preview PNGs. [Canvas](https://www.remotion.dev/docs/three-canvas) |

The existing scoped façade lives in `packages/rendrix/src/remotion-entry.ts`. Its integration tests cover entry selection, metadata, local asset resolution, supported timing wrappers and still/preview parity. An independent compatibility package remains planned.
