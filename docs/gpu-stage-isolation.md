# GPU pixel reproducibility

The [original PR #5](https://github.com/linkalls/Rendrix/pull/5) investigated intermittent one-level RGBA channel differences on AMD Radeon. The example records one Blitz/AnyRender scene and replays it on fresh Vello backends. Each instance compares full RGBA bytes between redraws and between copies of the same rendered texture. For compute, it also fingerprints the core Vello streams before submission. The report records the first differing pixel and channel, maximum channel delta, bounding box, adapter and driver.

| Observation | Next area to inspect |
| --- | --- |
| Copies of the same texture differ | Texture state, queue synchronization, staging map or row unpacking |
| Vello core encoding fingerprints differ | AnyRender-to-Vello conversion and mutable scene state |
| Redraw pixels differ with stable copies and core encoding | Rasterization, driver, or image, font and gradient payloads outside the core fingerprint |
| Raw pixels agree but encoded output differs | FFmpeg input, color conversion, encoder or mux. Compare decoded frames and PTS in a separate export. |

The probe measures repeatability within each instance. Compute fingerprints cover the core streams and exclude late-bound resource payloads. Hybrid reports no core encoding fingerprint. React, FFmpeg, audio and MP4 run outside the experiment. The example returns a failing exit status for observed discrepancies or a failed GPU instance and writes the JSON report for both outcomes.

## Reproduce locally

```sh
bun install --frozen-lockfile
bun benchmarks/capture-gpu-gallery.ts --frame 105
cargo build --locked --features gpu --example gpu-stage-isolation
WGPU_BACKEND=vulkan cargo run --locked --features gpu --example gpu-stage-isolation -- \
  --html artifacts/gpu-stage-captures/gallery-105.html --time 3.5 \
  --width 1280 --height 720 --mode gpu --redraws 20 --readbacks 3 --instances 3 \
  --report artifacts/gpu-stage-captures/vulkan-gpu-105.json
```

Use `RENDRIX_ALLOW_SOFTWARE_GPU=1` with a software Vulkan ICD for a software run. On a physical AMD system, leave that option unset, confirm the report lists vendor 4098 and a hardware adapter, and repeat with compute and hybrid for frames 105 and 149. Set `--time` to the frame divided by 30. In PowerShell set `$env:WGPU_BACKEND` to `dx12` and `vulkan` in separate runs. The Windows and physical AMD runs remain pending.

## Software Vulkan validation

On Linux x86_64, Mesa llvmpipe 25.0.7 with LLVM 19.1.7 ran both backends on gallery frames 105 and 149 at 1280×720. Each of the four cases used two instances, six redraws per instance and two extra reads per draw. Across 48 draws and 96 extra reads, the per-instance byte comparisons reported zero differences. Both compute cases also reported zero Vello core encoding differences. A run with no Vulkan ICD failed and retained its adapter error in JSON. The software results leave the AMD hardware cause open.
