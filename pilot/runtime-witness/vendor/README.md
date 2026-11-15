# Offline G8 parser dağıtımı

Liderin onayladığı parse5 7.2.1 (MIT) ve entities 4.5.0 (BSD-2-Clause),
yerel paylaşılan node_modules dağıtımından kopyalandı. Ağ/registry kullanılmadı.
Yalnız ESM JavaScript dağıtımı, LICENSE ve minimal package metadata taşınır.
parse5 tokenizer/serializer imports doğrudan vendor entities ESM dosyalarına
bağlandı; node_modules fallback ve bare package import yoktur.

manifest.json her dosyanın SHA256'sını, yerel kaynak dosyasının SHA256'sını ve
değişiklik bayrağını taşır. İki import dosyası ve iki package metadata dosyası
değiştirildi. VendorIntegrity.mjs manifest SHA256'sını bağımsız pinler ve eksik,
fazla, değiştirilmiş dosya/symlink'i başlangıçta reddeder. Lisanslar aynen korunur.
Onaylı npm SRI değerleri referanstır; yerel tarball bulunmadığından bu oturum
tarball integrity doğrulaması yaptığını iddia etmez. Bu dosya manifest kapsamı
dışındaki açıklamadır; çalıştırılabilir paket dosyaları tam kapsamdadır.

Vendor değişmez read-only kurulum gerektirir. Startup hash kontrolü loaded
module/OS build closure sertifikası veya ürün admission otoritesi değildir.
