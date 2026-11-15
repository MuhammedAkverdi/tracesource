param([string]$OutputDirectory,[string]$NativeProfilerPath,[string]$Profiles='' )
$ErrorActionPreference = 'Stop'
$script:ReceivingRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:ReceivingOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:ReceivingRepo ('.trace\rw-s2-impl\receiving-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$script:ReceivingUtf8 = New-Object Text.UTF8Encoding($false)
if ((Test-Path -LiteralPath $script:ReceivingOutput) -and @(Get-ChildItem -LiteralPath $script:ReceivingOutput -Force).Count) {
    Write-Output 'RECEIVING_OUTPUT_NOT_FRESH'; exit 1
}
New-Item -ItemType Directory -Force -Path $script:ReceivingOutput | Out-Null
Push-Location $script:ReceivingRepo
$script:ReceivingPreviousProfiles=[Environment]::GetEnvironmentVariable('TRACE_RECEIVING_PROFILES')
try {
    [Environment]::SetEnvironmentVariable('TRACE_RECEIVING_PROFILES',$Profiles)
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'RECEIVING_DIRTY_CANDIDATE' }
    [IO.File]::WriteAllText((Join-Path $script:ReceivingOutput 'head.txt'), $head, $script:ReceivingUtf8)
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:ReceivingRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $ErrorActionPreference = 'Continue'
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:ReceivingOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:ReceivingRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:ReceivingOutput 'native-build.log')
        $nativeExit = $LASTEXITCODE
        [IO.File]::WriteAllText((Join-Path $script:ReceivingOutput 'native-build.exit'), [string]$nativeExit, $script:ReceivingUtf8)
        if ($nativeExit -ne 0) { throw 'RECEIVING_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    & $toolchain.Exe build (Join-Path $script:ReceivingRepo 'tests\runtime-witness\s2-receiving-request\Receiving.csproj') `
        -c Release --configfile (Join-Path $script:ReceivingRepo 'pilot\runtime-witness\NuGet.Config') `
        -p:UseSharedCompilation=false *> (Join-Path $script:ReceivingOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:ReceivingOutput 'fixture-build.exit'), [string]$buildExit, $script:ReceivingUtf8)
    if ($buildExit -ne 0) { throw 'RECEIVING_FIXTURE_BUILD_FAILED' }
    & $toolchain.Exe (Join-Path $script:ReceivingRepo 'tests\runtime-witness\s2-receiving-request\bin\Release\net9.0\ReceivingRequestFixture.dll') `
        ([IO.Path]::GetFullPath($NativeProfilerPath)) > (Join-Path $script:ReceivingOutput 'summary.json') `
        2> (Join-Path $script:ReceivingOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:ReceivingOutput 'fixture.exit'), [string]$runExit, $script:ReceivingUtf8)
    $ErrorActionPreference = 'Stop'
    $summary = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $script:ReceivingOutput 'summary.json') | ConvertFrom-Json
    if($Profiles -ne '' -and (Compare-Object @($Profiles.Split(',')|Sort-Object) @($summary.profiles.profile|Sort-Object))){throw 'RECEIVING_PROFILE_SELECTION_MISMATCH'}
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or
        $summary.productCapability -ne 'DISABLED' -or $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        $summary.scope -ne 'LOCAL_HTTP1_ACCEPTED_PARSER_REQUEST_SPIKE' -or $summary.requestOwnership -ne 'NOT_PROVEN' -or
        $summary.sourceClosure -ne 'UNVERIFIED') { throw 'RECEIVING_FOCUS_FAILED' }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'RECEIVING_CANDIDATE_CHANGED' }
    $receipt = [ordered]@{sourceCommit=$head; exit=$runExit; state=$summary.state; passed=$summary.passed; failed=$summary.failed;
        artifactHashes=$summary.artifactHashes; scope=$summary.scope; productCapability=$summary.productCapability;
        requestOwnership=$summary.requestOwnership; sourceClosure=$summary.sourceClosure; confirmedClaims=$summary.confirmedClaims;
        wrongConfirmed=$summary.wrongConfirmed}
    [IO.File]::WriteAllText((Join-Path $script:ReceivingOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4), $script:ReceivingUtf8)
    [IO.File]::WriteAllText((Join-Path $script:ReceivingOutput 'focus.exit'), '0', $script:ReceivingUtf8)
    Write-Output ('RECEIVING_REQUEST: ' + $summary.passed + ' PASS /0 FAIL; CLAIM_PROMOTIONS=0; exit=0'); exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:ReceivingOutput 'focus.exit'), '1', $script:ReceivingUtf8)
    Write-Output 'RECEIVING_FOCUS_FAILED'; exit 1
} finally { [Environment]::SetEnvironmentVariable('TRACE_RECEIVING_PROFILES',$script:ReceivingPreviousProfiles); Pop-Location }
