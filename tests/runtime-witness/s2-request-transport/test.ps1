param([switch]$SkipBrowser, [switch]$NpOracle)
$ErrorActionPreference = 'Stop'
$script:FocusRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:FocusOutput = Join-Path $script:FocusRepo '.trace\rw-s2-impl'
$script:FocusUtf8 = New-Object Text.UTF8Encoding($false)
New-Item -ItemType Directory -Force -Path $script:FocusOutput | Out-Null
function RunFocus([string]$Name, [string[]]$Arguments) {
    & $script:FocusDotnet @Arguments *> (Join-Path $script:FocusOutput ($Name + '.log'))
    $nativeExit = $LASTEXITCODE
    [IO.File]::WriteAllText((Join-Path $script:FocusOutput ($Name + '.exit')), [string]$nativeExit, $script:FocusUtf8)
    Write-Host ($Name + '_exit=' + $nativeExit)
    if ($Name -ne 'request-transport-build') {
        # Summaries only. No protocol, headers, request/response values or exception text.
        Select-String -LiteralPath (Join-Path $script:FocusOutput ($Name + '.log')) -Pattern '^(PASS=|BROWSER_CHECKS=|ROOT_REQUEST_CHECKS=|ROOT_BROWSER_CHECKS=|NP_ORACLE_CHECKS=|EXPECTED_FAIL=|FAIL=)' |
            ForEach-Object { Write-Host $_.Line }
    }
    return $nativeExit
}
Push-Location $script:FocusRepo
try {
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:FocusRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $script:FocusDotnet = $toolchain.Exe
    $project = 'tests/runtime-witness/s2-request-transport/RequestTransport.csproj'
    $assembly = 'tests/runtime-witness/s2-request-transport/bin/Release/net9.0/RequestTransport.dll'
    $built = RunFocus 'request-transport-build' @('build', $project, '-c', 'Release',
        '--configfile', 'pilot/runtime-witness/NuGet.Config', '-p:UseSharedCompilation=false')
    if ($built -ne 0) { exit 1 }
    $unit = RunFocus 'request-transport-unit' @($assembly)
    if ($unit -ne 0) { exit 1 }
    $rootUnit = RunFocus 'root-request-unit' @($assembly, '--root-request')
    if ($rootUnit -ne 0) { exit 1 }
    if ($NpOracle) {
        $npExit = RunFocus 'np-oracle' @($assembly, '--np-oracle')
        exit $npExit
    }
    if (-not $SkipBrowser) {
        $browser = RunFocus 'request-transport-browser-focus' @($assembly, '--browser')
        if ($browser -ne 0) { exit 1 }
        $rootBrowser = RunFocus 'root-request-browser-focus' @($assembly, '--root-browser')
        if ($rootBrowser -ne 0) { exit 1 }
    }
    [IO.File]::WriteAllText((Join-Path $script:FocusOutput 'request-transport-assembly.sha256'),
        (Get-FileHash -LiteralPath $assembly -Algorithm SHA256).Hash.ToLowerInvariant(), $script:FocusUtf8)
    exit 0
} catch { Write-Output 'RW_S2_BROWSER_FOCUS_FAILED'; exit 1 }
finally { Pop-Location }
