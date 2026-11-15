import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('v18-ux: README-FIRST basligi ASCII; paket metinlerinde bozuk "?" yok', () => {
  const text = readFileSync(join(root, 'tools', 'bank-measure', 'README-FIRST.txt'), 'utf8');
  assert.match(text.split(/\r?\n/u)[0], /^TRACE - KURUM ICI /u);
  assert.ok(!text.includes('\uFFFD'));
});

test('v18-ux: yonlendirilmis ciktida aday basina satir yazilmaz; asama satirlari ve ozet korunur', () => {
  const base = mkdtempSync(join(tmpdir(), 'v18ux-'));
  try {
    const repo = join(base, 'repo');
    mkdirSync(join(repo, 'Web', 'Views', 'Home'), { recursive: true });
    const buttons = Array.from({ length: 200 }, (_, i) => `<button id="b${i}" onclick="go${i}()">B${i}</button>`).join('\n');
    writeFileSync(join(repo, 'Web', 'Views', 'Home', 'Index.cshtml'), buttons);
    const run = spawnSync(process.execPath, [join(root, 'scripts', 'trace-map.mjs'), 'run', '--repo', repo, '--out', join(base, 'out')], { encoding: 'utf8', timeout: 600000 });
    assert.equal(run.status, 0, run.stderr);
    const lines = run.stdout.split(/\r?\n/u).filter(Boolean);
    assert.ok(lines.some(line => line.startsWith('Keşif tamamlandı | aday 0/')));
    assert.ok(lines.some(line => line.startsWith('Rapor | aday ')));
    assert.ok(lines.some(line => line.startsWith('Ozet: aday ')));
    const counters = lines.filter(line => / \| aday \d+\/\d+ \| geçen /u.test(line));
    assert.ok(counters.length <= 40, `ilerleme satiri cok: ${counters.length}`);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test('v18-ux: zenginlestirme beklenirken kaynak satirlari "kod okuma ekleniyor", bittikten sonra durust metin', async () => {
  const { buildLiveUnmatchedCase, parseOtelSpans, buildTraceBrowserEvidenceView } = await import('../packages/cli/src/trace-map/observe-chain.js');
  const traceId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const parentSpanId = 'bbbbbbbbbbbbbbbb';
  const spanId = 'cccccccccccccccc';
  const spans = parseOtelSpans([
    { traceId, spanId, parentSpanId, kind: 'SERVER', serviceName: 'Fixture.Web', httpMethod: 'POST', urlPath: '/Home/Go', httpRoute: 'Home/Go' },
    { traceId, spanId: 'dddddddddddddddd', parentSpanId: spanId, kind: 'CLIENT', dbSystem: 'sqlite', dbStatement: 'UPDATE "FixtureRows" SET "Value" = @p0' }
  ]);
  const click = { selector: '#go', interaction: 'click', method: 'POST', url: '/Home/Go', traceparent: `00-${traceId}-${parentSpanId}-01` };
  const dump = hybridCase => JSON.stringify(buildTraceBrowserEvidenceView(hybridCase, 'canli', { currentSeq: 1 }));

  const settled = dump(buildLiveUnmatchedCase({ clickEvent: click, seq: 1, spans }));
  assert.match(settled, /gözlendi, kaynak satırı bulunamadı/u);

  const pendingCase = buildLiveUnmatchedCase({ clickEvent: click, seq: 1, spans });
  pendingCase.staticPending = true;
  const pending = dump(pendingCase);
  assert.match(pending, /kod okuma ekleniyor/u);
  assert.ok(!pending.includes('kaynak satırı bulunamadı'), 'bekleme sirasinda "bulunamadi" yazilmamali');
  assert.ok(!pending.includes('—:—'), 'bekleme sirasinda "-:-" yazilmamali');
});

test('v18-ux: KILAVUZ zorla kapatma notu ve KALDIR.cmd observe klasorunu kapsar', () => {
  const kilavuz = readFileSync(join(root, 'tools', 'bank-measure', 'KILAVUZ.md'), 'utf8');
  assert.match(kilavuz, /X ile zorla kapat/u);
  assert.match(kilavuz, /KALDIR\.cmd/u);
  const kaldir = readFileSync(join(root, 'tools', 'bank-measure', 'KALDIR.cmd'), 'utf8');
  assert.match(kaldir, /rmdir \/s \/q "%LOCALAPPDATA%[\\/]TRACE"/u);
});
