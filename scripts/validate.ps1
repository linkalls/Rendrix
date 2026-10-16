$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
function Invoke-Check([scriptblock] $Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "Validation failed: $Command" }
}
Invoke-Check { bun install --frozen-lockfile }
Invoke-Check { cargo fmt --check }
Invoke-Check { cargo check --locked }
Invoke-Check { cargo clippy --locked --all-targets -- -D warnings }
Invoke-Check { cargo test --locked }
Invoke-Check { cargo build --locked }
$env:RENDRIX_ENGINE = 'target/debug/rendrix-engine'
Invoke-Check { bun run typecheck }
Invoke-Check { bun test tests }
Invoke-Check { cargo check --locked --features gpu --all-targets }
Invoke-Check { cargo clippy --locked --features gpu --all-targets -- -D warnings }
Invoke-Check { cargo test --locked --features gpu }
Invoke-Check { cargo build --locked --features gpu }
$env:RENDRIX_GPU_ENGINE = 'target/debug/rendrix-engine'
Invoke-Check { bun test tests }
# Set RENDRIX_HARDWARE_GPU=1 explicitly to include hardware visual acceptance.
Invoke-Check { bun run rendrix doctor --engine target/debug/rendrix-engine }
