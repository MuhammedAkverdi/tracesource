#!/usr/bin/env node
import { mkdirSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serveConfMap, traceConfMap } from '../packages/cli/src/conf-map.js';
import { confMapMessages, formatConfMapError, resolveConfMapErrorCode } from '../packages/cli/src/conf-map-messages.js';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('TRACE statik zincir haritası — çevrimdışı kaynak analizi\nKullanım: trace-map --repo <kaynak-kökü> --cases <girdi.json> --out <çıktı-klasörü> [--overwrite]\nÜretici: node scripts/conf-map.mjs [--twin <örnek-kökü>] [--cases <girdi.json>] --out <çıktı-klasörü> [--overwrite]\nOturum: node scripts/conf-map.mjs --serve --repo <kaynak-kökü> [--reference-packs <klasör>]\n--repo: Web, Api ve ortak kütüphaneler dahil bütün kaynak projelerinin kökü.\n--cases: id, page (sayfa yolu), selector (CSS seçicisi), interaction (olay adı) alanlarını içeren JSON.\n--out: kaynak kökü dışında yeni/boş çıktı klasörü.\n--overwrite: yalnız önceki üretici çıktısını yeniler.\n--serve: stdin/stdout NDJSON uzun ömürlü oturum modu.\n--help: bu yardımı gösterir. Başarıda stdout tek satır JSON; hata ve uyarılar stderr üzerindedir.');
} else {
  const options = {};
  try {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--overwrite' && !options.overwrite) { options.overwrite = true; continue; }
      if (args[i] === '--serve' && !options.serve) { options.serve = true; continue; }
      if (!['--repo', '--twin', '--out', '--cases', '--reference-packs', '--shadow-out'].includes(args[i]) || !args[i + 1] || !args[i + 1].trim() || args[i + 1].startsWith('--') || options[args[i].slice(2)]) throw new Error('CONF_MAP_ARGUMENTS_INVALID');
      options[args[i].slice(2)] = args[i + 1];
      i++;
    }
    if (options.serve) {
      const { serve, ...serveOptions } = options;
      await serveConfMap(serveOptions);
    } else {
      const start = performance.now();
      const summary = traceConfMap(options);
      for (const code of new Set(summary.sourceWarnings.map(w => w.code))) console.error(code + ': ' + (confMapMessages[code] || confMapMessages.CONF_MAP_FAILED));
      console.log(JSON.stringify({ total: summary.total, highConfidence: summary.highConfidence, coreHighConfidence: summary.coreHighConfidence,
        dataApplicable: summary.dataApplicable, dataHighConfidence: summary.dataHighConfidence,
        reviewRequired: summary.reviewRequired, unresolved: summary.unresolved, sourceWarnings: summary.sourceWarnings.length,
        confirmed: summary.confirmed, wrongConfirmed: summary.wrongConfirmed, wrongEvaluation: summary.wrongEvaluation, elapsedMs: Math.round(performance.now() - start) }));
    }
  } catch (error) {
    const code = resolveConfMapErrorCode(error);
    const msg = formatConfMapError(error);
    if (options.out) {
      try {
        mkdirSync(options.out, { recursive: true });
        const repoRoot = options.repo ? resolve(options.repo) : '';
        const sanitize = s => repoRoot ? String(s || '').split(repoRoot).join('[REPO]') : String(s || '');
        const entry = [`[${new Date().toISOString()}] ${code}`, `Hata: ${msg}`, `Mesaj: ${sanitize(error.message)}`, error.stack ? `Stack:\n${sanitize(error.stack)}` : ''].filter(Boolean).join('\n') + '\n';
        appendFileSync(join(options.out, 'trace-error.log'), entry, 'utf8');
      } catch {}
    }
    console.error(msg);
    process.exitCode = 1;
  }
}
