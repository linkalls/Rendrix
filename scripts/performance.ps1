param(
    [ValidateSet('baseline','optimized','paired','diagnostics','remotion','workloads-gpu')]
    [string] $Stage = 'optimized',
    [string] $BaselineEngine
)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
if (Test-Path -LiteralPath 'artifacts/performance/pause-queue') {
    throw 'Benchmark queue paused at a stage boundary; remove artifacts/performance/pause-queue to resume.'
}
function Invoke-Benchmark([string] $Script) {
    & bun $Script
    if ($LASTEXITCODE -ne 0) { throw "Benchmark failed: $Script" }
}
# Build release and run validation BEFORE this script. The harnesses share a lock.
$env:WGPU_BACKEND = 'vulkan'
$env:RENDRIX_BENCH_RUNS = '5'
foreach ($key in @('RENDRIX_BENCH_QUICK','RENDRIX_BENCH_4K','RENDRIX_WORKLOAD','RENDRIX_BENCH_MODES','RENDRIX_GPU_TIMESTAMPS','RENDRIX_ENGINE')) {
    Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue
}
switch ($Stage) {
    { $_ -in 'baseline','optimized' } {
        if ($Stage -eq 'baseline') {
            if (!$BaselineEngine) { throw 'Pass -BaselineEngine with a release baseline executable' }
            $env:RENDRIX_ENGINE = $BaselineEngine
        }
        $label = if ($Stage -eq 'baseline') { 'before-reproduction' } else { 'after-stable' }
        $env:RENDRIX_BENCH_DIR = "artifacts/performance/$label"
        Invoke-Benchmark 'benchmarks/native.ts'
        $env:RENDRIX_BENCH_QUICK = '1'
        $env:RENDRIX_BENCH_MODES = 'cpu'
        foreach ($workload in @('typography','gallery','dashboard')) {
            $env:RENDRIX_WORKLOAD = $workload
            $env:RENDRIX_BENCH_DIR = "artifacts/performance/$label-$workload"
            Invoke-Benchmark 'benchmarks/native.ts'
        }
    }
    'paired' {
        if (!$BaselineEngine) { throw 'Pass -BaselineEngine' }
        $env:RENDRIX_BASELINE_ENGINE = $BaselineEngine
        Invoke-Benchmark 'benchmarks/paired-cpu.ts'
        Invoke-Benchmark 'benchmarks/paired-matrix.ts'
    }
    'workloads-gpu' {
        if (!$BaselineEngine) { throw 'Pass -BaselineEngine' }
        $env:RENDRIX_BENCH_QUICK = '1'
        $env:RENDRIX_BENCH_MODES = 'gpu,hybrid,auto'
        $env:RENDRIX_BENCH_RUNS = '3'
        foreach ($workload in @('typography','gallery','dashboard')) {
            $env:RENDRIX_WORKLOAD = $workload
            foreach ($version in @('before','after')) {
                $env:RENDRIX_ENGINE = if ($version -eq 'before') { $BaselineEngine } else { 'target/release/rendrix-engine' }
                $env:RENDRIX_BENCH_DIR = "artifacts/performance/$version-gpu-$workload"
                Invoke-Benchmark 'benchmarks/native.ts'
            }
        }
    }
    'diagnostics' {
        $env:RENDRIX_BENCH_QUICK = '1'
        $env:RENDRIX_BENCH_MODES = 'gpu,hybrid'
        $env:RENDRIX_BENCH_RUNS = '3'
        $env:WGPU_BACKEND = 'dx12'
        $env:RENDRIX_BENCH_DIR = 'artifacts/performance/dx12-stable'
        Invoke-Benchmark 'benchmarks/native.ts'
        $env:WGPU_BACKEND = 'vulkan'
        $env:RENDRIX_GPU_TIMESTAMPS = '1'
        $env:RENDRIX_BENCH_DIR = 'artifacts/performance/timestamps-stable'
        Invoke-Benchmark 'benchmarks/native.ts'
    }
    'remotion' {
        if (!$env:REMOTION_BROWSER) { throw 'Set REMOTION_BROWSER to an installed Chrome executable' }
        $env:RENDRIX_BENCH_RUNS = '3'
        $env:RENDRIX_BENCH_DIR = 'artifacts/performance/remotion-intro'
        Invoke-Benchmark 'benchmarks/remotion-matrix.ts'
        $env:RENDRIX_BENCH_QUICK = '1'
        foreach ($workload in @('typography','gallery','dashboard')) {
            $env:RENDRIX_WORKLOAD = $workload
            $env:RENDRIX_BENCH_DIR = "artifacts/performance/remotion-$workload"
            Invoke-Benchmark 'benchmarks/remotion-matrix.ts'
        }
    }
}
