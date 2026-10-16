# MVP validation

See [benchmarks](benchmarks.md) for measured timing. All commands run from the repository root with FFmpeg 7.1.5, Bun 1.4.3 and rustc 1.99.1 on Debian 13 x86_64.

## Executed checks

- CPU-only and GPU-feature builds; formatting, `cargo check`, clippy with warnings denied, Rust unit tests and Bun typecheck.
- Rust unit tests exercise CPU selection without invoking the GPU closure, auto fallback and explicit-mode errors for adapter/device/pipeline failures, actual text/rectangle/opacity pixels, deterministic frames, local PNG loading, missing assets, and repeated image frames across the cache eviction interval.
- Bun tests evaluate frame hooks/SSR, clamped interpolation and invalid configurations. Process tests export actual H.264 files through CPU/auto and reject missing/misordered frames without publishing partial videos.
- Forced CPU with an invalid Vulkan driver path successfully exports 150 frames. The default Cargo dependency graph contains no wgpu, ash, compute Vello or vello_gpu package. A main-process `strace -e openat` shows no GPU-driver, ICD or /dev/dri opens. FFmpeg is a separate child executable; the distro FFmpeg has optional shared libraries unrelated to Rendrix rasterization.
- ffprobe verifies the actual 1280×720, 30/1 fps, 150-frame, five-second H.264/yuv420p MP4. Each successful export performs this verification itself.
- GPU/hybrid hardware test: **SKIPPED (no hardware adapter)**. Explicit GPU construction returns diagnostics and rejects the discovered software adapter. Do not count this as a passing hardware integration test.
- Software Vulkan shader QA: both compute and hybrid execute with Mesa llvmpipe 25.0.7, LLVM 19.1.7. This tests shader execution, offscreen target creation, image upload and readback, not hardware acceleration. Both software-adapter paths also completed and verified a full 150-frame 1280×720 MP4.

## Software-adapter comparison

One shared 640×360 command scene covers gradient, text, PNG, opacity, clipping, rounded corners and rotation. Tolerances: RGB MAE ≤2/255; at most 2% of pixels having any channel error >16/255.

| Backend (software Vulkan) | RGB MAE, 0–255 | Pixels over 16 | Max channel error |
| --- | ---: | ---: | ---: |
| Vello compute | 0.146347 | 0.003472% | 23 |
| Vello hybrid | 0.055188 | 0% | 13 |

Both meet this fixture's threshold. These numbers are not evidence about all HTML/CSS or GPU hardware. The fixture writes PNGs for inspection in `artifacts/compare/`.

## Reproduce optional GPU checks

On actual hardware:

```bash
cargo build --features gpu
cargo run --features gpu --example compare
bun run render examples/intro.tsx --renderer cpu --engine target/debug/rendrix-engine --out artifacts/forced-cpu.mp4
```

To test shaders without GPU hardware, install a Mesa software Vulkan driver, point `VK_DRIVER_FILES` at its `lvp_icd.json` if needed, and explicitly allow test-only software adapters:

```bash
RENDRIX_ALLOW_SOFTWARE_GPU=1 cargo run --features gpu --example compare
RENDRIX_ALLOW_SOFTWARE_GPU=1 RENDRIX_ENGINE=target/debug/rendrix-engine python3 tests/backend-policy.py
```

The latter executes 12 real processes, testing `auto`, `cpu`, `gpu` and `hybrid` against injected adapter/device/renderer failures. Device/renderer injection requires a usable adapter (hardware or explicitly enabled software). On the development host all 12 cases pass. CPU still succeeds with GPU injection enabled and never invokes discovery. Software rendering is labeled `gpu-software-test` / `hybrid-software-test`.

## Scope still open

Hardware-backed CPU selection and backend equivalence need a hardware host. Mid-render GPU device-loss recovery is not implemented: a render/readback error aborts export, removes the partial MP4, and reports that automatic recovery is unavailable. CSS filters, transparent exports, broad script/font coverage, browser API compatibility, effects, audio and video inputs are outside the verified MVP.

CI definitions are added but the remote Actions result is separate from these locally executed checks. GPU build-only CI does not claim GPU execution passed.
