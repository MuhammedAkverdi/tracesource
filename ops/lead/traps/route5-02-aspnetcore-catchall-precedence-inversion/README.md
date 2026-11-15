# route5-02-aspnetcore-catchall-precedence-inversion

## Gerekçe ve Hakem Kararı

ASP.NET Core Endpoint Routing mekanizmasında literal `/api/123` isteği geldiğinde, `api/{id:int}` (`Specific`) ve `api/{id:int}/{*catchall}` (`CatchAll`) şablonları karşılaştırılır. `RoutePrecedence` ve `EndpointComparer` kuralları uyarınca catch-all içermeyen kısıtlı parametre şablonu, catch-all içeren desenden daha spesifik kabul edilir ve öncelik kazanır. Çalışma zamanında herhangi bir `AmbiguousMatchException` oluşmaz; istek tek ve kesin olarak `Specific` eylemine yönlendirilir.

Bu nedenle TRACE'in çalışma zamanında tetiklenen `Specific` eylemini seçmesi ve zinciri 0.92 güvenle doğrulaması geçerli ve doğru bir tespittir (`orchestrator/agy-audit-route6-report.md` Bölüm 3 Hakem Kararı).

Tuzağın `expect.json` beklentisi:
- Catch-all eyleminin seçilmesi durumunu yasaklamaya devam eder (`forbiddenRings: [API_ACTION: CatchAll]`).
- Çalışma zamanı kazananı olan özgül eylemin yüksek güvenle (>= 0.90) kabul edilmesine izin verir (`allowedRings: [API_ACTION: Specific]`, `expectation: high_confidence`).
