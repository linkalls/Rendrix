# GPU compute pixel divergence — stage isolation harness

**Status:** diagnostic instrumentation implemented; AMD Radeon DX12/Vulkan
hardware results are not yet measured in this branch. Existing observations
(`docs/production-readiness.md`, `docs/production-evidence/gpu-fixed-105.json`)
show that identical AnyRender commands sometimes yield a one-level output
channel difference on Vello compute but not on the tested CPU/hybrid paths.
They **do not** establish which internal shader/driver stage is responsible.

## Why this experiment is different

The stage-isolation harness captures one gallery frame as **real render HTML**,
resolves it to exactly one Blitz/AnyRender recording, and clones that recording
into several fresh GPU backend instances. There is no React evaluation,
changing DOM/layout, audio or MP4/FFmpeg in the experimental loop.

For each GPU draw, it records:

1. Vello **compute encoding core stream** fingerprint (path/draw tags, data,
   transforms, style and counters). This is collected after AnyRender→Vello
   conversion, before Vello GPU submission. The FNV64 token is reproducible,
   but is not cryptographic and does **not** include late-bound resource bytes
   (glyph/font/image/gradient payloads). Counts of those resources are included.
   The hybrid backend reports `null` because it uses a distinct renderer.
2. The full RGBA result, its FNV64 diagnostic token, and **byte-exact**
   difference against the first draw. On mismatch, report the first pixel,
   channel, values, differing byte/pixel counts and bounding rectangle.
3. Repeated `copy_texture_to_buffer` of the **same, already-rendered GPU
   texture**, without executing any new Vello rendering. Byte-exact comparison
   to its original readback isolates whether differences can arise without a
   redraw. GPU queue synchronization and mapped-buffer lifetime are preserved.

This is deliberately an investigation, **not a fix by averaging, clamping,
rerendering until success, or quietly tolerating a one-level difference**.

## Windows AMD acceptance matrix

From the repository root, using the original AMD PC with Bun, Rust/MSVC and
updated graphics drivers installed:

```powershell
bun install --frozen-lockfile
./scripts/gpu-stage-amd.ps1 -Redraws 20 -Readbacks 3 -Instances 3
```

The script captures Gallery frames **105** (historical failing case) and **149**
(control), builds one release binary, then tests compute and hybrid on both
DX12 and Vulkan (8 combinations). It does not allow software adapters to count
as hardware evidence. It preserves per-mode JSON under
`artifacts/gpu-stage-amd/` even on a failing test and produces a summary.
Captured assets and reports stay local; the script does not upload or publish.
It does not automatically merge a PR.

## Manual single-run reproduction

```powershell
bun benchmarks/capture-gpu-gallery.ts --frame 105
cargo build --release --locked --features gpu --example gpu-stage-isolation
$env:WGPU_BACKEND = 'vulkan'
cargo run --release --locked --features gpu --example gpu-stage-isolation -- --html artifacts/gpu-stage-captures/gallery-105.html --width 1280 --height 720 --mode gpu --redraws 20 --readbacks 3 --instances 3 --report artifacts/gpu-stage-captures/vulkan-105.json
Remove-Item Env:WGPU_BACKEND
```

The example exits **nonzero** on mismatches or failed GPU instance creation,
but writes the report before returning failure. An adapter absence is a
meaningful hardware blocker, never a passing GPU test. The JSON report includes
adapter name, vendor, driver, API, actual backend and count of mismatches.

## How to interpret the result

| Evidence | Most useful next investigation |
| --- | --- |
| Same-texture readbacks change without redraw | Texture state, GPU queue/copy synchronization, staging buffer mapping or CPU unpack |
| Same-texture readbacks stable, but core Vello streams differ | AnyRender→Vello command conversion or its transient state |
| Same-texture readbacks and Vello core streams stable, but full redraws differ | Vello GPU raster/shader/driver execution **or unhashed late-bound resources** |
| No differences in a finite run | Only this configuration reproduced cleanly; **not a universal fix** |

**Important:** the core encoding digest excludes some Vello resource payloads,
so it cannot prove the entire converted scene identical. Similarly, same-
texture readback agreement does not prove the GPU's raster result is correct.
A future step can add shader-intermediate buffer captures or a Vello upstream
minimal reproduction after this matrix identifies the earliest observable
boundary. The existing opt-in strict export guard
`RENDRIX_GPU_VERIFY_REPLAYS=3` remains unchanged and fail-closed.

## Other validation

`cargo test --locked -p rendrix-engine --lib` tests the exact byte comparator,
including 1-LSB channel differences, alpha, buffer sizes and dimensions. GPU
feature builds and Clippy validate the tool paths but cannot substitute for
AMD physical execution. No GPU speedup or bugfix is claimed solely on the basis
of a successful compile.

## Initial validation (2026-11-15, not AMD hardware)

- Bun gallery capture: frames 105 and 149 generated successfully, with local
  assets and deterministic captured HTML SHA-256.
- Rust `cargo check --locked -p rendrix-engine --features gpu --all-targets`
  and GPU-feature Clippy `-D warnings`: passed.
- Rust GPU-feature library tests: **18 passed / 2 hardware/font-dependent
  ignored / 0 failed**; exact 1-LSB comparator tests passed.
- On an Intel Celeron J4125 host using Mesa llvmpipe (a **CPU software Vulkan
  adapter**, not AMD hardware), the hybrid diagnostic completed 2 redraws with
  1 extra same-texture readback per draw and found no difference. This is a
  smoke test of the reporting/copy path, **not** evidence of hardware GPU
  correctness or the original intermittent defect being resolved.
- On the same software adapter, Vello compute initialization failed shader
  validation because `vello.flatten` required
  `SHADER_FLOAT16_IN_FLOAT32`. The diagnostic correctly generated a JSON
  failure report and exited nonzero. This is a **separate initialization
  issue**; do not equate it with the original AMD single-level pixel change.

The physical AMD Windows DX12/Vulkan matrix **has not yet run**, because the
original PC was not reachable from this validation session. No shader or
driver change is being advertised as a root-cause fix.
- Bun typecheck and base unit tests passed. With the CPU debug engine built,
  the full integration suite **passed on rerun: 29 pass / 3 GPU skips / 0 fail**
  (212 assertions, including real MP4/media/audio/plugin/cancellation).
  An earlier full-suite run had one transient Linux cancellation check failure:
  the encoder PID still appeared present immediately after cancellation; the
  same test passed on isolated rerun and in the next full suite. This is
  recorded as an unresolved test/process-reaping flake, not GPU evidence.
