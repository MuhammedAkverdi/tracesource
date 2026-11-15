# cont2-02-controller-extension-method-optional-param

## Düzeltme Gerekçesi (Hakem Kararı CONT8 Bölüm 3.1)
- **C# Semantiği (ECMA-334 12.8.10)**: Alıcı tip hiyerarşisinde (`ControllerBase`) çağrı imzasına uyan bir instance metot (`RedirectToAction(string? actionName)`) bulunduğunda, extension metotlar aday kümesine hiç giremez ("Extension method invocations are attempted only if member lookup produces no candidate methods"). Bu nedenle orijinal çağrı instance metoda bağlanıyor ve TRACE'in platformu tanıması doğru oluyordu.
- **Uygulanan Çözüm**: Tuzağın amacını korumak için çağrı ve extension metot adı, platform tipinde bulunmayan `RedirectWithAudit` olarak güncellendi.
- **Sonuç**: Alıcıda instance metot bulunmadığından `ControllerExtensions.RedirectWithAudit` extension metodu gerçekten seçilir; `tbl_ext_audit` SQL yazma yan etkisi tespit edilir ve zincir güveni platform sayılarak >= 0.90'a çıkmaz (düşük güven beklentisi < 0.90 başarıyla korunur).
