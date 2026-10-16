param([string] $Engine = 'target/release/rendrix-engine.exe')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$taskOutput = Join-Path (Get-Location) 'artifacts/cpu-isolation.mp4'
$taskStart = [System.Diagnostics.ProcessStartInfo]::new((Resolve-Path -LiteralPath $Engine).Path)
$taskStart.UseShellExecute = $false
$taskStart.CreateNoWindow = $true
$taskStart.RedirectStandardInput = $true
$taskStart.RedirectStandardOutput = $true
$taskStart.RedirectStandardError = $true
$taskStart.EnvironmentVariables['RENDRIX_TEST_GPU_FAILURE'] = 'adapter'
$taskStart.EnvironmentVariables['VK_DRIVER_FILES'] = 'C:\nonexistent-rendrix-driver.json'
$taskProcess = [System.Diagnostics.Process]::new()
$taskProcess.StartInfo = $taskStart
try {
    if (-not $taskProcess.Start()) { throw 'Could not start engine' }
    # Console process is waiting for its first configuration line. Record imports
    # separately: GPU-feature Windows executables may import the system DXGI DLL.
    Start-Sleep -Milliseconds 200
    $taskInitialModules = @($taskProcess.Modules | ForEach-Object { $_.ModuleName })
    $taskProcess.StandardInput.WriteLine((@{width=320;height=180;fps=30;frames=1;renderer='cpu';out=$taskOutput;base_url='file:///'} | ConvertTo-Json -Compress))
    $taskReady = $taskProcess.StandardOutput.ReadLine() | ConvertFrom-Json
    if (-not $taskReady.ready -or $taskReady.backend -ne 'cpu') { throw 'CPU configuration failed' }
    $taskProcess.StandardInput.WriteLine((@{frame=0;html='<style>body{background:coral}</style><div>CPU isolation</div>'} | ConvertTo-Json -Compress))
    $taskAck = $taskProcess.StandardOutput.ReadLine() | ConvertFrom-Json
    if ($taskAck.frame -ne 0) { throw 'Frame was not rendered' }
    # Rust is waiting for EOF after a rendered frame; FFmpeg is a separate process.
    $taskModules = @($taskProcess.Modules | ForEach-Object { $_.ModuleName })
    $taskGraphicsModules = @($taskModules | Where-Object { $_ -match '^(vulkan-1|d3d12|dxgi|dxcompiler)\.dll$' })
    $taskLoadedBackendModules = @($taskModules | Where-Object { $_ -match '^(vulkan-1|d3d12|dxcompiler)\.dll$' })
    $taskProcess.StandardInput.Close()
    $taskCompletion = $taskProcess.StandardOutput.ReadToEnd().Trim() | ConvertFrom-Json
    $taskDiagnostics = $taskProcess.StandardError.ReadToEnd()
    $taskProcess.WaitForExit()
    if ($taskProcess.ExitCode -ne 0 -or -not $taskCompletion.complete) { throw "Export failed: $taskDiagnostics" }
    if ($taskLoadedBackendModules.Count -ne 0) { throw "Unexpected GPU backend modules in CPU renderer: $taskLoadedBackendModules" }
    if ($taskDiagnostics -match 'GPU adapter:|falling back') { throw "CPU entered GPU selection: $taskDiagnostics" }
    @{ backend=$taskCompletion.backend; graphics_modules=$taskGraphicsModules; modules=$taskModules;
        startup_graphics_modules=@($taskInitialModules | Where-Object { $_ -match '^(vulkan-1|d3d12|dxgi|dxcompiler)\.dll$' });
        injected_gpu_failure='adapter'; probe=$taskCompletion.probe; out=$taskOutput } | ConvertTo-Json -Depth 6
} finally {
    if ($taskProcess.Id -and -not $taskProcess.HasExited) { $taskProcess.Kill() }
    $taskProcess.Dispose()
}
