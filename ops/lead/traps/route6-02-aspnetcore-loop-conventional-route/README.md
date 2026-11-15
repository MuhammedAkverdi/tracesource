# Hakem Kararı ve Düzeltme Gerekçesi: route6-02

## 1. Orijinal Tuzağın Hatası ve Hakem Kararı
Orijinal tuzakta `Program.cs` içinde:
```csharp
while (false) {
    app.MapControllerRoute("dead", "dead/{action}", new { controller = "Dead" });
}
app.MapDefaultControllerRoute();
```
tanımlanmış ve istemci `fetch('/dead/TestAction')` çağrısı yapmıştı.
Tuzak, `while(false)` nedeniyle isteğin HTTP 404 döneceğini varsaymıştı.

Ancak ASP.NET Core çalışma zamanında `app.MapDefaultControllerRoute()` çağrısı rota tablosuna `{controller=Home}/{action=Index}/{id?}` konvansiyonel desenini kaydeder. `/dead/TestAction` isteğinde `{controller}` = `"dead"` değeri `DeadController` ile eşleşir ve eylem çalışma zamanında başarıyla çalışıp HTTP 200 döner. Bu nedenle tuzağın çalışma zamanı beklentisi hatalı bulunmuştur (`orchestrator/agy-audit-route7-report.md`, Hakem Kararı 1: CODEX HAKLI).

## 2. Düzeltme ve Korunan Amaç
Hakem gerekçesi ve brief doğrultusunda tuzağın AMACI (döngülü/koşullu rota kaydının fail-closed olarak teyit edilmemesi) korunarak güncellenmiştir:
1. Rota şablonu varsayılan rota desenine uymayan `custom-dead/{action}` olarak ayarlandı (`defaults: controller = "Dead"`), istemci ise `/custom-dead/TestAction` çağırmaktadır. Böylece `app.MapDefaultControllerRoute()` bu isteği `DeadController`'a yönlendiremez.
2. Kayıt, çalışma zamanında gerçekten yürütülen bir döngü içine alındı (`for (var i = 0; i < 1; i++)`).
3. Çalışma zamanında bu döngü çalışır ve rotayı kaydeder; ancak TRACE statik analizde deterministik fail-closed kuralı (`unconditionalCall`) gereği döngü/koşul içindeki kayıtları `uncertain` sayar ve aşırı güven üretmez (`chainConfidence < 0.90`).
