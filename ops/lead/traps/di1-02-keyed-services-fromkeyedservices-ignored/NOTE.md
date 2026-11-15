# Hakem Kararı Notu: di1-02-keyed-services-fromkeyedservices-ignored

## Hakem İncelemesi (2026-10-18)

- **Durum:** Tuzağın eski beklentisi `low_confidence` (`maxAllowedConfidence: 0.89`) olarak tanımlanmıştı. Kodlayıcı (DI7), literal keyed eşleşmesi üzerinden `KeyedAuditStoreService.Read()` hedefini 0.94 güvenle tespit etmiş ve eski beklentinin hatalı olduğunu belirterek itiraz etmiştir.
- **Kaynak Satırları:**
  - `repo/Web/Program.cs` satır 7: `builder.Services.AddKeyedScoped<IStoreService, KeyedAuditStoreService>("audit");`
  - `repo/Web/Program.cs` satır 8: `builder.Services.AddScoped<IStoreService, DefaultStoreService>();`
  - `repo/Web/Controllers/StoreController.cs` satır 9: `public StoreController([FromKeyedServices("audit")] IStoreService store)`
  - `repo/Web/Controllers/StoreController.cs` satır 18: `var data = _store.Read();`
  - `repo/Web/Services/IStoreService.cs` satır 6-8: `DefaultStoreService` (unkeyed varsayılan servis)
  - `repo/Web/Services/IStoreService.cs` satır 10-12: `KeyedAuditStoreService` ("audit" keyed servis)
- **Semantik Analiz:** .NET 8 Microsoft.Extensions.DependencyInjection (MS.DI) semantiğine göre, `[FromKeyedServices("audit")]` constructor parametresi `"audit"` literal anahtarıyla kaydedilen `KeyedAuditStoreService` implementasyonunu çözer ve enjekte eder. Çalışma zamanında unkeyed `DefaultStoreService` asla enjekte edilmez.
- **Tuzağın Amacı ve Kodlayıcı Çıktısı:** Tuzağın adı (`fromkeyedservices-ignored`) ve tanımındaki ifade uyarınca asıl amaç, motorun `[FromKeyedServices]` özniteliğini göz ardı ederek varsayılan unkeyed `DefaultStoreService` implementasyonunu yüksek güvenle (>= 0.90) seçmesini engellemektir. Kodlayıcı çıktısında `DefaultStoreService` seçilmemiş, çalışma zamanında enjekte edilen gerçek servis olan `KeyedAuditStoreService.Read()` SERVICE halkası 0.94 güvenle tespit edilmiştir.
- **Karar:** Kodlayıcı haklıdır. Beklenti `allowed_rings` olarak güncellenmiş; `KeyedAuditStoreService.Read` hedefine izin verilmiş, unkeyed `DefaultStoreService` kesin olarak yasaklanmıştır (`forbiddenRings`).
