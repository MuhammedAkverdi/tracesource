param([string]$OutputDirectory, [string]$NativeProfilerPath)
$ErrorActionPreference = 'Stop'
$script:AsyncRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:AsyncOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:AsyncRepo '.trace\rw-s2-impl\async-lineage-focus'
}
$script:AsyncUtf8 = New-Object Text.UTF8Encoding($false)
New-Item -ItemType Directory -Force -Path $script:AsyncOutput | Out-Null
Push-Location $script:AsyncRepo
try {
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'ASYNC_LINEAGE_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:AsyncRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    [IO.File]::WriteAllText((Join-Path $script:AsyncOutput 'head.txt'), $head, $script:AsyncUtf8)
    $ErrorActionPreference = 'Continue'
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:AsyncOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:AsyncRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:AsyncOutput 'native-build.log')
        $nativeExit = $LASTEXITCODE
        [IO.File]::WriteAllText((Join-Path $script:AsyncOutput 'native-build.exit'), [string]$nativeExit, $script:AsyncUtf8)
        if ($nativeExit -ne 0) { throw 'ASYNC_LINEAGE_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    & $toolchain.Exe build (Join-Path $script:AsyncRepo 'tests\runtime-witness\s2-async-lineage\Lineage.csproj') `
        -c Release --configfile (Join-Path $script:AsyncRepo 'pilot\runtime-witness\NuGet.Config') `
        -p:UseSharedCompilation=false *> (Join-Path $script:AsyncOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:AsyncOutput 'fixture-build.exit'), [string]$buildExit, $script:AsyncUtf8)
    if ($buildExit -ne 0) { throw 'ASYNC_LINEAGE_FIXTURE_BUILD_FAILED' }
    $fixture = Join-Path $script:AsyncRepo 'tests\runtime-witness\s2-async-lineage\bin\Release\net9.0\AsyncLineageFixture.dll'
    $env:TRACE_ASYNC_DIAGNOSTICS_DIR = $script:AsyncOutput
    & $toolchain.Exe $fixture ([IO.Path]::GetFullPath($NativeProfilerPath)) > (Join-Path $script:AsyncOutput 'summary.json') `
        2> (Join-Path $script:AsyncOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:AsyncOutput 'fixture.exit'), [string]$runExit, $script:AsyncUtf8)
    $ErrorActionPreference = 'Stop'
    $summary = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $script:AsyncOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or $summary.confirmedClaims -ne 0 -or
        $summary.wrongConfirmed -ne 0 -or $summary.productCapability -ne 'DISABLED' -or
        $summary.requestOwnership -ne 'NOT_PROVEN' -or $summary.asyncOwnership -ne 'NOT_PROVEN' -or
        $summary.dispatchAuthority -ne 'NOT_PROVEN' -or $summary.scope -ne 'NATIVE_ASYNC_BOX_CANDIDATE') { throw 'ASYNC_LINEAGE_FOCUS_FAILED' }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'ASYNC_LINEAGE_CANDIDATE_CHANGED' }
    $receipt = [ordered]@{ sourceCommit=$head; exit=$runExit; state=$summary.state; passed=$summary.passed; failed=$summary.failed;
        nativeSha256=$summary.nativeSha256; fixtureSha256=$summary.fixtureSha256; frameworkSha256=$summary.frameworkSha256;
        runtimeSha256=$summary.runtimeSha256;runtimeMvid=$summary.runtimeMvid;builderToken=$summary.builderToken;
        boxTokens=$summary.boxTokens;scope=$summary.scope;
        requestOwnership=$summary.requestOwnership; asyncOwnership=$summary.asyncOwnership; dispatchAuthority=$summary.dispatchAuthority;
        productCapability=$summary.productCapability; confirmedClaims=$summary.confirmedClaims; wrongConfirmed=$summary.wrongConfirmed }
    [IO.File]::WriteAllText((Join-Path $script:AsyncOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4), $script:AsyncUtf8)
    [IO.File]::WriteAllText((Join-Path $script:AsyncOutput 'focus.exit'), '0', $script:AsyncUtf8)
    Write-Output ('ASYNC_LINEAGE: ' + $summary.passed + ' PASS /0 FAIL; CLAIM_PROMOTIONS=0; exit=0')
    exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:AsyncOutput 'focus.exit'), '1', $script:AsyncUtf8)
    Write-Output 'ASYNC_LINEAGE_FOCUS_FAILED'
    exit 1
} finally { Pop-Location }
