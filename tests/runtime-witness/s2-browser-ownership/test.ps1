param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$script:OwnershipRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:OwnershipOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $script:OwnershipRepo ('.trace\rw-s2-impl\ownership-' + [Guid]::NewGuid().ToString('N'))
}
$utf8 = New-Object Text.UTF8Encoding($false)
if (Test-Path -LiteralPath $script:OwnershipOutput) { Write-Output 'OWNERSHIP_OUTPUT_NOT_FRESH'; exit 1 }
New-Item -ItemType Directory -Path $script:OwnershipOutput | Out-Null
$previousArguments = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
Push-Location $script:OwnershipRepo
try {
    $head = (& git rev-parse HEAD).Trim()
    if ($LASTEXITCODE -ne 0 -or @(& git status --porcelain).Count) { throw 'OWNERSHIP_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:OwnershipRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--disable-background-networking --disable-component-update --disable-sync --disable-features=OptimizationHints,MediaRouter --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"'
    $rows = @()
    foreach ($kind in @('Ownership', 'TcpOwnership')) {
        $ErrorActionPreference = 'Continue'
        & $toolchain.Exe build (Join-Path $PSScriptRoot ($kind + '.csproj')) -c Release `
            --configfile (Join-Path $script:OwnershipRepo 'pilot\runtime-witness\NuGet.Config') `
            -p:UseSharedCompilation=false *> (Join-Path $script:OwnershipOutput ($kind + '-build.log'))
        $built = $LASTEXITCODE
        if ($built -ne 0) { throw 'OWNERSHIP_BUILD_FAILED' }
        $framework = if ($kind -eq 'Ownership') { 'net9.0-windows' } else { 'net9.0' }
        $assembly = Join-Path $PSScriptRoot ('bin\Release\' + $framework + '\' + $kind + '.dll')
        & $toolchain.Exe $assembly *> (Join-Path $script:OwnershipOutput ($kind + '.log'))
        $runExit = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        [IO.File]::WriteAllText((Join-Path $script:OwnershipOutput ($kind + '.exit')), [string]$runExit, $utf8)
        if ($runExit -ne 0) { throw 'OWNERSHIP_TEST_FAILED' }
        $summary = Select-String -LiteralPath (Join-Path $script:OwnershipOutput ($kind + '.log')) -Pattern '^(OWNERSHIP|TCP)_PASS=\d+;FAIL=0;WRONG_CONFIRMED=0;PRODUCT_CLAIMS=0$'
        if (@($summary).Count -ne 1) { throw 'OWNERSHIP_SUMMARY_MISSING' }
        $passed = [int]([regex]::Match($summary.Line, '_PASS=(\d+)').Groups[1].Value)
        $rows += @{ kind=$kind;passed=$passed;failed=0;exit=$runExit;assemblySha256=(Get-FileHash -LiteralPath $assembly).Hash.ToLowerInvariant() }
        Write-Output $summary.Line
    }
    if ((& git rev-parse HEAD).Trim() -cne $head -or @(& git status --porcelain).Count) { throw 'OWNERSHIP_CANDIDATE_CHANGED' }
    [IO.File]::WriteAllText((Join-Path $script:OwnershipOutput 'receipt.json'), (@{
        sourceCommit=$head;state='PASS';rows=$rows;wrongConfirmed=0;confirmedClaims=0;exit=0
    } | ConvertTo-Json -Depth 5), $utf8)
    [IO.File]::WriteAllText((Join-Path $script:OwnershipOutput 'focus.exit'), '0', $utf8)
    exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:OwnershipOutput 'focus.exit'), '1', $utf8)
    Write-Output 'OWNERSHIP_FOCUS_FAILED'; exit 1
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previousArguments
    Pop-Location
}
