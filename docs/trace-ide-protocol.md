# Yerel IDE protokolü — trace.ide/1

```text
node scripts/trace-map.mjs serve --index <çıktı-klasörü> --repo <kaynak-kökü>
```

Sunucu yalnız stdin/stdout kullanır; socket, DNS veya HTTP bağlantısı açmaz.
İndeks ve kaynak depo salt okunurdur. Motor çalıştırmaz, indeks üretmez veya
yenilemez. `--repo` gerçek kökü indeksin `repoRoot` gerçek köküyle aynı olmalıdır.
Sorgular [K1 API'sine](trace-index.md) gider; güven, dal ve eskime semantiği değişmez.
Yanıtların kanıt sınıfı statik tahmindir; bu protokol CONFIRMED üretmez.

## Taşıma ve sürüm

JSON-RPC 2.0 mesajları LSP çerçevesiyle taşınır:

```text
Content-Length: 56\r\n
\r\n
{"jsonrpc":"2.0","id":1,"method":"shutdown","params":{}}
```

Gövde uzunluğu gerçek UTF-8 baytlarıyla hesaplanır;
`\r\n` yazıları iki gerçek CR/LF baytını temsil
eder. Gövde UTF-8 JSON nesnesidir; batch dizileri desteklenmez. Başlık adları
büyük/küçük harften bağımsızdır. İsteğe bağlı Content-Type yalnız
`application/vscode-jsonrpc; charset=utf-8` biçimindedir (charset atlanabilir).
stdout yalnız çerçeveli protokoldür. stderr yalnız kod/timing tanıları içerir;
istek gövdesi, kaynak metni ve hata stack'i yazılmaz. İstek kimliği string,
güvenli integer veya null olabilir; eşzamanlı kimlikler benzersiz olmalıdır.
Bildirimlerde id bulunmaz ve bunlara yanıt dönmez. Bilinmeyen bildirimler
yalnız genel hata koduyla stderr'e kaydedilir. `initialized` bildirimi kabul edilir.

`initialize` tamamlanmadan sorgu gönderilmez. `protocolVersion` tam olarak
`trace.ide/1` olmalıdır. Geriye uyumlu yeni alanlar yok sayılabilir; kırıcı
değişiklik yeni protokol sürümü gerektirir. Desteklenmeyen sürümde sunucu başka
sürümü tahmin etmez; istemci doğru sürümle tekrar initialize edebilir.

## initialize

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientName":"VS Code TRACE","clientVersion":"1.0.0","protocolVersion":"trace.ide/1"}}
```

```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"trace.ide/1","serverVersion":"1.0.0","engineSha":"0123456789abcdef0123456789abcdef01234567","indexInfo":{"schema":"trace.index/1","createdAt":null,"artifactModifiedAt":"2026-11-10T10:00:00.000Z","caseCount":40,"nodeCount":170},"capabilities":{"atPosition":true,"symbol":true,"table":true,"indexStatus":true,"didChangeFiles":true,"cancellation":true,"maxRequestBytes":1048576,"maxPendingRequests":32,"requestTimeoutMs":10000}}}
```

`serverVersion` CLI paket sürümüdür; `engineSha` dağıtımın engine-version.json
commit'i veya geliştirme checkout'unun Git HEAD değeridir. Yeni K1 indeksleri
`createdAt` UTC üretim zamanını kaydeder; bu alanı taşımayan eski indekslerde
`createdAt=null` gelir. `artifactModifiedAt`, indeks
dosyasının mtime değeridir; kanıtlanmış motor çalışma zamanı değildir.
caseCount benzersiz vaka, nodeCount indeks düğümü sayısıdır.

## trace/atPosition, trace/symbol ve trace/table

```json
{"jsonrpc":"2.0","id":2,"method":"trace/atPosition","params":{"file":"src/Service.cs","line":23}}
{"jsonrpc":"2.0","id":3,"method":"trace/symbol","params":{"symbol":"Service.Get(int id)"}}
{"jsonrpc":"2.0","id":4,"method":"trace/table","params":{"table":"Accounts","context":"BankContext"}}
```

Her üç yöntem de `queryTraceIndex` sonucunu alan eklemeden/çıkarmadan `result`
içinde döndürür. `context` isteğe bağlıdır. Örnek boş yanıtlar:

```json
{"jsonrpc":"2.0","id":2,"result":{"schemaVersion":"trace.index.query/1","status":"NOT_INDEXED","matches":[]}}
{"jsonrpc":"2.0","id":3,"result":{"schemaVersion":"trace.index.query/1","status":"NOT_INDEXED","matches":[]}}
{"jsonrpc":"2.0","id":4,"result":{"schemaVersion":"trace.index.query/1","status":"NOT_INDEXED","matches":[]}}
```

Eşleşmelerde K1'in `MATCH`/`AMBIGUOUS`, `matches[].paths[]`, `caseId`, `branchId`,
`links`, `upstream` ve `downstream` alanları aynen korunur. Sunucu aday seçmez.
Her sorgu dosya hash'lerini yeniden denetler; eski veya silinmiş dosyanın
halkalarında `line` ve `endLine` bulunmaz. İstemci yalnız `FRESH` konumlara gider.
Kaynak dosya metni yanıtta bulunmaz; yalnız indekste kayıtlı bilgiler döner.

`file` depo göreli veya aynı kökte mutlak yol olabilir. Pozitif integer `line`
zorunludur. `..` bileşenleri, başka kök, UNC, alternate data stream ve dışarı
çıkan symlink/junction reddedilir. Eksik dosyada mevcut en yakın üst dizin de
denetlenir. Sunucu başlatma kökü indeksle eşleşmeden hiçbir sorgu çalışmaz.

## index/status

```json
{"jsonrpc":"2.0","id":5,"method":"index/status","params":{}}
{"jsonrpc":"2.0","id":5,"result":{"files":{"src/Service.cs":"FRESH","src/Other.cs":"INDEX_STALE","src/Gone.cs":"FILE_MISSING"},"counts":{"FRESH":1,"INDEX_STALE":1,"FILE_MISSING":1},"ageMs":1250}}
```

Yalnız indekslenmiş dosyalar listelenir. Sayımlar her durum sorgusunda yeniden
hesaplanır. `ageMs`, createdAt'ten (eski indekste dosya mtime'ından) geçen,
sıfırdan küçük olmayan süredir.

## workspace/didChangeFiles → index/staleChanged

```json
{"jsonrpc":"2.0","method":"workspace/didChangeFiles","params":{"files":["src/Service.cs"]}}
{"jsonrpc":"2.0","method":"index/staleChanged","params":{"changes":[{"file":"src/Service.cs","previous":"FRESH","status":"INDEX_STALE"}]}}
```

Sunucu ilgili dosyaları yeniden hash'ler; durum değişmediyse `changes=[]`
bildirimi yollar. Geçerli fakat indekslenmemiş dosya yok sayılır. Dosya listesi
en fazla 4096 öğedir. Güvensiz/bozuk bildirimde yanıt veya kaynak yolu göndermez;
stderr'e yalnız hata kodu yazar. Dosyayı değiştiren olay indeksi güncellemez.
Sorgular bu bildirime bağlı olmadan da hash kontrolü yapar.

## İptal, kapanış ve ilerleme

```json
{"jsonrpc":"2.0","id":6,"method":"trace/symbol","params":{"symbol":"Service.Get"}}
{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":6}}
{"jsonrpc":"2.0","id":6,"error":{"code":-32800,"message":"TRACE_IDE_REQUEST_CANCELLED","data":{"code":"TRACE_IDE_REQUEST_CANCELLED"}}}
{"jsonrpc":"2.0","id":7,"method":"shutdown"}
{"jsonrpc":"2.0","id":7,"result":null}
{"jsonrpc":"2.0","method":"exit"}
```

İptal, çalışan/bekleyen isteğe tek hata yanıtı üretir. Bilinmeyen veya bitmiş
isteği iptal etmek etkisizdir. Çalışan worker iptal veya timeout durumunda
sonlandırılır; sonraki sorgu aynı diskteki indeksi tekrar yükleyebilir.
shutdown bekleyen işleri iptal eder, worker'ı kapatır ve null döndürür. Bundan
sonra yalnız exit beklenir; yeni sorgu `TRACE_IDE_SHUTDOWN` alır. shutdown
ardından exit/EOF süreç kodu 0, öncesinde exit/EOF kodu 1 üretir. İstemci süreç
öldürüp tekrar başlatabilir; oturum durumu diske yazılmaz.

İndeks yükleme bir saniyeyi aşarsa yalnız o işlem için şu bildirimler gelir:

```json
{"jsonrpc":"2.0","method":"$/progress","params":{"token":"trace-index-load","value":{"kind":"begin","title":"TRACE index"}}}
{"jsonrpc":"2.0","method":"$/progress","params":{"token":"trace-index-load","value":{"kind":"end"}}}
```

## Sınırlar ve hatalar

Gövde en fazla 1 MiB, başlık en fazla 8192 bayt, etkin+bekleyen işler en fazla
32'dir (bildirim işleri dahil). Varsayılan deadline 10000 ms'dir; kuyruk ve
indeks yükleme süresini içerir. `--request-timeout-ms <1..600000>` ile değişir.
`--timings true` yalnız sorgunun worker içindeki süresini stderr'e
`{"event":"trace.ide/query","durationMs":1.2}` biçiminde yazar; sonuç değişmez.

Hata şekli:

```json
{"jsonrpc":"2.0","id":8,"error":{"code":-32001,"message":"TRACE_IDE_PROTOCOL_UNSUPPORTED","data":{"code":"TRACE_IDE_PROTOCOL_UNSUPPORTED"}}}
```

| data.code / message | JSON-RPC code | Anlam |
|---|---:|---|
| TRACE_IDE_PROTOCOL_UNSUPPORTED | -32001 | Sürüm desteklenmiyor |
| TRACE_IDE_NOT_INITIALIZED | -32001 | initialize tamamlanmadı |
| TRACE_IDE_ALREADY_INITIALIZED | -32001 | initialize tekrarlandı |
| TRACE_IDE_SHUTDOWN | -32001 | Kapanıştan sonra istek |
| TRACE_IDE_PATH_OUTSIDE_REPO | -32001 | Güvensiz kaynak yolu |
| TRACE_IDE_REPO_MISMATCH | -32001 | İndeks farklı köke ait |
| TRACE_IDE_REQUEST_TOO_LARGE | -32001 | Gövde >1 MiB |
| TRACE_IDE_QUEUE_FULL | -32001 | Bekleyen iş sınırı |
| TRACE_IDE_REQUEST_TIMEOUT | -32001 | Deadline aşıldı |
| TRACE_IDE_DUPLICATE_ID | -32001 | Aynı kimlikte etkin istek |
| TRACE_IDE_REQUEST_CANCELLED | -32800 | İptal edildi |
| TRACE_IDE_FRAME_INVALID | -32700 | Bozuk/eksik çerçeve |
| TRACE_IDE_JSON_INVALID | -32700 | Bozuk JSON/UTF-8 |
| TRACE_IDE_REQUEST_INVALID | -32600 | Bozuk RPC nesnesi/batch |
| TRACE_IDE_METHOD_NOT_FOUND | -32601 | Bilinmeyen istek |
| TRACE_IDE_PARAMS_INVALID | -32602 | Bozuk parametre/yapılandırma |
| TRACE_INDEX_ARGUMENTS_INVALID | -32602 | K1 sorgu parametresi geçersiz |
| TRACE_INDEX_INVALID | -32001 | İndeks okunamadı/doğrulanamadı |
| TRACE_IDE_INTERNAL_ERROR | -32001 | Güvenli genel iç hata |

Kimlik çözülemiyorsa hata `id=null` taşır. Bozuk çerçeve tek başına bağlantıyı
kapatmaz: bilinen gövde uzunluğu atlanır; bozuk başlıkta sonraki Content-Length
başlığına geçilir. Üç ardışık çerçeve/JSON hatası sonrası kod 1 ile kapanır.
Geçerli RPC mesajı sayacı sıfırlar. Eksik çerçeve EOF'da hata üretir. Devasa
uzunluk ilanı belleğe alınmaz; gövde parça parça atlanır. CLI yapılandırma hatası
stdio oturumu açılmadan stderr kodu ve exit 1 üretir.
