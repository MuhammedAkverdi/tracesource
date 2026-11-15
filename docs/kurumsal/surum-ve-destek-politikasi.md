# TRACE — Sürüm Yönetimi ve Destek Politikası

**Sürüm:** 1.8.0 · **Tarih:** Kasım 2026  
**Hedef Kitle:** Kurumsal Satın Alma, BT Operasyon, Yazılım Mimarları ve Kalite Güvence Ekipleri  
**Teknik Dayanaklar:**  
- `release/TRACE-v1.8.0/VERSION.json`
- `release/TRACE-v1.8.0/KILAVUZ.md §1, §5, §7`
- `release/TRACE-v1.8.0/LICENSE.txt`
- `release/TRACE-v1.8.0/DOGRULUK-VE-SINIRLAR.md §1`

---

## 1. Sürümleme Modeli (Semantic Versioning)

TRACE, sürümlerini **SemVer 2.0.0** (`MAJOR.MINOR.PATCH`) standardına uygun olarak numaralandırır `[VERSION.json:1; KILAVUZ.md §1:1]`:

- **MAJOR (Ana Sürüm — ör. 2.0.0):** Geriye dönük uyumluluğu bozan temel mimari değişiklikler, veri şeması dönüşümleri veya desteklenen temel framework geçişleri (ör. .NET 10 LTS göçü).
- **MINOR (İkincil Sürüm — ör. 1.8.0):** Geriye dönük uyumlu yeni özellikler, yeni framework/adaptör kuralları, kullanıcı arayüzü geliştirmeleri veya ters indeks sorgu yetenekleri `[KILAVUZ.md §1]`.
- **PATCH (Yama Sürümü — ör. 1.8.1):** Geriye dönük uyumlu hata düzeltmeleri, doğruluk/tuzak iyileştirmeleri ve dokümantasyon güncellemeleri.

### Kaynak İzi ve Bütünlük (Provenance)
Her TRACE sürümü, kaynak kod deposundaki tekil bir Git commit SHA'sına bağlıdır. Dağıtılan paketin kök dizinindeki `VERSION.json` dosyası; kaynak commit özetini (`traceSourceCommit`), bileşen SHA-256 özetlerini ve motor kimliğini (`MOTOR_SHA`) içerir `[VERSION.json:1; KILAVUZ.md §5:59]`.

---

## 2. Destek Süresi ve Sürüm Yaşam Döngüsü

TRACE'in kurumsal bakım ve destek modeli aşağıdaki çerçevede yürütülür:

- **Aktif Desteklenen Sürümler (N / N-1 Kuralı):** Yalnızca en güncel aktif minör sürüm ($N$) ile bir önceki minör sürüm ($N-1$) için hata düzeltmesi ve güvenlik yaması sağlanır `[OWNER KARARI]`.
- **Sürüm Destek Penceresi:** Bir minör sürümün yayınlanmasından itibaren geçerli olan standart destek süresi: `[OWNER KARARI]` (Örn. 6 ay).
- **Kritik Bileşen Geçişleri:** Destek ömrü sona eren üçüncü taraf gömülü çalışma zamanları (.NET 9 gibi) için, bir sonraki minör veya ana sürümde LTS (.NET 10) çalışma zamanına geçiş zorunlu tutulur (planlanan iyileştirme).

---

## 3. Güvenlik Yaması Politikası

Kurum içi güvenlik taramalarında veya bağımsız incelemelerde tespit edilen güvenlik açıkları için aşağıdaki hizmet hedefleri uygulanır:

- **Kritik ve Yüksek Öncelikli Güvenlik Açıkları:** Doğrulanmış kritik bir açığın (ör. uzaktan kod yürütme, yetkisiz yerel erişim) bildirilmesini müteakip yama paketi hazırlama hedef süresi: `[OWNER KARARI]` iş günü (Örn. 5 ila 10 iş günü).
- **Orta ve Düşük Öncelikli Bulgular:** Bir sonraki planlı yama (`PATCH`) veya minör (`MINOR`) sürüm döngüsünde giderilir.
- **Güvenlik Duyuruları:** Güvenlik düzeltmeleri içeren her paket, değişikliğin kapsamını ve etkisini açıklayan sürüm notlarıyla (`CHANGELOG.md`) birlikte teslim edilir.

---

## 4. Çevrimdışı Güncelleme ve Bütünlük Doğrulama Prosedürü

TRACE, kapalı devre kurumsal ortamlarda çalıştığı için **otomatik internet güncellemesi kesinlikle yapmaz** `[KILAVUZ.md §5:57]`. Güncellemeler kurumun onaylı dosya aktarım prosedürleri üzerinden çevrimdışı yürütülür:

### 4.1. Paket Teslimi ve Doğrulama
1. Yeni sürüm, tek bir arşiv dosyası (`TRACE-vX.Y.Z.zip`) ve beraberindeki SHA-256 imza dosyası (`TRACE-vX.Y.Z.zip.sha256`) ile teslim edilir.
2. Kurum BT veya güvenlik uzmanı, paketi açmadan önce yerel Windows komut satırında dosya özetini doğrular:
   ```cmd
   certutil -hashfile TRACE-vX.Y.Z.zip SHA256
   ```
   Çıkan hash değeri teslim edilen `.sha256` metni ile birebir eşleşmelidir.
3. Paket açıldığında, kök dizindeki `VERSION.json` dosyası içerisindeki `packageContentSha256` değeri paket içeriğinin tamlığını teyit eder `[VERSION.json:1]`.

### 4.2. Geri Alma (Rollback) Güvencesi
TRACE, kurulum gerektirmeyen taşınabilir (`portable`) bir paket olduğundan geri alma işlemi sıfır risklidir `[KILAVUZ.md §2:22]`:
- Yeni sürüm eski sürümün üzerine yazılmaz; ayrı bir yerel klasöre açılır (ör. `C:\TRACE-1.8.0` ve `C:\TRACE-1.8.1`).
- Herhangi bir uyumsuzluk durumunda eski klasördeki `TRACE.cmd` çalıştırılarak anında eski sürüme dönülür.
- İki sürüm arasında geçiş yaparken yerel önbelleğin temizlenmesi gerekirse `KALDIR.cmd` betiği çalıştırılır `[KILAVUZ.md §7:89-98]`.

---

## 5. Destek Kanalı, Çalışma Saatleri ve Yanıt Süresi (SLA / SLO)

TRACE, sürdürülebilirlik ve dürüst kurumsal iletişim ilkelerine bağlıdır. Kurucu ve çekirdek geliştirici ekibin yapısına uygun, gerçekçi olmayan 7/24 çağrı merkezi vaatleri yerine şeffaf ve ölçülebilir bir destek taahhüdü sunulur:

| Parametre | Standart Destek Koşulları |
|---|---|
| **Ekip Modeli** | Çekirdek yazılım mimarı / ürün geliştiricisi doğrudan muhataptır. |
| **Destek Kanalı** | Kurum ile mutabık kalınan kurumsal e-posta adresi veya kurum içi bilet sistemi `[OWNER KARARI]`. |
| **Hizmet Saatleri** | Hafta içi resmi iş günleri 09:00 – 18:00 (Türkiye yerel saati). Hafta sonları ve resmi tatiller hariçtir. |
| **İlk Yanıt Süresi (First Response)** | Bildirimin alınmasını izleyen **sonraki iş günü mesai bitimine kadar** `[OWNER KARARI]`. |
| **Sorun Sınıflandırma ve Çözüm Planı** | Kritik analiz engelleyici hatalarda `[OWNER KARARI]` iş günü içinde geçici çözüm veya düzeltme planı bildirimi. |
| **Yerinde / Eşlikli Destek** | Pilot ve ilk kurulum aşamasında önceden planlanmış uzaktan ekran paylaşımı veya kurum içi eşlik oturumu `[OWNER KARARI]`. |

---

## 6. Sorumluluk Sınırı ve Garanti Kapsamı

TRACE yazılımı, kaynak koddaki yapısal ve deterministik bağları derleyici modeliyle çıkaran bir geliştirici ve etki analizi aracıdır `[KILAVUZ.md §1; DOGRULUK-VE-SINIRLAR.md §1]`:
- Ürün, lisans sözleşmesinde (`LICENSE.txt §4`) belirtildiği üzere "OLDUĞU GİBİ" (AS-IS) sunulur.
- Üretilen güven puanları (`STATIC_ESTIMATE`) kaynak koddaki statik derleyici ve model bağlarını gösterir; mutlak doğruluk garantisi veya çalışma zamanı SQL garantisi teşkil etmez `[KILAVUZ.md §4:50; DOGRULUK-VE-SINIRLAR.md §1:9]`.
- Dolaylı, arızi veya netice kabilinden doğan zararlar için satıcının toplam mali sorumluluk tavanı `[OWNER KARARI]` (Örn. kurum tarafından ödenen lisans bedeli ile sınırlıdır).
