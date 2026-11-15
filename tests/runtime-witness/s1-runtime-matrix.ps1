param([string]$OutputDirectory, [string]$HookPath, [string]$ReceiverPath)
$ErrorActionPreference = 'Stop'
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $repo '.trace\rw-s1\matrix' }
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
. (Join-Path $repo 'pilot\runtime-witness\dotnet-root.ps1')
try { $toolchain = Initialize-WitnessDotnet } catch { Write-Output $_.Exception.Message; exit 3 }
$dotnet = $toolchain.Exe
$installed = $toolchain.Runtimes
$sourceCommit = (& git -C $repo rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $sourceCommit -notmatch '^[a-f0-9]{40}$' -or @(& git -C $repo status --porcelain).Count -ne 0) { Write-Output 'TRACE_STOPPED_RW_S1_DIRTY_CANDIDATE'; exit 1 }
$refRoot = $toolchain.Packs
$hook = Join-Path $repo 'pilot\runtime-witness\Hook\bin\Release\net5.0\TraceRuntimeWitnessHook.dll'
$receiver = Join-Path $repo 'pilot\runtime-witness\Receiver\bin\Release\net9.0\TraceRuntimeWitnessReceiver.dll'
$rows = @(); $allPass = $true
# Both binaries used by the smoke must come from this source commit, never stale bin/ files.
$receiverPatch = $installed | Where-Object { $_ -match '^Microsoft.NETCore.App 9\.' } | ForEach-Object { ($_ -split ' ')[1] } | Sort-Object { [version]$_ } -Descending | Select-Object -First 1
$receiverBuilt = $false
$hookBuilt = $false
if ($HookPath -or $ReceiverPath) {
    # Published binaries are authoritative. Never rebuild either in package mode.
    if (-not $HookPath -or -not $ReceiverPath -or -not (Test-Path -LiteralPath $HookPath -PathType Leaf) -or -not (Test-Path -LiteralPath $ReceiverPath -PathType Leaf)) { Write-Output 'TRACE_STOPPED_RW_S1_PACKAGE_PIN'; exit 1 }
    $hook = [IO.Path]::GetFullPath($HookPath); $receiver = [IO.Path]::GetFullPath($ReceiverPath)
    $receiverBuilt = $true; $hookBuilt = $true
} elseif ($receiverPatch) {
    & $dotnet build (Join-Path $repo 'pilot\runtime-witness\Receiver\Receiver.csproj') -c Release --configfile (Join-Path $repo 'pilot\runtime-witness\NuGet.Config') "-p:RuntimeFrameworkVersion=$receiverPatch" -p:UseSharedCompilation=false *> (Join-Path $OutputDirectory 'receiver-build.log')
    $receiverBuilt = $LASTEXITCODE -eq 0
    & $dotnet restore (Join-Path $repo 'pilot\runtime-witness\Hook\Hook.csproj') --configfile (Join-Path $repo 'pilot\runtime-witness\NuGet.Config') *> (Join-Path $OutputDirectory 'hook-restore.log')
    if ($LASTEXITCODE -eq 0) {
        & $dotnet build (Join-Path $repo 'pilot\runtime-witness\Hook\Hook.csproj') -c Release --no-restore -p:UseSharedCompilation=false *> (Join-Path $OutputDirectory 'hook-build.log')
        $hookBuilt = $LASTEXITCODE -eq 0
    }
}
$hookHash = if ($hookBuilt) { (Get-FileHash -LiteralPath $hook -Algorithm SHA256).Hash.ToLowerInvariant() } else { '' }
$receiverHash = if ($receiverBuilt) { (Get-FileHash -LiteralPath $receiver -Algorithm SHA256).Hash.ToLowerInvariant() } else { '' }
foreach ($major in 5..9) {
    $row = [ordered]@{ clr = $major; control = ('S1-P0' + ($major - 4)); sourceCommit = $sourceCommit; state = 'NOT_RUN'; code = 'UNVERIFIED_RW_S1_RUNTIME_NOT_TESTED'; exit = 3 }
    if (-not $receiverBuilt) { $row.code = 'UNVERIFIED_RW_S1_OFFLINE_RECEIVER_BUILD_UNAVAILABLE'; $rows += [pscustomobject]$row; $allPass = $false; continue }
    $coreInstalled = $installed | Where-Object { $_ -match "^Microsoft.NETCore.App $major\." }
    $aspInstalled = $installed | Where-Object { $_ -match "^Microsoft.AspNetCore.App $major\." }
    $coreRef = Get-ChildItem -LiteralPath (Join-Path $refRoot 'Microsoft.NETCore.App.Ref') -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "$major.*" }
    $aspRef = Get-ChildItem -LiteralPath (Join-Path $refRoot 'Microsoft.AspNetCore.App.Ref') -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "$major.*" }
    if (-not $coreInstalled -or -not $aspInstalled -or -not $coreRef -or -not $aspRef) { $row.code = 'UNVERIFIED_RW_S1_RUNTIME_OR_REFERENCE_PACK_NOT_FOUND'; $rows += [pscustomobject]$row; $allPass = $false; continue }
    if (-not $hookBuilt) { $row.code = 'UNVERIFIED_RW_S1_NET5_REFERENCE_PACK_NOT_FOUND'; $rows += [pscustomobject]$row; $allPass = $false; continue }
    $tfm = "net$major.0"; $project = Join-Path $PSScriptRoot 'Smoke\Smoke.csproj'
    # Pin an installed patch exactly; Disable must not silently use another CLR major.
    $patch = ($aspInstalled | ForEach-Object { ($_ -split ' ')[1] } | Where-Object { $version = $_; $coreInstalled | Where-Object { ($_ -split ' ')[1] -eq $version } } | Sort-Object { [version]$_ } -Descending | Select-Object -First 1)
    if (-not $patch) { $row.code = 'UNVERIFIED_RW_S1_RUNTIME_PATCH_MISMATCH'; $rows += [pscustomobject]$row; $allPass = $false; continue }
    & $dotnet restore $project --configfile (Join-Path $repo 'pilot\runtime-witness\NuGet.Config') "-p:TargetFramework=$tfm" "-p:RuntimeFrameworkVersion=$patch" -p:RollForward=Disable *> (Join-Path $OutputDirectory "$tfm-restore.log")
    if ($LASTEXITCODE -ne 0) { $row.code = 'UNVERIFIED_RW_S1_OFFLINE_SMOKE_BUILD_UNAVAILABLE'; $rows += [pscustomobject]$row; $allPass = $false; continue }
    & $dotnet build $project -c Release --no-restore "-p:TargetFramework=$tfm" "-p:RuntimeFrameworkVersion=$patch" -p:RollForward=Disable -p:UseSharedCompilation=false *> (Join-Path $OutputDirectory "$tfm-build.log")
    if ($LASTEXITCODE -ne 0) { $row.code = 'UNVERIFIED_RW_S1_OFFLINE_SMOKE_BUILD_UNAVAILABLE'; $rows += [pscustomobject]$row; $allPass = $false; continue }
    $priorRollForward = $env:DOTNET_ROLL_FORWARD; $priorSummary = $env:TRACE_RW_SMOKE_SUMMARY
    $priorReceiver = $env:TRACE_RW_SMOKE_RECEIVER
    try {
        $env:TRACE_RW_SMOKE_RECEIVER = $receiver
        $env:DOTNET_ROLL_FORWARD = 'Disable'; $env:TRACE_RW_SMOKE_SUMMARY = Join-Path $OutputDirectory "$tfm-summary.json"
        $summaryPath = $env:TRACE_RW_SMOKE_SUMMARY
        if (Test-Path -LiteralPath $summaryPath) { Remove-Item -LiteralPath $summaryPath -Force }
        & node (Join-Path $PSScriptRoot 's1-smoke.mjs') $hook (Join-Path $PSScriptRoot "Smoke\bin\Release\$tfm\Smoke.dll") --net5-hook *> (Join-Path $OutputDirectory "$tfm-smoke.log")
        $row.exit = $LASTEXITCODE
        $summary = if (Test-Path -LiteralPath $summaryPath) { Get-Content -Raw -LiteralPath $summaryPath | ConvertFrom-Json } else { $null }
        if ($row.exit -eq 0 -and $summary.diagnosticClr -eq $major -and $summary.state -eq 'PASS' -and $summary.readonly -eq 'PASS' -and $summary.net5Compatibility -eq 'REAL_RUNTIME_SMOKE' -and
            $summary.hookSha256 -ceq $hookHash -and $summary.receiverSha256 -ceq $receiverHash -and $summary.confirmedClaims -eq 0 -and $summary.wrongConfirmed -eq 0) {
            $row.state = 'PASS'; $row.code = 'RW_S1_REAL_RUNTIME_SMOKE'; $row.hookSha256 = $summary.hookSha256; $row.receiverSha256 = $summary.receiverSha256
        }
        else { $row.state = 'FAIL'; $row.code = 'TRACE_STOPPED_RW_S1_RUNTIME_SMOKE'; $allPass = $false }
    } finally { $env:DOTNET_ROLL_FORWARD = $priorRollForward; $env:TRACE_RW_SMOKE_SUMMARY = $priorSummary; $env:TRACE_RW_SMOKE_RECEIVER = $priorReceiver }
    $rows += [pscustomobject]$row
}
if ((& git -C $repo rev-parse HEAD).Trim() -cne $sourceCommit -or @(& git -C $repo status --porcelain).Count -ne 0 -or
    ($hookBuilt -and (Get-FileHash -LiteralPath $hook).Hash.ToLowerInvariant() -cne $hookHash) -or
    ($receiverBuilt -and (Get-FileHash -LiteralPath $receiver).Hash.ToLowerInvariant() -cne $receiverHash)) { Write-Output 'TRACE_STOPPED_RW_S1_CANDIDATE_CHANGED'; exit 1 }
[IO.File]::WriteAllText((Join-Path $OutputDirectory 'matrix.json'), ($rows | ConvertTo-Json -Depth 5) + "`n", $utf8)
Write-Output ('matrix_pass=' + @($rows | Where-Object { $_.state -eq 'PASS' }).Count)
Write-Output ('matrix_not_run=' + @($rows | Where-Object { $_.state -eq 'NOT_RUN' }).Count)
if ($allPass) { exit 0 }; exit 3
