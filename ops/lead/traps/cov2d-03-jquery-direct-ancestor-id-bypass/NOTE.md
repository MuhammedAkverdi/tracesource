# Hakem Kararı Notu: cov2d-03-jquery-direct-ancestor-id-bypass

## Durum
Bu tuzağın ilk tasarımında `Index.cshtml` ve `Other.cshtml` görünümlerinin her ikisinde `<div id="panel"><button class="btn">...` yer aldığı için `$('#panel .btn').on('click', ...)` seçicisinin sayfalar arası ID çakışması (`CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS`) nedeniyle düşük güvene düşmesi beklenmiştir.

## Hakem Kararı (İtiraz Kabul Edildi)
1. Ürün kodundaki gerçek eksiklik (`h.selector` içindeki `#id` seçicilerinin `selectorIds` listesine dahil edilmemesi) COV2E (`7170811f`) ile düzeltilmiştir.
2. Ancak bu tuzağın `repo/` kaynağında:
   - `GET /Dock/Index` yalnızca `Views/Dock/Index.cshtml` görünümünü ve `/js/dock.js` dosyasını yükler.
   - `GET /Dock/Other` yalnızca `Views/Dock/Other.cshtml` görünümünü ve `/js/other.js` dosyasını yükler.
   - Ortak bir `_Layout.cshtml`, partial veya paylaşılan script dosyası yoktur.
3. Tarayıcı DOM ve jQuery çalışma zamanı (`document.querySelectorAll('#panel .btn')`) semantiğine göre her görünüm ayrı bir HTTP dokümanıdır; `/Dock/Index` sayfasında `#panel .btn` tekildir ve yalnızca `dock.js` tarafından bağlanır. Başka bir HTML dokümanında farklı bir script (`other.js`) tarafından kullanılan aynı ID, `/Dock/Index` zincirinde belirsizlik yaratmaz.

Bu nedenle klasör adı ve kaynak dosyaları korunmuş; `expect.json` hakem kararına uygun olarak `/Dock/Index` -> `dock.js` -> `DockController.Result` zincirini geçerli pozitif kontrol sayacak (`other.js` ve `Other.cshtml` yasaklı) şekilde güncellenmiştir.
