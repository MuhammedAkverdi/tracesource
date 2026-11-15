# NAV-FORMS B1 kalıcı regresyon corpus'u

Kaynak: `audit/nav-forms-b1` @ `38bc24a`, `.trace/nav-forms-b1`; tarihsel fixture kaynağı `fe56846`.
Yalnız sentetik yerel veriler kullanılır. Host/VM replay native browser kanıtı değildir.

`node tests/pilot-browser/nav-forms-b1/run.mjs`: offline build, B1 37 host + 22 VM ve tarihsel 90 kontrol (149 toplam).
`node ../orchestrator/gate-run.mjs nav-forms-a2-native -- node tests/pilot-browser/nav-forms-b1/run.mjs --native`: 17 yeni + 10 tarihsel native kontrol.

Her test nonzero native exit, eksik kontrol veya karşı-örnek yanlış kabulünde FAIL verir.
Metrik testinin beklenen WRONG teşhisi ürün WRONG sayılmaz. Receipt HEAD, temiz/kirli durum ve üretim kaynak SHA256'larını kaydeder.
Çıktı `.trace/nav-forms-a2/` içindedir. Üretim sınıfları değişmeden kaynak dosyalarından derlenir.
