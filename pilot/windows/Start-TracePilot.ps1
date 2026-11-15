param(
  [Alias('repo', 'repo-path', 'repos')]
  [string[]]$RepoPaths,

  [Alias('package-pin')]
  [string]$PackagePin,

  [Alias('manifest-path')]
  [string]$Manifest,

  [int]$Port = 8082,

  [Alias('yes', 'y')]
  [switch]$NonInteractive
)
$ErrorActionPreference = 'Stop'

function Get-NormalizedPath([string]$Path) {
  if (-not $Path) { return $Path }
  $full = [IO.Path]::GetFullPath($Path)
  if ($full -match '^\\\\\?\\') { $full = $full -replace '^\\\\\?\\','' }
  if (Test-Path -LiteralPath $full) {
    return (Get-Item -LiteralPath $full).FullName
  }
  $parts = [System.Collections.Generic.List[string]]::new()
  $curr = $full
  while ($curr -and -not (Test-Path -LiteralPath $curr)) {
    $parts.Add([IO.Path]::GetFileName($curr))
    $curr = [IO.Path]::GetDirectoryName($curr)
  }
  if ($curr -and (Test-Path -LiteralPath $curr)) {
    $norm = (Get-Item -LiteralPath $curr).FullName
    for ($i = $parts.Count - 1; $i -ge 0; $i--) {
      $norm = [IO.Path]::Combine($norm, $parts[$i])
    }
    return $norm
  }
  return $full
}

if ($env:TEMP) { $env:TEMP = Get-NormalizedPath $env:TEMP }
if ($env:TMP) { $env:TMP = Get-NormalizedPath $env:TMP }

if (-not $RepoPaths -or $RepoPaths.Count -eq 0) {
  $parsedRepos = @()
  for ($i = 0; $i -lt $args.Count; $i++) {
    $a = $args[$i]
    if ($a -in @('-Repo', '--repo', '-RepoPath', '--repo-path')) {
      if ($i + 1 -lt $args.Count) { $i++; $parsedRepos += $args[$i] }
    } elseif ($a -in @('--package-pin', '-PackagePin')) {
      if ($i + 1 -lt $args.Count) { $i++; $PackagePin = $args[$i] }
    } elseif ($a -in @('--manifest', '-Manifest')) {
      if ($i + 1 -lt $args.Count) { $i++; $Manifest = $args[$i] }
    } elseif ($a -in @('--port', '-Port')) {
      if ($i + 1 -lt $args.Count) { $i++; $Port = [int]$args[$i] }
    } elseif ($a -in @('--yes', '-Yes', '-y', '--non-interactive')) {
      $NonInteractive = $true
    } elseif (-not $a.StartsWith('-')) {
      $parsedRepos += $a
    }
  }
  if ($parsedRepos.Count -gt 0) {
    $RepoPaths = $parsedRepos
  }
}
# S1 is opt-in: TRACE_RW_MANIFEST + independently supplied TRACE_RW_PACKAGE_PIN
# are inherited only by the launched pilot. Missing authority keeps witnesses unavailable.
# Preserve Unicode canonical paths when Windows PowerShell reads Node JSON.
try {
  $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = $OutputEncoding
} catch {
  # Some managed Windows hosts deny changing the console encoding.  This is
  # presentation-only; keep the fail-closed analysis and integrity checks alive.
}
# Derive roots from the canonical script path without provider traversal.  A
# few managed Windows hosts deny provider access to temporary package paths;
# the string-only derivation is equivalent and keeps launch deterministic.
$normScriptRoot = Get-NormalizedPath $PSScriptRoot
$pilotRoot = Get-NormalizedPath ($normScriptRoot -replace '[\\/]+windows$','')
$packageBase = Get-NormalizedPath ($pilotRoot -replace '[\\/]+pilot$','')
$versionFile = Join-Path $packageBase 'VERSION.json'
if (-not (Test-Path -LiteralPath $versionFile)) {
  $versionFile = Join-Path $pilotRoot 'VERSION.json'
  $packageBase = $pilotRoot
}
$runtimeCli = Join-Path $pilotRoot 'runtime\pilot-cli.mjs'
$runtimeServer = Join-Path $pilotRoot 'runtime\pilot-server.mjs'
$waitServerScript = Join-Path $pilotRoot 'runtime\wait-server-ready.mjs'
$diagnosticsCli = Join-Path $pilotRoot 'diagnostics\cli.mjs'
$extensionDirectory = Join-Path $pilotRoot 'extension'
$integrityScript = Join-Path $pilotRoot 'runtime\verify-integrity.mjs'
$logDir = Join-Path $packageBase 'logs'

Write-Host "============================================================"
Write-Host "TRACE PILOT - Yerel Gelistirici Izlenebilirlik Platformu"
Write-Host "============================================================"
Write-Host ""

# [1] Sistem On Kontrolu
Write-Host "[1] Sistem On Kontrolu"

$node = Get-Command node -ErrorAction SilentlyContinue
$bundledNode = Join-Path $packageBase 'trace-map\runtime\node\node.exe'
if (Test-Path -LiteralPath $bundledNode -PathType Leaf) {
  $node = Get-Item -LiteralPath $bundledNode
  # Match the CommandInfo interface used below.
  $node = [pscustomobject]@{ Source = $node.FullName }
}
$git = Get-Command git -ErrorAction SilentlyContinue
$dotnet = Get-Command dotnet -ErrorAction SilentlyContinue

if (-not $node) {
  Write-Host "HATA: Node.js (>= 18.16.0) bulunamadi. Lutfen Node.js yukleyin." -ForegroundColor Red
  exit 1
}
$nodeVersionText = & $node.Source --version
if ($LASTEXITCODE -ne 0 -or $nodeVersionText -notmatch '^v(\d+\.\d+\.\d+)$' -or [version]$Matches[1] -lt [version]'18.16.0') {
  Write-Host "HATA: Node.js >= 18.16.0 gereklidir (PILOT_NODE_NOT_FOUND)." -ForegroundColor Red
  exit 1
}
Write-Host "  + Node.js bulundu ($nodeVersionText)" -ForegroundColor Green

if (-not $git) {
  Write-Host "HATA: Git bulunamadi. Lutfen Git for Windows yukleyin." -ForegroundColor Red
  exit 1
}
Write-Host "  + Git bulundu ($((& git --version).Trim()))" -ForegroundColor Green

$discoveryRunner = Join-Path $pilotRoot 'diagnostics\discovery.mjs'
$machineCheckRaw = & $node.Source --input-type=module -e "
import { discoverMachine } from 'file:///$($discoveryRunner.Replace('\', '/'))';
console.log(JSON.stringify(discoverMachine()));
"
$machineInfo = $machineCheckRaw | ConvertFrom-Json

if ($machineInfo.csharpToolchain.available) {
  Write-Host "  + C# analiz / derleme kabiliyeti icin yerel SDK bulundu ($($machineInfo.csharpToolchain.sdkVersion))" -ForegroundColor Green
} else {
  Write-Host "  ! C# analiz / derleme kabiliyeti henuz dogrulanmadi (C# repository'si iceren yapilarda gereklidir)" -ForegroundColor Yellow
}
if ($machineInfo.dotnet.version) {
  Write-Host "    .NET SDK: $($machineInfo.dotnet.version)" -ForegroundColor DarkGray
}

$portableBrowserExe = Join-Path $pilotRoot 'browser\TRACE_BROWSER.exe'
if (Test-Path -LiteralPath $portableBrowserExe -PathType Leaf) {
  Write-Host "  + Tasinabilir TRACE Browser hazir" -ForegroundColor Green
} else {
  Write-Host "  ! Tasinabilir TRACE Browser bulunamadi ($portableBrowserExe)" -ForegroundColor Yellow
}

function Test-PortAvailable([int]$checkPort) {
  $listener = $null
  try {
    $ip = [System.Net.IPAddress]::Parse('127.0.0.1')
    $listener = [System.Net.Sockets.TcpListener]::new($ip, $checkPort)
    $listener.Start()
    $listener.Stop()
    return $true
  } catch {
    return $false
  } finally {
    if ($listener) { $listener.Stop() }
  }
}

$targetPort = $Port
if (-not (Test-PortAvailable $targetPort)) {
  Write-Host "HATA: 127.0.0.1:$targetPort portu kullanimda (PILOT_PORT_IN_USE)." -ForegroundColor Red
  exit 1
}
Write-Host "  + Port $targetPort kullanilabilir" -ForegroundColor Green

# PILOT-OWNER-010: Actively verify VERSION.json component digests BEFORE launch
if (Test-Path -LiteralPath $versionFile) {
  & $node.Source $integrityScript $packageBase
  if ($LASTEXITCODE -ne 0) {
    Write-Host "HATA: TRACE_STOPPED / PACKAGE_INTEGRITY_COMPROMISED: Paket butunlugu dogrulanamadi." -ForegroundColor Red
    exit 1
  }
  $version = Get-Content -LiteralPath $versionFile -Raw | ConvertFrom-Json
  Write-Host "  + Paket butunlugu dogrulandi ($($version.pilotVersion))" -ForegroundColor Green
}

if ($Manifest) {
  $env:TRACE_RW_MANIFEST = Get-NormalizedPath (Get-Item -LiteralPath $Manifest).FullName
} elseif (-not [Environment]::GetEnvironmentVariable('TRACE_RW_MANIFEST')) {
  $potentialManifest = Join-Path $packageBase 'runtime-witness\integrity.json'
  if (Test-Path -LiteralPath $potentialManifest -PathType Leaf) {
    $env:TRACE_RW_MANIFEST = Get-NormalizedPath (Get-Item -LiteralPath $potentialManifest).FullName
  }
}
if ($PackagePin) {
  $env:TRACE_RW_PACKAGE_PIN = $PackagePin
} elseif (-not [Environment]::GetEnvironmentVariable('TRACE_RW_PACKAGE_PIN')) {
  $potentialPkgManifest = Join-Path $packageBase 'MANIFEST.json'
  if (Test-Path -LiteralPath $potentialPkgManifest -PathType Leaf) {
    try {
      $pkgData = Get-Content -LiteralPath $potentialPkgManifest -Encoding UTF8 -Raw | ConvertFrom-Json
      if ($pkgData.witnessPackage -and $pkgData.witnessPackage.integritySha256) {
        $env:TRACE_RW_PACKAGE_PIN = $pkgData.witnessPackage.integritySha256
      }
    } catch {}
  }
}
if ($env:TRACE_RW_MANIFEST -and $env:TRACE_RW_PACKAGE_PIN) {
  Write-Host "  + S1 Runtime Witness algilandi (pin: $($env:TRACE_RW_PACKAGE_PIN.Substring(0,12))...)" -ForegroundColor Green
}

Write-Host "[1] PASS" -ForegroundColor Green
Write-Host ""

# [2] Repository Secimi
Write-Host "[2] Repository Secimi"
$selectedRepos = @()
if ($RepoPaths -and $RepoPaths.Count -gt 0) {
  foreach ($rp in $RepoPaths) {
    if (Test-Path -LiteralPath $rp -PathType Container) {
      $resolved = Get-NormalizedPath (Resolve-Path -LiteralPath $rp).Path
      if ($selectedRepos -notcontains $resolved) {
        $selectedRepos += $resolved
        Write-Host "  + Eklendi: $resolved" -ForegroundColor Green
      }
    } else {
      Write-Host "Dizin bulunamadi: $rp" -ForegroundColor Red
    }
  }
}
$repoPaths = $selectedRepos
if ($repoPaths.Count -eq 0) {
  if ($NonInteractive) {
    Write-Host "HATA: TRACE_STOPPED / REPO_REQUIRED: Komut satirinda en az 1 repository yolu belirtilmelidir." -ForegroundColor Red
    exit 1
  }
  Write-Host "En az 1 repository yolu girin."
  Write-Host "Birden fazla repository varsa yollari ayri ayri ekleyebilirsiniz."
  do {
    $promptText = if ($repoPaths.Count -eq 0) { "1. Repository dizini" } else { "$($repoPaths.Count + 1). Repository dizini (tamamlamak icin bos birakin)" }
    $rootInput = Read-Host $promptText
    if ([string]::IsNullOrWhiteSpace($rootInput)) {
      if ($repoPaths.Count -lt 1) {
        Write-Host "En az 1 Git repository dizini gereklidir." -ForegroundColor Yellow
        continue
      }
      break
    }
    if (-not (Test-Path -LiteralPath $rootInput -PathType Container)) {
      Write-Host "Dizin bulunamadi: $rootInput" -ForegroundColor Red
      continue
    }
    $resolved = Get-NormalizedPath (Resolve-Path -LiteralPath $rootInput).Path
    if ($repoPaths -contains $resolved) {
      Write-Host "  ! Bu repository zaten secildi; tekrar eklenmedi." -ForegroundColor Yellow
      continue
    }
    $repoPaths += $resolved
  } while ($true)
}

Write-Host ""

# [3] Zincir haritasi: reuse only a scan the Pilot itself can read as current.
Write-Host "[3] Zincir haritasi"
$scanRoot = $repoPaths[0]
foreach ($rp in $repoPaths) {
  if ([IO.Path]::GetPathRoot($scanRoot) -ine [IO.Path]::GetPathRoot($rp)) {
    Write-Host "UYARI: Repository'ler farkli suruculerde; yalniz ilk repository taranacak." -ForegroundColor Yellow
    $scanRoot = $repoPaths[0]
    break
  }
  while ($scanRoot -ine $rp -and -not $rp.StartsWith($scanRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    $parent = [IO.Directory]::GetParent($scanRoot)
    if (-not $parent) { break }
    $scanRoot = $parent.FullName
  }
}
$scanReady = $false
try {
  & $node.Source (Join-Path $pilotRoot 'runtime\check-trace-map.mjs') @repoPaths
  $scanReady = $LASTEXITCODE -eq 0
  if ($scanReady) {
    Write-Host "Mevcut tarama kullaniliyor" -ForegroundColor Green
  } else {
    Write-Host "Repo taraniyor (ilk seferde birkac dakika surebilir)..."
    & $node.Source (Join-Path $pilotRoot 'runtime\run-trace-map.mjs') (Join-Path $packageBase 'trace-map') $scanRoot
    if ($LASTEXITCODE -eq 0) {
      & $node.Source (Join-Path $pilotRoot 'runtime\check-trace-map.mjs') @repoPaths
      $scanReady = $LASTEXITCODE -eq 0
    }
  }
} catch { $scanReady = $false }
if (-not $scanReady) {
  Write-Host "Zincir haritasi hazir degil; panel INCELE/TRACE_MAP_NOT_READY gosterecek. RUN_TRACE_MAP.cmd ile yeniden deneyin." -ForegroundColor Yellow
}
Write-Host ""

# [4] Yerel Mimari Kesfi & Uyumluluk Kontrolu
Write-Host "[4] Yerel Mimari Kesfi & Uyumluluk Kontrolu"

$discoveryArgs = @($diagnosticsCli, '--port', "$targetPort", '--log-dir', $logDir, '--json', '--repos') + $repoPaths
$diagOutput = & $node.Source $discoveryArgs
$diagJson = $diagOutput | ConvertFrom-Json

Write-Host ""
Write-Host $diagJson.turkishSummary
Write-Host ""

if ($diagJson.status -ne 'PILOT_READY') {
  Write-Host "TRACE pilot baslatilamadi." -ForegroundColor Red
  Write-Host "Kod: $($diagJson.code)" -ForegroundColor Red
  Write-Host "TRACE tahminde bulunmayacak." -ForegroundColor Red
  exit 1
}

$workspaceConfigJsonRaw = & $node.Source --input-type=module -e "
import { runFullDiscovery, generateWorkspaceConfigFromDiscovery } from 'file:///$($discoveryRunner.Replace('\', '/'))';
const result = runFullDiscovery(process.argv.slice(1));
const config = generateWorkspaceConfigFromDiscovery(result);
console.log(JSON.stringify(config));
" -- $repoPaths
$configObj = $workspaceConfigJsonRaw | ConvertFrom-Json
$repositories = @($configObj.repositories)
$contracts = @($configObj.contracts)

if ($contracts -and $contracts.Count -gt 0) {
  Write-Host "  + API Sozlesmesi otomatik algilandi: $($contracts[0].file) ($($contracts[0].repoId))" -ForegroundColor Green
}

# [5] Pilot Baslat
Write-Host ""
Write-Host "[5] Pilot Baslatiliyor..."

$localBase = Get-NormalizedPath (Join-Path $env:LOCALAPPDATA 'TRACE\pilot')
$workspaceDir = Get-NormalizedPath (Join-Path $localBase ([DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')))
& $node.Source (Join-Path $pilotRoot 'runtime\check-workspace.mjs') --output $workspaceDir --repos $repoPaths
if ($LASTEXITCODE -ne 0) { exit 1 }
[System.IO.Directory]::CreateDirectory($workspaceDir) | Out-Null
$configPath = Get-NormalizedPath (Join-Path $workspaceDir 'trace-pilot.workspace.json')
$evidencePath = Get-NormalizedPath (Join-Path $workspaceDir 'pilot-evidence.json')
$config = [ordered]@{ version = 1; repositories = $repositories; contracts = $contracts }
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$configJson = $config | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText($configPath, $configJson, $utf8NoBom)

& $node.Source $runtimeCli --config $configPath --output $evidencePath
if ($LASTEXITCODE -ne 0) {
  Write-Host "HATA: TRACE pilot analizi fail-closed kurali ile durduruldu." -ForegroundColor Red
  exit 1
}

$tokenBytes = New-Object byte[] 32
$random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$random.GetBytes($tokenBytes)
$random.Dispose()
$token = -join ($tokenBytes | ForEach-Object { $_.ToString('x2') })
$tokenFile = Get-NormalizedPath (Join-Path $workspaceDir 'session-token.txt')
[System.IO.File]::WriteAllText($tokenFile, $token, $utf8NoBom)

Write-Host "[5.7] Yerel pilot sunucusu baslatiliyor"
$env:TRACE_PILOT_EVIDENCE_PATH = $evidencePath
$env:TRACE_ACCESS_TOKEN = $token
$env:TRACE_PORT = "$targetPort"

# PILOT-OWNER-011: Retain child process and wait for authenticated health/readiness
# BANK HOTFIX 008: child output is kept in the TRACE workspace (never the token) and
# readiness is decided by wait-server-ready.mjs with a workload-derived deadline.
$serverStdout = Get-NormalizedPath (Join-Path $workspaceDir 'pilot-server.stdout.log')
$serverStderr = Get-NormalizedPath (Join-Path $workspaceDir 'pilot-server.stderr.log')
$script:serverProcess = $null
$nodeExe = Get-NormalizedPath $node.Source
try {
  $script:serverProcess = Start-Process -FilePath $nodeExe -ArgumentList @('"' + $runtimeServer + '"') -WorkingDirectory $workspaceDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $serverStdout -RedirectStandardError $serverStderr
} catch {
  $script:serverProcess = $null
}
if (-not $script:serverProcess) {
  Write-Host "HATA: TRACE_STOPPED / SERVER_STARTUP_FAILED: Sunucu islemi baslatilamadi." -ForegroundColor Red
  exit 1
}
# Cache the process handle so ExitCode stays readable after an early child exit.
$null = $script:serverProcess.Handle

function Stop-TracePilotServer {
  if ($script:serverProcess -and -not $script:serverProcess.HasExited) {
    try {
      Stop-Process -Id $script:serverProcess.Id -Force -ErrorAction SilentlyContinue
    } catch {}
    $script:serverProcess = $null
  }
}

try {
  & $node.Source $waitServerScript --workspace $workspaceDir --pid $script:serverProcess.Id --port $targetPort
  if ($LASTEXITCODE -ne 0) {
    if ($script:serverProcess.HasExited) {
      Write-Host "HATA: TRACE_STOPPED / SERVER_STARTUP_FAILED: Sunucu beklenmedik sekilde kapandi ($($script:serverProcess.ExitCode))." -ForegroundColor Red
    } else {
      Write-Host "HATA: TRACE_STOPPED / SERVER_STARTUP_FAILED: Sunucu hazir duruma gecemedi." -ForegroundColor Red
    }
    Stop-TracePilotServer
    Write-Host "Tani dosyasi: $(Join-Path $workspaceDir 'pilot-server-startup-diagnostics.json')" -ForegroundColor Red
    exit 1
  }

  Write-Host ""
  Write-Host "============================================================" -ForegroundColor Green
  Write-Host "TRACE PILOT HAZIR ($($diagJson.status))" -ForegroundColor Green
  Write-Host "============================================================" -ForegroundColor Green
  Write-Host "  + Servis adresi:   http://127.0.0.1:$targetPort"
  Write-Host "  + Kanit dosyasi:   $evidencePath"
  Write-Host "  + Erisim anahtari: $($token.Substring(0,8))...$($token.Substring($token.Length - 8))"
  Write-Host "  + Anahtar dosyasi: $tokenFile"
  Write-Host ""
  Write-Host "SONRAKI ADIMLAR (TRACE Browser):" -ForegroundColor Cyan
  Write-Host "  1. Bu pencereyi ACIK BIRAKIN ve ayri bir pencerede su dosyayi calistirin:"
  Write-Host "     $(Join-Path $packageBase 'START_TRACE_BROWSER.cmd')" -ForegroundColor Yellow
  Write-Host "  2. Yukaridaki anahtar dosyasindaki erisim anahtarini TRACE Browser anahtar alanina yapistirin."
  Write-Host "  3. Banka web uygulamanizi kurumun mevcut yontemiyle calistirip adresini TRACE Browser'da acin."
  Write-Host "  4. Herhangi bir butona, baglantiya veya forma tiklayin; zincir sag panelde otomatik gorunur."
  Write-Host ""
  Write-Host "Durdurmak icin bu pencereyi kapatin veya Ctrl+C tuslayin."
  while ($true) {
    Start-Sleep -Seconds 1
    if ($script:serverProcess.HasExited) { break }
  }
} catch {
  Stop-TracePilotServer
  throw
} finally {
  Stop-TracePilotServer
}
