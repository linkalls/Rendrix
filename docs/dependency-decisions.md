# Dependency decision record (2026-10-16)

Issue [#1](https://github.com/linkalls/Rendrix/issues/1) is the acceptance baseline.
The initial repository contained documentation only. No existing implementation was replaced.

## Official source review

Reviewed the official manifests, licenses, offscreen examples and backend sources:

- [Blitz](https://github.com/DioxusLabs/blitz/tree/e72650a6e67941852fddf025295cfee30c39ea32): `examples/screenshot.rs`, `DocumentConfig`, `blitz-paint::paint_scene`.
- [AnyRender](https://github.com/DioxusLabs/anyrender/tree/870407d142a2cd38ea6404717c6d68dceeeb91d6): `ImageRenderer`, `recording::Scene`, `PaintScene::append_scene`, CPU image renderer, Vello image renderer, hybrid scene/window renderer, wgpu buffer readback.
- [Vello](https://github.com/linebender/vello/tree/9cbe466bded9fff6cf7c1dd74246e95fe74f33c0): current repository contains sparse-strip CPU/GPU crates. The compatible compute Vello release is a separate published crate. Do not substitute main-branch APIs for release APIs.

Use crates.io releases, not these local clones or unpinned git dependencies. Cargo.lock records the complete resolved graph. Verified APIs against downloaded release sources as well as the repositories.

The subsequent performance work vendors the exact published `blitz-dom`
0.3.0-beta.3 source with scoped profiling, bounded immutable resources and stable
raster IDs. The release line and other Blitz/AnyRender versions remain pinned.
See [patch provenance](../vendor/blitz-dom/RENDRIX.md) and
[performance decisions](performance-decisions.md); upstream MIT/Apache and Mozilla
MPL notices/texts are retained with the source. No new resolved dependency is added.

| Dependency | Release line | License |
| --- | --- | --- |
| blitz-dom/html/paint/traits | =0.3.0-beta.3 | MIT OR Apache-2.0 |
| anyrender | =0.14.0 | MIT OR Apache-2.0 |
| anyrender_vello_cpu | =0.18.0 | MIT OR Apache-2.0 |
| vello_cpu | 0.3.0 (transitive) | Apache-2.0 OR MIT |
| anyrender_vello | =0.15.0 | MIT OR Apache-2.0 |
| vello (compute) | 0.11.0 | Apache-2.0 OR MIT |
| anyrender_vello_hybrid | =0.11.0 | MIT OR Apache-2.0 |
| vello_gpu (hybrid) | 0.3.0 | Apache-2.0 OR MIT |
| wgpu / wgpu_context | 30.0.1 / =0.10.0 | MIT OR Apache-2.0 |
| Stylo | 0.22.0 | MPL-2.0 |
| React / react-dom | 19.2.4 | MIT |
| Bun | 1.4.3 tested | MIT (runtime includes separately licensed components) |
| Roboto font | bundled from AnyRender assets | Apache-2.0; see assets/Roboto-LICENSE.txt |

The CPU graph has no wgpu, Vulkan, window system, browser or GPU backend dependency. The optional `gpu` Cargo feature adds both GPU renderers. All modes use Blitz layout, Parley shaping, the same fixed Roboto collection, and an AnyRender recording scene. GPU paths replay the exact same recording, including images and glyph runs.

AnyRender's compute `ImageRenderer` constructs its own device and panics on failure. Rendrix instead selects an adapter, rejects CPU/software adapters by default, requests a device with errors propagated, builds offscreen targets and uses the public VelloScenePainter. The hybrid backend currently exposes no offscreen ImageRenderer; Rendrix connects its public scene painter to vello_gpu and a readback target. wgpu 30 uses ErrorScopeGuard::pop(), not Device::pop_error_scope().

CPU is independently compiled and tested first. GPU initialization includes an empty render/readback before selection succeeds. Runtime GPU errors stop the export; automatic replay after device loss is reserved for phase 2.

## Windows native decision (2026-10-16)

Retain the verified, locked Blitz/AnyRender/Vello/wgpu release lines; the existing shared recording scene works on MSVC Rust 1.92.0, including GPU features. Do not replace layout or adopt a custom reconciler for Windows support. Windows adapter ordering prefers DX12 while respecting `WGPU_BACKEND`; Vulkan is tested separately. Only integrated/discrete adapters count as physical hardware; other adapters require the explicit software QA override.

Keep `std::fs::rename` after closing FFmpeg and verifying its temporary output. Rust's Windows implementation replaces existing files; deleting the destination first would unnecessarily risk losing a valid previous video. Report a useful error if another application prevents replacement. See [Rust rename documentation](https://doc.rust-lang.org/std/fs/fn.rename.html).

Probe hardware encoders independently of renderer selection. A compiled FFmpeg encoder name is insufficient, so use an actual 128×128 encode probe. Retain libx264 as the default and apply CRF/preset only to x264. There is no GPU texture sharing with FFmpeg. Bun explicitly snapshots `process.env` for the Rust subprocess: on this Bun 1.4.2 Windows host, implicit environment inheritance missed a changed failure-injection variable, reproduced by the integration test.

Native font registration is retained in the per-export Parley collection and cloned into each frame document. This fixes the tested Japanese TTC use case without replacing Blitz or copying OS fonts into the repository. The CSS `@font-face` TTC route still produced missing glyphs, even with an explicit format hint, and is documented as a limitation. `skrifa =0.44.0` is now a direct **dev-only** dependency for the font coverage diagnostic, with default features disabled; it reuses the already locked transitive release and introduces no new resolved crate.

All checks run locally. Existing GitHub Actions definitions are untouched and no workflow is dispatched. No dependency release lines, remote visibility, remotes, or publishing settings are changed.

## Licensing boundaries

No project open-source license has been selected. Third-party code retains its licenses. A resolved Rust inventory is in [dependency-licenses.json](dependency-licenses.json); this is metadata, not a replacement for upstream license texts. Stylo's MPL obligations apply when distributing its covered files. FFmpeg is an external executable; the tested Debian build enables GPL and libx264. Distribution of FFmpeg must respect that build's licenses. Rendrix does not bundle FFmpeg.

Remotion is an optional development benchmark dependency under its own [license](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md), including company license conditions. Its code is not copied into Rendrix. Check the applicable Remotion license before running/distributing benchmark dependencies in your organization. Production rendering does not import Remotion or launch a browser.

## SVG path metrics for scoped entries

Rendrix uses [svg-pathdata 8.0.0](https://github.com/nfroidure/svg-pathdata) (MIT) for SVG syntax and [svg-path-properties 2.0.2](https://github.com/rveciana/svg-path-properties) for browser-independent length and point estimates. Both are pinned with integrity hashes in `bun.lock` and have no runtime dependencies. The latter release ships a MIT license text even though its npm manifest says ISC; retain the shipped notice. No package files are vendored. Pinned `@remotion/paths` is used only as a development reference, not in the native runtime. The render adapter rebases imports to its own module; it does not load the Remotion path implementation.
