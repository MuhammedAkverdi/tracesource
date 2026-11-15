# Native form kök regresyonu

Üretim kaynaklarına bağlı host testi: 3 pozitif ve 30 negatif; trusted SUBMIT,
authenticated native tanık, legacy withholding, cancellation, bozuk alan, stale
interaction/document, script initiator, frame/loader ve request belirsizliği.
Bu host replay'dir; gerçek trusted default-action kanıtı TRACE_BROWSER NAV self-test'indedir.

Repo kökünden, internet kullanmadan:

```powershell
dotnet build tests/pilot-browser/nav-form-root/Regression.csproj -c Release --source "$env:USERPROFILE/.nuget/packages" -p:NuGetAudit=false
dotnet tests/pilot-browser/nav-form-root/bin/Release/net9.0-windows/Regression.dll
node --test --test-concurrency=1 tests/pilot-browser/nav-causality.test.js
```

Gerçek browser matrisinde fareyle GET/POST ve Enter POST; synthetic click,
submit/requestSubmit, cancel+JS, action/method mutasyonu, submitter association,
override, history/dispatch, geç submit, target blank ve iframe ayrı vakalardır.
WRONG CONFIRMED=0 zorunludur. Legacy native-oracle testleri ayrıca korunur.
