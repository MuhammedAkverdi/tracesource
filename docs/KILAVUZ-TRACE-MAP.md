# TRACE Statik Zincir Haritası — Banka Kılavuzu

Bu paket, kaynak koddan etkileşim adaylarını çıkarır ve statik zincir güvenini raporlar.
Müşteri deposu salt okunur kullanılır. Ağ erişimi, paket indirme, müşteri uygulaması
derlemesi veya çalıştırması gerekmez. Araçların çalışma zamanları pakettedir.

## 1. ZIP arşivini açın

ZIP'i müşteri deposunun **dışında**, yazılabilir yerel bir klasöre kopyalayın.
Windows Dosya Gezgini'nde sağ tıklayıp **Tümünü ayıkla...** seçin.
Örnek paket klasörü: `C:\banka-trace-map`. Yönetici yetkisi gerekmez.

## 2. Kaynak kökünü seçip çalıştırın

Kaynak kökü Web, API ve ortak projelerin tamamını kapsamalıdır.
PowerShell veya CMD açın:

```powershell
cd C:\banka-trace-map
.\RUN_TRACE_MAP.cmd "D:\BankaKaynak"
```

`NoDefaultCurrentDirectoryInExePath=1` olan sistemlerde de komutu mutlaka `.\`
ön ekiyle çalıştırın. Tarama ilerlemesi yalnız dosya ve aday sayılarıyla gösterilir.
Her koşu paket altındaki `results\trace-map-...` klasörüne yazılır.
Paket veya çıktı müşteri deposunun içindeyse araç durur; paketi dışarı taşıyın.
Hata olursa yeni bir koşu başlatın; yarım çıktılar otomatik silinmez veya ezilmez.

## 3. Yerel raporu inceleyin

Konsolda gösterilen çıktı klasöründeki `rapor.html` dosyasını açın.
Tarayıcı araç tarafından otomatik açılmaz. Rapor tek dosyadır; harici kaynak kullanmaz.
Arama kutusu ve **≥0.90**, **<0.90**, **PAGE_UNKNOWN** filtreleri kullanılabilir.
Her adayda sayfa, seçici, olay, kaynak dosyası:satır ve zincir halkaları bulunur.
`zincirler.json`, `cases.json` ve `motor` klasörü ayrıntılı yerel analiz içindir.
Bu dosyalar ve `rapor.html` banka ortamında kalmalıdır.

**Güven**, deterministik statik kurallardan gelen puandır; gerçekleşmiş bir tıklama,
HTTP isteği veya veritabanı işlemi kanıtı değildir. Kalibre edilmiş olasılık değildir.
**≥0.90**, zincirin bütün halkalarının en az 0.90 puana sahip olduğu bandı gösterir.
**İncele**, düşük güvenli veya belirsiz adayın insan tarafından kontrol edilmesi demektir.
Bu araç %100 doğrulama iddiasında bulunmaz ve `CONFIRMED` üretmez.

`PAGE_UNKNOWN`: sayfayı sunan URL çözülemedi; URL uydurulmaz, güven sıfırdır.
`SELECTOR_NON_UNIQUE`: seçici görünümde birden fazla kaynak elemana uyuyor.
Dinamik Razor, döngüler ve yalnız sözdiziminden çıkarılan eski form adayları düşük kalır.
Parametreli sayfa rotası gerçek kullanıcı parametreleri yerine rota şablonunu korur.
Keşif aday envanteridir; JavaScript'in yüklendiğini veya etkileşimin çalıştığını kanıtlamaz.
Desteklenmeyen dinamik seçiciler/rota biçimleri için kapsam garantisi verilmez.
Kaynak ve metadata dosyaları için ortak sınır 16 MiB'dir. Aşan dosyalar atlanır;
özette `UYARI_CONF_MAP_FILE_LIMIT` yalnız sayıyı verir. Eksik kaynak kanıtı yüksek
güveni kapatır. `bin`, `obj`, `node_modules`, `.git`, `packages`, `wwwroot/lib`
ağaçları ve symlink/junction bağlantıları yürünmez. Projenin bilinen
`obj/project.assets.json` dosyası ve açık DLL başvuruları sınırlı, doğrudan okunabilir.
Keşif dosyaları tek tek işler; mevcut zincir motoru kaynak snapshot'ını bellekte tutar.

Varsayılan Node heap sınırı 4096 MiB'dir. Gerekirse başlatmadan önce
`$env:TRACE_MAP_HEAP_MB="8192"` ayarlayın. Geçersiz değer 4096'ya döner;
diğer `NODE_OPTIONS` temizlenir. Aşama, aday sayacı ve geçen süre konsolda gösterilir;
`RUN_TRACE_MAP.cmd` bitişte toplam süreyi de yazar.

Metadata alt süreci için sınırlar 300 saniye / 256 MiB çıktıdır. Süreç hatasında
etkilenen kanıt düşük güvende kalır ve `CONF_MAP_METADATA_INVALID` sayılır.
Bir adayda hata olursa `TRACE_MAP_CANDIDATE_FAILED`, sıfır güven ve **İncele**
ile kaydedilir; diğer adaylar ve son özet üretilir. `zincirler.json` her 25 adayda
diske eşitlenir; kesintideki kısmi sonuçları saklayın ve yeni çıktı klasörüyle yeniden koşun.

## 4. Yalnız özeti geri gönderin

Çıktı klasöründeki **`TRACE-MAP-OZET.txt`** dosyasını geri gönderin.
Bu dosya yalnız sayılar, sabit uyarı/gerekçe kodları ve motor commit SHA'sı taşır.
Kaynak yolu, URL, kaynak metni, sınıf veya metot adı içermez.
İlk 15 tavan gerekçesi, zincirin en düşük güvenli halkalarının kodlarından sayılır;
bir adayın birden fazla kodu olabilir. Diğer gerekçe kodları `OTHER_REASON` altında toplanır.

İleri kullanım (aynı çevrimdışı paket):

```powershell
.\trace-map.cmd discover --repo "D:\BankaKaynak" --out "C:\trace-sonuc\cases.json"
.\trace-map.cmd run --repo "D:\BankaKaynak" --out "C:\trace-sonuc\yeni-kosu"
```

Çıktı yeni veya boş olmalıdır; var olan müşteri dosyalarının üzerine yazılmaz.
