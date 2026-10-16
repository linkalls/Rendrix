# Codex working rules for Rendrix

## Mission
Implement an independent, browserless Rust-native video renderer whose React/TSX authoring environment uses Bun. Rendering must work both with a suitable GPU and on CPU-only systems.

## Non-negotiables
- Bun is the JavaScript runtime/package manager. Do not introduce Node.js as the project runtime or use npm scripts as the preferred commands.
- `--renderer cpu` must render without initializing wgpu or requiring Vulkan, Direct3D, Metal, or a GPU device.
- `--renderer auto` must attempt hardware GPU, then fall back to a real native CPU renderer if unavailable, unsupported, or GPU initialization fails.
- `--renderer gpu` must fail clearly if GPU rendering is unavailable. Never silently report GPU while rendering on CPU.
- Use one shared scene/layout pipeline where possible; start by checking Blitz + blitz-paint + AnyRender compatibility.
- Investigate `anyrender_vello_cpu` / `vello_cpu` for CPU and current AnyRender GPU backends. Pin compatible release lines after verification. Do not assume example code applies to the installed crate versions.
- Detect FFmpeg availability, surface informative errors, and verify MP4 outputs with ffprobe.
- Maintain deterministic frame order and timestamps. Never hide incomplete work behind dummy MP4 files or no-op renderer stubs.
- Make no performance claims without reproducible benchmark results. Check visual differences between CPU and GPU backends.
- Do not copy Remotion implementation code; follow license requirements for every dependency.
- Do not publish this private repository, push to third-party remotes, change repository visibility, or deploy releases without explicit user approval.

## Implementation order
1. Investigate crates and write a short design decision record.
2. Implement CPU-only offscreen render of a rectangle and text.
3. Implement GPU offscreen render of the same scene.
4. Implement backend selector and CPU fallback tests.
5. Add Bun/React frame data integration.
6. Build 150-frame 1280x720 30fps MP4 with FFmpeg; verify frames, duration, and dimensions.
7. Benchmark separately: JS, layout, rasterization, transfer, encoding and end-to-end.

## Tests
- Rust: `cargo fmt --check`, `cargo check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`.
- Bun: `bun test`; run TypeScript typecheck with the configured tool.
- Always test forced CPU on a machine that has a GPU, to ensure CPU was genuinely selected.
- Include CPU-only CI and mark unavailable GPU integration tests as skipped, not successful.
- Keep README and docs synchronized with verified behavior. Use “planned” for features not implemented.
