# Runs the diagnostic on a real Windows AMD GPU. No GitHub Actions or uploads.
# CPU / Chromium / Remotion do not participate in this reproducibility test.
# Prerequisites: MSVC Rust toolchain, Bun, wgpu-compatible AMD driver.
param(
    [ValidateRange(2,64)][int]$Redraws = 20,
    [ValidateRange(0,8)][int]$Readbacks = 3,
    [ValidateRange(1,5)][int]$Instances = 3,
    [string]$OutputDirectory = "artifacts/gpu-stage-amd"
)
$ErrorActionPreference = "Stop"
# PS 7 may treat a nonzero native exit as terminating when this preference is
# enabled. GPU mismatches are expected diagnostic outcomes: preserve the JSON
# and continue across the full hardware matrix instead of exiting early.
$PSNativeCommandUseErrorActionPreference = $false
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $root
$originalBackend = $env:WGPU_BACKEND
$originalSoftware = $env:RENDRIX_ALLOW_SOFTWARE_GPU
$originalFailure = $env:RENDRIX_TEST_GPU_FAILURE
$originalFrameFailure = $env:RENDRIX_TEST_GPU_FRAME_FAILURE
$failed = $false
try {
    New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null

    # Generate the two historical capture frames, including the problem frame.
    & bun benchmarks/capture-gpu-gallery.ts --frame 105
    if ($LASTEXITCODE -ne 0) { throw "Gallery frame 105 capture failed" }
    & bun benchmarks/capture-gpu-gallery.ts --frame 149
    if ($LASTEXITCODE -ne 0) { throw "Gallery frame 149 capture failed" }

    # Compile once, then run both APIs/backend modes against the same binary.
    & cargo build --release --locked --features gpu --example gpu-stage-isolation
    if ($LASTEXITCODE -ne 0) { throw "GPU diagnostic build failed" }

    # A software adapter is not valid evidence for the hardware AMD bug.
    Remove-Item Env:RENDRIX_ALLOW_SOFTWARE_GPU -ErrorAction SilentlyContinue
    Remove-Item Env:RENDRIX_TEST_GPU_FAILURE -ErrorAction SilentlyContinue
    Remove-Item Env:RENDRIX_TEST_GPU_FRAME_FAILURE -ErrorAction SilentlyContinue

    $summaries = @()
    foreach ($api in @("dx12", "vulkan")) {
        $env:WGPU_BACKEND = $api
        foreach ($mode in @("gpu", "hybrid")) {
            foreach ($frame in @(105, 149)) {
                $filename = "$api-$mode-gallery-$frame.json"
                $report = Join-Path $OutputDirectory $filename
                Write-Host "GPU stage isolation: $api / $mode / frame $frame"
                & cargo run --release --locked --features gpu --example gpu-stage-isolation -- `
                    --html "artifacts/gpu-stage-captures/gallery-$frame.html" `
                    --width 1280 --height 720 --mode $mode `
                    --redraws $Redraws --readbacks $Readbacks `
                    --instances $Instances --report $report
                $processExit = $LASTEXITCODE
                if (Test-Path $report) {
                    $data = Get-Content -Raw -Path $report | ConvertFrom-Json
                    $hardware = @($data.outcomes | Where-Object { $_.diagnostic -and $_.diagnostic.hardware_adapter -ne $true }).Count -eq 0
                    $validBackend = @($data.outcomes | Where-Object { $_.diagnostic -and $_.diagnostic.adapter.backend -ine $api }).Count -eq 0
                    # PCI vendor 0x1002 (4098) is AMD; do not silently count
                    # some other vendor's hardware as an AMD acceptance run.
                    $amdVendor = @($data.outcomes | Where-Object { $_.diagnostic -and $_.diagnostic.adapter.vendor -ne 4098 }).Count -eq 0
                    $allReported = @($data.outcomes).Count -eq $Instances
                    $allSucceeded = @($data.outcomes | Where-Object { $_.error }).Count -eq 0
                    $pass = ($processExit -eq 0) -and (-not $data.strict_failure) -and $hardware -and $validBackend -and $amdVendor -and $allReported -and $allSucceeded
                    $summaries += [pscustomobject]@{
                        api = $api; mode = $mode; frame = $frame
                        report = $report; pass = $pass
                        hardware = $hardware; matching_backend = $validBackend; amd_vendor = $amdVendor
                        process_exit_code = $processExit
                    }
                    if (-not $pass) { $failed = $true }
                } else {
                    $failed = $true
                    $summaries += [pscustomobject]@{
                        api = $api; mode = $mode; frame = $frame
                        report = $report; pass = $false
                        error = "No diagnostic report, process exit $processExit"
                    }
                }
            }
        }
    }
    $summary = Join-Path $OutputDirectory "summary.json"
    $summaries | ConvertTo-Json -Depth 8 | Set-Content -Path $summary -Encoding UTF8
    Write-Host "Saved GPU stage summary to $summary"
    if ($failed) { throw "One or more GPU stage checks failed. Reports are preserved." }
} finally {
    if ($null -eq $originalBackend) { Remove-Item Env:WGPU_BACKEND -ErrorAction SilentlyContinue }
    else { $env:WGPU_BACKEND = $originalBackend }
    if ($null -eq $originalSoftware) { Remove-Item Env:RENDRIX_ALLOW_SOFTWARE_GPU -ErrorAction SilentlyContinue }
    else { $env:RENDRIX_ALLOW_SOFTWARE_GPU = $originalSoftware }
    if ($null -eq $originalFailure) { Remove-Item Env:RENDRIX_TEST_GPU_FAILURE -ErrorAction SilentlyContinue }
    else { $env:RENDRIX_TEST_GPU_FAILURE = $originalFailure }
    if ($null -eq $originalFrameFailure) { Remove-Item Env:RENDRIX_TEST_GPU_FRAME_FAILURE -ErrorAction SilentlyContinue }
    else { $env:RENDRIX_TEST_GPU_FRAME_FAILURE = $originalFrameFailure }
    Pop-Location
}
