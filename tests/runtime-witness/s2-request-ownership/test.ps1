param([string]$OutputDirectory, [string]$NativeProfilerPath)
$ErrorActionPreference = 'Stop'
$script:OwnerRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:OwnerOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:OwnerRepo '.trace\rw-s2-impl\request-ownership-focus'
}
$script:OwnerUtf8 = New-Object Text.UTF8Encoding($false)
New-Item -ItemType Directory -Force -Path $script:OwnerOutput | Out-Null
Push-Location $script:OwnerRepo
try {
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'REQUEST_OWNER_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:OwnerRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    [IO.File]::WriteAllText((Join-Path $script:OwnerOutput 'head.txt'), $head, $script:OwnerUtf8)
    $ErrorActionPreference = 'Continue'
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:OwnerOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:OwnerRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:OwnerOutput 'native-build.log')
        $nativeExit = $LASTEXITCODE
        [IO.File]::WriteAllText((Join-Path $script:OwnerOutput 'native-build.exit'), [string]$nativeExit, $script:OwnerUtf8)
        if ($nativeExit -ne 0) { throw 'REQUEST_OWNER_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    & $toolchain.Exe build (Join-Path $script:OwnerRepo 'tests\runtime-witness\s2-request-ownership\Ownership.csproj') `
        -c Release --configfile (Join-Path $script:OwnerRepo 'pilot\runtime-witness\NuGet.Config') `
        -p:UseSharedCompilation=false *> (Join-Path $script:OwnerOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:OwnerOutput 'fixture-build.exit'), [string]$buildExit, $script:OwnerUtf8)
    if ($buildExit -ne 0) { throw 'REQUEST_OWNER_FIXTURE_BUILD_FAILED' }
    $fixture = Join-Path $script:OwnerRepo 'tests\runtime-witness\s2-request-ownership\bin\Release\net9.0\RequestOwnershipFixture.dll'
    & $toolchain.Exe $fixture ([IO.Path]::GetFullPath($NativeProfilerPath)) > (Join-Path $script:OwnerOutput 'summary.json') `
        2> (Join-Path $script:OwnerOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:OwnerOutput 'fixture.exit'), [string]$runExit, $script:OwnerUtf8)
    $ErrorActionPreference = 'Stop'
    $summary = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $script:OwnerOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or $summary.confirmedClaims -ne 0 -or
        $summary.wrongConfirmed -ne 0 -or $summary.productCapability -ne 'DISABLED' -or
        $summary.requestOwnership -ne 'NOT_PROVEN' -or $summary.asyncOwnership -ne 'NOT_PROVEN' -or
        $summary.serverParser -ne 'NOT_PROVEN' -or $summary.scope -ne 'NATIVE_REQUEST_CALL_WINDOW') { throw 'REQUEST_OWNER_FOCUS_FAILED' }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'REQUEST_OWNER_CANDIDATE_CHANGED' }
    $receipt = [ordered]@{ sourceCommit=$head; exit=$runExit; state=$summary.state; passed=$summary.passed; failed=$summary.failed;
        nativeSha256=$summary.nativeSha256; fixtureSha256=$summary.fixtureSha256; frameworkSha256=$summary.frameworkSha256;
        frameworkMvid=$summary.frameworkMvid; frameworkToken=$summary.frameworkToken; scope=$summary.scope;
        requestOwnership=$summary.requestOwnership; asyncOwnership=$summary.asyncOwnership; serverParser=$summary.serverParser;
        productCapability=$summary.productCapability; confirmedClaims=$summary.confirmedClaims; wrongConfirmed=$summary.wrongConfirmed }
    [IO.File]::WriteAllText((Join-Path $script:OwnerOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4), $script:OwnerUtf8)
    [IO.File]::WriteAllText((Join-Path $script:OwnerOutput 'focus.exit'), '0', $script:OwnerUtf8)
    Write-Output ('REQUEST_OWNER: ' + $summary.passed + ' PASS /0 FAIL; CLAIM_PROMOTIONS=0; exit=0')
    exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:OwnerOutput 'focus.exit'), '1', $script:OwnerUtf8)
    Write-Output 'REQUEST_OWNER_FOCUS_FAILED'
    exit 1
} finally { Pop-Location }
