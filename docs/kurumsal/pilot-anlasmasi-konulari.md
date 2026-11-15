# TRACE — Pilot Değerlendirme Anlaşması Hukuki Konu Listesi (Term Sheet)

**Sürüm:** 1.8.0 · **Tarih:** Kasım 2026  
**Hedef Kitle:** Hukuk Müşavirliği, Sözleşmeler Birimi, Kurumsal Satın Alma ve Avukatlar  
**Belge Niteliği:** Hukuki metin DEĞİLDİR. Kurum avukatı veya bağımsız hukuk danışmanı tarafından "TRACE Pilot Değerlendirme Sözleşmesi" hazırlanırken kullanılacak teknik ve operasyonel çerçeve listesidir.  
**Teknik Dayanaklar:**  
- `release/TRACE-v1.8.0/LICENSE.txt`
- `release/TRACE-v1.8.0/KILAVUZ.md §2, §5, §7, §8.1, §8.4`
- `release/TRACE-v1.8.0/DOGRULUK-VE-SINIRLAR.md §1`

---

## 1. Taraflar ve Sözleşmenin Amacı

- **Sağlayıcı:** TRACE ürün sahibi (şirketleşme sürecindeki tüzel kişilik / kurucu) `[OWNER KARARI]`.
- **Müşteri / Kurum:** Değerlendirmeyi yürütecek kurumsal müşteri.
- **Amaç:** TRACE yazılım paketinin, kurumun kendi kurum içi (on-prem) altyapısında, sınırlı bir süre ve tanımlı bir kapsam dahilinde, .NET değişiklik etki analizi yeteneklerinin teknik olarak değerlendirilmesi amacıyla geçici kullanım hakkının (evaluative license) şartlarını belirlemek `[LICENSE.txt §1]`.

---

## 2. Pilot Kapsamı ve Çalışma Ortamı

- **Hedef Sistemler:** Kurum tarafından belirlenecek en fazla `[OWNER KARARI]` adet temsili .NET web uygulaması (Web + API + Veri Katmanı; ör. ASP.NET Core MVC, EF Core mimarisi).
- **Ortam Kısıtı:** Çalışmalar kesinlikle **izole test veya geliştirme ortamlarında** yürütülür; **canlı üretim ortamları (production) sözleşme kapsamı dışındadır**.
- **Kullanıcı Sayısı:** Kurum bünyesinde pilot çalışmasına katılacak tanımlı mühendis sayısı: `[OWNER KARARI]` (Önerilen: 3 ila 5 geliştirici/test uzmanı).
- **Kurulum Modeli:** Yazılım, işletim sistemine servis veya kayıt defteri girdisi kurmayan taşınabilir bir ZIP arşividir; yönetici (`Administrator`) yetkisi gerektirmez `[KILAVUZ.md §2:21-26]`.

---

## 3. Süre ve Zaman Planı

- **Pilot Süresi:** Paketin kurum ortamında çalıştırılmaya hazır hale gelmesinden itibaren geçerli olmak üzere `[OWNER KARARI]` hafta (Önerilen: 2 ila 4 hafta).
- **Uzatma:** Tarafların yazılı mutabakatı ile en fazla `[OWNER KARARI]` hafta uzatılabilir.
- **Gözden Geçirme Toplantıları:** 1. hafta kurulum/doğrulama kontrolü, pilot bitiminde ise karar değerlendirme toplantısı takvime bağlanır.

---

## 4. Başarı Ölçütleri ve Kabul Kriterleri

Pilot çalışmasının başarısını objektif olarak ölçmek üzere taraflarca mutabık kalınacak teknik kriterler `[DOGRULUK-VE-SINIRLAR.md §1:7]`:
1. **Zaman Tasarrufu:** Kurumun belirleyeceği tipik değişiklik etki analizi görevlerinde (ör. "bu metot/tablo değişirse hangi ekranlar etkilenir?"), geleneksel manuel arama yöntemlerine kıyasla harcanan analiz süresinde ölçülebilir azalma (hedef: en az %30 kısalma `[OWNER KARARI]`).
2. **Doğruluk Sınırı:** Kurumun tanımlı test görevlerinde, TRACE tarafından yüksek güvenle (`>= 0.90`) bağlanan halkalarda yanlış kesin bağ üretilmemesi (`WRONG CONFIRMED = 0` ilkesi) `[DOGRULUK-VE-SINIRLAR.md §1:7]`.
3. **Kullanılabilirlik ve Ekip Onayı:** Katılımcı mühendislerin çoğunluğunun aracın günlük geliştirme akışına değer kattığını yazılı olarak teyit etmesi.

---

## 5. Veri Koruma, Gizlilik ve KVKK Rolleri (Avukat Tarafından Doğrulanmalı)

- **Müşteri Kaynak Kodu:** Müşterinin kaynak kodları üzerindeki tüm haklar müşteride kalır. TRACE depolara salt okunur erişir; kodlar makineden dışarı çıkmaz `[KILAVUZ.md §5:56]`.
- **Test Veritabanı ve Çalışma Zamanı Verisi:** Gözlem modunda uygulamanın gerçek veritabanı sorguları çalıştırıldığından, kurum test veritabanı kullanmakla yükümlüdür `[KILAVUZ.md §8.1:131]`. Kişisel veri (PII) veya müşteri canlı verisi işlenmemelidir.
- **Ağ İzolasyonu:** TRACE hiçbir dış ağa bağlanmaz; internet erişimi talep etmez `[KILAVUZ.md §5:57]`.
- **Kurum Dışına Çıkabilecek Veri:** Yalnızca güvenlik ekibinin onayına tabi olan ve hiçbir kod, yol veya metin içermeyen anonim sayaç özeti `TRACE-MAP-OZET.txt` paylaşılabilir `[KILAVUZ.md §5:59]`.
- **Hukuki KVKK Değerlendirmesi:** Yazılım tamamen kurumun kendi sunucu/iş istasyonlarında çevrimdışı çalıştığından ve üreticiye telemetri göndermediğinden, veri işleme faaliyetinin kurum içi araç kullanımı kapsamında değerlendirilmesi öngörülmektedir. Sağlayıcının "Veri İşleyen" (Data Processor) veya "Veri Sorumlusu" (Data Controller) sıfatlarının hukuki sınırları **kurum avukatı ve danışman avukat tarafından doğrulanmalıdır**. Sözleşmede kesin "KVKK/BDDK mevzuatına uyumluluk sertifikasıdır" gibi mutlak hükümlerden kaçınılmalı; teknik koruma tedbirleri maddelendirilmelidir.

---

## 6. Fikri Mülkiyet Hakları (IP) ve Lisans Kısıtları

- **TRACE Fikri Mülkiyeti:** TRACE yazılımı, derleyici algoritmaları, görselleştirme motoru ve ilgili tüm dokümantasyon üzerindeki tüm telif ve fikri haklar sağlayıcıya aittir `[LICENSE.txt §1]`.
- **Kullanım Kapsamı:** Müşteriye yalnızca pilot süresince geçerli, devredilemez, münhasır olmayan (non-exclusive), kurum içi değerlendirme lisansı tanınır `[LICENSE.txt §1:7]`.
- **Kısıtlamalar:** Müşteri yazılımı üçüncü taraflara dağıtamaz, kiralayamaz, tersine mühendislik (reverse engineering) yapamaz veya kaynak koduna dönüştüremez `[LICENSE.txt §2:13]`.

---

## 7. Sorumluluk Sınırı (Limitation of Liability)

- **AS-IS Esası:** Değerlendirme paketi test amaçlı olup "OLDUĞU GİBİ" (AS-IS) sağlanır `[LICENSE.txt §4:24]`.
- **Sonuçların Niteliği:** Statik analiz puanları (`STATIC_ESTIMATE`), kaynak koddaki yapısal ilişkilerin deterministik modellemesidir; çalışma zamanı mutlak SQL veya yürütme garantisi teşkil etmez `[KILAVUZ.md §4:50; DOGRULUK-VE-SINIRLAR.md §1:9]`.
- **Sorumluluk Tavanı:** Sağlayıcının sözleşmeden doğabilecek doğrudan zararlar için toplam mali sorumluluğu `[OWNER KARARI]` (Örn. sembolik pilot bedeli veya ücretsiz pilotta azami sembolik bir limit) ile sınırlandırılmalı; dolaylı zararlar, kâr kayıpları veya veri kayıpları kapsam dışı bırakılmalıdır.

---

## 8. Gizlilik Anlaşması (NDA)

- Taraflar, pilot sürecinde birbirlerine açıklanan teknik, ticari veya mimari bilgileri (sağlayıcının yazılım yapısı, müşterinin kaynak kod ve operasyonel verileri) gizli bilgi olarak korumayı taahhüt eder.
- Gizlilik yükümlülüğü sözleşmenin sona ermesinden itibaren `[OWNER KARARI]` yıl süreyle devam eder (Önerilen: 3 yıl).

---

## 9. Referans İzni ve Başarı Hikayesi (Case Study)

- **Referans Kullanımı:** Pilot çalışmasının başarıyla tamamlanması ve kurumun memnuniyeti halinde; sağlayıcının kurum adını veya anonimleştirilmiş başarı metriklerini ("bir finans kurumu" vb.) pazarlama materyallerinde referans olarak kullanabilme koşulları belirlenmelidir `[OWNER KARARI]`.
- **Ön Onay Şartı:** Kurum logosunun veya unvanının açıkça kullanımı kurumun önceden vereceği yazılı izne bağlanmalıdır.

---

## 10. Sonlandırma ve Veri İmhası

- Süre bitiminde veya taraflardan birinin `[OWNER KARARI]` gün önceden yazılı bildirimiyle anlaşma feshedilebilir.
- Fesih halinde kurum, kendisine teslim edilen tüm TRACE ZIP paketlerini, çıkarılmış kopyaları ve `%LOCALAPPDATA%\TRACE` altındaki çalışma kalıntılarını `KALDIR.cmd` betiği ile silerek imha ettiğini sağlayıcıya yazılı olarak teyit eder `[KILAVUZ.md §7:89-98]`.
