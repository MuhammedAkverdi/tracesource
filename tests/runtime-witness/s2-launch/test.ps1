param([string]$OutputDirectory, [string]$NativeProfilerPath, [switch]$ProductOnly, [switch]$AsyncBootstrapOnly, [switch]$TargetPlanOnly)
$ErrorActionPreference = 'Stop'
$script:LaunchRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $script:LaunchRepo ('.trace\rw-s2-impl\launch-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff')) }
$script:LaunchOutput = [IO.Path]::GetFullPath($OutputDirectory)
$script:LaunchUtf8 = New-Object Text.UTF8Encoding($false)
if (Test-Path -LiteralPath $script:LaunchOutput) { Write-Output 'LAUNCH_OUTPUT_NOT_FRESH'; exit 1 }
New-Item -ItemType Directory -Path $script:LaunchOutput | Out-Null
Push-Location $script:LaunchRepo
try {
    $head = (& git rev-parse HEAD).Trim()
    if (@(& git status --porcelain).Count) { throw 'LAUNCH_DIRTY_CANDIDATE' }
    $env:TRACE_DOTNET_ROOT = Join-Path $env:LOCALAPPDATA 'trace-dotnet'
    . (Join-Path $script:LaunchRepo 'pilot\runtime-witness\dotnet-root.ps1')
    $toolchain = Initialize-WitnessDotnet
    $ErrorActionPreference = 'Continue'
    if (-not $NativeProfilerPath) {
        $nativeOutput = Join-Path $script:LaunchOutput 'native'
        & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `
            (Join-Path $script:LaunchRepo 'pilot\runtime-witness\NativeProfilerSpike\build.ps1') -OutputDirectory $nativeOutput `
            *> (Join-Path $script:LaunchOutput 'native-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'LAUNCH_NATIVE_BUILD_FAILED' }
        $NativeProfilerPath = Join-Path $nativeOutput 'TraceClrInvocationSpike.dll'
    }
    foreach ($project in @('pilot\runtime-witness\Hook\Hook.csproj', 'pilot\runtime-witness\Receiver\Receiver.csproj',
        'pilot\runtime-witness\HostingStartup\HostingStartup.csproj', 'pilot\runtime-witness\Bootstrap\Bootstrap.csproj', 'tests\runtime-witness\s2-launch\Launch.csproj')) {
        $name = [IO.Path]::GetFileNameWithoutExtension($project)
        & $toolchain.Exe build (Join-Path $script:LaunchRepo $project) -c Release --configfile (Join-Path $script:LaunchRepo 'pilot\runtime-witness\NuGet.Config') `
            -p:UseSharedCompilation=false *> (Join-Path $script:LaunchOutput ($name + '-build.log'))
        if ($LASTEXITCODE -ne 0) { throw 'LAUNCH_BUILD_FAILED' }
    }
    if ($ProductOnly) {
        & $toolchain.Exe build (Join-Path $script:LaunchRepo 'tests\runtime-witness\s2-product-ingress\Product.csproj') -c Release `
            --configfile (Join-Path $script:LaunchRepo 'pilot\runtime-witness\NuGet.Config') -p:UseSharedCompilation=false `
            *> (Join-Path $script:LaunchOutput 'Product-build.log')
        if ($LASTEXITCODE -ne 0) { throw 'PRODUCT_BUILD_FAILED' }
    }
    $productArgument = @()
    if(@($ProductOnly,$AsyncBootstrapOnly,$TargetPlanOnly).Where({$_}).Count -gt 1){throw 'LAUNCH_PROFILE_SELECTION_INVALID'}
    if ($ProductOnly) { $productArgument = @('--product') }
    if ($AsyncBootstrapOnly) { $productArgument = @('--async-bootstrap') }
    if ($TargetPlanOnly) { $productArgument = @('--target-plan') }
    & node (Join-Path $script:LaunchRepo 'tests\runtime-witness\s2-launch\test.mjs') $script:LaunchOutput ([IO.Path]::GetFullPath($NativeProfilerPath)) `
        @productArgument `
        *> (Join-Path $script:LaunchOutput 'run.log')
    $nativeExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($nativeExit -ne 0) { throw 'LAUNCH_TEST_FAILED' }
    $summary = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $script:LaunchOutput 'summary.json') | ConvertFrom-Json
    if ($summary.state -ne 'PASS' -or $summary.failed -ne 0 -or $summary.wrongConfirmed -ne 0 -or
        (-not $ProductOnly -and ($summary.confirmedClaims -ne 0 -or $summary.productCapability -ne 'DISABLED')) -or
        ($ProductOnly -and ($summary.confirmedClaims -le 0 -or $summary.productCapability -ne 'OWNED_SYNTHETIC_PRODUCT_PATH'))) { throw 'LAUNCH_SUMMARY_FAILED' }
    if ((& git rev-parse HEAD).Trim() -ne $head -or @(& git status --porcelain).Count) { throw 'LAUNCH_CANDIDATE_CHANGED' }
    [IO.File]::WriteAllText((Join-Path $script:LaunchOutput 'receipt.json'), (@{sourceCommit=$head;passed=$summary.passed;failed=0;exit=0;
        scope=$summary.scope;nativeSha256=(Get-FileHash -LiteralPath $NativeProfilerPath).Hash.ToLowerInvariant();
        s1HookSha256=(Get-FileHash -LiteralPath (Join-Path $script:LaunchOutput 'package\s1.dll')).Hash.ToLowerInvariant();
        s2HookSha256=(Get-FileHash -LiteralPath (Join-Path $script:LaunchOutput 'package\s2.dll')).Hash.ToLowerInvariant();
        receiverSha256=(Get-FileHash -LiteralPath (Join-Path $script:LaunchOutput 'package\receiver\TraceRuntimeWitnessReceiver.dll')).Hash.ToLowerInvariant();
        fixtureSha256=(Get-FileHash -LiteralPath (Join-Path $script:LaunchRepo 'tests\runtime-witness\s2-launch\bin\Release\net9.0\S2ReceiverLaunchFixture.dll')).Hash.ToLowerInvariant();
        confirmedClaims=$summary.confirmedClaims;wrongConfirmed=0} | ConvertTo-Json), $script:LaunchUtf8)
    [IO.File]::WriteAllText((Join-Path $script:LaunchOutput 'focus.exit'), '0', $script:LaunchUtf8)
    Write-Output ('S1_S2_LAUNCH: ' + $summary.passed + ' PASS /0 FAIL; PRODUCT_CLAIMS=' + $summary.confirmedClaims + '; exit=0'); exit 0
} catch {
    [IO.File]::WriteAllText((Join-Path $script:LaunchOutput 'focus.exit'), '1', $script:LaunchUtf8)
    Write-Output $_.Exception.Message; exit 1
} finally { Pop-Location }
