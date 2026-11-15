param(
    [int]$Repetitions = 10,
    [string]$NativeProfilerPath,
    [string]$OutputPath
)
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
if (-not $OutputPath) {
    $OutputPath = Join-Path (Split-Path $repo) 'orchestrator\agy-seal-oracle-results.json'
}

# Find or build NativeProfiler
if (-not $NativeProfilerPath -or -not (Test-Path -LiteralPath $NativeProfilerPath)) {
    $existing = Get-ChildItem -Path (Join-Path $repo '.trace\rw-s2-impl') -Filter 'TraceClrInvocationSpike.dll' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($existing) {
        $NativeProfilerPath = $existing.FullName
    } else {
        $nativeOut = Join-Path $repo '.trace\rw-s2-impl\native-oracle'
        New-Item -ItemType Directory -Force -Path $nativeOut | Out-Null
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $repo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOut
        if ($LASTEXITCODE -ne 0) { throw "NATIVE_PROFILER_BUILD_FAILED" }
        $NativeProfilerPath = Join-Path $nativeOut 'TraceClrInvocationSpike.dll'
    }
}

Write-Output "Native Profiler: $NativeProfilerPath"

# Build Receiving.csproj
& dotnet build (Join-Path $repo 'tests\runtime-witness\s2-receiving-request\Receiving.csproj') `
    -c Release --configfile (Join-Path $repo 'pilot\runtime-witness\NuGet.Config') `
    -p:UseSharedCompilation=false
if ($LASTEXITCODE -ne 0) { throw "RECEIVING_BUILD_FAILED" }

$fixtureDll = Join-Path $repo 'tests\runtime-witness\s2-receiving-request\bin\Release\net9.0\ReceivingRequestFixture.dll'
$profiles = @(
    @{ Name = 'controller-response-race-pos'; Case = 'RACE-POS'; ExpectedState = 'FAIL'; ExpectedExit = 1 },
    @{ Name = 'controller-response-race-neg-1'; Case = 'RACE-NEG-1'; ExpectedState = 'PASS'; ExpectedExit = 0 },
    @{ Name = 'controller-response-race-neg-2'; Case = 'RACE-NEG-2'; ExpectedState = 'PASS'; ExpectedExit = 0 },
    @{ Name = 'controller-response-race-neg-3'; Case = 'RACE-NEG-3'; ExpectedState = 'PASS'; ExpectedExit = 0 },
    @{ Name = 'controller-response-race-neg-4'; Case = 'RACE-NEG-4'; ExpectedState = 'PASS'; ExpectedExit = 0 }
)

$allResults = @()
$summaryTable = @()

foreach ($p in $profiles) {
    Write-Output "=== Running $($p.Case) ($($p.Name)) x $Repetitions ==="
    $caseRuns = @()
    $stable = $true

    for ($i = 1; $i -le $Repetitions; $i++) {
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $prevProf = [Environment]::GetEnvironmentVariable('TRACE_RECEIVING_PROFILES')
        try {
            [Environment]::SetEnvironmentVariable('TRACE_RECEIVING_PROFILES', $p.Name)
            $procInfo = New-Object Diagnostics.ProcessStartInfo 'dotnet'
            $procInfo.Arguments = "`"$fixtureDll`" `"$NativeProfilerPath`""
            $procInfo.WorkingDirectory = $repo
            $procInfo.UseShellExecute = $false
            $procInfo.RedirectStandardOutput = $true
            $procInfo.RedirectStandardError = $true

            $proc = [Diagnostics.Process]::Start($procInfo)
            $stdout = $proc.StandardOutput.ReadToEnd()
            $stderr = $proc.StandardError.ReadToEnd()
            $null = $proc.WaitForExit(30000)
            $exitCode = $proc.ExitCode
        } finally {
            [Environment]::SetEnvironmentVariable('TRACE_RECEIVING_PROFILES', $prevProf)
        }
        $sw.Stop()

        $json = $null
        try {
            $json = $stdout.Trim() | ConvertFrom-Json
        } catch { }

        $state = if ($json) { $json.state } else { "ERROR" }
        $passed = if ($json) { $json.passed } else { 0 }
        $failed = if ($json) { $json.failed } else { 0 }
        $failures = if ($json -and $json.failures) { @($json.failures) } else { @() }

        $matchesExpected = ($state -eq $p.ExpectedState) -and ($exitCode -eq $p.ExpectedExit)
        if (-not $matchesExpected) {
            $stable = $false
        }

        $runEntry = [PSCustomObject]@{
            Iteration = $i
            Case = $p.Case
            Profile = $p.Name
            ExitCode = $exitCode
            State = $state
            Passed = $passed
            Failed = $failed
            Failures = $failures
            DurationMs = [Math]::Round($sw.Elapsed.TotalMilliseconds)
            MatchesExpected = $matchesExpected
        }
        $caseRuns += ,$runEntry
        $allResults += ,$runEntry
        Write-Output "  [$i/$Repetitions] $($p.Case) -> Exit=$exitCode, State=$state, Passed=$passed, Failed=$failed, Elapsed=$($runEntry.DurationMs)ms"
    }

    $summaryTable += [PSCustomObject]@{
        Case = $p.Case
        Profile = $p.Name
        ExpectedState = $p.ExpectedState
        ObservedState = ($caseRuns.State | Select-Object -Unique) -join ','
        TotalRuns = $Repetitions
        MatchingRuns = @($caseRuns | Where-Object { $_.MatchesExpected }).Count
        Stable = $stable
    }
}

$outputData = [ordered]@{
    Timestamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss UTC')
    Head = (& git rev-parse HEAD).Trim()
    RepetitionsPerCase = $Repetitions
    Summary = $summaryTable
    Details = $allResults
}

$outDir = [IO.Path]::GetDirectoryName($OutputPath)
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}
[IO.File]::WriteAllText($OutputPath, ($outputData | ConvertTo-Json -Depth 5), [Text.Encoding]::UTF8)
Write-Output "=== Summary ==="
$summaryTable | Format-Table -AutoSize
Write-Output "Results written to: $OutputPath"
