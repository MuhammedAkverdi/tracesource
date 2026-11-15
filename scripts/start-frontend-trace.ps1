param(
    [ValidateRange(1, 65535)]
    [int]$Port = 5173
)

$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "trace-project-config.ps1")
$TraceConfig = Get-TraceProjectConfig
$ProjectRoot = $TraceConfig.repositoryRoot
$FrontendRoot = $TraceConfig.frontend.root
$ManifestPath = Join-Path $TraceConfig.artifacts.outputDir "manifest.json"
$JavaIndexPath = Join-Path $TraceConfig.artifacts.outputDir "java-index.json"

$Status = git -C $ProjectRoot status --porcelain
if ($Status) {
    Write-Error "Repository is dirty. Cannot start CONFIRMED TRACE frontend."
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
$env:TRACE_ACCESS_TOKEN = $Token
$env:TRACE_MANIFEST_PATH = $ManifestPath
$env:TRACE_JAVA_INDEX_PATH = $JavaIndexPath

& node (Join-Path $PSScriptRoot "verify-runtime-provenance.mjs") --repository-root $ProjectRoot --manifest $ManifestPath --java-index $JavaIndexPath
if ($LASTEXITCODE -ne 0) {
    Write-Error "Generated TRACE runtime provenance is missing or invalid. Run generate-trace-artifacts.ps1."
    exit 1
}

Write-Host "Starting provenance-bound TRACE frontend build (TRACE_ENABLED=true, HEAD=$Commit)"
Set-Location -LiteralPath $FrontendRoot
& npm exec --offline -- vite preview --host 127.0.0.1 --port $Port
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
