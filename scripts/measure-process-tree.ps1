param([int]$RootProcessId,[string]$Output,[string]$Ready,[string]$StopFile)
$ErrorActionPreference='Stop'
$peakRss=0L; $peakPrivate=0L; $samples=0; $cpuByIdentity=@{}; $seen=@{}
while (!(Test-Path -LiteralPath $StopFile)) {
    $inventory=Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate
    $ids=@{}; $ids[$RootProcessId]=$true
    do {
        $changed=$false
        foreach ($entry in $inventory) {
            if ($ids.ContainsKey([int]$entry.ParentProcessId) -and !$ids.ContainsKey([int]$entry.ProcessId)) {
                $ids[[int]$entry.ProcessId]=$true; $changed=$true
            }
        }
    } while ($changed)
    $rss=0L; $private=0L
    foreach ($entry in $inventory) {
        if (!$ids.ContainsKey([int]$entry.ProcessId)) { continue }
        $process=Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue
        if ($process) {
            $rss+=$process.WorkingSet64; $private+=$process.PrivateMemorySize64
            $identityKey="$($entry.ProcessId)/$($entry.CreationDate)"
            $cpuByIdentity[$identityKey]=[Math]::Max([double]$cpuByIdentity[$identityKey],$process.TotalProcessorTime.TotalMilliseconds)
            $seen[$identityKey]=$true
        }
    }
    $peakRss=[Math]::Max($peakRss,$rss); $peakPrivate=[Math]::Max($peakPrivate,$private); $samples++
    if (!(Test-Path -LiteralPath $Ready)) { [IO.File]::WriteAllText($Ready,'ready') }
    Start-Sleep -Milliseconds 200
}
$cpu=($cpuByIdentity.Values | Measure-Object -Sum).Sum
@{peak_summed_working_set_bytes=$peakRss;peak_summed_private_commit_bytes=$peakPrivate;sampled_cpu_ms=$cpu;samples=$samples;observed_processes=$seen.Count;
  boundary='Sampled Bun worker and descendants; excludes monitor/controller. Working-set sum double-counts shared pages; private commit is not resident RAM. CPU is last observed process-lifetime total, including root preparation and missing unobserved short children; 200ms sleep plus CIM overhead.'} |
    ConvertTo-Json | Set-Content -LiteralPath $Output -Encoding UTF8
