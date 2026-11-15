param([string]$OutputDirectory, [string]$NativeProfilerPath)
$ErrorActionPreference = 'Continue'
$g8BrowserRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$g8BrowserOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $g8BrowserRepo ('.trace\rw-s2-g8-browser-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$g8BrowserUtf8 = New-Object Text.UTF8Encoding($false)
$g8BrowserExit = 1; $g8BrowserOwnsOutput = $false
$g8BrowserKeys = @('TRACE_DOTNET_ROOT', 'TRACE_G8_DOTNET', 'TRACE_G8_BROWSER_DLL', 'TRACE_G8_BROWSER_NATIVE')
$g8BrowserPrior = @{}
foreach ($key in $g8BrowserKeys) { $g8BrowserPrior[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
Push-Location $g8BrowserRepo
try {
    if ((Test-Path -LiteralPath $g8BrowserOutput) -and @(Get-ChildItem -LiteralPath $g8BrowserOutput -Force).Count) {
        throw 'G8_BROWSER_OUTPUT_NOT_FRESH'
    }
    New-Item -ItemType Directory -Force -Path $g8BrowserOutput -ErrorAction Stop | Out-Null
    $g8BrowserOwnsOutput = $true
    $head = "$(& git rev-parse HEAD)".Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'G8_BROWSER_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $g8BrowserRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $sdk = "$(& $toolchain.Exe --version)".Trim()
    if ($LASTEXITCODE -ne 0 -or $sdk -ne '9.0.318') { throw 'G8_BROWSER_SDK_MISMATCH' }
    $chrome = if ($env:TRACE_RW_CHROME) { $env:TRACE_RW_CHROME } else { Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe' }
    $chrome = [IO.Path]::GetFullPath($chrome)
    $chromeHash = (Get-FileHash -LiteralPath $chrome -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $g8BrowserOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $g8BrowserRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $g8BrowserOutput 'native-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'G8_BROWSER_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    $NativeProfilerPath = [IO.Path]::GetFullPath($NativeProfilerPath)
    $nativeHash = (Get-FileHash -LiteralPath $NativeProfilerPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant()
    & $toolchain.Exe build (Join-Path $g8BrowserRepo 'tests\runtime-witness\s2-g8-http\G8Http.csproj') -c Release `
        --configfile (Join-Path $g8BrowserRepo 'pilot\runtime-witness\NuGet.Config') -p:UseSharedCompilation=false `
        *> (Join-Path $g8BrowserOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $g8BrowserOutput 'fixture-build.exit'), [string]$buildExit, $g8BrowserUtf8)
    if ($buildExit -ne 0) { throw 'G8_BROWSER_BUILD_FAILED' }
    $fixture = Join-Path $g8BrowserRepo 'tests\runtime-witness\s2-g8-http\bin\Release\net9.0\G8HttpFixture.dll'
    $fixtureHash = (Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash.ToLowerInvariant()
    $env:TRACE_G8_DOTNET = $toolchain.Exe; $env:TRACE_G8_BROWSER_DLL = $fixture; $env:TRACE_G8_BROWSER_NATIVE = $NativeProfilerPath
    & node --test --test-reporter=tap (Join-Path $PSScriptRoot 'browser.test.mjs') *> (Join-Path $g8BrowserOutput 'browser.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $g8BrowserOutput 'browser.exit'), [string]$runExit, $g8BrowserUtf8)
    $log = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $g8BrowserOutput 'browser.log')
    $passMatch = [regex]::Match($log, '(?m)^# pass (\d+)\r?$')
    if ($runExit -ne 0 -or -not $passMatch.Success -or [int]$passMatch.Groups[1].Value -ne 28 -or
        $log -notmatch '(?m)^# fail 0\r?$' -or $log -notmatch '(?m)^# skipped 0\r?$') { throw 'G8_BROWSER_FOCUS_FAILED' }
    if ($fixtureHash -ne (Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash.ToLowerInvariant() -or
        $nativeHash -ne (Get-FileHash -LiteralPath $NativeProfilerPath -Algorithm SHA256).Hash.ToLowerInvariant() -or
        $chromeHash -ne (Get-FileHash -LiteralPath $chrome -Algorithm SHA256).Hash.ToLowerInvariant()) { throw 'G8_BROWSER_ARTIFACT_CHANGED' }
    $endHead = "$(& git rev-parse HEAD)".Trim()
    if ($LASTEXITCODE -ne 0 -or $endHead -ne $head -or @(& git status --porcelain).Count) { throw 'G8_BROWSER_CANDIDATE_CHANGED' }
    $receipt = [ordered]@{ sourceCommit=$head; scope='OFFLINE_SYNTHETIC_G8_CDP_DOM_REPLAY_OBSERVATION';
        state='PASS'; passed=28; failed=0; skipped=0; exit=$runExit; buildExit=$buildExit; sdk=$sdk;
        vendorManifestSha256=(Get-FileHash -LiteralPath (Join-Path $g8BrowserRepo 'pilot\runtime-witness\vendor\manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant();
        nativeSha256=$nativeHash; fixtureSha256=$fixtureHash; chromeLauncherSha256=$chromeHash;
        chromeLauncherVersion=(Get-Item -LiteralPath $chrome).VersionInfo.ProductVersion;
        parserLineage='UNVERIFIED'; productCapability='DISABLED'; confirmedClaims=0; wrongConfirmed=0;
        bodyPersisted=$false; payloadHashPersisted=$false }
    [IO.File]::WriteAllText((Join-Path $g8BrowserOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 3), $g8BrowserUtf8)
    $g8BrowserExit = 0
    Write-Output 'G8_BROWSER: 28 PASS /0 FAIL /0 SKIP; CLAIM_PROMOTIONS=0; PARSER=UNVERIFIED; exit=0'
} catch {
    $code = if ($_.Exception.Message -cmatch '^G8_BROWSER_[A-Z0-9_]+$') { $_.Exception.Message } else { 'G8_BROWSER_EXECUTION_ERROR' }
    if ($g8BrowserOwnsOutput) { [IO.File]::WriteAllText((Join-Path $g8BrowserOutput 'focus.code'), $code, $g8BrowserUtf8) }
    Write-Output $code
} finally {
    if ($g8BrowserOwnsOutput) { [IO.File]::WriteAllText((Join-Path $g8BrowserOutput 'focus.exit'), [string]$g8BrowserExit, $g8BrowserUtf8) }
    foreach ($key in $g8BrowserKeys) { [Environment]::SetEnvironmentVariable($key, $g8BrowserPrior[$key], 'Process') }
    Pop-Location
}
exit $g8BrowserExit
