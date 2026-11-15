param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$testRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$script:GateOutput = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else {
    Join-Path $testRepo ('.trace\rw-s2-impl\gate-exit-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff'))
}
if ((Test-Path -LiteralPath $script:GateOutput) -and @(Get-ChildItem -LiteralPath $script:GateOutput -Force).Count) {
    throw 'GATE_EXIT_TEST_OUTPUT_NOT_FRESH'
}
New-Item -ItemType Directory -Force -Path $script:GateOutput | Out-Null
$script:GateUtf8 = New-Object Text.UTF8Encoding($false)
$script:GateRows = New-Object 'System.Collections.Generic.List[object]'
$script:GateRunner = Join-Path $script:GateOutput 'driver.mjs'
# This is a tiny exit/stderr oracle, not gate-run or a product/Full gate.
[IO.File]::WriteAllText($script:GateRunner,
    'process.stderr.write("TRACE_GATE_EXIT_TEST\n"); process.exit(Number(process.env.TRACE_GATE_TEST_EXIT));', $script:GateUtf8)
$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $testRepo '.trace\rw-s2-impl\gate.ps1'), [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw 'GATE_EXIT_TEST_SCRIPT_PARSE' }
$step = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Step' }, $true)
if ($null -eq $step) { throw 'GATE_EXIT_TEST_STEP_MISSING' }
. ([scriptblock]::Create($step.Extent.Text))
$previousExit = $env:TRACE_GATE_TEST_EXIT
$passed = 0
try {
    foreach ($expected in @(0, 3, 7)) {
        $env:TRACE_GATE_TEST_EXIT = [string]$expected
        $name = 'fixture-' + $expected
        $actual = Step $name 'node' @('--fixture')
        $state = if ($expected -eq 0) { 'PASS' } elseif ($expected -eq 3) { 'NOT_RUN' } else { 'FAIL' }
        if ($actual -ne $expected) { throw 'GATE_EXIT_TEST_NATIVE_EXIT' }; $passed++
        if ([IO.File]::ReadAllText((Join-Path $script:GateOutput ($name + '.exit'))) -ne [string]$expected) { throw 'GATE_EXIT_TEST_EXIT_FILE' }; $passed++
        if ($script:GateRows[$script:GateRows.Count - 1].state -ne $state) { throw 'GATE_EXIT_TEST_STATE' }; $passed++
        if (-not [IO.File]::ReadAllText((Join-Path $script:GateOutput ($name + '.log'))).Contains('TRACE_GATE_EXIT_TEST')) { throw 'GATE_EXIT_TEST_STDERR' }; $passed++
        if ($ErrorActionPreference -ne 'Stop') { throw 'GATE_EXIT_TEST_PREFERENCE_LEAK' }; $passed++
    }
    [IO.File]::WriteAllText((Join-Path $script:GateOutput 'summary.json'),
        (([pscustomobject]@{ state = 'PASS'; passed = $passed; failed = 0; scope = 'NATIVE_STDERR_EXIT_ONLY' }) | ConvertTo-Json), $script:GateUtf8)
    Write-Output ('GATE_EXIT_TEST: ' + $passed + ' PASS /0 FAIL')
    exit 0
} finally { $env:TRACE_GATE_TEST_EXIT = $previousExit }
