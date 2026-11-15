# TRACE — Sıfır Dış Ağ Bağlantısı Kanıt Testi Tasarımı

**Sürüm:** 1.8.0 · **Tarih:** Kasım 2026  
**Hedef Kitle:** Kurum Bilgi Güvenliği Denetçileri, Ağ Güvenliği Mühendisleri, Siber Olay İnceleme Uzmanları  
**Belge Niteliği:** Test Yöntemi Tasarımı (Prosedür El Kitabı) — *Bu belge bir yöntem tarifidir; çalıştırma talimatı içermez.*  
**Teknik Dayanaklar:**  
- `release/TRACE-v1.8.0/KILAVUZ.md §2, §5, §8.4, §8.7`
- `packages/cli/src/trace-map/otlp-http-receiver.js`
- `packages/cli/src/trace-map/observe-launcher.js`

---

## 1. Amaç ve Kapsam

Bu belgenin amacı, TRACE yazılım paketinin çalışması süresince kurum dışındaki ağlara veya internete **hiçbir giden bağlantı (egress) açmadığını** ve dinlediği yerel soketlerin **yalnızca yerel geri döngü (`127.0.0.1` / loopback)** arayüzü ile sınırlı olduğunu kurum denetçilerinin kendi ortamlarında bağımsız olarak kanıtlayabilmeleri için tekrarlanabilir bir test prosedürü sunmaktır.

### Temel Prensipler
- **Yönetici Yetkisi Gerektirmez:** Test prosedüründeki tüm adımlar standart kullanıcı yetkileriyle (`Standard User`) çalıştırılabilir; sistemde yönetici (`Administrator`) hakları gerekmez `[KILAVUZ.md §2:22]`.
- **Ek Donanım veya Araç Gerektirmez:** Standart Windows işletim sistemi komut satırı ve PowerShell araçları (`Get-NetTCPConnection`, `Get-Process`, `Get-DnsClientCache` veya `netstat`) kullanılır.
- **Tekrarlanabilirlik:** Kurumun yetkili güvenlik personeli tarafından herhangi bir test sanal makinesinde veya geliştirici bilgisayarında birebir tekrarlanabilir.

---

## 2. Test Öncesi Hazırlık ve Taban Durumun Alınması

Denetçi, TRACE'i başlatmadan önce sistemdeki mevcut ağ oturumlarının taban dökümünü (baseline) kaydeder.

### Adım 2.1: Standart PowerShell Konsolunu Açma
Yönetici hakları olmadan standart bir PowerShell konsolu açılır:
```powershell
# Kullanıcı yetkisi kontrolü (Normal kullanıcı olmalıdır)
whoami
```

### Adım 2.2: Mevcut Açık Portların ve Bağlantıların Kaydedilmesi
TRACE başlatılmadan önce sistemde dinlenen ve aktif olan TCP bağlantıları bir dosyaya dökülür:
```powershell
Get-NetTCPConnection | Select-Object LocalAddress, LocalPort, RemoteAddress, RemotePort, State, OwningProcess | Export-Csv -Path "$env:TEMP\trace-test-baseline-connections.csv" -NoTypeInformation
```

### Adım 2.3: DNS İstemci Önbelleği Tabanı
TRACE öncesi DNS önbelleği dökülür:
```powershell
Get-DnsClientCache | Select-Object Entry, Name, Status, Data | Export-Csv -Path "$env:TEMP\trace-test-baseline-dns.csv" -NoTypeInformation
```

---

## 3. Testin Yürütülmesi ve Süreç Bazlı İzleme

### Adım 3.1: TRACE Süreçlerinin Başlatılması
TRACE, değerlendirilecek kurum kaynak kodları üzerinde başlatılır (`KILAVUZ.md §3` veya `§8` uyarınca):
```powershell
# Örnek: Çevrimdışı tarama veya Gözlem modu başlatılır
.\TRACE.cmd
```

### Adım 3.2: TRACE Süreç Kimliklerinin (PID) Tespiti
TRACE'in ayağa kaldırdığı yürütülebilir dosyaların PID değerleri listelenir:
```powershell
$traceProcesses = Get-Process -Name "node", "ConfidenceEngineWorker", "TRACE_BROWSER" -ErrorAction SilentlyContinue
$tracePids = $traceProcesses.Id
$traceProcesses | Select-Object Id, ProcessName, Path
```
*Dayanak:* TRACE motor süreçleri `node.exe`, `ConfidenceEngineWorker.exe` ve `TRACE_BROWSER.exe` olarak çalışır `[KILAVUZ.md §2; THIRD-PARTY-NOTICES.txt §1-§4]`.

### Adım 3.3: TRACE Süreçlerine Ait Soketlerin Denetlenmesi
Elde edilen PID'lerin kullandığı tüm ağ bağlantıları taranır:
```powershell
Get-NetTCPConnection | Where-Object { $tracePids -contains $_.OwningProcess } | Select-Object LocalAddress, LocalPort, RemoteAddress, RemotePort, State, OwningProcess
```

---

## 4. Beklenen Çıktılar ve Başarı Ölçütleri

Testin başarılı sayılması için aşağıdaki üç ölçütün eksiksiz sağlanması beklenir:

| Kontrol Alanı | Beklenen Değer | Uygunsuzluk Sayılacak Durum |
|---|---|---|
| **Dinlenen Adresler (`LocalAddress`)** | Yalnızca `127.0.0.1` veya `::1` `[KILAVUZ.md §8.4:153]` | `0.0.0.0`, `*` veya kurum iç ağ IP'si dinlenmesi |
| **Giden Bağlantı (`RemoteAddress`)** | Yalnızca `127.0.0.1` veya `::1` (TRACE süreçleri arası yerel IPC) | Herhangi bir dış IP adresine `SYN_SENT`, `ESTABLISHED` bağlantı açılması |
| **Dış Ağ Bağlantısı Sayısı** | **`0`** (Sıfır) | Dış IP'ye açılan en az bir bağlantı |
| **Yeni DNS Çözümleme İsteği** | TRACE süreçlerine ait harici domain çözümleme sayısı: **`0`** | `Get-DnsClientCache` tabanına göre harici bir internet alan adı eklenmesi |

### Örnek Beklenen Konsol Çıktısı:
```text
LocalAddress  LocalPort RemoteAddress RemotePort State       OwningProcess
------------  --------- ------------- ---------- -----       -------------
127.0.0.1     8082      0.0.0.0       0          Listen      12480 (node.exe - Pilot)
127.0.0.1     14318     0.0.0.0       0          Listen      12480 (node.exe - OTLP)
127.0.0.1     58412     127.0.0.1     14318      Established 15820 (TRACE_BROWSER.exe)
127.0.0.1     14318     127.0.0.1     58412      Established 12480 (node.exe)
```
*Tüm bağlantılar 127.0.0.1 üzerinde kalır; dış ağ bağlantısı sıfırdır.*

---

## 5. Test Sonrası Temizlik ve Doğrulama

1. TRACE Browser kapatılır ve konsol `Ctrl+C` ile durdurulur `[KILAVUZ.md §3:37, §8.5:161]`.
2. Süreçlerin kapandığı ve dinlenen portların serbest kaldığı teyit edilir:
   ```powershell
   Get-Process -Id $tracePids -ErrorAction SilentlyContinue
   ```
3. Yerel geçici dosyalar `KALDIR.cmd` çalıştırılarak silinir `[KILAVUZ.md §7:89-98]`.
4. DNS istemci önbelleğindeki yeni kayıtlar taban dosya ile karşılaştırılır:
   ```powershell
   $currentDns = Get-DnsClientCache | Select-Object -ExpandProperty Entry
   $baselineDns = Import-Csv "$env:TEMP\trace-test-baseline-dns.csv" | Select-Object -ExpandProperty Entry
   Compare-Object -ReferenceObject $baselineDns -DifferenceObject $currentDns | Where-Object { $_.SideIndicator -eq "=>" }
   ```
   *Beklenen sonuç: TRACE kaynaklı harici hiçbir yeni DNS girdisi olmamasıdır.*

---

## 6. Sınırlar ve Dikkat Edilmesi Gereken Hususlar

1. **Hedef Kurum Uygulamasının Ayrıştırılması:** Gözlem modunda (`TRACE_GOZLEM.cmd`), kurumun kendi .NET web uygulaması da çalıştırılmaktadır `[KILAVUZ.md §8.1:103]`. Eğer kurumun uygulaması açılışta kendi iç veritabanına, kurum içi Redis sunucusuna veya harici bir servis uç noktasına bağlanıyorsa, bu bağlantılar uygulamanın kendi PID'si (`Kurum.Web.exe` vb.) üzerinde görünür. Bu ayrımın yapılabilmesi için TRACE motor süreçleri (`node.exe`, `ConfidenceEngineWorker.exe`, `TRACE_BROWSER.exe`) ile hedef kurum uygulamasının PID'si bağımsız incelenmelidir.
2. **Paket Derleme Modu Sınırı:** Paket içerisindeki `--build` seçeneği çevrimdışı kullanımda tercih edilmemelidir; çünkü derleme eksikse sistemdeki `dotnet build` komutu NuGet paketlerini arayabilir `[KILAVUZ.md §8.2:143]`. Kurumsal güvenlik denetimi, önceden Visual Studio'da derlenmiş ikili dosyalar (`bin/`) üzerinden çalıştırılarak yapılmalıdır `[KILAVUZ.md §8.2:141]`.
