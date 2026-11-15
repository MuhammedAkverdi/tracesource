param([ValidateRange(5,9)][int]$Clr = 9, [string]$OutputDirectory, [string]$NativeProfilerPath)
$ErrorActionPreference = 'Stop'
$script:InvocationRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:InvocationOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:InvocationRepo '.trace\rw-s2-impl\clr-invocation-focus'
}
$script:InvocationUtf8 = New-Object Text.UTF8Encoding($false)
New-Item -ItemType Directory -Force -Path $script:InvocationOutput | Out-Null
Push-Location $script:InvocationRepo
try {
    $candidateHead = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'CLR_INVOCATION_DIRTY_CANDIDATE' }
    [IO.File]::WriteAllText((Join-Path $script:InvocationOutput 'head.txt'), $candidateHead, $script:InvocationUtf8)
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:InvocationRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:InvocationOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:InvocationRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:InvocationOutput 'native-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'NATIVE_SPIKE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    $NativeProfilerPath = [IO.Path]::GetFullPath($NativeProfilerPath)
    if (-not (Test-Path -LiteralPath $NativeProfilerPath -PathType Leaf)) { throw 'NATIVE_SPIKE_PATH_MISSING' }
    $tfm = 'net' + $Clr + '.0'
    $ErrorActionPreference = 'Continue'
    & $toolchain.Exe build (Join-Path $script:InvocationRepo 'tests\runtime-witness\s2-clr-invocation\Invocation.csproj') `
        -c Release --configfile (Join-Path $script:InvocationRepo 'pilot\runtime-witness\NuGet.Config') `
        "-p:TargetFramework=$tfm" -p:UseSharedCompilation=false *> (Join-Path $script:InvocationOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    [IO.File]::WriteAllText((Join-Path $script:InvocationOutput 'fixture-build.exit'), [string]$buildExit, $script:InvocationUtf8)
    if ($buildExit -ne 0) { throw 'CLR_INVOCATION_FIXTURE_BUILD_FAILED' }
    $fixture = Join-Path $script:InvocationRepo ('tests\runtime-witness\s2-clr-invocation\bin\Release\' + $tfm + '\ClrInvocationFixture.dll')
    $env:DOTNET_ROLL_FORWARD = 'LatestPatch'
    $ErrorActionPreference = 'Continue'
    & $toolchain.Exe $fixture $NativeProfilerPath > (Join-Path $script:InvocationOutput 'summary.json') `
        2> (Join-Path $script:InvocationOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    [IO.File]::WriteAllText((Join-Path $script:InvocationOutput 'fixture.exit'), [string]$runExit, $script:InvocationUtf8)
    $summary = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $script:InvocationOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.clr -ne $Clr -or $summary.failed -ne 0 -or
        $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or $summary.productCapability -ne 'DISABLED') {
        throw 'CLR_INVOCATION_PROFILE_FAILED'
    }
    if ((& git rev-parse HEAD).Trim() -ne $candidateHead -or @(& git status --porcelain).Count) {
        throw 'CLR_INVOCATION_CANDIDATE_CHANGED'
    }
    $receipt = [pscustomobject]@{ sourceCommit=$candidateHead; clr=$Clr; exit=$runExit;
        state=$summary.state; passed=$summary.passed; failed=$summary.failed;
        nativeSha256=$summary.nativeSha256; fixtureSha256=$summary.fixtureSha256;
        requestOwnership=$summary.requestOwnership; buildSourceClosure=$summary.buildSourceClosure;
        productCapability=$summary.productCapability; confirmedClaims=$summary.confirmedClaims;
        wrongConfirmed=$summary.wrongConfirmed }
    [IO.File]::WriteAllText((Join-Path $script:InvocationOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4) + "`n", $script:InvocationUtf8)
    [IO.File]::WriteAllText((Join-Path $script:InvocationOutput 'focus.exit'), '0', $script:InvocationUtf8)
    Write-Output ('CLR' + $Clr + ': ' + $summary.passed + ' PASS /0 FAIL; CLAIM_PROMOTIONS=0; exit=0')
    exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:InvocationOutput 'focus.exit'), '1', $script:InvocationUtf8)
    Write-Output 'CLR_INVOCATION_SPIKE_FAILED'
    exit 1
} finally { Pop-Location }
