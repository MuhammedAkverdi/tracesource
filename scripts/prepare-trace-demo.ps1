$ErrorActionPreference = "Stop"

. (Join-Path $PSScriptRoot "trace-project-config.ps1")
$TraceConfig = Get-TraceProjectConfig
$ProjectRoot = $TraceConfig.repositoryRoot

Write-Host "=== TRACE Demo Preparation ==="

# 1. Verify clean repo
$Status = git -C $ProjectRoot status --porcelain
if ($Status) {
    Write-Error "Repository is dirty. Cannot prepare CONFIRMED demo."
    exit 1
}

$Commit = git -C $ProjectRoot rev-parse HEAD
Write-Host "HEAD: $Commit"
Write-Host "Working tree: clean"

# 1.5 Generate Token
Write-Host ""
Write-Host "--- Generating Access Token ---"
$Bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($Bytes)
$Token = -join ($Bytes | ForEach-Object { $_.ToString("x2") })
$BuildDir = Join-Path $ProjectRoot "build"
$TokenPath = Join-Path $BuildDir "trace-session-token.txt"
if (!(Test-Path -LiteralPath $BuildDir)) { New-Item -ItemType Directory -Path $BuildDir | Out-Null }
Set-Content -LiteralPath $TokenPath -Value $Token -NoNewline
Write-Host "TRACE access token generated and stored in build/trace-session-token.txt."

# 2. Generate configured TRACE artifacts
Write-Host ""
Write-Host "--- Generating TRACE artifacts ---"
& (Join-Path $PSScriptRoot "generate-trace-artifacts.ps1")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "TRACE manifest and Java index: OK (commit=$Commit, clean=True)"

# 3. Build extension
Write-Host ""
Write-Host "--- Building DevTools extension ---"
$ExtensionRoot = Join-Path $ProjectRoot "apps/devtools-extension"
Push-Location -LiteralPath $ExtensionRoot
npx vite build
Pop-Location
Write-Host "Extension built to apps/devtools-extension/dist/"

# 4. Print instructions
Write-Host ""
Write-Host "============================================"
Write-Host "  TRACE Demo Ready"
Write-Host "  HEAD: $Commit"
Write-Host "============================================"
Write-Host ""
Write-Host "Open THREE separate terminals in $ProjectRoot:"
Write-Host ""
Write-Host "TERMINAL 1 (Backend):"
Write-Host "  powershell ./scripts/start-backend.ps1"
Write-Host ""
Write-Host "TERMINAL 2 (Frontend):"
Write-Host "  powershell ./scripts/start-frontend-trace.ps1"
Write-Host ""
Write-Host "CHROME:"
Write-Host "  1. Open chrome://extensions"
Write-Host "  2. Enable Developer mode"
Write-Host "  3. Load unpacked -> $ExtensionRoot/dist"
Write-Host "  4. Navigate to http://localhost:5173"
Write-Host "  5. Open DevTools (F12)"
Write-Host "  6. Find TRACE panel"
Write-Host "  7. When prompted, enter token: $Token"
Write-Host "  8. Select a DOM element with data-trace-id"
Write-Host "  9. Verify full trace chain"
Write-Host ""
