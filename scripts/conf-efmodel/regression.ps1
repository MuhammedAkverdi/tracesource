$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Set-Location -LiteralPath $repoRoot
$logRoot = Join-Path $repoRoot '.trace/conf-efmodel'
New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
node --test --test-reporter=tap --test-concurrency=1 tests/conf-map.test.mjs tests/conf-map-metadata.test.mjs tests/conf-map-semantics.test.mjs tests/csharp-dotnet-adapter/csharp-dotnet-adapter.test.js tests/csharp-dotnet-adapter/compiler-reference-path.test.js *> (Join-Path $logRoot 'regression.log')
$testExit = $LASTEXITCODE
Get-Content -LiteralPath (Join-Path $logRoot 'regression.log') | Select-String -Pattern '^# (tests|pass|fail|duration)|^not ok|error:'
Write-Output "EFMODEL_REGRESSION_EXIT=$testExit"
exit $testExit
