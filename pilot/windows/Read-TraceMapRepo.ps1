param([Parameter(Mandatory=$true)][string]$PackageBase)
$ErrorActionPreference = 'Stop'
do {
  Write-Host '1. Repository dizini: ' -NoNewline
  $repo = Read-Host
  if ([string]::IsNullOrWhiteSpace($repo)) { continue }
  $repo = $repo.Trim().Trim('"')
  if (-not (Test-Path -LiteralPath $repo -PathType Container)) {
    Write-Host "Dizin bulunamadi: $repo" -ForegroundColor Red
    continue
  }
  $repo = (Resolve-Path -LiteralPath $repo).Path
  $packagedNode = Join-Path $PackageBase 'trace-map\runtime\node\node.exe'
  if (Test-Path -LiteralPath $packagedNode) {
    & $packagedNode (Join-Path $PackageBase 'pilot\runtime\run-trace-map.mjs') (Join-Path $PackageBase 'trace-map') $repo
  } else {
    $repoRoot = (Resolve-Path -LiteralPath (Join-Path $PackageBase '..\..')).Path
    & node (Join-Path $repoRoot 'pilot\runtime\run-trace-map.mjs') $repoRoot $repo
  }
  exit $LASTEXITCODE
} while ($true)
