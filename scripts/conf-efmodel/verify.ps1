$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent $taskRoot
Set-Location -LiteralPath $repoRoot
$logRoot = Join-Path $repoRoot '.trace/conf-efmodel'
New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
node --test --test-reporter=tap --test-concurrency=1 scripts/conf-efmodel/tests/efmodel.test.mjs scripts/conf-efmodel/tests/twin.test.mjs *> (Join-Path $logRoot 'unit.log')
$testExit = $LASTEXITCODE
Get-Content -LiteralPath (Join-Path $logRoot 'unit.log') | Select-String -Pattern '^# (tests|pass|fail|duration)|^not ok|error:|Error |CS[0-9]+'
Write-Output "EFMODEL_UNIT_EXIT=$testExit"
exit $testExit
