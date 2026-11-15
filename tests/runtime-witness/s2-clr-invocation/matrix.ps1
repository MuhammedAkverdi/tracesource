param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$script:InvocationMatrixRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:InvocationMatrixOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:InvocationMatrixRepo '.trace\rw-s2-impl\clr-invocation-matrix'
}
$script:InvocationMatrixUtf8 = New-Object Text.UTF8Encoding($false)
New-Item -ItemType Directory -Force -Path $script:InvocationMatrixOutput | Out-Null
$rows = New-Object 'System.Collections.Generic.List[object]'
Push-Location $script:InvocationMatrixRepo
try {
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'CLR_INVOCATION_DIRTY_CANDIDATE' }
    [IO.File]::WriteAllText((Join-Path $script:InvocationMatrixOutput 'head.txt'), $head, $script:InvocationMatrixUtf8)
    $nativeOutput = Join-Path $script:InvocationMatrixOutput 'native'
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
        (Join-Path $script:InvocationMatrixRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
        *> (Join-Path $script:InvocationMatrixOutput 'native-build.log')
    if ($LASTEXITCODE -ne 0) { throw 'NATIVE_SPIKE_BUILD_FAILED' }
    $native = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    foreach ($clr in 5..9) {
        $profileOutput = Join-Path $script:InvocationMatrixOutput ('clr' + $clr)
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'test.ps1') `
            -Clr $clr -OutputDirectory $profileOutput -NativeProfilerPath $native *> (Join-Path $script:InvocationMatrixOutput ('clr' + $clr + '.log'))
        $profileExit = $LASTEXITCODE
        $summaryPath = Join-Path $profileOutput 'summary.json'
        $summary = if (Test-Path -LiteralPath $summaryPath) { Get-Content -Encoding UTF8 -Raw -LiteralPath $summaryPath | ConvertFrom-Json } else { $null }
        $rows.Add([pscustomobject]@{ clr=$clr; sourceCommit=$head; exit=$profileExit;
            state=$(if ($profileExit -eq 0) {'PASS'} else {'FAIL'});
            passed=$(if ($summary) {$summary.passed} else {0}); failed=$(if ($summary) {$summary.failed} else {1});
            nativeSha256=$(if ($summary) {$summary.nativeSha256} else {$null});
            fixtureSha256=$(if ($summary) {$summary.fixtureSha256} else {$null});
            requestOwnership='NOT_PROVEN'; buildSourceClosure='NOT_PROVEN'; productCapability='DISABLED' })
        Write-Output ('CLR' + $clr + '_exit=' + $profileExit)
    }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'CLR_INVOCATION_CANDIDATE_CHANGED' }
    $matrixExit = if (@($rows | Where-Object { $_.exit -ne 0 }).Count) {1} else {0}
    [IO.File]::WriteAllText((Join-Path $script:InvocationMatrixOutput 'matrix.json'), ($rows | ConvertTo-Json -Depth 5) + "`n", $script:InvocationMatrixUtf8)
    [IO.File]::WriteAllText((Join-Path $script:InvocationMatrixOutput 'matrix.exit'), [string]$matrixExit, $script:InvocationMatrixUtf8)
    exit $matrixExit
} catch {
    [IO.File]::WriteAllText((Join-Path $script:InvocationMatrixOutput 'matrix.exit'), '1', $script:InvocationMatrixUtf8)
    Write-Output 'CLR_INVOCATION_SPIKE_MATRIX_FAILED'
    exit 1
} finally { Pop-Location }
