param([string]$OutputDirectory, [string]$NativeProfilerPath)
$ErrorActionPreference = 'Stop'
$script:RazorRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:RazorOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:RazorRepo '.trace\rw-s2-impl\razor-emitter-focus'
}
$script:RazorUtf8 = New-Object Text.UTF8Encoding($false)
New-Item -ItemType Directory -Force -Path $script:RazorOutput | Out-Null
Push-Location $script:RazorRepo
try {
    $candidateHead = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'RAZOR_EMITTER_DIRTY_CANDIDATE' }
    [IO.File]::WriteAllText((Join-Path $script:RazorOutput 'head.txt'), $candidateHead, $script:RazorUtf8)
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:RazorRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:RazorOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:RazorRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:RazorOutput 'native-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'RAZOR_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    $ErrorActionPreference = 'Continue'
    & $toolchain.Exe build (Join-Path $script:RazorRepo 'tests\runtime-witness\s2-razor-emitter\Emitter.csproj') `
        -c Release --configfile (Join-Path $script:RazorRepo 'pilot\runtime-witness\NuGet.Config') `
        -p:UseSharedCompilation=false *> (Join-Path $script:RazorOutput 'fixture-build.log')
    $buildExit=$LASTEXITCODE
    $ErrorActionPreference='Stop'
    [IO.File]::WriteAllText((Join-Path $script:RazorOutput 'fixture-build.exit'),[string]$buildExit,$script:RazorUtf8)
    if ($buildExit -ne 0) { throw 'RAZOR_FIXTURE_BUILD_FAILED' }
    $fixture=Join-Path $script:RazorRepo 'tests\runtime-witness\s2-razor-emitter\bin\Release\net9.0\RazorEmitterFixture.dll'
    $ErrorActionPreference='Continue'
    & $toolchain.Exe $fixture ([IO.Path]::GetFullPath($NativeProfilerPath)) > (Join-Path $script:RazorOutput 'summary.json') `
        2> (Join-Path $script:RazorOutput 'fixture.stderr.log')
    $runExit=$LASTEXITCODE
    $ErrorActionPreference='Stop'
    [IO.File]::WriteAllText((Join-Path $script:RazorOutput 'fixture.exit'),[string]$runExit,$script:RazorUtf8)
    $summary=Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $script:RazorOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or
        $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        $summary.observationScope -ne 'PHYSICAL_CLR_CALLS_ONLY' -or $summary.productCapability -ne 'DISABLED') {
        throw 'RAZOR_EMITTER_PROFILE_FAILED'
    }
    if ((& git rev-parse HEAD).Trim() -ne $candidateHead -or @(& git status --porcelain).Count) {
        throw 'RAZOR_EMITTER_CANDIDATE_CHANGED'
    }
    $receipt=[pscustomobject]@{sourceCommit=$candidateHead; exit=$runExit; state=$summary.state;
        passed=$summary.passed; failed=$summary.failed; nativeSha256=$summary.nativeSha256; fixtureSha256=$summary.fixtureSha256;
        observationScope=$summary.observationScope; sourceClosure=$summary.sourceClosure;
        outputLineage=$summary.outputLineage; parserLineage=$summary.parserLineage;
        productCapability=$summary.productCapability; confirmedClaims=$summary.confirmedClaims; wrongConfirmed=$summary.wrongConfirmed}
    [IO.File]::WriteAllText((Join-Path $script:RazorOutput 'receipt.json'),($receipt|ConvertTo-Json -Depth 4)+"`n",$script:RazorUtf8)
    [IO.File]::WriteAllText((Join-Path $script:RazorOutput 'focus.exit'),'0',$script:RazorUtf8)
    Write-Output ('RAZOR: '+$summary.passed+' PASS /0 FAIL; CLAIM_PROMOTIONS=0; exit=0')
    exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:RazorOutput 'focus.exit'),'1',$script:RazorUtf8)
    Write-Output 'RAZOR_EMITTER_SPIKE_FAILED'
    exit 1
} finally { Pop-Location }
