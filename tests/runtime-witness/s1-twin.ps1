param([string]$WorkDirectory, [string]$ManifestPath, [string]$PackagePin)
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
. (Join-Path $repo 'pilot\runtime-witness\dotnet-root.ps1')
try { $toolchain = Initialize-WitnessDotnet } catch { Write-Output $_.Exception.Message; exit 3 }
$dotnet = $toolchain.Exe
if (-not $WorkDirectory) { $WorkDirectory = Join-Path $repo '.trace\rw-s1\twin-work' }
$work = [IO.Path]::GetFullPath($WorkDirectory)
if (-not $work.StartsWith((Join-Path $repo '.trace\rw-s1\'), [StringComparison]::OrdinalIgnoreCase)) { exit 2 }
New-Item -ItemType Directory -Force -Path $work | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
$inputs = @(& git -C $repo ls-files tests/bank-twin-v3/src/Bank.Web tests/bank-twin-v3/src/Bank.Api tests/bank-twin-v3/lib)
$snapshot = @()
foreach ($relative in $inputs) {
    $source = Join-Path $repo $relative; $target = Join-Path $work ($relative -replace '^tests/bank-twin-v3/', '')
    New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
    # Build only this TRACE-owned snapshot; never the fixture/customer source tree.
    Copy-Item -LiteralPath $source -Destination $target -Force
    $snapshot += @{ source = $source; target = $target; hash = (Get-FileHash -LiteralPath $source).Hash }
}
$packages = [Security.SecurityElement]::Escape((Join-Path $env:USERPROFILE '.nuget\packages'))
$config = Join-Path $work 'NuGet.Config'
[IO.File]::WriteAllText($config, "<configuration><packageSources><clear/><add key='local' value='$packages'/></packageSources><auditSources><clear/></auditSources></configuration>", $utf8)
foreach ($name in @('Api', 'Web')) {
    & $dotnet build (Join-Path $work "src\Bank.$name\Bank.$name.csproj") -c Release --configfile $config -p:NuGetAudit=false -p:UseSharedCompilation=false *> (Join-Path $work "$name-build.log")
    if ($LASTEXITCODE -ne 0) {
        [IO.File]::WriteAllText((Join-Path $work 'twin-summary.json'), '{"state":"NOT_RUN","code":"UNVERIFIED_RW_S1_OFFLINE_TWIN_BUILD_UNAVAILABLE","confirmedClaims":0}', $utf8)
        exit 3
    }
}
foreach ($item in $snapshot) {
    if ((Get-FileHash -LiteralPath $item.source).Hash -ne $item.hash -or (Get-FileHash -LiteralPath $item.target).Hash -ne $item.hash) { exit 1 }
}
$oldManifest = $env:TRACE_RW_MANIFEST; $oldPin = $env:TRACE_RW_PACKAGE_PIN
try {
    $env:TRACE_RW_MANIFEST = $ManifestPath; $env:TRACE_RW_PACKAGE_PIN = $PackagePin
    & node (Join-Path $PSScriptRoot 's1-twin.mjs') $work *> (Join-Path $work 'twin.log')
    $result = $LASTEXITCODE
    foreach ($item in $snapshot) {
        if ((Get-FileHash -LiteralPath $item.source).Hash -ne $item.hash -or (Get-FileHash -LiteralPath $item.target).Hash -ne $item.hash) { $result = 1 }
    }
    Write-Output ('RW_S1_TWIN_EXIT=' + $result)
    exit $result
} finally { $env:TRACE_RW_MANIFEST = $oldManifest; $env:TRACE_RW_PACKAGE_PIN = $oldPin }
