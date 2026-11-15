param([string]$OutputDirectory = (Join-Path $PSScriptRoot 'dist'), [string]$RuntimeMatrix, [switch]$TestRuntimeMatrix)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
. (Join-Path $PSScriptRoot 'dotnet-root.ps1')
try { $toolchain = Initialize-WitnessDotnet } catch { Write-Output $_.Exception.Message; exit 3 }
$dotnet = $toolchain.Exe
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$sourceCommit = (& git -C $repo rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or @(& git -C $repo status --porcelain).Count -ne 0) { Write-Output 'TRACE_STOPPED_RW_S1_DIRTY_CANDIDATE'; exit 1 }
if ($RuntimeMatrix -and $TestRuntimeMatrix) { Write-Output 'TRACE_STOPPED_RW_S1_MATRIX_PROVENANCE'; exit 1 }
$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$refRoot = Join-Path $toolchain.Packs 'Microsoft.NETCore.App.Ref'
if (-not (Get-ChildItem -LiteralPath $refRoot -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '5.*' })) {
    Write-Output 'UNVERIFIED_RW_S1_NET5_REFERENCE_PACK_NOT_FOUND'
    exit 3
}
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
foreach ($project in @('Hook','Receiver')) {
    $properties = @()
    if ($project -eq 'Receiver') {
        $patch = $toolchain.Runtimes | Where-Object { $_ -match '^Microsoft.NETCore.App 9\.' } | ForEach-Object { ($_ -split ' ')[1] } | Sort-Object { [version]$_ } -Descending | Select-Object -First 1
        if (-not $patch) { Write-Output 'UNVERIFIED_RW_S1_RUNTIME_NOT_TESTED'; exit 3 }
        $properties += "-p:RuntimeFrameworkVersion=$patch"
    }
    & $dotnet publish (Join-Path $PSScriptRoot "$project\$project.csproj") -c Release --configfile (Join-Path $PSScriptRoot 'NuGet.Config') -p:UseSharedCompilation=false @properties -o (Join-Path $OutputDirectory $project) *> (Join-Path $OutputDirectory "$project-build.log")
    if ($LASTEXITCODE -ne 0) { Write-Output "TRACE_STOPPED_RW_S1_BUILD_FAILED_$project"; exit 1 }
}
$hookFile = Join-Path $OutputDirectory 'Hook\TraceRuntimeWitnessHook.dll'
$receiverFile = Join-Path $OutputDirectory 'Receiver\TraceRuntimeWitnessReceiver.dll'
$manifestPath = Join-Path $OutputDirectory 'integrity.json'
& $dotnet $receiverFile --build-manifest ([IO.Path]::GetFullPath($OutputDirectory)) ([IO.Path]::GetFullPath($hookFile)) *> (Join-Path $OutputDirectory 'manifest-build.log')
if ($LASTEXITCODE -ne 0) { Write-Output 'TRACE_STOPPED_RW_S1_PACKAGE_PIN'; exit 1 }
if ($TestRuntimeMatrix) {
    $matrixDirectory = Join-Path $OutputDirectory 'runtime-matrix'
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $repo 'tests\runtime-witness\s1-runtime-matrix.ps1') -OutputDirectory $matrixDirectory -HookPath $hookFile -ReceiverPath $receiverFile *> (Join-Path $OutputDirectory 'runtime-matrix.log')
    if ($LASTEXITCODE -ne 0) { Write-Output 'TRACE_STOPPED_RW_S1_MATRIX_PROVENANCE'; exit 1 }
    $RuntimeMatrix = Join-Path $matrixDirectory 'matrix.json'
}
if ((& git -C $repo rev-parse HEAD).Trim() -cne $sourceCommit -or @(& git -C $repo status --porcelain).Count -ne 0) { Write-Output 'TRACE_STOPPED_RW_S1_CANDIDATE_CHANGED'; exit 1 }
if ($RuntimeMatrix) {
    . (Join-Path $PSScriptRoot 'package-pin.ps1')
    try { $pin = Set-WitnessPackageRuntimeAcceptance -ManifestPath $manifestPath -RuntimeMatrix $RuntimeMatrix -ExpectedSourceCommit $sourceCommit } catch { Write-Output $_.Exception.Message; exit 1 }
} else { $pin = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant() }
# This digest must be delivered independently by the operator/TRACE package authority.
Write-Output ('RW_S1_PACKAGE_PIN=' + $pin)
if ($RuntimeMatrix) { Write-Output 'RW_S1_RUNTIME_CAPABILITY_PASS' } else { Write-Output 'RW_S1_RUNTIME_ACCEPTANCE_PENDING' }
exit 0
