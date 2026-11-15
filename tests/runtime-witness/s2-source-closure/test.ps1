param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$script:ClosureRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:ClosureOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:ClosureRepo ('.trace\rw-s2-impl\source-closure-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
$script:ClosureUtf8 = New-Object Text.UTF8Encoding($false)
if ((Test-Path -LiteralPath $script:ClosureOutput) -and @(Get-ChildItem -LiteralPath $script:ClosureOutput -Force).Count) {
    Write-Output 'SOURCE_CLOSURE_OUTPUT_NOT_FRESH'; exit 1
}
New-Item -ItemType Directory -Force -Path $script:ClosureOutput | Out-Null
Push-Location $script:ClosureRepo
try {
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'SOURCE_CLOSURE_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:ClosureRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $ErrorActionPreference = 'Continue'
    & $toolchain.Exe build (Join-Path $script:ClosureRepo 'tests\runtime-witness\s2-source-closure\Closure.csproj') `
        -c Release --configfile (Join-Path $script:ClosureRepo 'pilot\runtime-witness\NuGet.Config') `
        -p:UseSharedCompilation=false *> (Join-Path $script:ClosureOutput 'build.log')
    $buildExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:ClosureOutput 'build.exit'), [string]$buildExit, $script:ClosureUtf8)
    if ($buildExit -ne 0) { throw 'SOURCE_CLOSURE_BUILD_FAILED' }
    & $toolchain.Exe (Join-Path $script:ClosureRepo 'tests\runtime-witness\s2-source-closure\bin\Release\net9.0\ControllerSourceClosureFixture.dll') `
        $script:ClosureOutput > (Join-Path $script:ClosureOutput 'summary.json') 2> (Join-Path $script:ClosureOutput 'stderr.log')
    $runExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:ClosureOutput 'run.exit'), [string]$runExit, $script:ClosureUtf8)
    $ErrorActionPreference = 'Stop'
    $summary = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $script:ClosureOutput 'summary.json') | ConvertFrom-Json
    if ($runExit -ne 0 -or $summary.state -ne 'PASS' -or $summary.failed -ne 0 -or $summary.passed -le 0 -or
        $summary.productCapability -ne 'DISABLED' -or $summary.confirmedClaims -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        $summary.scope -ne 'PINNED_DISK_SOURCE_REBUILD') { throw 'SOURCE_CLOSURE_FOCUS_FAILED' }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'SOURCE_CLOSURE_CANDIDATE_CHANGED' }
    $receipt = [ordered]@{sourceCommit=$head; exit=$runExit; state=$summary.state; passed=$summary.passed; failed=$summary.failed;
        scope=$summary.scope; productCapability=$summary.productCapability; confirmedClaims=$summary.confirmedClaims; wrongConfirmed=$summary.wrongConfirmed}
    [IO.File]::WriteAllText((Join-Path $script:ClosureOutput 'receipt.json'), ($receipt | ConvertTo-Json -Depth 4), $script:ClosureUtf8)
    [IO.File]::WriteAllText((Join-Path $script:ClosureOutput 'focus.exit'), '0', $script:ClosureUtf8)
    Write-Output ('SOURCE_CLOSURE: ' + $summary.passed + ' PASS /0 FAIL; PRODUCT_CLAIMS=0; exit=0'); exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:ClosureOutput 'focus.exit'), '1', $script:ClosureUtf8)
    Write-Output 'SOURCE_CLOSURE_FOCUS_FAILED'; exit 1
} finally { Pop-Location }
