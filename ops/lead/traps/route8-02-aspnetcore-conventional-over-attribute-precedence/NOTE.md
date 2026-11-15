# Hakem Kararı Notu: route8-02-aspnetcore-conventional-over-attribute-precedence

## Durum
Bu tuzağın klasör adı `route8-02-aspnetcore-conventional-over-attribute-precedence` olup, ilk tasarımında konvansiyonel rotadaki sabit segmentin (`calc/special`), attribute rotasındaki parametreli segmentten (`calc/{id}`) daha spesifik olduğu ve bu nedenle konvansiyonel rotanın (`SpecialController.GetSpecial()`) kazanması gerektiği varsayılmıştır.

## Hakem Kararı (Kabul Edildi)
ASP.NET Core `EndpointComparer` mimarisine göre:
`_comparers` dizisinde `OrderComparer` şablon özgüllüğü karşılaştırıcısından (`PrecedenceComparer`) önce çalışır:
```csharp
_comparers = new IEndpointComparerPolicy[]
{
    OrderComparer.Instance,
    PrecedenceComparer.Instance,
};
```
- Attribute rotaları: `[HttpGet("calc/{id}")]` varsayılan olarak `Order = 0` değerini alır.
- `MapControllerRoute` konvansiyonel rotaları: `_orderSequence.GetNext()` ile `Order = 1, 2, ...` değerini alır.

Karşılaştırmada `0 < 1` olduğundan çalışma zamanında attribute rotası (`GenericController.GetById`) kazanır; şablon öncelik karşılaştırmasına (`PrecedenceComparer`) hiç geçilmez.

Tuzak adı konvansiyonel rotanın attribute rotasından öncelikli olduğunu ima etse de ASP.NET Core çalışma zamanı mimarisi gereği attribute rotası kazanmaktadır. Klasör adı korunmuş; `expect.json` hakem kararına uygun olarak `GenericController`'ın kazanacağını ve `SpecialController`'ın ulaşılamaz olduğunu belirtecek şekilde güncellenmiştir.

İki konvansiyonel rota arasındaki kayıt sırası / Order önceliği negatif durumu `route8b-02` tuzağında test edilmektedir.
