$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
if (Test-Path -LiteralPath '.rendrix-benchmark.lock') { throw 'A benchmark is running; do not compile or validate concurrently.' }
function Invoke-Check([scriptblock] $Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "Validation failed: $Command" }
}
Invoke-Check { bun install --frozen-lockfile }
Invoke-Check { cargo fmt --check }
Invoke-Check { cargo check --locked }
$taskCpuGraph = cargo tree --locked --prefix none --edges normal
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect CPU dependency graph' }
if ($taskCpuGraph | Select-String '^(wgpu|ash |vello_gpu|vello )') { throw 'CPU graph unexpectedly contains a GPU API' }
Invoke-Check { cargo clippy --locked --all-targets -- -D warnings }
Invoke-Check { cargo test --locked }
if ($env:RENDRIX_TEST_JAPANESE_FONT) {
    Invoke-Check { cargo test --locked japanese_local_font -- --ignored }
}
Invoke-Check { cargo build --locked }
$env:RENDRIX_ENGINE = 'target/debug/rendrix-engine'
Invoke-Check { bun run typecheck }
Invoke-Check { bun test tests }
Invoke-Check { cargo check --locked --features gpu --all-targets }
Invoke-Check { cargo clippy --locked --features gpu --all-targets -- -D warnings }
Invoke-Check { cargo test --locked --features gpu }
if ($env:RENDRIX_HARDWARE_GPU -eq '1') {
    Invoke-Check { cargo test --locked --features gpu gpu_padded_readback -- --ignored }
}
Invoke-Check { cargo build --locked --features gpu }
$env:RENDRIX_GPU_ENGINE = 'target/debug/rendrix-engine'
Invoke-Check { bun test tests }
# Set RENDRIX_HARDWARE_GPU=1 explicitly to include hardware visual acceptance.
Invoke-Check { bun run rendrix doctor --engine target/debug/rendrix-engine }
Invoke-Check { & "$PSScriptRoot/cpu-isolation.ps1" -Engine target/debug/rendrix-engine.exe }
