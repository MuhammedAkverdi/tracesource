$ErrorActionPreference = "Stop"

Write-Host "TRACE Deployment Validator"
Write-Host "=========================="

if (-not (Test-Path "deploy/.env")) {
    Write-Host "[ERROR] Missing deploy/.env file."
    exit 1
}
$envLines = Get-Content "deploy/.env"
$token = ""
$origins = ""
foreach ($line in $envLines) {
    if ($line -match "^TRACE_ACCESS_TOKEN=(.*)$") {
        $token = $matches[1]
    }
    if ($line -match "^TRACE_ALLOWED_ORIGINS=(.*)$") {
        $origins = $matches[1]
    }
}
if (-not $token -or $token -notmatch "^[a-f0-9]{64}$") {
    Write-Host "[ERROR] Token missing or invalid in .env"
    exit 1
}
if (-not $origins) {
    Write-Host "[ERROR] TRACE_ALLOWED_ORIGINS missing in .env"
    exit 1
}
$originList = $origins -split ","
$origin = $originList[0].Trim()

$server = "http://localhost:8081"

Write-Host "Checking /health..."
try {
    $health = Invoke-RestMethod -Uri "$server/health" -Method Get
    if ($health.status -ne "ok") { throw "Status not ok" }
    Write-Host "[OK] Health"
} catch {
    Write-Host "[ERROR] Health check failed: $_"
    exit 1
}

Write-Host "Checking /ready..."
try {
    $ready = Invoke-RestMethod -Uri "$server/ready" -Method Get
    if ($ready.status -ne "ready") { throw "Status not ready" }
    Write-Host "[OK] Readiness"
} catch {
    Write-Host "[ERROR] Readiness check failed: $_"
    exit 1
}

Write-Host "Checking missing token..."
try {
    Invoke-RestMethod -Uri "$server/__trace/manifest.json" -Method Get | Out-Null
    throw "Expected 401 for missing token but request succeeded."
} catch {
    $status = 0
    if ($_.Exception.Response) {
        $status = [int]$_.Exception.Response.StatusCode
    }
    if ($status -ne 401) {
        Write-Host "[ERROR] Missing token check failed: $_"
        exit 1
    }
    Write-Host "[OK] Missing token denied"
}

Write-Host "Checking wrong token..."
try {
    Invoke-RestMethod -Uri "$server/__trace/manifest.json" -Method Get -Headers @{ "X-Trace-Token" = ("b" * 64) } | Out-Null
    throw "Expected 401 for wrong token but request succeeded."
} catch {
    $status = 0
    if ($_.Exception.Response) {
        $status = [int]$_.Exception.Response.StatusCode
    }
    if ($status -ne 401) {
        Write-Host "[ERROR] Wrong token check failed: $_"
        exit 1
    }
    Write-Host "[OK] Wrong token denied"
}

Write-Host "Checking correct token..."
try {
    $manifest = Invoke-RestMethod -Uri "$server/__trace/manifest.json" -Method Get -Headers @{ "X-Trace-Token" = $token }
    if (-not $manifest.git.commitHash) { throw "Invalid manifest" }
    
    $manifestJson = $manifest | ConvertTo-Json -Depth 10
    if ($manifestJson -match $token) { throw "Secret leaked in manifest!" }

    Write-Host "[OK] Manifest accepted and valid"
} catch {
    Write-Host "[ERROR] Correct token check failed: $_"
    exit 1
}

try {
    $javaIndex = Invoke-RestMethod -Uri "$server/__trace/java-index.json" -Method Get -Headers @{ "X-Trace-Token" = $token }
    if (-not $javaIndex.git.commitHash) { throw "Invalid java index" }
    
    if ($manifest.git.commitHash -ne $javaIndex.git.commitHash) { throw "Commit mismatch!" }

    $javaJson = $javaIndex | ConvertTo-Json -Depth 10
    if ($javaJson -match $token) { throw "Secret leaked in java index!" }

    Write-Host "[OK] Java index accepted and matched"
} catch {
    Write-Host "[ERROR] Java index check failed: $_"
    exit 1
}

Write-Host "[OK] All deployment validation checks passed."
exit 0
