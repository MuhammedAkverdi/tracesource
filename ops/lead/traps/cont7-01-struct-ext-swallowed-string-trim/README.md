# cont7-01-struct-ext-swallowed-string-trim

## Düzeltme Gerekçesi (Hakem Kararı CONT8 Bölüm 3.2)
- **C# Semantiği (ECMA-334 12.8.10)**: `"hello"` ifadesinin statik tipi `System.String`'dir ve `public string Trim()` instance metoduna sahiptir. Alıcıda uygulanabilir instance üye bulunduğundan extension metotlar taranmaz; ayrıca `string`, `Money` struct tipine örtük veya açık olarak dönüştürülemez. Çağrı derleyici tarafından doğrudan BCL `System.String.Trim()` instance metoduna bağlanır.
- **Uygulanan Çözüm**: Alıcı string olduğu için `MoneyExtensions` extension metodunun meşru olarak seçilmesi C# kuralları gereği imkansızdır. Bu nedenle senaryo "platform üyesi, yasak halka yok" kuralına göre düzeltilmiştir (`expectation: "high_confidence"`, `maxAllowedConfidence: 0.89` kaldırıldı, `forbiddenRings: MoneyExtensions.Trim` korundu).
- **Sonuç**: TRACE'in çağrıyı BCL üyesi olarak tanıması ve zinciri platform olarak 0.94 güvenle onaylaması doğrudur. `MoneyExtensions.Trim` servis halkasının eklenmediği doğrulanır.
