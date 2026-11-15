param([string]$OutputDirectory,[string]$NativeProfilerPath,[string]$Profiles='')
$ErrorActionPreference = 'Stop'
$script:CompositionRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:CompositionOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:CompositionRepo ('.trace\rw-s2-impl\composition-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$script:CompositionUtf8 = New-Object Text.UTF8Encoding($false)
if ((Test-Path -LiteralPath $script:CompositionOutput) -and @(Get-ChildItem -LiteralPath $script:CompositionOutput -Force).Count) {
    Write-Output 'COMPOSITION_OUTPUT_NOT_FRESH'; exit 1
}
New-Item -ItemType Directory -Force -Path $script:CompositionOutput | Out-Null
Push-Location $script:CompositionRepo
$script:CompositionPreviousProfiles=[Environment]::GetEnvironmentVariable('TRACE_COMPOSITION_PROFILES')
try {
    if($Profiles -ne '' -and ($Profiles -notmatch '^[a-z0-9-]+(,[a-z0-9-]+)*$' -or
        @($Profiles.Split(',')|Select-Object -Unique).Count -ne $Profiles.Split(',').Count)){throw 'COMPOSITION_PROFILE_SELECTION_INVALID'}
    [Environment]::SetEnvironmentVariable('TRACE_COMPOSITION_PROFILES',$Profiles)
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'COMPOSITION_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:CompositionRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $ErrorActionPreference = 'Continue'
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:CompositionOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:CompositionRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:CompositionOutput 'native-build.log')
        $nativeExit = $LASTEXITCODE
        if ($nativeExit -ne 0) { throw 'COMPOSITION_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    & $toolchain.Exe build (Join-Path $script:CompositionRepo 'tests\runtime-witness\s2-controller-composition\Composition.csproj') `
        -c Release --configfile (Join-Path $script:CompositionRepo 'pilot\runtime-witness\NuGet.Config') `
        -p:UseSharedCompilation=false *> (Join-Path $script:CompositionOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:CompositionOutput 'fixture-build.exit'), [string]$buildExit, $script:CompositionUtf8)
    if ($buildExit -ne 0) { throw 'COMPOSITION_FIXTURE_BUILD_FAILED' }
    & $toolchain.Exe (Join-Path $script:CompositionRepo 'tests\runtime-witness\s2-controller-composition\bin\Release\net9.0\ControllerCompositionFixture.dll') `
        ([IO.Path]::GetFullPath($NativeProfilerPath)) $script:CompositionOutput > (Join-Path $script:CompositionOutput 'summary.json') `
        2> (Join-Path $script:CompositionOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:CompositionOutput 'fixture.exit'), [string]$runExit, $script:CompositionUtf8)
    $ErrorActionPreference = 'Stop'
    $summary = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $script:CompositionOutput 'summary.json') | ConvertFrom-Json
    if($Profiles -ne '' -and (Compare-Object @($Profiles.Split(',')|Sort-Object) @($summary.profiles.profile|Sort-Object))){throw 'COMPOSITION_PROFILE_SELECTION_MISMATCH'}
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or $summary.fixtureConfirmed -le 0 -or
        $summary.productCapability -ne 'DISABLED' -or $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        $summary.scope -ne 'OWNED_FIXTURE_K1_COMPOSITION') { throw 'COMPOSITION_FOCUS_FAILED' }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'COMPOSITION_CANDIDATE_CHANGED' }
    $receipt = [ordered]@{sourceCommit=$head; exit=$runExit; state=$summary.state; passed=$summary.passed; failed=$summary.failed;
        nativeSha256=$summary.nativeHash; scope=$summary.scope; productCapability=$summary.productCapability;
        fixtureConfirmed=$summary.fixtureConfirmed; confirmedClaims=$summary.confirmedClaims; wrongConfirmed=$summary.wrongConfirmed;
        profiles=@($summary.profiles.profile)}
    [IO.File]::WriteAllText((Join-Path $script:CompositionOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4), $script:CompositionUtf8)
    [IO.File]::WriteAllText((Join-Path $script:CompositionOutput 'focus.exit'), '0', $script:CompositionUtf8)
    Write-Output ('CONTROLLER_COMPOSITION: ' + $summary.passed + ' PASS /0 FAIL; FIXTURE_CONFIRMED=' + $summary.fixtureConfirmed + '; PRODUCT_CLAIMS=0; exit=0'); exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:CompositionOutput 'focus.exit'), '1', $script:CompositionUtf8)
    Write-Output 'COMPOSITION_FOCUS_FAILED'; exit 1
} finally { [Environment]::SetEnvironmentVariable('TRACE_COMPOSITION_PROFILES',$script:CompositionPreviousProfiles); Pop-Location }
