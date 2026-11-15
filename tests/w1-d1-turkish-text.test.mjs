import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { confMapMessages } from '../packages/cli/src/conf-map-messages.js';
import { formatConfMapError } from '../packages/cli/src/conf-map-messages.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = rel => readFileSync(join(root, rel), 'utf8');

test('W1-D1: TRACE Browser durum satiri ve panel metinleri dogru Turkce harflerle', () => {
  const cs = read('pilot/browser/src/TraceBrowser/Modes/ObserveInteractiveMode.cs');
  assert.ok(cs.includes('Hazır — tıklayabilirsiniz'));
  assert.ok(cs.includes('tıklama algılanamadı, tekrar tıklayın'));
  assert.ok(!cs.includes('Hazir — tiklayabilirsiniz'));
  const ui = read('pilot/browser/src/TraceBrowser/Ui/EvidenceRenderer.cs');
  assert.ok(ui.includes('Tıklama geçmişi'));
});

test('W1-D1: tarama/oturum konsol mesajlari dogru Turkce harflerle; makine kodlari degismez', () => {
  const cmd = read('pilot/runtime/trace-cmd.mjs');
  assert.ok(cmd.includes('Tek pencerede kaynak taraması ve gözlem'));
  assert.ok(cmd.includes("Oturum kapandı. Tekrar için TRACE.cmd'ye çift tıklayın."));
  for (const code of ['CONF_MAP_PATH_NOT_FOUND', 'OBSERVE_NO_RUNNABLE_PROJECT', 'OBSERVE_BUILD_REQUIRED', 'TRACE_MAP_SCAN_FAILED', 'CONF_MAP_OUTPUT_OVERLAP'])
    assert.ok(cmd.includes(`'${code}'`), code);
});

test('W1-D1: panel makine-okur reason kodlari ve durum kodlari degismedi', () => {
  const chain = read('packages/cli/src/trace-map/observe-chain.js');
  for (const code of ['OBSERVED_NO_NETWORK_REQUEST', 'OBSERVED_W3C_TRACEPARENT_BOUND', 'OBSERVED_SPAN_MISSING', 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS', 'STATIC_WEB_ACTION_MERGED'])
    assert.ok(chain.includes(code + ':'), code);
  const cs = read('pilot/browser/src/TraceBrowser/Modes/ObserveInteractiveMode.cs');
  for (const status of ['"HAZIR"', '"UYARI"']) assert.ok(cs.includes(status), status);
  assert.ok(read('pilot/browser/src/TraceBrowser/Ui/MainWindow.xaml.cs').includes('TIKLAMA_OZETI_YAZILAMADI'));
});

test('W1-D1: kullaniciya giden hata cumleleri Turkce karakter icerir', () => {
  assert.match(confMapMessages.CONF_MAP_TIMEOUT, /aşımına/u);
  assert.match(formatConfMapError('CONF_MAP_SOURCES_EMPTY'), /^CONF_MAP_SOURCES_EMPTY: Kaynak dosyası bulunamadı/u);
});

test('W1-D1: paket belgeleri dogru UTF-8 Turkce, kapsamli dogruluk anlatimi ve tek "## 3." basligi', () => {
  const kilavuz = read('tools/bank-measure/KILAVUZ.md');
  const dogruluk = read('tools/bank-measure/DOGRULUK-VE-SINIRLAR.md');
  const readme = read('tools/bank-measure/README-FIRST.txt');
  for (const text of [kilavuz, dogruluk, readme]) assert.ok(!text.includes('�'));
  assert.ok(readme.includes('Hazır — tıklayabilirsiniz'));
  assert.equal(kilavuz.split('\n').filter(l => /^## 3\. /u.test(l)).length, 1);
  for (const text of [kilavuz, dogruluk]) assert.match(text, /[Ss]izin kodunuzda bu (?:sayı )?ölçülemez/u);
  assert.match(kilavuz, /Ürün: TRACE · Sürüm: `1\.8\.0` · Tarih: /u);
  assert.match(dogruluk, /Ürün: TRACE · Sürüm: `1\.8\.0` · Tarih: /u);
  assert.ok(!/S1 canlı tanık|BANK HOTFIX/u.test(kilavuz));
});
