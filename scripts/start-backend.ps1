$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "trace-project-config.ps1")
$TraceConfig = Get-TraceProjectConfig
$ProjectRoot = $TraceConfig.repositoryRoot
$BackendPom = Join-Path $TraceConfig.backend.root "pom.xml"

$Status = git -C $ProjectRoot status --porcelain
if ($Status) {
    Write-Error "Repository is dirty. Cannot start CONFIRMED manual demo."
    exit 1
}

$Commit = git -C $ProjectRoot rev-parse HEAD

$TokenFile = Join-Path $ProjectRoot "build/trace-session-token.txt"
if (!(Test-Path -LiteralPath $TokenFile)) {
    Write-Error "TRACE access token missing. Run prepare-trace-demo.ps1 first."
    exit 1
}

$Token = Get-Content -LiteralPath $TokenFile
if ($Token -notmatch "^[a-f0-9]{64}$") {
    Write-Error "TRACE access token malformed. Must be 64 lowercase hex chars."
    exit 1
}

$env:TRACE_ENABLED = "true"
$env:TRACE_GIT_COMMIT = $Commit
$env:TRACE_GIT_DIRTY = "false"
$env:TRACE_ACCESS_TOKEN = $Token

Write-Host "Starting backend with TRACE_ENABLED=true TRACE_GIT_COMMIT=$Commit"
& mvn -f $BackendPom spring-boot:run
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
