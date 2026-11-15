param([string]$OutputDirectory, [string]$NativeProfilerPath)
$ErrorActionPreference = 'Continue'
$script:G8HttpRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:G8HttpOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:G8HttpRepo ('.trace\rw-s2-g8-http-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$script:G8HttpUtf8 = New-Object Text.UTF8Encoding($false)
$script:G8HttpOwnsOutput = $false
$script:G8HttpExit = 1
$script:G8HttpPriorRoot = $env:TRACE_DOTNET_ROOT
Push-Location $script:G8HttpRepo
try {
    if ((Test-Path -LiteralPath $script:G8HttpOutput) -and @(Get-ChildItem -LiteralPath $script:G8HttpOutput -Force).Count) {
        throw 'G8_HTTP_OUTPUT_NOT_FRESH'
    }
    New-Item -ItemType Directory -Force -Path $script:G8HttpOutput -ErrorAction Stop | Out-Null
    $script:G8HttpOwnsOutput = $true
    $head = "$(& git rev-parse HEAD)".Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'G8_HTTP_DIRTY_CANDIDATE' }
    [IO.File]::WriteAllText((Join-Path $script:G8HttpOutput 'head.txt'), $head, $script:G8HttpUtf8)
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:G8HttpRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $sdk = "$(& $toolchain.Exe --version)".Trim()
    if ($LASTEXITCODE -ne 0 -or $sdk -ne '9.0.318') { throw 'G8_HTTP_SDK_MISMATCH' }
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:G8HttpOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:G8HttpRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:G8HttpOutput 'native-build.log')
        $nativeExit = $LASTEXITCODE
        [IO.File]::WriteAllText((Join-Path $script:G8HttpOutput 'native-build.exit'), [string]$nativeExit, $script:G8HttpUtf8)
        if ($nativeExit -ne 0) { throw 'G8_HTTP_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    $NativeProfilerPath = [IO.Path]::GetFullPath($NativeProfilerPath)
    $nativeHash = (Get-FileHash -LiteralPath $NativeProfilerPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    & $toolchain.Exe build (Join-Path $PSScriptRoot 'G8Http.csproj') -c Release `
        --configfile (Join-Path $script:G8HttpRepo 'pilot\runtime-witness\NuGet.Config') -p:UseSharedCompilation=false `
        *> (Join-Path $script:G8HttpOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:G8HttpOutput 'fixture-build.exit'), [string]$buildExit, $script:G8HttpUtf8)
    if ($buildExit -ne 0) { throw 'G8_HTTP_BUILD_FAILED' }
    $fixture = Join-Path $PSScriptRoot 'bin\Release\net9.0\G8HttpFixture.dll'
    $fixtureHash = (Get-FileHash -LiteralPath $fixture -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    & $toolchain.Exe $fixture $NativeProfilerPath > (Join-Path $script:G8HttpOutput 'summary.json') `
        2> (Join-Path $script:G8HttpOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:G8HttpOutput 'fixture.exit'), [string]$runExit, $script:G8HttpUtf8)
    $summary = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $script:G8HttpOutput 'summary.json') -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or $summary.passed -lt 1014 -or
        $summary.productCapability -ne 'DISABLED' -or $summary.parserLineage -ne 'UNVERIFIED' -or
        $summary.sourceClosure -ne 'UNVERIFIED' -or $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        $summary.scope -ne 'NATIVE_RECEIVING_MANAGED_MVC_RESPONSE_ONLY') { throw 'G8_HTTP_FOCUS_FAILED' }
    if ($summary.profiles.Count -ne 3 -or ($summary.profiles.name -join ',') -ne 'clean,missing-parser,disabled' -or
        @($summary.profiles | Where-Object { $_.exit -ne 0 -or $_.failed -ne 0 -or $_.state -ne 'PASS' }).Count -or
        $summary.nativeSha256 -ne $nativeHash -or $summary.fixtureSha256 -ne $fixtureHash) { throw 'G8_HTTP_PROFILE_OR_PIN_MISMATCH' }
    if ($nativeHash -ne (Get-FileHash -LiteralPath $NativeProfilerPath -Algorithm SHA256).Hash.ToLowerInvariant() -or
        $fixtureHash -ne (Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash.ToLowerInvariant()) { throw 'G8_HTTP_ARTIFACT_CHANGED' }
    $endHead = "$(& git rev-parse HEAD)".Trim()
    if ($LASTEXITCODE -ne 0 -or $endHead -ne $head -or @(& git status --porcelain).Count) { throw 'G8_HTTP_CANDIDATE_CHANGED' }
    $receipt = [ordered]@{ sourceCommit=$head; state=$summary.state; passed=$summary.passed; failed=$summary.failed;
        exit=$runExit; buildExit=$buildExit; sdk=$sdk; nativeSha256=$nativeHash; fixtureSha256=$fixtureHash;
        scope=$summary.scope; productCapability=$summary.productCapability; parserLineage=$summary.parserLineage;
        sourceClosure=$summary.sourceClosure; confirmedClaims=$summary.confirmedClaims; wrongConfirmed=$summary.wrongConfirmed;
        profiles=$summary.profiles }
    [IO.File]::WriteAllText((Join-Path $script:G8HttpOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4), $script:G8HttpUtf8)
    $script:G8HttpExit = 0
    Write-Output ('G8_HTTP: ' + $summary.passed + ' PASS /0 FAIL; CLAIM_PROMOTIONS=0; exit=0')
} catch {
    $code = if ($_.Exception.Message -cmatch '^G8_HTTP_[A-Z0-9_]+$') { $_.Exception.Message } else { 'G8_HTTP_EXECUTION_ERROR' }
    if ($script:G8HttpOwnsOutput) { [IO.File]::WriteAllText((Join-Path $script:G8HttpOutput 'focus.code'), $code, $script:G8HttpUtf8) }
    Write-Output $code
} finally {
    if ($script:G8HttpOwnsOutput) { [IO.File]::WriteAllText((Join-Path $script:G8HttpOutput 'focus.exit'), [string]$script:G8HttpExit, $script:G8HttpUtf8) }
    $env:TRACE_DOTNET_ROOT = $script:G8HttpPriorRoot
    Pop-Location
}
exit $script:G8HttpExit
