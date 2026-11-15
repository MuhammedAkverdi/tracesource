$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "trace-project-config.ps1")
$TraceConfig = Get-TraceProjectConfig
$ProjectRoot = $TraceConfig.repositoryRoot
$ArtifactsDir = $TraceConfig.artifacts.outputDir
$DeployDir = Join-Path $ProjectRoot "deploy"
$EnvironmentFile = Join-Path $DeployDir ".env"
$ManifestPath = Join-Path $ArtifactsDir "manifest.json"
$JavaIndexPath = Join-Path $ArtifactsDir "java-index.json"
$env:TRACE_ARTIFACTS_DIR = $ArtifactsDir

function Get-TraceFileSha256 {
    param([string]$Path)

    $Stream = [IO.File]::OpenRead($Path)
    $Hasher = [Security.Cryptography.SHA256]::Create()
    try {
        return -join ($Hasher.ComputeHash($Stream) | ForEach-Object { $_.ToString("x2") })
    } finally {
        $Hasher.Dispose()
        $Stream.Dispose()
    }
}

Write-Host "TRACE Preflight Check"
Write-Host "===================="

# Check Docker
try {
    docker info > $null 2>&1
    Write-Host "[OK] Docker is running."
} catch {
    Write-Host "[ERROR] Docker is not running."
    exit 1
}

# Check Compose
try {
    docker compose version > $null 2>&1
    Write-Host "[OK] Docker Compose is available."
} catch {
    Write-Host "[ERROR] Docker Compose is not available."
    exit 1
}

# Check Environment
if (-not (Test-Path -LiteralPath $EnvironmentFile)) {
    Write-Host "[ERROR] Missing deploy/.env file. Copy .env.example and configure."
    exit 1
}

$envLines = Get-Content -LiteralPath $EnvironmentFile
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

if (-not $token) {
    Write-Host "[ERROR] TRACE_ACCESS_TOKEN not found in deploy/.env."
    exit 1
}
if ($token -eq "<64-HEX-TRACE-TOKEN>") {
    Write-Host "[ERROR] TRACE_ACCESS_TOKEN is still the placeholder. Please generate a real token."
    exit 1
}
if ($token -notmatch "^[a-f0-9]{64}$") {
    Write-Host "[ERROR] TRACE_ACCESS_TOKEN in .env is not exactly 64 lowercase hex characters."
    exit 1
}

if (-not $origins) {
    Write-Host "[ERROR] TRACE_ALLOWED_ORIGINS not found in deploy/.env."
    exit 1
}

$originList = $origins -split ","
if ($originList.Length -eq 0) {
    Write-Host "[ERROR] TRACE_ALLOWED_ORIGINS is empty."
    exit 1
}

foreach ($orig in $originList) {
    $orig = $orig.Trim()
    if (-not $orig) {
        Write-Host "[ERROR] TRACE_ALLOWED_ORIGINS contains empty entry."
        exit 1
    }
    if ($orig -match "\*|\?") {
        Write-Host "[ERROR] Wildcards not allowed in origins: $orig"
        exit 1
    }
    try {
        $u = [System.Uri]$orig
        if ($u.Scheme -ne "http" -and $u.Scheme -ne "https") {
            Write-Host "[ERROR] Origin scheme must be http or https: $orig"
            exit 1
        }
        if ($u.Query -or $u.Fragment -or $u.UserInfo -or $u.AbsolutePath -ne "/") {
            Write-Host "[ERROR] Origin must not contain path, query, fragment, or userinfo: $orig"
            exit 1
        }
        $expected = $u.Scheme + "://" + $u.Authority
        if ($orig -ne $expected) {
            Write-Host "[ERROR] Origin is not in exact origin format (e.g., http://host:port): $orig"
            exit 1
        }
    } catch {
        Write-Host "[ERROR] Invalid URL format in TRACE_ALLOWED_ORIGINS: $orig"
        exit 1
    }
}
Write-Host "[OK] Configuration valid."

# Check artifacts
if (-not (Test-Path -LiteralPath $ManifestPath)) {
    Write-Host "[ERROR] Missing configured manifest.json"
    exit 1
}
if (-not (Test-Path -LiteralPath $JavaIndexPath)) {
    Write-Host "[ERROR] Missing configured java-index.json"
    exit 1
}
Write-Host "[OK] Artifacts present."

# Parse Artifacts
try {
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
    $javaIndex = Get-Content -LiteralPath $JavaIndexPath -Raw | ConvertFrom-Json
} catch {
    Write-Host "[ERROR] Artifacts are not valid JSON."
    exit 1
}

if (-not $manifest.git -or -not $manifest.git.commitHash) {
    Write-Host "[ERROR] Manifest missing git identity."
    exit 1
}
if (-not $javaIndex.git -or -not $javaIndex.git.commitHash) {
    Write-Host "[ERROR] Java Index missing git identity."
    exit 1
}
if ($manifest.git.commitHash -notmatch "^[a-f0-9]{40}$") {
    Write-Host "[ERROR] Manifest commitHash is not a valid SHA-1."
    exit 1
}
if ($javaIndex.git.commitHash -notmatch "^[a-f0-9]{40}$") {
    Write-Host "[ERROR] Java Index commitHash is not a valid SHA-1."
    exit 1
}
if ($manifest.git.isClean -ne $true -or $javaIndex.git.isClean -ne $true) {
    Write-Host "[ERROR] Artifacts are not clean."
    exit 1
}
if ($manifest.git.commitHash -ne $javaIndex.git.commitHash) {
    Write-Host "[ERROR] Cross-commit mismatch in artifacts."
    exit 1
}
if ($manifest.buildId -notmatch "^[a-f0-9]{64}$" -or
    $manifest.provenance.version -ne 1 -or
    $manifest.provenance.javaIndexSha256 -notmatch "^[a-f0-9]{64}$") {
    Write-Host "[ERROR] Manifest provenance is invalid."
    exit 1
}
$ObservedJavaIndexSha256 = Get-TraceFileSha256 $JavaIndexPath
if ($manifest.provenance.javaIndexSha256 -cne $ObservedJavaIndexSha256) {
    Write-Host "[ERROR] Java Index integrity does not match the manifest."
    exit 1
}
Write-Host "[OK] Artifact identities match and are clean."

# Check Compose config
try {
    Push-Location -LiteralPath $DeployDir
    docker compose config > $null 2>&1
    Pop-Location
    Write-Host "[OK] Compose config validates."
} catch {
    Write-Host "[ERROR] Docker compose config validation failed."
    exit 1
}

Write-Host "[OK] Preflight checks passed."
exit 0
