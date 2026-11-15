import { readdirSync, readFileSync, realpathSync, existsSync, statSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative, isAbsolute, resolve, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const SCAN_ERROR_MESSAGES = {
  CONF_MAP_ARGUMENTS_REQUIRED: 'Gerekli komut satırı argümanları eksik (--repo ve --out zorunludur).',
  CONF_MAP_ARGUMENTS_INVALID: 'Komut satırı argümanları geçersiz veya eksik.',
  CONF_MAP_PATH_NOT_FOUND: 'Girdi, kaynak veya gerekli araç bulunamadı. Yolları ve paket bütünlüğünü kontrol edin.',
  CONF_MAP_ACCESS_DENIED: 'Dosya erişimi reddedildi. Kaynak okuma ve çıktı yazma izinlerini kontrol edin.',
  CONF_MAP_TIMEOUT: 'Analiz zaman aşımına uğradı. Daha dar bir kaynak kökü seçin veya zaman aşımı sınırını artırıp yeniden deneyin.',
  CONF_MAP_OUTPUT_OVERLAP: 'Çıktı dizini kaynak kod diziniyle çakışıyor veya içinde yer alıyor.',
  CONF_MAP_OUTPUT_NOT_EMPTY: 'Çıktı dizini boş değil; mevcut dosyaların üzerine yazılamaz.',
  CONF_MAP_OUTPUT_INVALID: 'Çıktı dizini geçersiz.',
  CONF_MAP_OUTPUT_ESCAPE: 'Çıktı dizini sembolik bağ içeriyor veya güvenli kök dışına çıkıyor.',
  CONF_MAP_SOURCE_ESCAPE: 'Kaynak dizini sembolik bağ içeriyor veya kök dışına çıkıyor.',
  CONF_MAP_FILE_LIMIT: 'Kaynak dizinindeki dosya sayısı üst sınırı aşıyor.',
  CONF_MAP_SOURCES_EMPTY: 'Kaynak dosyası bulunamadı. Doğru repository kökünü verdiğinizi kontrol edin.',
  CONF_MAP_INPUT_INVALID: 'Girdi verisi veya yapılandırması geçersiz.',
  CONF_MAP_ID_INVALID: 'Aday kimliği (ID) geçersiz.',
  ENGINE_CACHE_CORRUPT: 'Motor önbelleği bozuk veya doğrulanamadı.',
  TRACE_MAP_SOURCE_ESCAPE: 'Kaynak dizini sembolik bağ içeriyor veya kök dışına çıkıyor.',
  TRACE_MAP_SOURCE_LIMIT: 'Kaynak dizinindeki dosya sayısı üst sınırı aşıyor.',
  TRACE_MAP_SUMMARY_INVALID: 'Özet dosyası doğrulaması başarısız oldu.'
};

export function extractScanErrorCode(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const match = text.match(/\b(CONF_MAP_[A-Z0-9_]+|ENGINE_CACHE_CORRUPT|TRACE_MAP_SOURCE_ESCAPE|TRACE_MAP_SOURCE_LIMIT|TRACE_MAP_SUMMARY_INVALID)\b/u);
  return match ? match[1] : null;
}

export function formatScanError(code, rawText = '') {
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (trimmed && trimmed.startsWith(`${code}:`)) return trimmed;
  const msg = SCAN_ERROR_MESSAGES[code];
  return msg ? `${code}: ${msg}` : code;
}

export function verifyStorageWritable(targetDir) {
  const full = resolve(targetDir);
  let ancestor = full;
  const created = [];
  while (!existsSync(ancestor)) {
    created.unshift(ancestor);
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  try {
    const st = statSync(ancestor);
    if (!st.isDirectory()) {
      throw new Error('CONF_MAP_OUTPUT_INVALID');
    }
    if ((st.mode & 0o222) === 0 && !existsSync(join(ancestor, 'desktop.ini'))) {
      throw new Error('CONF_MAP_ACCESS_DENIED');
    }
  } catch (err) {
    if (err?.message?.startsWith('CONF_MAP_')) throw err;
    if (err?.code === 'EACCES' || err?.code === 'EPERM' || err?.code === 'EROFS') {
      throw new Error('CONF_MAP_ACCESS_DENIED');
    }
    throw new Error('CONF_MAP_PATH_NOT_FOUND');
  }
  const probeFile = join(full, `.trace-write-probe-${randomUUID()}`);
  try {
    mkdirSync(full, { recursive: true });
    writeFileSync(probeFile, '');
    rmSync(probeFile, { force: true });
  } catch (err) {
    for (let i = created.length - 1; i >= 0; i--) {
      try { rmSync(created[i], { recursive: true, force: true }); } catch {}
    }
    if (err?.code === 'EACCES' || err?.code === 'EPERM' || err?.code === 'EROFS') {
      throw new Error('CONF_MAP_ACCESS_DENIED');
    }
    throw new Error('CONF_MAP_ACCESS_DENIED');
  }
}

// Exported summary contains numeric counters and single MOTOR_SHA provenance; paths/names never leave.
export function countsOnlySummary(input) {
  if (typeof input !== 'string' || input.length > 32768) throw new Error('TRACE_MAP_SUMMARY_INVALID');
  const rows = [], keys = new Set();
  for (const row of input.trim().split(/\r?\n/u)) {
    const key = row.split('=')[0];
    if (keys.has(key)) throw new Error('TRACE_MAP_SUMMARY_INVALID');
    keys.add(key);
    if (/^MOTOR_SHA=[a-f0-9]{40}$/u.test(row)) { rows.push(row); continue; }
    if (!/^[A-Z][A-Za-z0-9_]*=\d+(?:\.\d+)?$/u.test(row)) throw new Error('TRACE_MAP_SUMMARY_INVALID');
    rows.push(row);
  }
  if (!['ADAY_SAYISI','CONFIRMED'].every(k => keys.has(k)) ||
      !rows.includes('CONFIRMED=0')) throw new Error('TRACE_MAP_SUMMARY_INVALID');
  return rows.join('\n') + '\n';
}

// Same source inventory boundary as the packaged mapper; contents never leave memory.
export function sourceFingerprint(root) {
  const ignored = new Set(['node_modules','.git','.trace','dist','build']);
  const files = [], hash = createHash('sha256');
  const visit = (dir, binaryOnly = false) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : 1)) {
      if (ignored.has(entry.name)) continue;
      const file = join(dir, entry.name), path = relative(root, realpathSync(file));
      if (entry.isSymbolicLink() || isAbsolute(path) || path === '..' || path.startsWith('..\\') || path.startsWith('../')) throw new Error('TRACE_MAP_SOURCE_ESCAPE');
      if (entry.isDirectory()) visit(file, binaryOnly || entry.name === 'bin' || entry.name === 'obj');
      else if (entry.isFile() && (/\.(?:dll|pdb)$/iu.test(entry.name) || entry.name === 'project.assets.json' || !binaryOnly && (/\.(?:cs|cshtml|asax|html?|js|ts|csproj|props|targets|config|pubxml|ya?ml|env)$/iu.test(entry.name) || /^(?:appsettings(?:\.[^/]+)?|launchSettings)\.json$/iu.test(entry.name) || /^(?:parameters|.+\.SetParameters)\.xml$/iu.test(entry.name)))) {
        files.push(path.replace(/\\/gu, '/') + ':' + createHash('sha256').update(readFileSync(file)).digest('hex'));
        if (files.length > 100000) throw new Error('TRACE_MAP_SOURCE_LIMIT');
      }
    }
  };
  visit(root);
  for (const file of files) hash.update(file + '\n');
  return hash.digest('hex');
}
