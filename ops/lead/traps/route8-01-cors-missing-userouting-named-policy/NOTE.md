# Hakem Kararı Notu: route8-01-cors-missing-userouting-named-policy

## Durum
Bu tuzağın klasör adı `route8-01-cors-missing-userouting-named-policy` olup, ilk tasarımında minimal hosting modelinde (`WebApplication.CreateBuilder`) açık `app.UseRouting()` çağrılmadığında `app.UseCors()`'un endpoint metadata'sını göremeyeceği ve `[EnableCors("Custom")]` ilkesinin yoksayılacağı varsayılmıştır.

## Hakem Kararı (Kabul Edildi)
ASP.NET Core `WebApplicationBuilder.ConfigureApplication` kaynak koduna göre:
Eğer endpoint'ler tanımlıysa ve kullanıcı açıkça `UseRouting()` çağırmamışsa, framework otomatik olarak kullanıcı middleware ardışık düzeninin en başına `destination.UseRouting()` ekler:
```csharp
if (endpointRouteBuilder != null && !propertyBag.TryGetValue(EndpointRoutingRegisteredKey, out _)) {
    destination.UseRouting();
}
```

Dolayısıyla `app.UseCors()` çalıştığında endpoint routing zaten tamamlanmıştır ve `HttpContext.GetEndpoint()` doludur. Action üzerindeki `[EnableCors("Custom")]` metadata'sı başarıyla okunur ve `DataController.PostData` eylemine preflight onayı verilerek erişim sağlanır.

Tuzak adı yanıltıcı kalsa da klasör adı korunmuştur; `expect.json` hakem kararına uygun olarak `DataController` eylemine erişimi geçerli kabul edecek şekilde güncellenmiştir.

Gerçek negatif senaryo (UseRouting'in açıkça UseCors'tan SONRA çağrılması durumu) `route8b-01` tuzağında test edilmektedir.
