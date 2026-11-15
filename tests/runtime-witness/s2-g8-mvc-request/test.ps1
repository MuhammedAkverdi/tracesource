param([string]$OutputDirectory, [string]$NativeProfilerPath)
$ErrorActionPreference = 'Continue'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$output = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $repo ('.trace\g8-mvc-request-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff')) }
$utf8 = New-Object Text.UTF8Encoding($false)
$exitCode = 1
Push-Location $repo
try {
    if (@(& git status --porcelain).Count) { throw 'G8_MVC_REQUEST_DIRTY' }
    $head = "$(& git rev-parse HEAD)".Trim()
    if ((Test-Path -LiteralPath $output) -and @(Get-ChildItem -LiteralPath $output -Force).Count) { throw 'G8_MVC_REQUEST_OUTPUT_NOT_FRESH' }
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    $dotnet = Join-Path $env:LOCALAPPDATA 'trace-dotnet\dotnet.exe'
    if ("$(& $dotnet --version)".Trim() -ne '9.0.318') { throw 'G8_MVC_REQUEST_SDK_MISMATCH' }
    if (-not $NativeProfilerPath) {
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $repo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory (Join-Path $output 'native') *> (Join-Path $output 'native-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'G8_MVC_REQUEST_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $output 'native\TraceClrInvocationSpike.dll'
    }
    $NativeProfilerPath = [IO.Path]::GetFullPath($NativeProfilerPath)
    & $dotnet build (Join-Path $repo 'tests\bank-twin-v3\src\Bank.Api\Bank.Api.csproj') -c Release -p:UseSharedCompilation=false -p:NuGetAudit=false "-p:RestoreSources=$env:USERPROFILE\.nuget\packages" *> (Join-Path $output 'api-build.log')
    if ($LASTEXITCODE -ne 0) { throw 'G8_MVC_REQUEST_API_BUILD_FAILED' }
    & $dotnet build (Join-Path $PSScriptRoot 'Request.csproj') -c Release --configfile (Join-Path $repo 'pilot\runtime-witness\NuGet.Config') -p:UseSharedCompilation=false *> (Join-Path $output 'build.log')
    if ($LASTEXITCODE -ne 0) { throw 'G8_MVC_REQUEST_BUILD_FAILED' }
    $fixture = Join-Path $PSScriptRoot 'bin\Release\net9.0\G8MvcRequestFixture.dll'
    $hash = (Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash.ToLowerInvariant()
    $nativeHash = (Get-FileHash -LiteralPath $NativeProfilerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    & $dotnet $fixture $NativeProfilerPath > (Join-Path $output 'summary.json') 2> (Join-Path $output 'stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $output 'run.exit'),[string]$runExit,$utf8)
    $result = Get-Content -Raw -Encoding UTF8 (Join-Path $output 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $result.state -ne 'PASS' -or $result.failed -ne 0 -or $result.passed -lt 10 -or $result.uiSource -ne 0 -or $result.wrongConfirmed -ne 0) { throw 'G8_MVC_REQUEST_FOCUS_FAILED' }
    if ("$(& git rev-parse HEAD)".Trim() -ne $head -or @(& git status --porcelain).Count -or
        (Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash -or
        (Get-FileHash -LiteralPath $NativeProfilerPath -Algorithm SHA256).Hash.ToLowerInvariant() -ne $nativeHash) { throw 'G8_MVC_REQUEST_SOURCE_CHANGED' }
    $receipt = [ordered]@{sourceCommit=$head;scope=$result.scope;passed=$result.passed;failed=0;exit=0;uiSource=0;wrongConfirmed=0;fixtureSha256=$hash;nativeSha256=$nativeHash;bodyPersisted=$false}
    [IO.File]::WriteAllText((Join-Path $output 'receipt.json'),($receipt|ConvertTo-Json -Depth 5),$utf8)
    $exitCode=0; Write-Output ('G8_MVC_REQUEST_PASS: '+$result.passed+'; UI_SOURCE=0; WRONG=0')
} catch { Write-Output $(if ($_.Exception.Message -cmatch '^G8_[A-Z0-9_]+$') {$_.Exception.Message} else {'G8_MVC_REQUEST_RUN_FAILED'}) }
finally { [IO.File]::WriteAllText(($output+'.exit'),[string]$exitCode,$utf8); Pop-Location }
exit $exitCode
