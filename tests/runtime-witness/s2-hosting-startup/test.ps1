param([string]$OutputDirectory,[string]$NativeProfilerPath)
$ErrorActionPreference = 'Stop'
$script:HostingRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:HostingOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:HostingRepo ('.trace\rw-s2-impl\hosting-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$script:HostingUtf8 = New-Object Text.UTF8Encoding($false)
if ((Test-Path -LiteralPath $script:HostingOutput) -and @(Get-ChildItem -LiteralPath $script:HostingOutput -Force).Count) {
    Write-Output 'HOSTING_OUTPUT_NOT_FRESH'; exit 1
}
New-Item -ItemType Directory -Force -Path $script:HostingOutput | Out-Null
Push-Location $script:HostingRepo
try {
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'HOSTING_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:HostingRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $ErrorActionPreference = 'Continue'
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:HostingOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:HostingRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:HostingOutput 'native-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'HOSTING_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    foreach ($entry in @(@{name='hook';project='pilot\runtime-witness\HostingStartup\HostingStartup.csproj'},
        @{name='fixture';project='tests\runtime-witness\s2-hosting-startup\Hosting.csproj'})) {
        & $toolchain.Exe build (Join-Path $script:HostingRepo $entry.project) -c Release `
            --configfile (Join-Path $script:HostingRepo 'pilot\runtime-witness\NuGet.Config') `
            -p:UseSharedCompilation=false *> (Join-Path $script:HostingOutput ($entry.name + '-build.log'))
        $buildExit = $LASTEXITCODE
        [IO.File]::WriteAllText((Join-Path $script:HostingOutput ($entry.name + '-build.exit')), [string]$buildExit, $script:HostingUtf8)
        if ($buildExit -ne 0) { throw 'HOSTING_BUILD_FAILED' }
    }
    & $toolchain.Exe (Join-Path $script:HostingRepo 'tests\runtime-witness\s2-hosting-startup\bin\Release\net9.0\S2HostingStartupFixture.dll') `
        (Join-Path $script:HostingRepo 'pilot\runtime-witness\HostingStartup\bin\Release\net9.0\TraceRuntimeWitnessS2Hook.dll') `
        ([IO.Path]::GetFullPath($NativeProfilerPath)) > (Join-Path $script:HostingOutput 'summary.json') `
        2> (Join-Path $script:HostingOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:HostingOutput 'fixture.exit'), [string]$runExit, $script:HostingUtf8)
    $ErrorActionPreference = 'Stop'
    $summary = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $script:HostingOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or
        $summary.productCapability -ne 'DISABLED' -or $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        $summary.scope -ne 'ACTUAL_HOSTING_STARTUP_RECEIVING_NATIVE') { throw 'HOSTING_FOCUS_FAILED' }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'HOSTING_CANDIDATE_CHANGED' }
    $receipt = [ordered]@{sourceCommit=$head;exit=$runExit;state=$summary.state;passed=$summary.passed;failed=$summary.failed;
        nativeSha256=$summary.nativeSha256;hookSha256=$summary.hookSha256;scope=$summary.scope;
        productCapability=$summary.productCapability;confirmedClaims=$summary.confirmedClaims;wrongConfirmed=$summary.wrongConfirmed}
    [IO.File]::WriteAllText((Join-Path $script:HostingOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4), $script:HostingUtf8)
    [IO.File]::WriteAllText((Join-Path $script:HostingOutput 'focus.exit'), '0', $script:HostingUtf8)
    Write-Output ('HOSTING_STARTUP: ' + $summary.passed + ' PASS /0 FAIL; PRODUCT_CLAIMS=0; exit=0'); exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:HostingOutput 'focus.exit'), '1', $script:HostingUtf8)
    Write-Output 'HOSTING_FOCUS_FAILED'; exit 1
} finally { Pop-Location }
