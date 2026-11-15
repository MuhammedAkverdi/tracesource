# TRACE — Yönetici Özeti

**Kurum İçi .NET Değişiklik Etki Analizi ve İzlenebilirlik**  
*Sürüm: 1.8.0 · Tarih: Kasım 2026*  
*Dayanaklar: `release/TRACE-v1.8.0/KILAVUZ.md`, `release/TRACE-v1.8.0/DOGRULUK-VE-SINIRLAR.md`*

---

## 1. Sorun: Değişiklik Etki Analizindeki Kör Noktalar

Kurumsal .NET uygulamalarında (ASP.NET Core MVC, Razor Pages, Web API, Entity Framework Core) bir arayüz butonunun veya servis metodunun arka planda hangi veritabanı tablolarına dokunduğunu tespit etmek ciddi mühendislik mesaisi gerektirir. 

Geleneksel geliştirici araçları (Visual Studio `Find All References`, çağrı hiyerarşisi) istemci taraflı JavaScript/jQuery sınırlarında, HTTP ve Refit çağrılarında veya dinamik bağımlılık enjeksiyonu (DI) noktalarında durur `[KILAVUZ.md §1; DOGRULUK-VE-SINIRLAR.md §2]`. Geliştiriciler kod aralarında manuel arama yapmak zorunda kalır; bu durum iki temel risk doğurur:
1. **Gözden Kaçan Etki ve Regresyon:** Bir tabloda veya serviste yapılan değişikliğin hangi kullanıcı ekranlarını etkilediği öngörülemez, canlı ortama beklenmeyen hatalar taşınır.
2. **Yüksek Bakım ve İnceleme Süresi:** Her değişiklik öncesinde etki alanı araştırması saatler hatta günler sürer; yazılım geliştirme ve test ekiplerinin hızını düşürür.

---

## 2. TRACE Ne Yapar?

TRACE, kullanıcı arayüzündeki somut bir etkileşimi (buton tıklaması, bağlantı veya form gönderimi) kaynak koddan başlayarak veritabanı tablosuna kadar adım adım birbirine bağlayan kurum içi (on-premises) bir izlenebilirlik aracıdır `[KILAVUZ.md §1]`:

$$\text{UI} \rightarrow \text{Handler} \rightarrow \text{Action} \rightarrow \text{Endpoint} \rightarrow \text{Refit} \rightarrow \text{API Action} \rightarrow \text{Service} \rightarrow \text{Repository} \rightarrow \text{DbSet} \rightarrow \text{Table}$$

Her bağlantı halkasında ilgili kaynak dosya yolu ve satır numarası (`dosya:satır`), metot/rota sembolü, halka bazlı teknik güven puanı ve gerekçe kodları sunulur `[KILAVUZ.md §1, §4]`.

---

## 3. Nasıl Çalışır? (Statik Kod Okuma + Canlı Gözlem)

TRACE, analizini iki tamamlayıcı yöntemle gerçekleştirir:

1. **Statik Kod Okuma (Derleyici Modeli):** Kaynak kodlar derleyici düzeyinde (Roslyn AST ve Semantik Model) incelenir; Razor şablonları, JavaScript olay işleyicileri, Refit arayüzleri, DI konteyneri ve EF Core `OnModelCreating`/`ToTable` yapılandırmaları taranarak olası tüm yapısal bağlantılar çıkarılır `[KILAVUZ.md §2; DOGRULUK-VE-SINIRLAR.md §2]`.
2. **Canlı Gözlem (Çalışma Zamanı Doğrulaması):** Geliştirici veya test uzmanı çalışan uygulamada bir butona tıkladığında, yerel OpenTelemetry altyapısı devreye girer. Tıklamanın canlı DOM elemanı, başlattığı HTTP isteği ve veritabanına giden SQL sorgusu ~2-3 saniye içinde yakalanır ve panelde "Gözlendi" rozetiyle işaretlenir `[KILAVUZ.md §4, §8.1]`.

TRACE, **tahmin ile gözlemi asla birbirine karıştırmaz**: Koddan çıkarılan halkalar "Kod okuma", çalışma zamanında kanıtlanan halkalar ise "Gözlendi" etiketiyle açıkça ayrılır `[KILAVUZ.md §4]`.

---

## 4. TRACE Ne YAPMAZ?

Ürünün sınırları ve kapsamı net olarak belirlenmiştir `[KILAVUZ.md §2, §5; DOGRULUK-VE-SINIRLAR.md §1]`:
- **Yapay Zekâ ile Tahmin Yürütmez:** Eksik veya kanıtlanamayan hiçbir bağlantı tahmini algoritmalarla tamamlanmaz. Kanıt yoksa sonuç kesinlikle `İNCELE` veya `PAGE_UNKNOWN` olarak bırakılır `[DOGRULUK-VE-SINIRLAR.md §1, §4]`.
- **Üretim İzleme (APM) Aracı Değildir:** Üretim sunucularında 7/24 çalıştırılan bir izleme veya alarm aracı değildir; geliştirici ve test uzmanının masasında çalışan bir analiz aracıdır.
- **Kod Kalitesi ve Statik Kural Puanı Vermez:** SonarQube veya NDepend gibi genel kod stili, karmaşıklık skoru veya güvenlik açığı kuralları üretmez.
- **Müşteri Kaynak Deposuna Dosya Yazmaz:** Müşteri kaynak kodunu değiştirmez, içine geçici dosya veya konfigürasyon eklemez; depoya salt okunur erişir `[KILAVUZ.md §5, §8.3]`.

---

## 5. Güvenlik ve Kurumsal Gizlilik Özeti

- **Tamamen Kurum İçi ve Çevrimdışı:** İnternet veya dış ağ bağlantısı kurmaz; dış ağa erişim denemesi fail-closed olarak engellenir `[KILAVUZ.md §5, §8.4]`.
- **Ağ İzolasyonu:** Açılan tüm yerel süreçler yalnızca `127.0.0.1` (loopback) üzerinde dinleme yapar; dış IP'ler reddedilir `[KILAVUZ.md §8.4]`.
- **Kaynak Kod ve Veri Korunması:** Kaynak kodlar, dosya yolları, veritabanı şemaları ve yerel raporlar kurum ortamından kesinlikle dışarı çıkmaz `[KILAVUZ.md §5]`. Parola, token, çerez, oturum bilgisi veya kişisel veri (PII) toplanmaz ve kaydedilmez `[KILAVUZ.md §5, §8.4]`.
- **Dışarıya Veri Çıkışı:** Kurum dışına çıkabilecek tek çıktı, güvenlik ekibinin onayına tabi olan ve yalnızca genel sayaçları içeren `TRACE-MAP-OZET.txt` dosyasından ibarettir (içerisinde dosya yolu, URL veya kod yer almaz) `[KILAVUZ.md §5]`.
- **Doğruluk Sınırı:** Kendi test setlerimizde yüksek güvenli yanlış bağlama 0'dır; kurumunuzun kendi kodundaki doğruluğun ise dışarıdan ezbere ölçülmesi mümkün değildir, bu ölçüm pilot sürecinde yapılır `[DOGRULUK-VE-SINIRLAR.md §3A]`.

---

## 6. Pilot Önerisi

TRACE'in kurumunuzun geliştirme ve test süreçlerine sağlayacağı somut faydayı güvenli biçimde ölçmek amacıyla **2 ila 4 haftalık yapılandırılmış bir pilot çalışma** önerilmektedir:
1. **Kapsam:** Kurum tarafından seçilecek 1 adet temsilci .NET kurumsal web uygulaması (Web + API + Veri Katmanı).
2. **Çalışma Ortamı:** Tamamen izole test/geliştirme ortamında, kurumun yetkili mühendislerinin denetiminde; yönetici yetkisi gerektirmeyen taşınabilir paket ile yürütülür `[KILAVUZ.md §2]`.
3. **Başarı Ölçütleri:**
   - Seçilen tipik değişiklik senaryolarında etki analizi tamamlama süresinde somut kısalma,
   - Tanımlı test görevlerinde yüksek güvenli yanlış bağlama üretilmemesi,
   - Geliştirici ve test ekiplerinin araç kullanılabilirliği doğrulaması.
