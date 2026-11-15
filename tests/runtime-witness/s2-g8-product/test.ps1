param([string]$OutputDirectory, [string]$NativeProfilerPath, [switch]$OwnedOnly)
$ErrorActionPreference = 'Continue'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$output = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $repo ('.trace\g8-owned-product-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff')) }
$utf8 = New-Object Text.UTF8Encoding($false)
$keys = @('TRACE_G8_PRODUCT_EXE','TRACE_G8_BROWSER_NATIVE','TRACE_G8_OWNED_PRODUCT_OUTPUT','TRACE_G8_DOTNET','TRACE_G8_BROWSER_DLL')
$prior = @{}; foreach ($key in $keys) { $prior[$key] = [Environment]::GetEnvironmentVariable($key,'Process') }
$exitCode = 1
Push-Location $repo
try {
    if (@(& git status --porcelain).Count) { throw 'G8_OWNED_PRODUCT_DIRTY' }
    $head = "$(& git rev-parse HEAD)".Trim()
    if ((Test-Path -LiteralPath $output) -and @(Get-ChildItem -LiteralPath $output -Force).Count) { throw 'G8_OWNED_PRODUCT_OUTPUT_NOT_FRESH' }
    New-Item -ItemType Directory -Force -Path $output | Out-Null
    $dotnet = Join-Path $env:LOCALAPPDATA 'trace-dotnet\dotnet.exe'
    if ("$(& $dotnet --version)".Trim() -ne '9.0.318') { throw 'G8_OWNED_PRODUCT_SDK_MISMATCH' }
    if (-not $NativeProfilerPath) {
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $repo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory (Join-Path $output 'native') *> (Join-Path $output 'native-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'G8_OWNED_PRODUCT_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $output 'native\TraceClrInvocationSpike.dll'
    }
    $NativeProfilerPath = [IO.Path]::GetFullPath($NativeProfilerPath)
    & $dotnet build (Join-Path $PSScriptRoot 'Product.csproj') -c Release --configfile (Join-Path $repo 'pilot\runtime-witness\NuGet.Config') -p:UseSharedCompilation=false *> (Join-Path $output 'product-build.log')
    $buildExit = $LASTEXITCODE
    if ($buildExit -ne 0) { throw 'G8_OWNED_PRODUCT_BUILD_FAILED' }
    $env:TRACE_G8_PRODUCT_EXE = Join-Path $PSScriptRoot 'bin\Release\net9.0-windows\win-x64\RuntimeWitnessProductFixture.exe'
    $env:TRACE_G8_BROWSER_NATIVE = $NativeProfilerPath
    $env:TRACE_G8_OWNED_PRODUCT_OUTPUT = Join-Path $output 'product-result.json'
    $files = @($env:TRACE_G8_PRODUCT_EXE,$NativeProfilerPath,(Join-Path $PSScriptRoot 'bin\Release\net9.0-windows\win-x64\TRACE_BROWSER.dll'),(Join-Path $PSScriptRoot 'bin\Release\net9.0-windows\win-x64\TraceRuntimeWitnessS2Hook.dll'))
    $hashes = @{}; foreach ($file in $files) { $hashes[[IO.Path]::GetFileName($file)] = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() }
    if (-not $OwnedOnly) {
        & $dotnet build (Join-Path $repo 'tests\runtime-witness\s2-g8-http\G8Http.csproj') -c Release --configfile (Join-Path $repo 'pilot\runtime-witness\NuGet.Config') -p:UseSharedCompilation=false *> (Join-Path $output 'http-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'G8_OWNED_PRODUCT_HTTP_BUILD_FAILED' }
        $env:TRACE_G8_DOTNET = $dotnet
        $env:TRACE_G8_BROWSER_DLL = Join-Path $repo 'tests\runtime-witness\s2-g8-http\bin\Release\net9.0\G8HttpFixture.dll'
    }
    $arguments = @('--test','--test-reporter=tap')
    if ($OwnedOnly) { $arguments += @('--test-name-pattern','owned literal') }
    $arguments += (Join-Path $PSScriptRoot 'product.test.mjs')
    & node @arguments *> (Join-Path $output 'product.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $output 'product.exit'),[string]$runExit,$utf8)
    $log = Get-Content -Raw -Encoding UTF8 (Join-Path $output 'product.log')
    $expected = if ($OwnedOnly) {12} else {18}
    if ($runExit -ne 0 -or $log -notmatch ("(?m)^# pass " + $expected + "\r?$") -or $log -notmatch '(?m)^# fail 0\r?$' -or $log -notmatch '(?m)^# skipped 0\r?$') { throw 'G8_OWNED_PRODUCT_FOCUS_FAILED' }
    $result = Get-Content -Raw -Encoding UTF8 (Join-Path $output 'product-result.json') | ConvertFrom-Json
    if ($result.product.sourceCards -ne 1 -or $result.metric.firstStop.code -ne 'LOCAL_UI_SOURCE_TARGET_REACHED' -or $result.metric.wrongConfirmed -ne $false) { throw 'G8_OWNED_PRODUCT_ORACLE_FAILED' }
    foreach ($file in $files) { if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hashes[[IO.Path]::GetFileName($file)]) { throw 'G8_OWNED_PRODUCT_ARTIFACT_CHANGED' } }
    if ("$(& git rev-parse HEAD)".Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'G8_OWNED_PRODUCT_SOURCE_CHANGED' }
    $receipt = [ordered]@{ sourceCommit=$head; scope='TRACE_OWNED_LITERAL_RAZOR_DOCUMENT'; passed=$expected; failed=0; skipped=0; buildExit=$buildExit; exit=$runExit; uiSource=1; wrongConfirmed=0; metric='LOCAL_UI_SOURCE_TARGET_REACHED'; artifactSha256=$hashes; bodyPersisted=$false }
    [IO.File]::WriteAllText((Join-Path $output 'receipt.json'),($receipt|ConvertTo-Json -Depth 5),$utf8)
    $exitCode = 0; Write-Output ("G8_OWNED_PRODUCT_PASS: " + $expected + "; UI_SOURCE=1; WRONG=0")
} catch { Write-Output $(if ($_.Exception.Message -cmatch '^G8_[A-Z0-9_]+$') {$_.Exception.Message} else {'G8_OWNED_PRODUCT_RUN_FAILED'}) }
finally {
    foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key,$prior[$key],'Process') }
    [IO.File]::WriteAllText(($output+'.exit'),[string]$exitCode,$utf8)
    Pop-Location
}
exit $exitCode
