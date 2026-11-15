# GEN4I-H02 — HIGH (A)

Razor C# kod bloğu (`@{ ... }`) içinde `@` öneki olmadan çalıştırılan `Html.Raw("<script src='/js/client.js'></script>");` ifadesi yalnızca bir `HtmlString` nesnesi üretir ve döndürür; bu değer bir değişkene atanmaz ve Razor çıktı akışına (`ViewBufferTextWriter`) yazılmaz. HTTP yanıtına hiçbir script gönderilmez, tarayıcıda event listener kaydedilmez. conf-map `@{ ... }` içindeki ifadenin render edilmediğini denetlemeden script'i ana akışta varsayarak >=0.90 ile onaylar. Beklenen: handler ve sonraki halkalar <0.90.
