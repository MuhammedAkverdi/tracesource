Set-StrictMode -Version Latest

function Assert-TraceTestPlan {
    param(
        [Parameter(Mandatory = $true)][object]$Plan,
        [Parameter(Mandatory = $true)][string]$RepositoryRoot
    )

    $validProfiles = @('Fast', 'Core', 'Integration', 'E2E', 'Full')
    $allowedCommands = @('node', 'npm', 'npx', 'mvn')
    $allowedCategories = @('UNIT', 'CORE', 'ENTERPRISE', 'INTEGRATION', 'PACKAGING', 'SECURITY', 'ACCEPTANCE_FIXTURE', 'E2E')
    $allowedFields = @('id', 'name', 'category', 'profiles', 'command', 'args', 'cwd', 'coverage')

    if ($Plan -isnot [PSCustomObject] -or
        $Plan.schemaVersion -isnot [string] -or $Plan.schemaVersion -cne '1.0.0' -or
        $Plan.steps -isnot [System.Array] -or $Plan.exclusions -isnot [System.Array]) {
        throw 'Invalid test plan root schema.'
    }

    $stepIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($step in $Plan.steps) {
        if ($step -isnot [PSCustomObject]) {
            throw 'Every manifest step must be a JSON object.'
        }
        foreach ($property in $step.PSObject.Properties.Name) {
            if ($allowedFields -cnotcontains $property) {
                throw "Arbitrary manifest field is forbidden in step '$($step.id)': $property"
            }
        }
        if ($step.id -isnot [string] -or [string]::IsNullOrWhiteSpace($step.id) -or -not $stepIds.Add($step.id)) {
            throw "Missing or duplicate step id: $($step.id)"
        }
        if ($step.name -isnot [string] -or [string]::IsNullOrWhiteSpace($step.name)) {
            throw "Invalid name in step '$($step.id)'."
        }
        if ($step.category -isnot [string] -or [string]::IsNullOrWhiteSpace($step.category) -or $allowedCategories -cnotcontains $step.category) {
            throw "Invalid category in step '$($step.id)': $($step.category)"
        }
        if ($step.command -isnot [string] -or [string]::IsNullOrWhiteSpace($step.command) -or $allowedCommands -cnotcontains $step.command) {
            throw "Command is not allowlisted in step '$($step.id)': $($step.command)"
        }
        if ($step.cwd -isnot [string]) {
            throw "Invalid cwd in step '$($step.id)'."
        }
        if ($step.profiles -isnot [System.Array] -or $step.profiles.Count -eq 0 -or
            @($step.profiles | Where-Object { $_ -isnot [string] }).Count -gt 0 -or
            @($step.profiles | Where-Object { $validProfiles -cnotcontains $_ }).Count -gt 0 -or
            @($step.profiles | Select-Object -Unique).Count -ne $step.profiles.Count) {
            throw "Invalid profiles in step '$($step.id)'."
        }
        if ($step.profiles -cnotcontains 'Full') {
            throw "Canonical step is missing Full profile: $($step.id)"
        }
        if ($step.args -isnot [System.Array] -or @($step.args | Where-Object { $_ -isnot [string] }).Count -gt 0) {
            throw "Invalid args in step '$($step.id)': args must be a JSON array of strings."
        }
        if ($step.coverage -isnot [System.Array]) {
            throw "Invalid coverage in step '$($step.id)': coverage must be a JSON array."
        }
        [void](Resolve-TraceStepWorkingDirectory -RepositoryRoot $RepositoryRoot -RelativePath $step.cwd)
    }

    $integritySteps = @($Plan.steps | Where-Object { $_.id -is [string] -and $_.id -ceq 'test-runner-self' })
    if ($integritySteps.Count -ne 1) {
        throw 'The manifest must contain exactly one test-runner-self integrity step.'
    }
    if ($Plan.steps.Count -eq 0 -or $Plan.steps[0].id -cne 'test-runner-self') {
        throw 'The test-runner-self integrity step must execute before normal profile steps.'
    }

    $integrityStep = $integritySteps[0]
    $requiredProfiles = @('Fast', 'Core', 'Integration', 'E2E', 'Full')
    $coverageClaim = if ($integrityStep.coverage.Count -eq 1) { $integrityStep.coverage[0] } else { $null }
    $integrityContractMatches =
        $integrityStep.name -ceq 'test runner manifest and completeness' -and
        $integrityStep.category -ceq 'UNIT' -and
        $integrityStep.command -ceq 'node' -and
        $integrityStep.cwd -ceq '.' -and
        $integrityStep.args.Count -eq 2 -and
        $integrityStep.args[0] -ceq '--test' -and
        $integrityStep.args[1] -ceq 'tests/test-runner/test-plan.test.js' -and
        $integrityStep.profiles.Count -eq $requiredProfiles.Count -and
        @($requiredProfiles | Where-Object { $integrityStep.profiles -cnotcontains $_ }).Count -eq 0 -and
        $null -ne $coverageClaim -and
        $coverageClaim -is [PSCustomObject] -and
        @($coverageClaim.PSObject.Properties.Name).Count -eq 2 -and
        @($coverageClaim.PSObject.Properties.Name | Where-Object { @('type', 'path') -cnotcontains $_ }).Count -eq 0 -and
        $coverageClaim.type -is [string] -and $coverageClaim.type -ceq 'exact' -and
        $coverageClaim.path -is [string] -and $coverageClaim.path -ceq 'tests/test-runner/test-plan.test.js'
    if (-not $integrityContractMatches) {
        throw 'The test-runner-self integrity step does not match the canonical contract.'
    }
}

function Resolve-TraceStepWorkingDirectory {
    param(
        [Parameter(Mandatory = $true)][string]$RepositoryRoot,
        [Parameter(Mandatory = $true)][string]$RelativePath
    )

    if ([System.IO.Path]::IsPathRooted($RelativePath)) {
        throw "Step cwd must be repository-relative: $RelativePath"
    }

    $root = [System.IO.Path]::GetFullPath($RepositoryRoot)
    $candidate = [System.IO.Path]::GetFullPath((Join-Path $root $RelativePath))
    $rootPrefix = $root.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    $insideRoot = $candidate.Equals($root, [System.StringComparison]::OrdinalIgnoreCase) -or
        $candidate.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)

    if (-not $insideRoot) {
        throw "Step cwd escapes repository root: $RelativePath"
    }
    if (-not (Test-Path -LiteralPath $candidate -PathType Container)) {
        throw "Step cwd does not exist: $RelativePath"
    }

    return $candidate
}

function Invoke-TraceNativeStep {
    param(
        [Parameter(Mandatory = $true)][string]$Command,
        [Parameter(Mandatory = $true)][object[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$WorkingDirectory
    )

    Push-Location -LiteralPath $WorkingDirectory
    try {
        $global:LASTEXITCODE = 0
        & $Command @Arguments | Out-Host
        return [int]$global:LASTEXITCODE
    }
    finally {
        Pop-Location
    }
}

function Invoke-TraceStepSequence {
    param(
        [Parameter(Mandatory = $true)][object[]]$Steps,
        [Parameter(Mandatory = $true)][string]$RepositoryRoot
    )

    $passed = 0
    foreach ($step in $Steps) {
        Write-Host "Running: $($step.name) [$($step.id)]"
        $workingDirectory = Resolve-TraceStepWorkingDirectory -RepositoryRoot $RepositoryRoot -RelativePath $step.cwd
        $exitCode = Invoke-TraceNativeStep -Command $step.command -Arguments @($step.args) -WorkingDirectory $workingDirectory
        if ($exitCode -ne 0) {
            return [PSCustomObject]@{
                Passed = $passed
                Failed = 1
                FailedStep = [string]$step.name
                ExitCode = $exitCode
            }
        }
        $passed++
    }

    return [PSCustomObject]@{
        Passed = $passed
        Failed = 0
        FailedStep = 'none'
        ExitCode = 0
    }
}
