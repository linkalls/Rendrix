# MVP validation

## Windows native validation, 2026-10-16

Host: Windows 11 Home 10.0.26300, AMD Ryzen 7 8840HS (8 cores/16 threads), 15.3 GiB visible RAM. GPU reports **AMD Radeon TM Graphics**, PCI vendor 0x1002/device 0x1900 (integrated), Windows driver 32.0.31041.1004; Vulkan driver reports 26.8.1 (LLPC). WMI's 512 MiB AdapterRAM value is not a measurement of available shared GPU memory. Rust 1.92.0 MSVC, Bun 1.4.2, FFmpeg/ffprobe N-118281-gb76053d8bf-20250111.

CPU-only `cargo check --locked`, clippy with warnings denied, and all four Rust unit tests pass. The normal CPU dependency graph contains no wgpu/ash/Vello GPU crates. GPU-feature check (all targets), clippy (all targets, warnings denied), and all four unit tests pass too. Bun typecheck uses Bun explicitly to run TypeScript. Windows process tests pass for actual MP4, Unicode/space paths, file URL input and relative PNG loading, output replacement, incomplete/misordered input, existing-output preservation and React failure cleanup.

The GPU-feature binary passes all 12 combinations of injected adapter/device/renderer failures and cpu/auto/gpu/hybrid modes. Forced CPU never invokes the GPU closure; auto reports CPU on initialization failures; explicit GPU modes return errors. GPU/software classification excludes Microsoft's CPU adapter and unknown/virtual adapters from hardware selection. No real hardware device-loss event was induced; runtime recovery remains unimplemented.

Physical GPU visual comparison, shared 640×360 fixture (CPU vs each backend):

| API | Backend | RGB MAE / 255 | Fraction of pixels over 16 | Maximum channel error |
| --- | --- | ---: | ---: | ---: |
| DX12 | Compute | 0.145718 | 0.0000347222 | 23 |
| DX12 | Hybrid | 0.069750 | 0 | 13 |
| Vulkan | Compute | 0.142376 | 0.0000347222 | 23 |
| Vulkan | Hybrid | 0.069750 | 0 | 13 |

All meet the existing MAE ≤2 and changed-fraction ≤0.02 thresholds. The PNGs are in `artifacts/compare/`; the latest API run overwrites them. Hardware success is based on integrated adapter metadata and actual render/readback, not software shader execution.

Actual 1280×720, 30fps, 150-frame/five-second CPU, Compute and Hybrid MP4s have passed in-engine ffprobe verification at `artifacts/windows-cpu.mp4`, `artifacts/windows-gpu.mp4`, `artifacts/windows-hybrid.mp4`. These first debug exports overlapped compilation and are **not performance measurements**. Subsequent release measurements are recorded separately in [benchmarks](benchmarks.md).

FFmpeg lists all four candidate encoders; real 128×128 encode probes pass for libx264 and h264_amf and fail for h264_nvenc/h264_qsv on this host. Hardware encoder probe success is only for the tested format/size; final output is still checked by ffprobe. No zero-copy interop is implemented.

Run `powershell -File scripts/validate.ps1` locally. No GitHub Actions workflow was added, edited, triggered or relied upon for this work. Existing Linux-era workflow files and historical results below are retained as history.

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
