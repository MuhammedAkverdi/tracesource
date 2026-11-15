param([string]$OutputDirectory, [string]$NativeProfilerPath)
$ErrorActionPreference = 'Stop'
$script:CallsiteRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:CallsiteOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:CallsiteRepo ('.trace\rw-s2-impl\native-callsite-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$script:CallsiteUtf8 = New-Object Text.UTF8Encoding($false)
if ((Test-Path -LiteralPath $script:CallsiteOutput) -and @(Get-ChildItem -LiteralPath $script:CallsiteOutput -Force).Count) {
    Write-Output 'NATIVE_CALLSITE_OUTPUT_NOT_FRESH'; exit 1
}
New-Item -ItemType Directory -Force -Path $script:CallsiteOutput | Out-Null
Push-Location $script:CallsiteRepo
try {
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'NATIVE_CALLSITE_DIRTY_CANDIDATE' }
    [IO.File]::WriteAllText((Join-Path $script:CallsiteOutput 'head.txt'), $head, $script:CallsiteUtf8)
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:CallsiteRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $ErrorActionPreference = 'Continue'
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:CallsiteOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:CallsiteRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:CallsiteOutput 'native-build.log')
        $nativeExit = $LASTEXITCODE
        [IO.File]::WriteAllText((Join-Path $script:CallsiteOutput 'native-build.exit'), [string]$nativeExit, $script:CallsiteUtf8)
        if ($nativeExit -ne 0) { throw 'NATIVE_CALLSITE_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    $NativeProfilerPath = [IO.Path]::GetFullPath($NativeProfilerPath)
    & $toolchain.Exe build (Join-Path $script:CallsiteRepo 'tests\runtime-witness\s2-native-callsite\Callsite.csproj') `
        -c Release --configfile (Join-Path $script:CallsiteRepo 'pilot\runtime-witness\NuGet.Config') `
        -p:UseSharedCompilation=false *> (Join-Path $script:CallsiteOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:CallsiteOutput 'fixture-build.exit'), [string]$buildExit, $script:CallsiteUtf8)
    if ($buildExit -ne 0) { throw 'NATIVE_CALLSITE_FIXTURE_BUILD_FAILED' }
    $fixture = Join-Path $script:CallsiteRepo 'tests\runtime-witness\s2-native-callsite\bin\Release\net9.0\Callsite.dll'
    & $toolchain.Exe $fixture $NativeProfilerPath $script:CallsiteOutput > (Join-Path $script:CallsiteOutput 'summary.json') 2> (Join-Path $script:CallsiteOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:CallsiteOutput 'fixture.exit'), [string]$runExit, $script:CallsiteUtf8)
    $ErrorActionPreference = 'Stop'
    $summary = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $script:CallsiteOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or $summary.confirmedClaims -ne 0 -or
        $summary.wrongConfirmed -ne 0 -or $summary.productCapability -ne 'DISABLED' -or $summary.callsiteAuthority -ne 'UNVERIFIED' -or
        $summary.sourceClosure -ne 'UNVERIFIED' -or $summary.requestOwnership -ne 'NOT_PROVEN' -or
        $summary.outputLineage -ne 'UNVERIFIED' -or $summary.parserLineage -ne 'UNVERIFIED') {
        throw 'NATIVE_CALLSITE_FOCUS_FAILED'
    }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'NATIVE_CALLSITE_CANDIDATE_CHANGED' }
    $receipt = [pscustomobject]@{sourceCommit=$head; state=$summary.state; passed=$summary.passed; failed=$summary.failed;
        nativeSha256=$summary.nativeSha256; fixtureSha256=$summary.fixtureSha256; generatedArtifacts=$summary.generatedArtifacts;
        productCapability=$summary.productCapability; callsiteAuthority=$summary.callsiteAuthority; sourceClosure=$summary.sourceClosure;
        requestOwnership=$summary.requestOwnership; outputLineage=$summary.outputLineage; parserLineage=$summary.parserLineage;
        confirmedClaims=$summary.confirmedClaims; wrongConfirmed=$summary.wrongConfirmed; exit=$runExit}
    [IO.File]::WriteAllText((Join-Path $script:CallsiteOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 6) + "`n", $script:CallsiteUtf8)
    [IO.File]::WriteAllText((Join-Path $script:CallsiteOutput 'focus.exit'), '0', $script:CallsiteUtf8)
    Write-Output ('NATIVE_CALLSITE: ' + $summary.passed + ' PASS /0 FAIL; CLAIM_PROMOTIONS=0; exit=0'); exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:CallsiteOutput 'focus.exit'), '1', $script:CallsiteUtf8)
    Write-Output 'NATIVE_CALLSITE_SPIKE_FAILED'; exit 1
} finally { Pop-Location }
