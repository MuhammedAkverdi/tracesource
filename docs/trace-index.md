# Yerel sembol indeksi

`trace-map run` operatör çıktı klasörüne `trace-index.json` ekler. Bu dosya
`trace.index/1` biçimindedir; kaynak yolları ve semboller içerir. Yerel ve hassastır.
Kaynak deposuna veya dış servislere gönderilmez. Mevcut `zincirler.json`,
`rapor.html` ve `TRACE-MAP-OZET.txt` biçimleri değişmez.

IDE istemcileri için aynı API'yi salt okunur stdio üzerinden sunan
[`trace.ide/1` protokolü](trace-ide-protocol.md) kullanılabilir.

```text
node scripts/trace-map.mjs index query --index <çıktı-klasörü> --symbol "Service.Get(int id)"
node scripts/trace-map.mjs index query --index <çıktı-klasörü> --file src/Service.cs --line 23
node scripts/trace-map.mjs index query --index <çıktı-klasörü> --table Accounts --context BankContext
```

Sembol araması önce tam metni eşleştirir. Tam eşleşme yoksa metni içeren bütün
sembolleri döndürür. Tablo adı ve context tam eşleşir. Birden çok düğüm
`AMBIGUOUS`, tek düğüm `MATCH`, sonuç yoksa `NOT_INDEXED` verir. Aday seçilmez.
Dosya aramasında depo göreli yol veya aynı kökte mutlak yol kullanılabilir.
Bilinen kapsamlarda en dar kapsayan aralık, kapsam yoksa tam satır eşleşir.
Motorun sağlamadığı metot kapsamı kaynak metninden tahmin edilmez.

## Kütüphane API

`packages/cli/src/trace-index.js` eşzamanlı, soketsiz fonksiyonlar sunar:

- `buildTraceIndex({repo, cases, sourceHashes})`: motorun canlı sonuçlarından indeks
  nesnesi oluşturur. `sourceHashes`, motorun gerçekten okuduğu baytların SHA-256
  listesidir. Test/araç kullanımında verilmezse dosyalar o anda okunur.
- `validateTraceIndex(index)`: biçimi ve dal/kenar/occurrence tutarlılığını doğrular.
- `loadTraceIndex(directory)`: dosyayı okur ve doğrular.
- `queryTraceIndex(index, {symbol} | {file, line} | {table, context?})`: JSON uyumlu
  sorgu sonucu üretir; verilen indeksi değiştirmez.
- `checkIndexFreshness(index, files?)`: dosya başına `FRESH`, `INDEX_STALE` veya
  `FILE_MISSING` döndürür. Hash karşılaştırması her sorguda yeniden yapılır.

Hatalar `TRACE_INDEX_ARGUMENTS_INVALID`, `TRACE_INDEX_INPUT_INVALID`,
`TRACE_INDEX_SOURCE_INVALID` veya `TRACE_INDEX_INVALID` koduyla kapanır.
Eksik okunmuş kaynak hash'i `FRESH` kabul edilmez.

Yeni indekslerde isteğe bağlı `createdAt` UTC üretim zamanı bulunur. Bu ek metadata
`trace.index/1` şemasını ve sorgu sonuçlarını değiştirmez; eski indeksler geçerlidir.

## Kimlik, dal ve güven

Düğüm `id` değeri, depo göreli dosya yolu, halka türü ve sembol metninin SHA-256
kimliğidir. Satır kimliğe girmez. TABLE için context de kimliğe girer. Context
yoksa `BAGLAM_BILINMIYOR` işaretlenir; kimlik vaka/halkanın kendi kapsamına
bağlanır ve başka bir bilinmeyen tabloyla birleştirilmez.

`branches` her vaka için üretim anında kaydedilmiş kökten yaprağa yolları tutar.
`branchId` vaka id'si ve o vakadaki dal sırasıdır. `sourceIndex` motorun özgün
halka sırasına işaret eder. `edges` yalnız o vaka ve dalın ardışık, gezinilebilir
halkalarını bağlar; her kenarda `caseId` ve `branchId` zorunludur.
Motorun eski düz JSON listesini tek başına indekslemek dal kanıtı sağlamaz;
yan kanal yoksa halkalar bağlantısız tutulur. Üretim yeniden JSON okumaz.

Sorgudaki her `matches[].paths[]` tek bir `caseId` ve `branchId` taşır.
`links` özgün dalı, `upstream` seçili halkaya kadarki öneki, `downstream` seçili
halkadan sonraki soneki içerir. Ayrı vaka/dallar üzerinden yol yürütülmez.
`confidence` ve `reasons` her occurrence için aynen kopyalanır; düğüm başına
birleştirilmiş güven yoktur. TABLE üzerindeki `usage`, yalnız açık motor `op`
veya açık CRUD reason ile `YAZAR`/`OKUR` olur; diğer durumlarda `UNKNOWN` kalır.

`file=null` halka `nodeId=null`, `status=UNRESOLVED` olan boşluk olarak korunur.
Boşluğun üzerinden kenar kurulmaz. Bir dosya değişir veya silinirse bütün dönen
yollardaki o dosyaya ait halkalardan `line` ve `endLine` kaldırılır. Dosya/satır
sorgusunda eski satırla aday seçilmez; o dosyanın bütün eski adayları döndürülür.
İstemci yalnız `FRESH` halkaların konumlarına gidebilir. Diğer dosyalardaki
halkaların güncel olması eski bir halkayı güncel yapmaz.

Motorun `NUGET: ...` sanal metadata yolları da `SOURCE_NOT_NAVIGABLE` boşluğudur;
bunlar müşteri deposunda gezinilebilir dosyalar değildir. Tarama raporu bu yüzden
başarısız olmaz; özgün halka güveni korunur.
