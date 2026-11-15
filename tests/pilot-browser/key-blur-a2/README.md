# A1 key A2 regresyonu

B1 audit `92b2171` fixture işlemleri burada 10 pozitif ve 74 negatif olarak yeniden üretilir.
İkiz v3 BT2-006/BT2-040 kaynaklarından çıkarılan iki yerel HTML/handler profili eklenmiştir.
Bu A regresyonudur; bağımsız B2 audit veya UI_SOURCE/HTTP/CONTROLLER/TABLE kanıtı değildir.
BT2-006 açık `keyup` arm'ını kullanır; interaction arm'ı change/blur/submit beklemeye devam eder.
Oracle alan değerlerini saklamaz; intervention boolean/sayım, olay tipi ve registrationId kaydeder.
Şifre gizlilik testi yalnız sentetik marker sızıntısı boolean'ını kaydeder.

Repo kökünden, mevcut offline .NET 9/WebView2 cache ile:

```powershell
New-Item -ItemType Directory -Force .trace/a1key-a2 | Out-Null
Copy-Item tests/pilot-browser/key-blur-a2/run-gate.ps1,tests/pilot-browser/key-blur-a2/run-required.ps1,tests/pilot-browser/key-blur-a2/exec-browser.mjs,tests/pilot-browser/key-blur-a2/NuGet.Config .trace/a1key-a2
node tests/pilot-browser/key-blur-a2/make-cases.mjs
& .trace/a1key-a2/run-gate.ps1 -Name build-regression -Command dotnet -CommandArguments @('build','tests/pilot-browser/key-blur-a2/Regression.csproj','-c','Release','--configfile','tests/pilot-browser/key-blur-a2/NuGet.Config','-p:NuGetAudit=false','-v:q')
& .trace/a1key-a2/run-required.ps1 -Phase Build
& tests/pilot-browser/key-blur-a2/prepare-native.ps1
& .trace/a1key-a2/run-required.ps1 -Phase FocusAndHost
& .trace/a1key-a2/run-required.ps1 -Phase FinalWebView
```

Gate'ler seri; RAM <3 GiB veya başka test browser'ı varken bekler. Yabancı PID öldürülmez.
Log ve receipt'ler `.trace/a1key-a2/` içindedir; mevcut log silinmez, başarısız odak retry ayrı kaydedilir.
FinalWebView bir kez çalıştırılır. Eski receipt yalnız aynı HEAD için yeniden kullanılır.
Native paket tamamlaması, bu worktree'nin build DLL'lerini kopyalar ve hash'lerini doğrular.
Gate'lerden sonra `node tests/pilot-browser/key-blur-a2/write-receipt.mjs` kaynak/binary/log hash'lerini bağlar.
