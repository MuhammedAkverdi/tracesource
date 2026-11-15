export const DIAGNOSTIC_CODES = Object.freeze({
  PILOT_GIT_NOT_FOUND: 'PILOT_GIT_NOT_FOUND',
  PILOT_NODE_NOT_FOUND: 'PILOT_NODE_NOT_FOUND',
  PILOT_DOTNET_NOT_FOUND: 'PILOT_DOTNET_NOT_FOUND',
  PILOT_DOTNET_SDK_NOT_FOUND: 'PILOT_DOTNET_SDK_NOT_FOUND',
  PILOT_CSHARP_BUILD_UNAVAILABLE: 'PILOT_CSHARP_BUILD_UNAVAILABLE',
  PILOT_CSHARP_BUILD_TIMEOUT: 'PILOT_CSHARP_BUILD_TIMEOUT',
  PILOT_CSHARP_BUILD_TEMP_UNAVAILABLE: 'PILOT_CSHARP_BUILD_TEMP_UNAVAILABLE',
  PILOT_BROWSER_NOT_FOUND: 'PILOT_BROWSER_NOT_FOUND',

  PILOT_REPO_NOT_FOUND: 'PILOT_REPO_NOT_FOUND',
  PILOT_REPO_DIRTY: 'PILOT_REPO_DIRTY',
  PILOT_HEAD_DRIFT: 'PILOT_HEAD_DRIFT',
  PILOT_DUPLICATE_REPOSITORY: 'PILOT_DUPLICATE_REPOSITORY',
  PILOT_DUPLICATE_GIT_COMMON_DIR: 'PILOT_DUPLICATE_GIT_COMMON_DIR',

  PILOT_OPENAPI_NOT_FOUND: 'PILOT_OPENAPI_NOT_FOUND',
  PILOT_HTTP_PATTERN_UNSUPPORTED: 'PILOT_HTTP_PATTERN_UNSUPPORTED',
  PILOT_SERVICE_AUTHORITY_UNPROVEN: 'PILOT_SERVICE_AUTHORITY_UNPROVEN',
  PILOT_PERSISTENCE_UNSUPPORTED: 'PILOT_PERSISTENCE_UNSUPPORTED',

  PILOT_PORT_IN_USE: 'PILOT_PORT_IN_USE',
  PILOT_EXTENSION_NOT_READY: 'PILOT_EXTENSION_NOT_READY',
  PILOT_CSHARP_ENGINE_FAILED: 'PILOT_CSHARP_ENGINE_FAILED',

  PILOT_READY: 'PILOT_READY',
  PILOT_BLOCKED: 'PILOT_BLOCKED'
});

export const TURKISH_DESCRIPTIONS = Object.freeze({
  [DIAGNOSTIC_CODES.PILOT_GIT_NOT_FOUND]: {
    summary: 'Git komut satırı aracı bulunamadı',
    detail: 'Sistemde Git bulunamadı. TRACE, kaynak kod nesnelerini ve commit bütünlüğünü doğrulamak için yerel Git aracına ihtiyaç duyar.',
    remedy: 'Lütfen Git for Windows yükleyin ve sistem PATH ortam değişkenine ekleyin.'
  },
  [DIAGNOSTIC_CODES.PILOT_NODE_NOT_FOUND]: {
    summary: 'Node.js çalışma zamanı ortamı bulunamadı',
    detail: 'Sistemde Node.js (>= 18.16.0) bulunamadı. TRACE yerel çalışma zamanı motoru Node.js gerektirir.',
    remedy: 'Lütfen Node.js LTS sürümünü yükleyin.'
  },
  [DIAGNOSTIC_CODES.PILOT_DOTNET_NOT_FOUND]: {
    summary: 'dotnet komutu bulunamadı',
    detail: 'C# analizi için gerekli dotnet komutu çalıştırılamadı.',
    remedy: 'Mevcut .NET SDK kurulumunun erişilebilir olduğunu doğrulayın.'
  },
  [DIAGNOSTIC_CODES.PILOT_DOTNET_SDK_NOT_FOUND]: {
    summary: 'Uyumlu yerel .NET SDK bulunamadı',
    detail: 'dotnet komutu mevcut ancak TRACE motorunu derlemek için uyumlu SDK, çalışma zamanı ve referans paketi doğrulanamadı.',
    remedy: 'Yerel dotnet --list-sdks ve dotnet --list-runtimes çıktısını kontrol edin.'
  },
  [DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_UNAVAILABLE]: {
    summary: 'C# analiz motoru derleme kabiliyeti doğrulanamadı',
    detail: 'Yerel SDK ile TRACE C# motoru çevrimdışı derlenip sağlık kontrolünden geçirilemedi.',
    remedy: 'Yerel SDK referanslarının ve geçici dizinde çalıştırma izninin mevcut olduğunu doğrulayın.'
  },
  [DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_TIMEOUT]: {
    summary: 'C# analiz motoru derlemesi zaman aşımına uğradı',
    detail: 'Çevrimdışı TRACE motoru derlemesi sınırlı süre içinde tamamlanmadı.',
    remedy: 'Yerel SDK performansını ve geçici dizin erişimini kontrol edin.'
  },
  [DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_TEMP_UNAVAILABLE]: {
    summary: 'C# derleme geçici dizini oluşturulamadı',
    detail: 'TRACE kaynak deposu dışında yalıtılmış derleme dizini oluşturulamadı.',
    remedy: 'İşletim sistemi geçici dizini yazma iznini kontrol edin.'
  },
  [DIAGNOSTIC_CODES.PILOT_BROWSER_NOT_FOUND]: {
    summary: 'Desteklenen Chromium tarayıcısı bulunamadı',
    detail: 'TRACE DevTools uzantısını çalıştırabilecek Google Chrome veya Microsoft Edge tarayıcısı tespit edilemedi.',
    remedy: 'Lütfen Google Chrome veya Microsoft Edge yükleyin.'
  },
  [DIAGNOSTIC_CODES.PILOT_REPO_NOT_FOUND]: {
    summary: 'Repository dizini bulunamadı',
    detail: 'Belirtilen dizin mevcut değil veya geçerli bir Git repository kök dizini değil.',
    remedy: 'Lütfen seçilen repository yolunun doğruluğunu ve bir .git dizini içerdiğini kontrol edin.'
  },
  [DIAGNOSTIC_CODES.PILOT_REPO_DIRTY]: {
    summary: "Repository'de kaydedilmemiş değişiklikler var",
    detail: 'Çalışma alanı değişiklikleri bilgilendiricidir. Pilot mevcut uygun kaynakların SHA-256 snapshot yetkisini kullanır.',
    remedy: 'Yerel Git durumunun okunabildiğini doğrulayın. Kaynak değişirse pilotu yeni snapshot ile yeniden başlatın.'
  },
  [DIAGNOSTIC_CODES.PILOT_HEAD_DRIFT]: {
    summary: 'Repository HEAD commit kayması tespit edildi',
    detail: 'Repository commit hash değeri doğrulama sürecinde değişti. Otorite kararlılığı ihlal edildi.',
    remedy: 'Repository çalışma durumunu dondurun ve analizi yeniden başlatın.'
  },
  [DIAGNOSTIC_CODES.PILOT_DUPLICATE_REPOSITORY]: {
    summary: 'Aynı repository birden fazla kez seçildi',
    detail: 'Aynı fiziksel Git repository kökü farklı yollar veya büyük/küçük harf varyasyonları ile mükerrer seçildi.',
    remedy: 'Her repository bağımsız ve tekil olmalıdır.'
  },
  [DIAGNOSTIC_CODES.PILOT_DUPLICATE_GIT_COMMON_DIR]: {
    summary: 'Bağlı worktree veya ortak Git deposu çakışması',
    detail: 'Seçilen dizinler bağımsız repository değil, aynı Git ortak deposunu (git-common-dir) paylaşan bağlı worktree kopyalarıdır.',
    remedy: 'Lütfen bağımsız Git depoları sağlayın.'
  },
  [DIAGNOSTIC_CODES.PILOT_OPENAPI_NOT_FOUND]: {
    summary: 'Doğrulanabilir OpenAPI sözleşmesi bulunamadı',
    detail: 'Seçilen API repository\'sinde doğrulanabilir bir OpenAPI (Swagger) sözleşmesi bulunamadı. TRACE tahminde bulunmayacak.',
    remedy: 'Lütfen API için geçerli bir OpenAPI 3.0 veya Swagger 2.0 JSON/YAML sözleşmesi ekleyin.'
  },
  [DIAGNOSTIC_CODES.PILOT_HTTP_PATTERN_UNSUPPORTED]: {
    summary: 'Desteklenmeyen HTTP istemci deseni',
    detail: 'Kaynak kodda dinamik, özel veya desteklenmeyen bir HTTP istemci çağrı deseni bulundu. TRACE bu yapıyı tahmin ederek eşleştirmeyecektir.',
    remedy: 'Statik olarak çözümlenebilir HttpClient veya IHttpClientFactory çağrıları kullanın.'
  },
  [DIAGNOSTIC_CODES.PILOT_SERVICE_AUTHORITY_UNPROVEN]: {
    summary: 'Servis adresi otoritesi kanıtlanamadı',
    detail: 'HTTP istemcisinin servis taban adresi (BaseAddress) statik olarak kanıtlanamadı.',
    remedy: 'HttpClient veya IHttpClientFactory yapılandırmasında statik ve doğrulanabilir BaseAddress sağlayın.'
  },
  [DIAGNOSTIC_CODES.PILOT_PERSISTENCE_UNSUPPORTED]: {
    summary: 'Veritabanı kalıcılık deseni desteklenmiyor',
    detail: 'Veritabanı erişim katmanı desteklenmeyen veya kanıtlanamayan bir yapıya sahip. UNKNOWN durumu korundu.',
    remedy: 'Desteklenen Entity Framework Core veya Dapper kalıcılık modellerini kullanın.'
  },
  [DIAGNOSTIC_CODES.PILOT_PORT_IN_USE]: {
    summary: 'Hedef port kullanımda',
    detail: '127.0.0.1 üzerinde 8082 numaralı port başka bir işlem tarafından kullanılıyor.',
    remedy: 'Port 8082 üzerindeki çakışan işlemi sonlandırın veya TRACE_PORT değişkenini yapılandırın.'
  },
  [DIAGNOSTIC_CODES.PILOT_EXTENSION_NOT_READY]: {
    summary: 'DevTools eklenti paketi hazır değil',
    detail: 'TRACE DevTools uzantı dizini veya manifest.json bulunamadı.',
    remedy: 'Pilot paketinin eksiksiz çıkarıldığını ve extension dizininin mevcut olduğunu kontrol edin.'
  },
  [DIAGNOSTIC_CODES.PILOT_CSHARP_ENGINE_FAILED]: {
    summary: 'C# analiz motoru başlatılamadı',
    detail: 'Araç zinciri bulundu ancak TRACE C# worker sağlık kontrolü başarısız oldu.',
    remedy: 'Gerekli Roslyn derleyici ve referans DLL dosyalarının (.NET Framework / BuildTools) erişilebilir olduğunu ve geçici dizinde çalıştırma yetkisi bulunduğunu kontrol edin.'
  },
  [DIAGNOSTIC_CODES.PILOT_READY]: {
    summary: 'TRACE pilot için hazır',
    detail: 'Tüm sistem ön kontrolleri, repository otoritesi ve yerel mimari keşfi başarıyla doğrulandı.',
    remedy: null
  },
  [DIAGNOSTIC_CODES.PILOT_BLOCKED]: {
    summary: 'TRACE pilot başlatılamadı',
    detail: 'Bir veya birden fazla ön kontrol veya uyumluluk koşulu sağlanamadı. TRACE tahminde bulunmayacak.',
    remedy: null
  }
});

export function formatTurkishDiagnostic(code, extraDetail = null) {
  const info = TURKISH_DESCRIPTIONS[code] || {
    summary: code,
    detail: 'Belirtilmeyen tanılama durumu.',
    remedy: null
  };

  const lines = [
    `Kod:`,
    `${code}`,
    ``,
    `Açıklama:`,
    `${info.detail}`
  ];

  if (extraDetail) {
    lines.push(``, `Ek Bilgi:`, `${extraDetail}`);
  }

  if (info.remedy) {
    lines.push(``, `Öneri:`, `${info.remedy}`);
  }

  if (code !== DIAGNOSTIC_CODES.PILOT_READY) {
    lines.push(``, `TRACE tahminde bulunmayacak.`);
  }

  return lines.join('\n');
}
