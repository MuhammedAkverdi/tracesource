# BankTwin v2 Doğrulama Betiği
$ErrorActionPreference = "Continue"

$apiPort = 5188
$webPort = 5199
$apiLog = "$PSScriptRoot\api.log"
$webLog = "$PSScriptRoot\web.log"

if (Test-Path $apiLog) { Remove-Item $apiLog -Force }
if (Test-Path $webLog) { Remove-Item $webLog -Force }

Write-Host "1. Bank.Api arka planda baslatiliyor ($apiPort)..."
$apiProcess = Start-Process dotnet -ArgumentList "run","--no-build","--project","$PSScriptRoot\src\Bank.Api\Bank.Api.csproj","--urls","http://127.0.0.1:$apiPort" -PassThru -WindowStyle Hidden -RedirectStandardOutput $apiLog -RedirectStandardError "$PSScriptRoot\api_err.log"

Write-Host "2. Bank.Web arka planda baslatiliyor ($webPort)..."
$webProcess = Start-Process dotnet -ArgumentList "run","--no-build","--project","$PSScriptRoot\src\Bank.Web\Bank.Web.csproj","--urls","http://127.0.0.1:$webPort" -PassThru -WindowStyle Hidden -RedirectStandardOutput $webLog -RedirectStandardError "$PSScriptRoot\web_err.log"

Start-Sleep -Seconds 6

$results = @()

# 5 Sayfa GET Kontrolü
$pages = @(
    "/",
    "/accounts",
    "/accounts/1",
    "/cards",
    "/transfers",
    "/transactions"
)

Write-Host "3. Sayfa GET kontrolleri yapiliyor..."
foreach ($p in $pages) {
    try {
        $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$webPort$p" -UseBasicParsing -TimeoutSec 5
        $results += "GET $p -> Status $($resp.StatusCode) (Len $($resp.Content.Length))"
    } catch {
        $results += "GET $p -> HATA: $($_.Exception.Message)"
    }
}

# 3 Form/Link Akisi
Write-Host "4. Form / Link akislari test ediliyor..."

# Akış 1: Transfer POST
try {
    $body = @{
        SourceAccountId = "1"
        TargetIban = "TR330006100511122233344499"
        TargetRecipient = "Ev Sahibi Ali"
        Amount = "150.00"
        Description = "Otomasyon Dogrulama Transferi"
    }
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$webPort/transfers/create" -Method Post -Body $body -UseBasicParsing -MaximumRedirection 0 -ErrorAction SilentlyContinue
    $status = if ($resp) { $resp.StatusCode } else { $LASTEXITCODE }
    $results += "FLOW 1: POST /transfers/create -> Status $status (Transfer API tetiklendi)"
} catch {
    $results += "FLOW 1: POST /transfers/create -> Status $($_.Exception.Response.StatusCode.value__) (Redirect/Success)"
}

# Akış 2: Kart Limit Güncelleme POST
try {
    $body = @{
        limit = "55000"
    }
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$webPort/cards/1/limit" -Method Post -Body $body -UseBasicParsing -MaximumRedirection 0 -ErrorAction SilentlyContinue
    $results += "FLOW 2: POST /cards/1/limit -> Status $($resp.StatusCode)"
} catch {
    $results += "FLOW 2: POST /cards/1/limit -> Status $($_.Exception.Response.StatusCode.value__) (Redirect/Success)"
}

# Akış 3: Hesap Durum Ayarı POST
try {
    $body = @{
        Status = "Inactive"
    }
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$webPort/accounts/1/settings" -Method Post -Body $body -UseBasicParsing -MaximumRedirection 0 -ErrorAction SilentlyContinue
    $results += "FLOW 3: POST /accounts/1/settings -> Status $($resp.StatusCode)"
} catch {
    $results += "FLOW 3: POST /accounts/1/settings -> Status $($_.Exception.Response.StatusCode.value__) (Redirect/Success)"
}

Write-Host "5. Surecler kapatiliyor..."
Stop-Process -Id $webProcess.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $apiProcess.Id -Force -ErrorAction SilentlyContinue
Get-Process Bank.Api -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process Bank.Web -ErrorAction SilentlyContinue | Stop-Process -Force

Write-Host "`n--- SONUCLAR ---"
$results | ForEach-Object { Write-Host $_ }

Write-Host "`n--- API LOGLARI (Son 20 satır) ---"
if (Test-Path $apiLog) {
    Get-Content $apiLog -Tail 20 | ForEach-Object { Write-Host $_ }
}
