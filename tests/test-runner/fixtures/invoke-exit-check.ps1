param([Parameter(Mandatory = $true)][string]$RepositoryRoot)

. (Join-Path $RepositoryRoot 'tests/test-runner/runner-core.ps1')
$before = (Get-Location).Path
$steps = @(
    [PSCustomObject]@{
        id = 'fails-with-seven'
        name = 'fails with seven'
        command = 'node'
        args = @('exit-7.cjs')
        cwd = 'tests/test-runner/fixtures'
    },
    [PSCustomObject]@{
        id = 'must-not-run'
        name = 'must not run'
        command = 'node'
        args = @('-e', 'console.log("SECOND_STEP_EXECUTED")')
        cwd = '.'
    }
)
$result = Invoke-TraceStepSequence -Steps $steps -RepositoryRoot $RepositoryRoot
if ((Get-Location).Path -ne $before) {
    Write-Host 'CWD_NOT_RESTORED'
    exit 91
}
Write-Host 'CWD_RESTORED'
exit $result.ExitCode
