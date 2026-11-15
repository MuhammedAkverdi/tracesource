# TRACE — 90 Saniyelik Video Demo Senaryosu (Smartstore)

**Sürüm:** 1.8.0 · **Tarih:** Kasım 2026  
**Format:** Ekran Görüntüsü / Screencast + Dış Ses (Voiceover)  
**Hedef Süre:** 90 Saniye (Tam Zamanlı Çekim Planı)  
**Çekim Yapacak Kişi:** Ürün Sahibi (OWNER)  
**Uygulama:** Smartstore .NET Core MVC Açık Kaynak E-Ticaret Uygulaması  
**Teknik Dayanaklar:**  
- `release/TRACE-v1.8.0-panel-ornegi.png` (Panel kart yapısı, YAZILANLAR / OKUNANLAR görünümü)
- `release/TRACE-v1.8.0/KILAVUZ.md §3, §4, §8.1` (Kullanım adımları, durum satırı, tıklama korelasyonu)
- `release/TRACE-v1.8.0/DOGRULUK-VE-SINIRLAR.md §1, §3B, §4` (Doğruluk ilkesi, Smartstore/eShop sınırları)

---

## Sahne ve Zaman Çizelgesi

```text
[00:00 - 00:15] Giriş: Sorun ve TRACE'in Tek Tıkla Başlaması (15 sn)
[00:15 - 00:45] Pozitif Akış: "Sepete Ekle" Butonundan Tabloya Uçtan Uca Zincir (30 sn)
[00:45 - 01:15] Dürüstlük İlkesi: Belirsiz Durum ve "İNCELE" Örneği (30 sn)
[00:15 - 01:30] Kapanış: Güvenlik, Çevrimdışı Tasarım ve Çağrı (15 sn)
```

---

### Sahne 1: Giriş — Sorun ve TRACE Başlatıcı (00:00 – 00:15 | 15 Saniye)

| Zaman Aralığı | Ekranda Görünen Eylemler (Görsel Akış) | Dış Ses Metni (Voiceover) |
|---|---|---|
| **00:00 – 00:07** | Ekranda Visual Studio veya dosya gezgini açıktır; büyük bir kurumsal .NET projesinin (Smartstore) yüzlerce klasörü görünür. İmleç bir controller veya tablo üzerindedir. | *"Büyük bir kurumsal .NET uygulamasında bir servisi veya veritabanı tablosunu değiştirmek istediğinizde, bunun hangi kullanıcı ekranlarını etkileyeceğini bulmak saatler sürer."* |
| **00:07 – 00:15** | Masaüstünde `TRACE.cmd` dosyasına çift tıklanır. Konsol penceresi açılır, Smartstore kod klasörü seçilir. 2 saniye içinde taşınabilir `TRACE Browser` penceresi açılır ve uygulamanın vitrin sayfası yüklenir `[KILAVUZ.md §3]`. | *"Geleneksel araçlar HTTP veya JavaScript sınırında durur. TRACE, bu zinciri kurum içinde, kodunuza dokunmadan saniyeler içinde kanıtlar."* |

---

### Sahne 2: Pozitif Akış — Sepete Ekle → ShoppingCartItem INSERT (00:15 – 00:45 | 30 Saniye)

| Zaman Aralığı | Ekranda Görünen Eylemler (Görsel Akış) | Dış Ses Metni (Voiceover) |
|---|---|---|
| **00:15 – 00:23** | TRACE Browser durum çubuğunda yeşil **"Hazır — tıklayabilirsiniz"** yazısı görünmektedir `[KILAVUZ.md §3:36]`. Fare imleci ürün detay sayfasındaki mavi **"Sepete Ekle"** butonuna götürülür ve tıklanır. | *"Smartstore üzerinde bir ürün sayfasına gidiyoruz. Altta 'Hazır' yazısını gördükten sonra 'Sepete Ekle' butonuna tıklıyoruz."* |
| **00:23 – 00:35** | Sağ panelde durum önce `BEKLİYOR` olur; yaklaşık 2 saniye sonra üstte özet kartı ve altındaki zincir dökülür `[release/TRACE-v1.8.0-panel-ornegi.png]`: <br>• **UI:** `button.ajax-cart-link` (`ProductTemplate.Simple.cshtml`) <br>• **HTTP:** `POST /cart/addproduct` <br>• **Action:** `ShoppingCartController.AddProduct` (`dosya:satır` ile) <br>• **Servis:** `ShoppingCartService.AddProductToCart` <br>• **YAZILAN Tablo:** `ShoppingCartItem (INSERT)` `[KILAVUZ.md §8.1]` | *"İki saniye içinde sağ panelde tam zincir hazır: Arayüz butonundan HTTP POST rotasına, ShoppingCartController'dan servis katmanına ve veritabanındaki ShoppingCartItem tablosuna yapılan INSERT işlemine kadar tüm yol dosya ve satır numarasıyla karşınızda."* |
| **00:35 – 00:45** | İmleç paneldeki etiketlerin üzerine gelir: HTTP ve Tablo halkasında **"Gözlendi"** rozeti parlar; C# servis halkasında ise **"Kod okuma"** rozeti görünür `[KILAVUZ.md §4]`. | *"TRACE burada tahmin ile gözlemi asla karıştırmaz: Çalışma anında yakalanan HTTP ve SQL adımları 'Gözlendi', derleyiciden çıkarılan metotlar ise 'Kod okuma' olarak açıkça ayrıştırılır."* |

---

### Sahne 3: Dürüstlük ve Sınırlar — Belirsiz / "İNCELE" Örneği (00:45 – 01:15 | 30 Saniye)

| Zaman Aralığı | Ekranda Görünen Eylemler (Görsel Akış) | Dış Ses Metni (Voiceover) |
|---|---|---|
| **00:45 – 00:55** | Tarayıcıda menüdeki dinamik veya eklenti kaynaklı bir öğeye (veya dinamik route / çoklu DI içeren bir arayüz butonuna) tıklanır `[DOGRULUK-VE-SINIRLAR.md §2, §4]`. | *"Peki bağlantı koddan kesin olarak kanıtlanamazsa ne olur? TRACE yapay zekâ tahminiyle zincir uydurmaz."* |
| **00:55 – 01:05** | Sağ panelde yeni tıklama açılır. Kart sarı/gri renkte görünür; güven puanı düşük (`< 0.65`), etiket **`İNCELE`** olarak belirir `[KILAVUZ.md §4:47]`. Altında Türkçe gerekçe açıklaması okunur: *"Bu arayüzün birden çok somut uygulaması DI konteynerinde kayıtlı"* (`DI_MULTIPLE_IMPLEMENTATIONS`) veya *"Dinamik sayfa rotası çözülemedi"* (`PAGE_UNKNOWN`). Kopan halkadan sonrası kesik çizgi ve soluk renktedir `[DOGRULUK-VE-SINIRLAR.md §4]`. | *"Bağımlılık enjeksiyonunda birden çok aday varsa veya rota dinamikse, aracı zorlamaz; 'İncele' uyarısı verir ve nedenini açıkça yazar: 'Çoklu DI kaydı'."* |
| **01:05 – 01:15** | İmleç gerekçe kodunun üzerinde durur. | *"Kendi test setlerimizde yüksek güvenli yanlış bağlama sıfırdır. Emin değilsek bağlamaz, uzman mühendisin dikkatine sunarız."* |

---

### Sahne 4: Güvenlik, Kurulumsuz Yapı ve Kapanış (01:15 – 01:30 | 15 Saniye)

| Zaman Aralığı | Ekranda Görünen Eylemler (Görsel Akış) | Dış Ses Metni (Voiceover) |
|---|---|---|
| **01:15 – 01:23** | TRACE Browser kapatılır. Konsol penceresinde `Ctrl+C` basılır; geçici span dosyalarının silindiği bildirimi görünür `[KILAVUZ.md §8.5]`. Klasörde yalnızca anonim `TRACE-MAP-OZET.txt` dosyasının kaldığı gösterilir `[KILAVUZ.md §5]`. | *"Müşteri kodunuza tek bir dosya yazılmaz, sunucunuza servis kurulmaz, internet bağlantısı gerekmez. Kodunuz ve veriniz kurum ortamından asla çıkmaz."* |
| **01:23 – 01:30** | Ekrana son başlık kartı gelir: **TRACE — Kurum İçi Deterministik .NET Değişiklik Etki Analizi**. | *".NET değişiklik etki analizini tahminle değil, kanıtla yapın. TRACE."* |

---

## Çekim İçin Teknik Kontrol Listesi (OWNER İçin)

1. **Ekran Çözünürlüğü:** 1920x1080 (Full HD), Windows metin ölçeği %100 veya %125.
2. **Uygulama Durumu:** Smartstore yerel olarak derlenmiş olmalı (`bin\Release\net...`); test veritabanı bağlı olmalı `[KILAVUZ.md §8.1:109]`.
3. **Panel Görünümü:** Sağ panel genişliği orantılı ayarlanmalı; metinlerdeki Türkçe karakterlerin net okunduğu teyit edilmeli `[release/TRACE-v1.8.0-panel-ornegi.png]`.
4. **Zamanlama:** Tıklama anı ile panelin açılışı arasındaki ~2-3 saniyelik doğal bekleme süresi kesilmemeli; ürünün hızı dürüstçe gösterilmelidir.
