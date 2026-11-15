# Hakem incelemesi

Hakem 2026-10-18: beklenti KORUNDU. Yalnız UI koşulu gerekçe değildir. App.csproj Offline.Unavailable 1.0.0 paketini referanslıyor; @model Offline.Unavailable.FeatureViewModel için yerel kaynak/assembly kanıtı yok. var feature=Model aliası bu eksikliği gidermez. Geri çekilme nedeni çözülemeyen model/paket kanıtıdır; koşulun sonucunu tahmin etmek değildir. Müşteri uygulaması derlenmedi.
