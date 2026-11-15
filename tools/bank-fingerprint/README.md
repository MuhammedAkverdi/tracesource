# TRACE — Banka Parmak İzi Aracı (bank-fingerprint)

Banka ortamında TRACE yetenek ihtiyacını ölçmek için offline lexical sayım aracıdır.
Kod, dosya adı, yol, sınıf adı, URL veya müşteri verisi asla rapora girmez; salt okunurdur.

## Gereksinimler
- Node.js 18.16+ (harici bağımlılık veya internet bağlantısı gerekmez)

## Çalıştırma
```sh
node tools/bank-fingerprint/fingerprint.mjs <repo-kök-dizini> > fingerprint.json
```

## Test
`node --test tools/bank-fingerprint/fingerprint.test.mjs`
