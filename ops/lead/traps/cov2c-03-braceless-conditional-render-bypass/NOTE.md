# Hakem incelemesi

Hakem 2026-10-18: beklenti KORUNDU. @model Offline.FeatureModel kaynakta veya proje referansında tanımlı değil. Ayrıca @if (Model.IsEnabled) sonrasında Razor'ın istediği süslü parantez bloğu yok. Dolayısıyla salt UI varlığı koşulu dışında model ve Razor geçerliliği eksikleri vardır. Beklenti koşulun runtime değerine dayanmaz. Müşteri uygulaması derlenmedi.
