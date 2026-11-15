param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$g8BuildRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$g8BuildOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $g8BuildRepo ('.trace\rw-s2-g8-build-focus-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$g8BuildUtf8 = New-Object Text.UTF8Encoding($false)
$g8BuildOwnsOutput = $false
$g8BuildExit = 1
Push-Location $g8BuildRepo
try {
    if ((Test-Path -LiteralPath $g8BuildOutput) -and @(Get-ChildItem -LiteralPath $g8BuildOutput -Force).Count) {
        throw 'G8_BUILD_FOCUS_OUTPUT_NOT_FRESH'
    }
    New-Item -ItemType Directory -Force -Path $g8BuildOutput | Out-Null
    $g8BuildOwnsOutput = $true
    $candidate = "$(& git rev-parse HEAD)".Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'G8_BUILD_FOCUS_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $g8BuildRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $sdk = "$(& $toolchain.Exe --version)".Trim()
    if ($LASTEXITCODE -ne 0 -or $sdk -ne '9.0.318') { throw 'G8_BUILD_FOCUS_SDK_PROFILE_UNSUPPORTED' }
    $compiler = Join-Path $env:TRACE_DOTNET_ROOT 'sdk\9.0.318\Sdks\Microsoft.NET.Sdk.Razor\source-generators\Microsoft.CodeAnalysis.Razor.Compiler.dll'
    $compilerPin = (Get-FileHash -LiteralPath $compiler -Algorithm SHA256).Hash.ToLowerInvariant()
    $ErrorActionPreference = 'Continue'
    & $toolchain.Exe build (Join-Path $PSScriptRoot 'Compiler.csproj') -c Release --no-restore -p:UseSharedCompilation=false `
        *> (Join-Path $g8BuildOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    [IO.File]::WriteAllText((Join-Path $g8BuildOutput 'fixture-build.exit'), [string]$buildExit, $g8BuildUtf8)
    if ($buildExit -ne 0) { throw 'G8_BUILD_FOCUS_BUILD_FAILED' }
    $fixture = Join-Path $PSScriptRoot 'bin\Release\net9.0\Compiler.dll'
    $ErrorActionPreference = 'Continue'
    & $toolchain.Exe $fixture '--g8-build' > (Join-Path $g8BuildOutput 'summary.json') 2> (Join-Path $g8BuildOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    [IO.File]::WriteAllText((Join-Path $g8BuildOutput 'fixture.exit'), [string]$runExit, $g8BuildUtf8)
    $summary = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $g8BuildOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or $summary.passed -lt 124 -or
        $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        $summary.productCapability -ne 'DISABLED' -or $summary.sourceClosure -ne 'UNVERIFIED' -or
        $summary.outputLineage -ne 'UNVERIFIED' -or $summary.parserLineage -ne 'UNVERIFIED') { throw 'G8_BUILD_FOCUS_FAILED' }
    if ("$(& git rev-parse HEAD)".Trim() -ne $candidate -or @(& git status --porcelain).Count -or
        (Get-FileHash -LiteralPath $compiler -Algorithm SHA256).Hash.ToLowerInvariant() -ne $compilerPin -or
        (Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash.ToLowerInvariant() -ne $summary.fixtureSha256) {
        throw 'G8_BUILD_FOCUS_CANDIDATE_CHANGED'
    }
    $receipt = [pscustomobject]@{ sourceCommit = $candidate; sdk = $sdk; compilerSha256 = $compilerPin;
        fixtureSha256 = $summary.fixtureSha256; state = $summary.state; passed = $summary.passed; failed = $summary.failed;
        scope = 'OWNED_RAZOR_BUILD_TRANSACTION_ONLY'; bankBuildCertified = $false; runtimeDependencyClosureCertified = $false;
        sourceClosure = $summary.sourceClosure; outputLineage = $summary.outputLineage; parserLineage = $summary.parserLineage;
        confirmedClaims = $summary.confirmedClaims; wrongConfirmed = $summary.wrongConfirmed; buildExit = $buildExit; exit = $runExit }
    [IO.File]::WriteAllText((Join-Path $g8BuildOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4) + "`n", $g8BuildUtf8)
    $g8BuildExit = 0
    Write-Output ('G8_BUILD_FOCUS: ' + $summary.passed + ' PASS /0 FAIL; WRONG=0; claims=0; exit=0')
} catch {
    $g8BuildCode = if ($_.Exception.Message -cmatch '^G8_BUILD_[A-Z0-9_]+$') { $_.Exception.Message } else { 'G8_BUILD_FOCUS_FAILED' }
    if ($g8BuildOwnsOutput) { [IO.File]::WriteAllText((Join-Path $g8BuildOutput 'focus.code'), $g8BuildCode, $g8BuildUtf8) }
    Write-Output $g8BuildCode
} finally {
    if ($g8BuildOwnsOutput) { [IO.File]::WriteAllText((Join-Path $g8BuildOutput 'focus.exit'), [string]$g8BuildExit, $g8BuildUtf8) }
    Pop-Location
}
exit $g8BuildExit
