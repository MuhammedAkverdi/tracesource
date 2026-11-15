param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$script:CompilerRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:CompilerOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:CompilerRepo ('.trace\rw-s2-impl\razor-compiler-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$script:CompilerUtf8 = New-Object Text.UTF8Encoding($false)
# Preserve earlier runs/FAIL evidence. Each run must use a fresh output directory.
if ((Test-Path -LiteralPath $script:CompilerOutput) -and
    @(Get-ChildItem -LiteralPath $script:CompilerOutput -Force).Count) {
    Write-Output 'RAZOR_COMPILER_OUTPUT_NOT_FRESH'
    exit 1
}
New-Item -ItemType Directory -Force -Path $script:CompilerOutput | Out-Null
Push-Location $script:CompilerRepo
try {
    $candidate = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'RAZOR_COMPILER_DIRTY_CANDIDATE' }
    [IO.File]::WriteAllText((Join-Path $script:CompilerOutput 'head.txt'), $candidate, $script:CompilerUtf8)
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:CompilerRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $sdk = (& $toolchain.Exe --version).Trim()
    if ($LASTEXITCODE -ne 0 -or $sdk -ne '9.0.318') { throw 'RAZOR_COMPILER_SDK_PROFILE_UNSUPPORTED' }
    $compiler = Join-Path $env:TRACE_DOTNET_ROOT 'sdk\9.0.318\Sdks\Microsoft.NET.Sdk.Razor\source-generators\Microsoft.CodeAnalysis.Razor.Compiler.dll'
    $compilerPin = (Get-FileHash -LiteralPath $compiler -Algorithm SHA256).Hash.ToLowerInvariant()
    $ErrorActionPreference = 'Continue'
    & $toolchain.Exe build (Join-Path $script:CompilerRepo 'tests\runtime-witness\s2-razor-compiler\Compiler.csproj') `
        -c Release --configfile (Join-Path $script:CompilerRepo 'pilot\runtime-witness\NuGet.Config') `
        -p:UseSharedCompilation=false *> (Join-Path $script:CompilerOutput 'fixture-build.log')
    $buildExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    [IO.File]::WriteAllText((Join-Path $script:CompilerOutput 'fixture-build.exit'), [string]$buildExit, $script:CompilerUtf8)
    if ($buildExit -ne 0) { throw 'RAZOR_COMPILER_BUILD_FAILED' }
    $fixture = Join-Path $script:CompilerRepo 'tests\runtime-witness\s2-razor-compiler\bin\Release\net9.0\Compiler.dll'
    $ErrorActionPreference = 'Continue'
    & $toolchain.Exe $fixture > (Join-Path $script:CompilerOutput 'summary.json') 2> (Join-Path $script:CompilerOutput 'fixture.stderr.log')
    $runExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    [IO.File]::WriteAllText((Join-Path $script:CompilerOutput 'fixture.exit'), [string]$runExit, $script:CompilerUtf8)
    $summary = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $script:CompilerOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or
        $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        $summary.observationScope -ne 'INSTRUMENTED_COMPILER_CALLS_ONLY' -or $summary.productCapability -ne 'DISABLED' -or
        $summary.sourceClosure -ne 'UNVERIFIED' -or $summary.outputLineage -ne 'UNVERIFIED' -or $summary.parserLineage -ne 'UNVERIFIED') {
        throw 'RAZOR_COMPILER_FOCUS_FAILED'
    }
    if ((& git rev-parse HEAD).Trim() -ne $candidate -or @(& git status --porcelain).Count -or
        (Get-FileHash -LiteralPath $compiler -Algorithm SHA256).Hash.ToLowerInvariant() -ne $compilerPin) {
        throw 'RAZOR_COMPILER_CANDIDATE_CHANGED'
    }
    $receipt = [pscustomobject]@{ sourceCommit = $candidate; sdk = $sdk; compilerSha256 = $compilerPin;
        fixtureSha256 = $summary.fixtureSha256; state = $summary.state; passed = $summary.passed; failed = $summary.failed;
        observationScope = $summary.observationScope; productCapability = $summary.productCapability;
        sourceClosure = $summary.sourceClosure; outputLineage = $summary.outputLineage; parserLineage = $summary.parserLineage;
        confirmedClaims = $summary.confirmedClaims; wrongConfirmed = $summary.wrongConfirmed; exit = $runExit }
    [IO.File]::WriteAllText((Join-Path $script:CompilerOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4) + "`n", $script:CompilerUtf8)
    [IO.File]::WriteAllText((Join-Path $script:CompilerOutput 'focus.exit'), '0', $script:CompilerUtf8)
    Write-Output ('RAZOR_COMPILER: ' + $summary.passed + ' PASS /0 FAIL; CLAIM_PROMOTIONS=0; exit=0')
    exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:CompilerOutput 'focus.exit'), '1', $script:CompilerUtf8)
    Write-Output 'RAZOR_COMPILER_SPIKE_FAILED'
    exit 1
} finally { Pop-Location }
