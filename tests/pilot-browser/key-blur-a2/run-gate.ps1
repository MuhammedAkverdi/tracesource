param([Parameter(Mandatory=$true)][string]$Name,
      [Parameter(Mandatory=$true)][string]$Command,
      [string[]]$CommandArguments,
      [switch]$WebView)
$ErrorActionPreference='Stop'
$auditRoot=$PSScriptRoot
$samples=@()
do {
    $freeGiB=(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
    $others=@(Get-CimInstance Win32_Process -Filter "Name='TRACE_BROWSER.exe' OR Name='KEY_A2_REGRESSION.exe' OR Name='KEY_B1_AUDIT.exe'" | ForEach-Object {@{processId=$_.ProcessId;executableName=$_.Name}})
    $samples+=@{utc=[DateTime]::UtcNow.ToString('o');freeGiB=$freeGiB;browserProcesses=$others}
    $wait=$freeGiB -lt 3 -or ($WebView -and $others.Count -gt 0)
    if($wait){Write-Output "WAIT_RAM_OR_BROWSER FREE_GIB=$([math]::Round($freeGiB,3)) BROWSERS=$($others.Count)";Start-Sleep -Seconds 10}
} while($wait)
$log=Join-Path $auditRoot ($Name+'.log')
if(Test-Path -LiteralPath $log){throw "Existing log: $Name"}
$envRecord=[ordered]@{}
Get-ChildItem Env: | Where-Object Name -Match '^(TRACE_.*FOCUS|KEY_A2_)' | ForEach-Object {$envRecord[$_.Name]=$_.Value}
$started=[DateTime]::UtcNow
$code=1
try { $ErrorActionPreference='Continue'; & $Command @CommandArguments > $log 2>&1; $code=$LASTEXITCODE; $ErrorActionPreference='Stop' }
catch { $_.Exception.GetType().Name | Add-Content -Encoding UTF8 -LiteralPath $log }
$receipt=[ordered]@{name=$Name;candidate=(git rev-parse HEAD);startedUtc=$started.ToString('o');finishedUtc=[DateTime]::UtcNow.ToString('o');memorySamples=$samples;command=$Command;arguments=$CommandArguments;environment=$envRecord;exitCode=$code;log=($Name+'.log');logSha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $log).Hash.ToLowerInvariant()}
[IO.File]::WriteAllText((Join-Path $auditRoot ($Name+'.json')),($receipt|ConvertTo-Json -Depth 8)+"`n",[Text.UTF8Encoding]::new($false))
Write-Output "GATE=$Name FREE_GIB=$([math]::Round($freeGiB,3)) EXIT=$code"
Get-Content -LiteralPath $log | Select-String '^(# (tests|pass|fail|cancelled|skipped)|PASSED=|FAILED=|SELF_TEST_|TEST_SUITE_|.*WRONG_CONFIRMED=|.*EXPECTED_MISSED=|.*PRIVACY_HITS=|KEY_A2_(POSITIVE|NEGATIVE|FAILED|HARNESS)|  FAIL  )' | ForEach-Object {$_.Line}
exit $code
