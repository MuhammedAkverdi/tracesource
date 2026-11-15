import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHybridObserveAnalysis } from '../packages/cli/src/trace-map/observe-chain.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
process.env.NUGET_PACKAGES = join(REPO_ROOT, '.nuget-cache');

const TRACE_ID = 'aaaa1111aaaa1111aaaa1111aaaa2201';
const PARENT = 'cccc3333cccc3302';
const attr = (key, v) => ({ key, value: typeof v === 'number' ? { intValue: v } : { stringValue: v } });

function spansFixture() {
  const span = (spanId, parentSpanId, name, kind, t, attributes) => ({ traceId: TRACE_ID, spanId, parentSpanId, name, kind, startTimeUnixNano: `17000000001${t}000000`, endTimeUnixNano: `17000000001${t + 4}000000`, attributes });
  return JSON.stringify({
    resourceSpans: [{
      resource: { attributes: [attr('service.name', 'Demo.Web')] },
      scopeSpans: [
        { scope: { name: 'Microsoft.AspNetCore' }, spans: [span('bbbb2222bbbb2202', PARENT, 'POST Identity/Login', 2, 10, [attr('http.request.method', 'POST'), attr('http.route', 'Identity/Login'), attr('url.path', '/login'), attr('http.response.status_code', 200)])] },
        { scope: { name: 'OpenTelemetry.Instrumentation.EntityFrameworkCore' }, spans: [span('ffff6666ffff6602', 'bbbb2222bbbb2202', 'SELECT', 3, 20, [attr('db.system', 'sqlite'), attr('db.statement', 'SELECT "Id" FROM "Customer" WHERE "Id" = @p0;')])] }
      ]
    }]
  }) + '\n';
}

function click(selector) {
  return { selector, interaction: 'click', method: 'POST', url: '/login', pageUrl: 'http://127.0.0.1:1/login', traceparent: `00-${TRACE_ID}-${PARENT}-01` };
}

function makeRepo(views) {
  const repo = mkdtempSync(join(tmpdir(), 'obs-fix2-'));
  mkdirSync(join(repo, 'src/Demo.Web'), { recursive: true });
  writeFileSync(join(repo, 'src/Demo.Web/Demo.Web.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>\n');
  writeFileSync(join(repo, 'src/Demo.Web/Program.cs'), 'var app = WebApplication.CreateBuilder(args).Build(); app.Run();\n');
  for (const [name, html] of Object.entries(views)) {
    mkdirSync(join(repo, 'src/Demo.Web/Views', name), { recursive: true });
    writeFileSync(join(repo, 'src/Demo.Web/Views', name, 'Index.cshtml'), html);
  }
  return repo;
}

function analyse(repo, selector) {
  const out = mkdtempSync(join(tmpdir(), 'obs-fix2-out-'));
  try {
    return runHybridObserveAnalysis({ repo, out, spansInput: spansFixture(), clicksInput: [click(selector)] });
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

test('OBS-FIX2-1 (negatif): statik adayi olmayan tiklamada gozlenen tablolar liveCases icinde var, aday uydurulmaz', () => {
  const repo = makeRepo({ Home: '<button class="baska">x</button>\n' });
  try {
    const res = analyse(repo, 'button.bilinmeyen');
    assert.equal(res.observedCount, 0);
    assert.equal(res.liveCases.length, 1);
    const live = res.liveCases[0];
    assert.equal(live.observedBound, true);
    assert.ok(live.observedTables.includes('Customer'), JSON.stringify(live.observedTables));
    assert.ok(live.flags.includes('STATIC_UI_UNMATCHED'));
    assert.ok(!live.flags.includes('STATIC_UI_AMBIGUOUS'));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('OBS-FIX2-2 (negatif): ayni secici iki sayfada, sayfa bilinmiyor -> hicbir adaya baglanmaz, belirsiz isaretlenir, gozlenen tablolar yine gosterilir', () => {
  const repo = makeRepo({ A: '<button class="go">x</button>\n', B: '<button class="go">y</button>\n' });
  try {
    const res = analyse(repo, 'button.go');
    assert.equal(res.observedCount, 0);
    assert.ok(res.cases.every(c => !c.observedBound));
    assert.equal(res.liveCases.length, 1);
    assert.ok(res.liveCases[0].flags.includes('STATIC_UI_AMBIGUOUS'));
    assert.ok(res.liveCases[0].observedTables.includes('Customer'));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('OBS-FIX2-3: statik aday tek ve page bos olsa da eslesir (eski yol korunur), liveCases bos', () => {
  const repo = makeRepo({ A: '<button class="go">x</button>\n' });
  try {
    const res = analyse(repo, 'button.go');
    assert.equal(res.observedCount, 1);
    assert.equal(res.liveCases.length, 0);
    const c = res.cases.find(x => x.observedBound);
    assert.ok(c.observedTables.includes('Customer'));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
