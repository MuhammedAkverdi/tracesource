param(
    [string]$Profile = 'Full',
    [switch]$List
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repositoryRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
$planPath = Join-Path $repositoryRoot 'tests/test-plan.json'
. (Join-Path $repositoryRoot 'tests/test-runner/runner-core.ps1')

$validProfiles = @('Fast', 'Core', 'Integration', 'E2E', 'Full')
$canonicalProfile = $validProfiles | Where-Object { $_.Equals($Profile, [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()

function Write-TraceRunnerSummary {
    param(
        [string]$SelectedProfile,
        [int]$Selected,
        [int]$Passed,
        [int]$Failed,
        [string]$Status,
        [string]$FailedStep,
        [int]$ExitCode
    )

    $stopwatch.Stop()
    Write-Host ''
    Write-Host 'TRACE TEST RUNNER SUMMARY'
    Write-Host "Profile: $SelectedProfile"
    Write-Host "Selected: $Selected"
    Write-Host "Passed: $Passed"
    Write-Host "Failed: $Failed"
    Write-Host "Status: $Status"
    Write-Host "Duration: $($stopwatch.Elapsed.ToString('hh\:mm\:ss\.fff'))"
    Write-Host "Failed Step: $FailedStep"
    Write-Host "Exit Code: $ExitCode"
}

if (-not $canonicalProfile) {
    Write-Host "Invalid profile '$Profile'. Valid profiles: $($validProfiles -join ', ')."
    Write-TraceRunnerSummary -SelectedProfile $Profile -Selected 0 -Passed 0 -Failed 1 -Status 'FAIL' -FailedStep 'Profile validation' -ExitCode 2
    exit 2
}

try {
    $plan = Get-Content -LiteralPath $planPath -Raw -Encoding UTF8 | ConvertFrom-Json
    Assert-TraceTestPlan -Plan $plan -RepositoryRoot $repositoryRoot

    $selectedSteps = @($plan.steps | Where-Object { @($_.profiles) -contains $canonicalProfile })
}
catch {
    Write-Host "Test plan validation failed: $($_.Exception.Message)"
    Write-TraceRunnerSummary -SelectedProfile $canonicalProfile -Selected 0 -Passed 0 -Failed 1 -Status 'FAIL' -FailedStep 'Test plan validation' -ExitCode 2
    exit 2
}

if ($List) {
    $stopwatch.Stop()
    Write-Host 'TRACE TEST PLAN'
    Write-Host "Profile: $canonicalProfile"
    Write-Host "Selected: $($selectedSteps.Count)"
    foreach ($step in $selectedSteps) {
        Write-Host "[$($step.id)] $($step.name)"
    }
    exit 0
}

try {
    $requiredExecutables = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    [void]$requiredExecutables.Add('git')
    foreach ($step in $selectedSteps) {
        [void]$requiredExecutables.Add([string]$step.command)
        if ($step.command -in @('npm', 'npx')) { [void]$requiredExecutables.Add('node') }
        if ($step.command -eq 'mvn') { [void]$requiredExecutables.Add('java') }
    }
    foreach ($executable in ($requiredExecutables | Sort-Object)) {
        if (-not (Get-Command -Name $executable -ErrorAction SilentlyContinue)) {
            throw "Required executable is unavailable for profile $canonicalProfile`: $executable"
        }
    }
}
catch {
    Write-Host "Pre-flight failed: $($_.Exception.Message)"
    Write-TraceRunnerSummary -SelectedProfile $canonicalProfile -Selected $selectedSteps.Count -Passed 0 -Failed 1 -Status 'FAIL' -FailedStep 'Pre-flight' -ExitCode 2
    exit 2
}

try {
    $result = Invoke-TraceStepSequence -Steps $selectedSteps -RepositoryRoot $repositoryRoot
}
catch {
    Write-Host "Runner failure: $($_.Exception.Message)"
    Write-TraceRunnerSummary -SelectedProfile $canonicalProfile -Selected $selectedSteps.Count -Passed 0 -Failed 1 -Status 'FAIL' -FailedStep 'Runner infrastructure' -ExitCode 1
    exit 1
}

if ($result.ExitCode -ne 0) {
    Write-TraceRunnerSummary -SelectedProfile $canonicalProfile -Selected $selectedSteps.Count -Passed $result.Passed -Failed $result.Failed -Status 'FAIL' -FailedStep $result.FailedStep -ExitCode $result.ExitCode
    exit $result.ExitCode
}

Write-TraceRunnerSummary -SelectedProfile $canonicalProfile -Selected $selectedSteps.Count -Passed $result.Passed -Failed 0 -Status 'PASS' -FailedStep 'none' -ExitCode 0
if ($canonicalProfile -eq 'Full') {
    Write-Host 'All tests completed successfully!'
}
exit 0
