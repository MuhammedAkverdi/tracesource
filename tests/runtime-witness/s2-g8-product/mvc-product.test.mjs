import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { recomputeUiSourceSet } from '../../../pilot/runtime/ui-source-verifier.mjs';
import { judgeTwinCase } from '../../bank-twin/twin-metrics.mjs';

const hash = v => createHash('sha256').update(v).digest('hex');
const html = '<!doctype html><html><head><meta charset="utf-8"><title>G8 MVC</title></head><body><button id="target">ş😀</button><button id="sibling">other</button></body></html>';
test('MVC emitter resolves A3 TRANSFORM through the real product issuer', {
  skip: process.env.TRACE_G8_PRODUCT_EXE && process.env.TRACE_G8_BROWSER_NATIVE ? false : 'G8_MVC_PRODUCT_NOT_CONFIGURED', timeout: 180_000
}, async t => {
  const work = await mkdtemp(join(tmpdir(), 'trace-g8-mvc-product-test-'));
  const bytes = {
    'Web/Web.csproj': Buffer.from('<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'),
    'Web/Views/Owned.cshtml': Buffer.from(html),
    // An independent opaque producer makes the literal-only A3 decision defer.
    // It is never executed by the owned fixture; G8 must identify the actual emitter.
    'Web/Views/Opaque.cshtml': Buffer.from('@Html.Raw(Model.Markup)')
  };
  const makeSet = values => recomputeUiSourceSet({ repositories: [{ repoId: 'synthetic', root: work }] },
    { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: hash('g8-mvc-product'), repositories: [{ repositoryId: 'synthetic',
      files: Object.entries(values).map(([relativePath, value]) => ({ relativePath, size: value.length, contentSha256: hash(value) })) }] },
    (_, path) => values[path]);
  try {
    for (const [path, value] of Object.entries(bytes)) { await mkdir(join(work, path, '..'), { recursive: true }); await writeFile(join(work, path), value); }
    await mkdir(join(work, 'TraceOwned'));
    await writeFile(join(work, 'TraceOwned/Imports.cshtml'), '@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n');
    const setPath = join(work, 'source-set.json'); const set = makeSet(bytes); await writeFile(setPath, set.body);
    const parsed = JSON.parse(set.body); assert.ok(parsed.set.emitterTags.length + parsed.set.guards.length > 0);
    const exe = process.env.TRACE_G8_PRODUCT_EXE, native = resolve(process.env.TRACE_G8_BROWSER_NATIVE);
    const parserTarget = execFileSync(exe, ['--parser-target'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    assert.match(parserTarget, /^[a-f0-9-]{36}:[a-f0-9]{8}$/);
    const env = { ...process.env, TRACE_G8_MVC_NODE: process.execPath,
      CORECLR_ENABLE_PROFILING: '1', CORECLR_PROFILER: '{27DC5775-369D-4AAF-9A82-3FC3D75D8832}', CORECLR_PROFILER_PATH_64: native,
      TRACE_RW_SPIKE_TARGETS: parserTarget, TRACE_RW_SPIKE_CALLSITE: '1', TRACE_RW_SPIKE_CALLSITE_ONLY: '1',
      COMPlus_ReadyToRun: '0', COMPlus_TieredCompilation: '0' };
    const run = (mode, path = setPath) => {
      let raw;
      try { raw = execFileSync(exe, ['--mvc-owned', path, native, mode], { env, windowsHide: true, encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch (e) { raw = e.stdout?.toString() || '{}'; }
      const row = JSON.parse(raw.trim());
      assert.notEqual(row.state, 'FAILED', [row.code, row.stage, row.failureType, row.gate, row.diagnostic, JSON.stringify(row.mvcBrowserState)].join(':'));
      assert.equal(row.wrongConfirmed, 0); assert.equal(row.rootTrusted, true);
      return row;
    };
    let product, metric;
    await t.test('TRANSFORM plus SAME Ticket and target issues source occurrence and selector', () => {
      product = run('PASS'); assert.equal(product.sourceCards, 1); assert.equal(product.templateBinding, 'UNVERIFIED');
      assert.equal(product.documentTypeAvailable, true); assert.equal(product.hasDoctype, true);
      assert.ok(product.transformCandidates > 0); assert.equal(product.occurrence, 1); assert.ok(product.targetSelector);
      const definition = { id: 'G8-MVC-LOCAL', expectedEndpoint: 'YEREL_UI', expectedChain: ['UI|button#target', 'View|Web/Views/Owned.cshtml'], chainDepth: 2 };
      const start = html.indexOf('<button'), end = html.indexOf('>', start) + 1;
      metric = judgeTwinCase(definition, [{ type: 'click', status: 'executed', trustedInputDispatched: true, infrastructure: [], requests: [],
        clickObservationValid: true, observedTrustedClicks: 1, trace: product.trace }], { cases: [{ caseId: definition.id, repoId: 'synthetic',
        file: 'Web/Views/Owned.cshtml', line: 1, column: start, endLine: 1, endColumn: end, sourceSha256: hash(html) }] });
      assert.equal(metric.firstStop.code, 'LOCAL_UI_SOURCE_TARGET_REACHED'); assert.equal(metric.wrongConfirmed, false);
    });
    if (!product) return;
    await t.test('later sibling insertion preserves doctype snapshot and previousSibling mutation reads', () => {
      const row = run('LATER_INSERTION'); assert.equal(row.sourceCards, 1);
      assert.equal(row.occurrence, 1); assert.ok(row.targetSelector);
    });
    await t.test('missing DocumentType with a live doctype stays UNVERIFIED', () => {
      const row = run('NO_DOCUMENT_TYPE'); assert.equal(row.sourceCards, 0);
      assert.equal(row.documentTypeAvailable, false); assert.equal(row.hasDoctype, true);
    });
    for (const mode of ['MISSING', 'REVOKED', 'OTHER_TICKET', 'OTHER_TARGET', 'MUTATED', 'EARLY_MUTATED', 'OLD_LOADER'])
      await t.test(mode + ' stays UNVERIFIED', () => { const row = run(mode); assert.equal(row.sourceCards, 0); });
    await t.test('foreign snapshot source hash cannot use the live emitter', async () => {
      const path = join(work, 'foreign-set.json'); await writeFile(path, makeSet({ ...bytes, 'Web/Views/Owned.cshtml': Buffer.from(html.replace('ş😀', 'other')) }).body);
      assert.equal(run('MISMATCH', path).sourceCards, 0);
    });
    if (process.env.TRACE_G8_MVC_PRODUCT_OUTPUT) await writeFile(process.env.TRACE_G8_MVC_PRODUCT_OUTPUT,
      JSON.stringify({ product, metric, wrongConfirmed: 0, bodyPersisted: false }, null, 2));
  } finally {
    const rel = relative(resolve(tmpdir()), resolve(work)); assert.ok(rel && !isAbsolute(rel) && !rel.startsWith('..') && rel.startsWith('trace-g8-mvc-product-test-'));
    await rm(work, { recursive: true, force: true });
  }
});
