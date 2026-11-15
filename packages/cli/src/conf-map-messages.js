// Public, data-free Turkish diagnostics. Never print raw tool exceptions.
export const confMapMessages = {
  TARGET_FRAMEWORK_REFERENCE_PACK: 'Hedef çerçeve için paketle gelen, bütünlüğü doğrulanmış tam eşleşen derleme referansları kullanıldı.',
  PACKAGE_CLOSURE_UNKNOWN: 'Paketin yerel metadata kaydı yok; bağımlılık kapanışı nuspec ile belirlenemedi. Bilinen kapalı tarif dışında paket veya sembol tahmini yapılmaz.',
  PACKAGE_PARTIAL_REJECTED_BASE_TYPE_ERROR: 'Kısmi paket referansı kullanılmadı: temel tip (base type) zinciri çözülemedi.',
  PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR: 'Kısmi paket referansı kullanılmadı: ilgili sembol veya tip sözleşmesi eksik.',
  PACKAGE_PARTIAL_REJECTED_SYMBOL_UNRESOLVED: 'Kısmi paket referansı kullanılmadı: tekil sembol çözülemedi.',
  PACKAGE_PARTIAL_REJECTED_NODE_DIAGNOSTIC: 'Kısmi paket referansı kullanılmadı: ilgili düğümde derleme hatası var.',
  PACKAGE_PARTIAL_REJECTED_OWNER_DECLARATION_ERROR: 'Kısmi paket referansı kullanılmadı: kapsayan tipin bildiriminde hata var.',
  PACKAGE_PARTIAL_REJECTED_PROJECT_REFERENCE_PARTIAL: 'Kısmi paket referansı kullanılmadı: kaynak proje bildiriminin derleme bağlamı bulunamadı.',
  PACKAGE_PARTIAL_REJECTED_CANDIDATE_SET_AFFECTED: 'Kısmi paket referansı kullanılmadı: eksik referans aday kümesini etkileyebilir.',
  PACKAGE_PARTIAL_REJECTED_CS0012_IN_CHAIN: 'Kısmi paket referansı kullanılmadı: ilgili zincirde CS0012 montaj referansı hatası var.',
  PACKAGE_PARTIAL_REJECTED_DI_REGISTRATION_UNVERIFIED: 'Kısmi paket referansı kullanılmadı: DI kayıt etkisi kanıtlanamadı.',
  PACKAGE_PARTIAL_REJECTED_EVIDENCE_GUARD: 'Kısmi paket referansı kullanılmadı: bağımsız kanıt koşulu sağlanmadı.',
  PACKAGE_PARTIAL_REJECTED_NOT_EVALUATED_PATH: 'Kısmi paket referansı kullanılmadı: aynı yapısal kimlikte yerel aday bulunamadı.',
  ENGINE_CACHE_CORRUPT: 'Motor önbelleği doğrulanamadı; otomatik onarım başarısız oldu.',
  PACKAGE_VERSION_SUBSTITUTED: 'İstenen paket sürümü yerelde bulunamadı. Aynı paket kimliğinin yerel sürümü kullanıldı; çağrı imzası yine doğrulanır ve güven tavanı 0.92 olur.',
  PACKAGE_MAJOR_SUBSTITUTED: 'Yerel ikame paketin major sürümü farklıdır; ilgili sembol kanıtının güven tavanı 0.88 olur.',
  PACKAGE_REFERENCE_PACK: 'Paket tip bilgisi yerel NuGet önbelleği yerine paketle gelen doğrulanmış reference-packs kaynağından çözüldü; sürüm ikamesi güven tavanı uygulanır.',
  PACKAGE_REFERENCES_PARTIAL: 'Bazı paketlerin yerel derleme varlıkları eksik. Yalnızca mevcut referanslarla tekil çözülen ve ilgili tiplerinde veya düğümünde hata bulunmayan kaynak bağları kullanılır; güven en fazla 0.92 olur.',
  CONF_MAP_PREPROCESSOR_SYMBOLS_UNRESOLVED: 'Aktif önişlemci sembolleri çevrimdışı proje girdilerinden kesin belirlenemedi. Proje DefineConstants ve koşullu/ithal yapılandırmayı kontrol edin; ilgili proje halkaları düşük güvende bırakıldı.',
  CONF_MAP_EF_MODEL_UNAVAILABLE: 'Çevrimdışı EF modeli kurulamadı. Paket bütünlüğünü ve yerel referansları kontrol edin; veri halkaları açık gerekçeyle düşük güvende bırakıldı.',
  CONF_MAP_ARGUMENTS_INVALID: 'Komut seçenekleri geçersiz veya tekrarlı. --help ile kullanımı inceleyin.',
  CONF_MAP_ARGUMENTS_REQUIRED: '--out gereklidir; --repo kullanırken --cases de verin.',
  CONF_MAP_INPUT_INVALID: 'Girdi JSON biçimini ve id/page/selector/interaction alanlarını kontrol edin.',
  CONF_MAP_ID_INVALID: 'Kimlikleri tekil, güvenli ve en çok 96 karakter olacak şekilde düzeltin; ayrılmış dosya adlarını kullanmayın.',
  CONF_MAP_SOURCES_EMPTY: 'Kaynak dosyası bulunamadı. --repo ile bütün kaynak projelerini içeren kökü seçin.',
  CONF_MAP_SOURCE_ESCAPE: 'Kaynak ağacında sembolik bağ veya kök dışına çıkan yol var. Bağ içermeyen kaynak kopyası kullanın.',
  CONF_MAP_OUTPUT_OVERLAP: 'Çıktı kaynak veya girdiyle çakışıyor. Kaynak kökü dışında ayrı bir çıktı klasörü seçin.',
  CONF_MAP_OUTPUT_ESCAPE: 'Çıktı yolunda sembolik bağ veya kök dışına çıkış var. Doğrudan bir klasör yolu seçin.',
  CONF_MAP_OUTPUT_INVALID: 'Çıktı klasörü geçerli bir önceki koşum değil. Yeni ve boş bir klasör seçin.',
  CONF_MAP_OUTPUT_NOT_EMPTY: 'Çıktı klasörü boş değil. Yeni klasör seçin veya önceki üretici çıktısı için --overwrite ekleyin.',
  CONF_MAP_PATH_NOT_FOUND: 'Girdi, kaynak veya gerekli araç bulunamadı. Yolları ve paket bütünlüğünü kontrol edin.',
  CONF_MAP_ACCESS_DENIED: 'Dosya erişimi reddedildi. Kaynak okuma ve çıktı yazma izinlerini kontrol edin.',
  CONF_MAP_TIMEOUT: 'Analiz zaman aşımına uğradı. TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS ortam değişkeni ile süreyi artırın veya repo kapsamını daraltın.',
  CONF_MAP_MEMORY_LIMIT: 'Motor bellek sınırına ulaştı. TRACE_ENGINE_WORKER_MAX_MEMORY_MB ortam değişkeni ile bellek sınırını artırın veya makine kaynaklarını kontrol edin.',
  CONF_MAP_FAILED: 'Analiz tamamlanamadı. Paket bütünlüğünü ve gerekli çalışma zamanlarını kontrol edip yeni çıktı klasörüyle deneyin.',
  CONF_MAP_PACKAGE_ARGUMENTS_INVALID: 'Paketleme Windows x64 üzerinde --out <yeni-klasör> ile çalıştırılmalıdır.',
  CONF_MAP_PACKAGE_OUTPUT_EXISTS: 'Paket klasörü zaten var. Yeni bir klasör seçin.',
  CONF_MAP_PACKAGE_SOURCE_ESCAPE: 'Paket kaynağı üretici deposunun dışına çıkıyor. Üretici dosyalarının bütünlüğünü kontrol edin.',
  CONF_MAP_PACKAGE_RUNTIME_MISSING: 'SDK sürümüyle uyumlu .NET çalışma zamanı bulunamadı. Belgelenen yerel araçları sağlayın.',
  CONF_MAP_PACKAGE_NODE_LICENSE_MISSING: 'Paketlenen Node.js sürümü için LICENSE dosyası bulunamadı. tools/bank-measure/third-party/node altındaki resmi lisans metnini ve SOURCE.txt sürümünü güncelleyin.',
  CONF_MAP_PACKAGE_TOOL_UNKNOWN: 'Paket analiz aracı tanınmıyor. Paketi doğrulanmış üreticiden yeniden oluşturun.',
  CONF_MAP_PACKAGE_IMPORT_INVALID: 'Paket modüllerinin import/export bütünlüğü doğrulanamadı. Paketi doğrulanmış üreticiden yeniden oluşturun.',
  CONF_MAP_METADATA_INVALID: 'DLL metadata biçimi okunamadı. Uyumlu ve bozulmamış yerel assembly sağlayın; dosya uygulama olarak çalıştırılmaz.',
  CONF_MAP_METADATA_LIMIT: 'Metadata tarama sınırı aşıldı. Yalnız gerekli kaynak, DLL ve proje varlıklarını içeren bir kopya seçin.',
  CONF_MAP_METADATA_ASSETS_INVALID: 'Yerel project.assets.json okunamadı. Geçerli derleme varlıklarını veya gerekli DLL dosyalarını sağlayın.',
  CONF_MAP_PDB_IDENTITY_MISMATCH: 'PDB kimliği DLL ile eşleşmiyor. Aynı derlemenin portable PDB dosyasını sağlayın; mevcut satırlar kullanılmadı.',
  CONF_MAP_PDB_UNAVAILABLE: 'PDB okunamadı. Aynı derlemenin geçerli portable PDB dosyasını sağlayın; metadata imzaları satırsız kalabilir.',
  CONF_MAP_RAZOR_BODY_UNAVAILABLE: 'Derlenmiş Razor görünümü bulundu; seçici ve HTML gövdesi metadata ile doğrulanamaz. İlgili .cshtml kaynağını sağlayın.',
  CONF_MAP_SEMANTIC_MODEL_INCOMPLETE: 'Çevrimdışı proje modeli eksik veya desteklenmeyen yapılandırma içeriyor. Yerel referans DLL ve proje varlıklarını sağlayın; çözülemeyen çağrılar sözdizim analiziyle ve açık gerekçeyle verilir.',
  CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE: 'Projenin sabit sürümlü paketi yerel NuGet önbelleğinde yok. Tam derleme varlıklarını ve yerel referansları sağlayın; ağ veya restore kullanılmadı.',
  CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE: 'Başvurulan projenin kaynağı veya kullanılabilir DLL metadata kaydı bulunamadı. Ortak kaynakları ya da lib/bin/obj içindeki DLL dosyalarını sağlayın; çözülemeyen halkalar düşük güvenlidir.'
};

export function resolveConfMapErrorCode(error) {
  const code = typeof error === 'string' ? error : error?.message;
  return Object.hasOwn(confMapMessages, code) ? code
    : error instanceof SyntaxError ? 'CONF_MAP_INPUT_INVALID'
    : error?.code === 'ENOENT' ? 'CONF_MAP_PATH_NOT_FOUND'
    : ['EACCES', 'EPERM'].includes(error?.code) ? 'CONF_MAP_ACCESS_DENIED'
    : (error?.code === 'ETIMEDOUT' || error?.code === 'ESOCKETTIMEDOUT' || error?.name === 'TimeoutError' || error?.message === 'CONF_MAP_TIMEOUT' || (typeof error?.message === 'string' && error.message.includes('ETIMEDOUT'))) ? 'CONF_MAP_TIMEOUT'
    : (error?.code === 'ERR_WORKER_OUT_OF_MEMORY' || error?.code === 'ERR_OUT_OF_MEMORY' || error?.message === 'CONF_MAP_MEMORY_LIMIT' || error?.message === 'MEMORY_LIMIT' || (typeof error?.message === 'string' && /out of memory/i.test(error.message))) ? 'CONF_MAP_MEMORY_LIMIT' : error?.killed ? 'CONF_MAP_TIMEOUT' : 'CONF_MAP_FAILED';
}

export function formatConfMapError(error) {
  const code = resolveConfMapErrorCode(error);
  return code + ': ' + confMapMessages[code];
}
