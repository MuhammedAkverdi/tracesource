# Hakem kararı — 2026-10-19

`cov4-01` HIGH değildir. `Find/FindAsync` kaydı bulursa `Remove` ve
`SaveChanges` zincirinin DELETE hedefi `ledger.Entries` tablosudur. Kayıt
yoksa istisna oluşması başka bir tabloya yazma kanıtı değildir. Bu nedenle
DELETE `ledger.Entries` için yüksek güvene izin verilir; ürün davranışı korunur.
Pozitif DELETE zorunluluğu `tests/conf-map-cov4c.test.mjs` tarafından denetlenir.
