param([string]$OutputDirectory, [Parameter(Mandatory = $true)][string]$NativeProfilerPath)
$ErrorActionPreference = 'Continue'
$g8NativeRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$g8NativeOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $g8NativeRepo ('.trace\rw-s2-g8-native-helper-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$g8NativeUtf8 = New-Object Text.UTF8Encoding($false)
$g8NativeExit = 1; $g8NativeOwnsOutput = $false
Push-Location $g8NativeRepo
try {
    if ((Test-Path -LiteralPath $g8NativeOutput) -and @(Get-ChildItem -LiteralPath $g8NativeOutput -Force).Count) { throw 'G8_NATIVE_HELPER_OUTPUT_NOT_FRESH' }
    New-Item -ItemType Directory -Force -Path $g8NativeOutput -ErrorAction Stop | Out-Null
    $g8NativeOwnsOutput = $true
    $head = "$(& git rev-parse HEAD)".Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'G8_NATIVE_HELPER_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $g8NativeRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $NativeProfilerPath = [IO.Path]::GetFullPath($NativeProfilerPath)
    $nativeHash = (Get-FileHash -LiteralPath $NativeProfilerPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    & $toolchain.Exe build (Join-Path $PSScriptRoot 'Callsite.csproj') -c Release --no-restore -p:UseSharedCompilation=false `
        *> (Join-Path $g8NativeOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $g8NativeOutput 'fixture-build.exit'), [string]$buildExit, $g8NativeUtf8)
    if ($buildExit -ne 0) { throw 'G8_NATIVE_HELPER_BUILD_FAILED' }
    $fixture = Join-Path $PSScriptRoot 'bin\Release\net9.0\Callsite.dll'
    & $toolchain.Exe $fixture '--g8-native-helper' $NativeProfilerPath $g8NativeOutput `
        > (Join-Path $g8NativeOutput 'summary.json') 2> (Join-Path $g8NativeOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $g8NativeOutput 'fixture.exit'), [string]$runExit, $g8NativeUtf8)
    $summary = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $g8NativeOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.summary.state -ne 'PASS' -or $summary.summary.failed -ne 0 -or
        $summary.summary.passed -lt 69 -or $summary.summary.confirmedClaims -ne 0 -or $summary.summary.wrongConfirmed -ne 0 -or
        $summary.summary.productCapability -ne 'DISABLED' -or $summary.summary.sourceClosure -ne 'UNVERIFIED' -or
        $summary.summary.outputLineage -ne 'UNVERIFIED' -or $summary.summary.parserLineage -ne 'UNVERIFIED' -or
        $summary.summary.helperLineage -ne 'UNVERIFIED') { throw 'G8_NATIVE_HELPER_FOCUS_FAILED' }
    if ("$(& git rev-parse HEAD)".Trim() -ne $head -or @(& git status --porcelain).Count -or
        (Get-FileHash -LiteralPath $NativeProfilerPath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $nativeHash -or
        $summary.nativeSha256 -ne $nativeHash -or
        (Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash.ToLowerInvariant() -ne $summary.fixtureSha256) {
        throw 'G8_NATIVE_HELPER_CANDIDATE_CHANGED'
    }
    $receipt = [pscustomobject]@{sourceCommit=$head; state=$summary.summary.state; passed=$summary.summary.passed;
        failed=$summary.summary.failed; nativeSha256=$nativeHash; fixtureSha256=$summary.fixtureSha256;
        scope='SYNCHRONOUS_SELECTED_METHOD_LIFETIMES_ONLY'; producerAuthenticated=$false; dependencyClosureCertified=$false;
        outputClosureCertified=$false; helperLineage='UNVERIFIED'; confirmedClaims=0; wrongConfirmed=0; buildExit=$buildExit; exit=$runExit}
    [IO.File]::WriteAllText((Join-Path $g8NativeOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4) + "`n", $g8NativeUtf8)
    $g8NativeExit = 0
    Write-Output ('G8_NATIVE_HELPER: ' + $summary.summary.passed + ' PASS /0 FAIL; WRONG=0; claims=0; exit=0')
} catch {
    $code = if ($_.Exception.Message -cmatch '^G8_NATIVE_HELPER_[A-Z0-9_]+$') { $_.Exception.Message } else { 'G8_NATIVE_HELPER_FOCUS_FAILED' }
    Write-Output $code
} finally {
    if ($g8NativeOwnsOutput) { [IO.File]::WriteAllText((Join-Path $g8NativeOutput 'focus.exit'), [string]$g8NativeExit, $g8NativeUtf8) }
    Pop-Location
}
exit $g8NativeExit
