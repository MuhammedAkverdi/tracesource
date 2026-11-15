# cont7-02-framework-stream-ext-hijacks-bcl-call

## Düzeltme Gerekçesi (Hakem Kararı CONT8 Bölüm 3.3)
- **C# Semantiği (ECMA-334 12.8.10)**: `"hello"` ifadesinin statik tipi `System.String`'dir ve `public string Trim()` instance metoduna sahiptir. Alıcıda uygulanabilir instance üye bulunduğundan extension metotlar taranmaz; ayrıca `string`, `System.IO.Stream` sınıfından türemez. Çağrı doğrudan BCL `System.String.Trim()` instance metoduna bağlanır.
- **Uygulanan Çözüm**: Alıcı string olduğu için `StreamExtensions` extension metodunun seçilmesi C# kuralları gereği imkansızdır. Bu nedenle senaryo "platform üyesi, yasak halka yok" kuralına göre düzeltilmiştir (`expectation: "high_confidence"`, `maxAllowedConfidence: 0.89` kaldırıldı, `forbiddenRings: StreamExtensions.Trim` korundu).
- **Sonuç**: TRACE'in çağrıyı BCL üyesi olarak tanıması ve zinciri platform olarak 0.94 güvenle onaylaması doğrudur. `StreamExtensions.Trim` servis halkasının eklenmediği doğrulanır.
