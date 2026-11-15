# GEN4I-H01 — HIGH (A)

Expression-bodied lambda (`() => Html.Raw(...)`) içinde tanımlanan script, delege çağrılmadığı için HTTP yanıtına hiç yazılmaz. Buton render edilir, ancak tarayıcı script'i yüklemediğinden vanilla listener kaydedilmez. conf-map `confidence-razor-conditions.js` içinde yalnızca süslü parantezli lambdaları (`=> {`) aradığı için ifadesel lambdayı ertelenmiş gövde (deferred body) olarak tanımaz ve script'i koşulsuz kabul eder. Beklenen: handler ve sonraki halkalar <0.90.
