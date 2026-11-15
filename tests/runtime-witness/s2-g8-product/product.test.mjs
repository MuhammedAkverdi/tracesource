import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { recomputeUiSourceSet } from '../../../pilot/runtime/ui-source-verifier.mjs';
import { judgeTwinCase } from '../../bank-twin/twin-metrics.mjs';

// Exact synthetic compiler input, independent of returned compiler metadata.
const shell = '<!doctype html><html><head><meta charset="utf-8"><title>G8 fixture</title></head><body>';
const literal = shell + '<button id="target">ş😀</button><section id="sibling">other</section></body></html>';
const helper = shell + '<compiler-identical id="target">same</compiler-identical><section id="sibling">other</section></body></html>';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const configured = process.env.TRACE_G8_DOTNET && process.env.TRACE_G8_BROWSER_DLL && process.env.TRACE_G8_BROWSER_NATIVE;

test('same live native initial response -> Razor source read -> actual UI_SOURCE product boundary', {
  skip: configured ? false : 'G8_PRODUCT_FIXTURE_NOT_CONFIGURED', timeout: 120_000
}, async t => {
  const work = await mkdtemp(join(tmpdir(), 'trace-g8-source-product-'));
  const queued = [], pending = [];
  let server, stopped = false;
  const next = () => queued.length ? Promise.resolve(queued.shift()) : new Promise((resolveLine, reject) => {
    const entry = { resolve: resolveLine, reject, timer: null };
    entry.timer = setTimeout(() => { const i = pending.indexOf(entry); if (i >= 0) pending.splice(i, 1); reject(Error('G8_PRODUCT_PIPE_TIMEOUT')); }, 20_000);
    pending.push(entry);
  });
  function receive(row) {
    const entry = pending.shift();
    if (entry) { clearTimeout(entry.timer); entry.resolve(row); } else queued.push(row);
  }
  const compare = async (body, options = {}) => {
    server.stdin.write(JSON.stringify({ body: body.toString('base64'), ...options }) + '\n');
    const row = await next();
    // Never retain or print the response bytes returned on the private pipe.
    delete row.ownedBody;
    assert.equal(row.compared, true);
    return row;
  };
  const selector = text => ({ identifier: '/Views/Owned.cshtml', sourceSha256: hash(text) });
  let origin, body, currentTrace, currentParent;
  try {
    server = spawn(process.env.TRACE_G8_DOTNET, [process.env.TRACE_G8_BROWSER_DLL, '--browser', process.env.TRACE_G8_BROWSER_NATIVE],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: server.stdout });
    lines.on('line', line => { try { receive(JSON.parse(line)); } catch { receive({ code: 'G8_PRODUCT_INVALID_PIPE_ROW' }); } });
    server.on('error', () => receive({ code: 'G8_PRODUCT_SERVER_START_FAILED' }));
    const ready = await next(); assert.equal(ready.ready, true);
    origin = `http://127.0.0.1:${ready.port}`;
    const load = async mode => {
      currentTrace = randomBytes(16).toString('hex'); currentParent = randomBytes(8).toString('hex');
      const response = await fetch(origin + '/doc/' + mode, { headers: {
        traceparent: `00-${currentTrace}-${currentParent}-01`
      } });
      assert.equal(response.status, 200);
      if (body) body.fill(0);
      body = Buffer.from(await response.arrayBuffer());
      // Body completion can precede the producer's retained row assignment.
      // Retry availability only; EACH read must prove the actual native axes.
      for (let i = 0; i < 100; i++) {
        const probe = await compare(body, { readSource: { ...selector(mode === 'helper' ? helper : literal),
          trace: currentTrace, parent: currentParent } });
        if (probe.bodyEqual && probe.sourceRead.state === 'OBSERVED') return;
        await new Promise(resolveRetry => setTimeout(resolveRetry, 10));
      }
      assert.fail('G8_PRODUCT_CURRENT_NATIVE_SOURCE_UNAVAILABLE');
    };
    await load('clean');
    await t.test('literal source comes from the SAME private native completion Ticket', async () => {
      const row = await compare(body, { readSource: selector(literal) });
      assert.equal(row.nativeCompleted, true); assert.equal(row.bodyEqual, true);
      assert.equal(row.sourceRead.state, 'OBSERVED', row.sourceRead.code);
      assert.equal(row.sourceRead.code, 'G8_SOURCE_SAME_COMPLETED_EMITTER_ONLY');
      assert.equal(row.sourceRead.disposition, 'LITERAL');
      assert.ok(row.sourceRead.byteRanges > 0 && row.sourceRead.sourceRanges > 0);
      assert.equal(row.sourceRead.sourceClosure, 'UNVERIFIED');
      assert.equal(row.sourceRead.hostCertificate, 'UNVERIFIED'); assert.equal(row.sourceRead.confirmedClaims, 0);
    });
    await t.test('wrong source/foreign correlation reject; the independent correct source remains readable', async () => {
      const wrongSource = await compare(body, { readSource: { ...selector(literal), sourceSha256: '0'.repeat(64) } });
      assert.equal(wrongSource.sourceRead.code, 'G8_SOURCE_COMPILED_VIEW_MISMATCH');
      const foreign = await compare(body, { readSource: { ...selector(literal), parent: '1'.repeat(16) } });
      assert.equal(foreign.sourceRead.code, 'UNVERIFIED_RW_S2_CORRELATION_AXIS_MISMATCH');
      assert.equal((await compare(body, { readSource: selector(literal) })).sourceRead.disposition, 'LITERAL');
    });
    await load('helper');
    await t.test('actual helper output stays TRANSFORM in the typed source read', async () => {
      const row = await compare(body, { readSource: selector(helper) });
      assert.equal(row.sourceRead.state, 'OBSERVED', row.sourceRead.code + ':' + JSON.stringify(row.sourceDiagnostic));
      assert.equal(row.sourceRead.disposition, 'TRANSFORM'); assert.equal(row.sourceRead.confirmedClaims, 0);
    });
    await load('clean');
    await t.test('closed compiled source cannot be revived by a previously returned source row', async () => {
      const before = await compare(body, { readSource: selector(literal) });
      assert.equal(before.sourceRead.state, 'OBSERVED');
      const after = await compare(body, { readSource: selector(literal), revokeSource: true });
      assert.equal(after.sourceRead.state, 'UNVERIFIED'); assert.equal(after.sourceRead.disposition, null);
    });
    await t.test('actual WebView2 A3/GV reaches G8 but cannot issue a Razor UI_SOURCE card', {
      skip: process.env.TRACE_G8_PRODUCT_EXE ? false : 'G8_PRODUCT_WEBVIEW_NOT_CONFIGURED'
    }, async () => {
      // Closed source is deliberately a preceding negative. A new fixture run
      // is necessary; no caller reset/receipt can reopen that compiler lease.
      server.stdin.write('STOP\n'); await new Promise(resolveExit => server.once('exit', resolveExit)); stopped = true;
      server = spawn(process.env.TRACE_G8_DOTNET, [process.env.TRACE_G8_BROWSER_DLL, '--browser', process.env.TRACE_G8_BROWSER_NATIVE],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }); stopped = false;
      createInterface({ input: server.stdout }).on('line', line => { try { receive(JSON.parse(line)); } catch { receive({ code: 'G8_PRODUCT_INVALID_PIPE_ROW' }); } });
      const fresh = await next(); assert.equal(fresh.ready, true);
      const bytes = {
        'Web/Web.csproj': Buffer.from('<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'),
        'Web/Views/Owned.cshtml': Buffer.from(literal)
      };
      const manifest = { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: hash('g8-owned-synthetic-source-set'),
        repositories: [{ repositoryId: 'synthetic', files: Object.entries(bytes).map(([relativePath, value]) =>
          ({ relativePath, size: value.length, contentSha256: hash(value) })) }] };
      const response = recomputeUiSourceSet({ repositories: [{ repoId: 'synthetic', root: work }] }, manifest,
        (_, path) => bytes[path]);
      const projected = JSON.parse(response.body);
      assert.ok(projected.set.candidates.some(c => c[2] === 'button' && c[3] === 'LITERAL'),
        'G8_PRODUCT_LITERAL_CANDIDATE_REQUIRED:' + JSON.stringify(projected.set.guards));
      assert.deepEqual(projected.set.guards, [], 'G8_PRODUCT_GV_GUARDS');
      assert.deepEqual(projected.set.emitterTags, [], 'G8_PRODUCT_GV_EMITTERS');
      const setPath = join(work, 'source-set.json'); await writeFile(setPath, response.body);
      let raw;
      try { raw = execFileSync(process.env.TRACE_G8_PRODUCT_EXE, [`http://127.0.0.1:${fresh.port}/doc/clean`, setPath],
        { windowsHide: true, timeout: 60_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch (error) { raw = error.stdout?.toString() || '{}'; }
      const product = JSON.parse(raw.trim());
      assert.equal(product.state, 'BOUNDARY_REJECTED', [product.code, product.stage, product.failureType, product.gate,
        product.templateBinding, product.rootTrusted].filter(v => v != null).join(':') || 'G8_PRODUCT_NO_RESULT');
      assert.equal(product.rootTrusted, true); assert.equal(product.templateKind, 'RAZOR');
      assert.equal(product.templateBinding, 'CONFIRMED'); assert.equal(product.gate, 'G8');
      assert.equal(product.sourceCards, 0); assert.equal(product.wrongConfirmed, 0);
      assert.equal(product.observedRequestCount, 0); assert.equal(product.networkObservationValid, true);
      const definition = { id: 'G8-SYNTHETIC-LOCAL', expectedEndpoint: 'YEREL_UI',
        expectedChain: ['UI|button#target', 'View|Web/Views/Owned.cshtml'], chainDepth: 2 };
      const step = { type: 'click', status: 'executed', trustedInputDispatched: true, infrastructure: [],
        clickObservationValid: product.clickObservationValid, observedTrustedClicks: product.observedTrustedClicks,
        requests: [], trace: product.trace };
      const metric = judgeTwinCase(definition, [step], { cases: [{ caseId: definition.id, file: 'Web/Views/Owned.cshtml', line: 1 }] });
      assert.ok(!metric.confirmedLinks.includes('UI_SOURCE'));
      assert.notEqual(metric.firstStop.code, 'LOCAL_UI_SOURCE_TARGET_REACHED');
      assert.equal(metric.wrongConfirmed, false);
      const duplicate = { ...bytes, 'Web/Views/OwnedAgain.cshtml': Buffer.from(literal) };
      const duplicateManifest = { ...manifest, repositories: [{ repositoryId: 'synthetic',
        files: Object.entries(duplicate).map(([relativePath, value]) => ({ relativePath, size: value.length, contentSha256: hash(value) })) }] };
      const duplicateSet = recomputeUiSourceSet({ repositories: [{ repoId: 'synthetic', root: work }] }, duplicateManifest,
        (_, path) => duplicate[path]);
      const duplicatePath = join(work, 'duplicate-set.json'); await writeFile(duplicatePath, duplicateSet.body);
      const ambiguous = JSON.parse(execFileSync(process.env.TRACE_G8_PRODUCT_EXE,
        [`http://127.0.0.1:${fresh.port}/doc/clean`, duplicatePath, 'G3_AMBIGUOUS'],
        { windowsHide: true, timeout: 60_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
      assert.equal(ambiguous.state, 'BOUNDARY_REJECTED'); assert.equal(ambiguous.rootTrusted, true);
      assert.equal(ambiguous.gate, 'G3'); assert.equal(ambiguous.code, 'UNVERIFIED_TEMPLATE_CANDIDATE_AMBIGUOUS');
      assert.equal(ambiguous.sourceCards, 0);
      if (process.env.TRACE_G8_PRODUCT_OUTPUT) await writeFile(process.env.TRACE_G8_PRODUCT_OUTPUT,
        JSON.stringify({ schemaVersion: 'trace.g8.real-product-boundary/1', scope: 'SYNTHETIC_REAL_RAZOR_WEBVIEW_PRODUCT',
          product, ambiguous, metric, bodyPersisted: false, confirmedClaims: 0, wrongConfirmed: 0 }, null, 2));
    });
  } finally {
    if (body) body.fill(0);
    for (const entry of pending.splice(0)) { clearTimeout(entry.timer); entry.reject(Error('G8_PRODUCT_FIXTURE_CLOSED')); }
    if (server && !stopped && server.exitCode == null) {
      const exited = new Promise(resolveExit => server.once('exit', resolveExit));
      server.stdin.write('STOP\n');
      await Promise.race([exited, new Promise(resolveTimeout => { const timer = setTimeout(resolveTimeout, 10_000); timer.unref(); })]);
      if (server.exitCode == null) {
        execFileSync('taskkill.exe', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        await exited;
      }
    }
    const root = resolve(tmpdir()), target = resolve(work), rel = relative(root, target);
    assert.ok(rel && !isAbsolute(rel) && !rel.startsWith('..') && rel.startsWith('trace-g8-source-product-'));
    await rm(target, { recursive: true, force: true });
  }
});

test('owned literal Razor -> actual native request -> owned WebView -> product UI_SOURCE admission', {
  skip: process.env.TRACE_G8_PRODUCT_EXE && process.env.TRACE_G8_BROWSER_NATIVE ? false : 'G8_OWNED_PRODUCT_NOT_CONFIGURED', timeout: 180_000
}, async t => {
  const work = await mkdtemp(join(tmpdir(), 'trace-g8-owned-product-'));
  const bytes = {
    'Web/Web.csproj': Buffer.from('<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'),
    'Web/Views/Owned.cshtml': Buffer.from(literal)
  };
  const snapshot = hash('g8-owned-product-snapshot');
  const makeSet = values => recomputeUiSourceSet({ repositories: [{ repoId: 'synthetic', root: work }] },
    { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: snapshot, repositories: [{ repositoryId: 'synthetic',
      files: Object.entries(values).map(([relativePath, value]) => ({ relativePath, size: value.length, contentSha256: hash(value) })) }] },
    (_, path) => values[path]);
  try {
    for (const [path, value] of Object.entries(bytes)) { await mkdir(join(work, path, '..'), { recursive: true }); await writeFile(join(work, path), value); }
    const set = makeSet(bytes); const parsed = JSON.parse(set.body);
    assert.deepEqual(parsed.set.guards, []); assert.deepEqual(parsed.set.emitterTags, []);
    const setPath = join(work, 'source-set.json'); await writeFile(setPath, set.body);
    const native = resolve(process.env.TRACE_G8_BROWSER_NATIVE);
    const exe = process.env.TRACE_G8_PRODUCT_EXE;
    const parserTarget = execFileSync(exe, ['--parser-target'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    assert.match(parserTarget, /^[a-f0-9-]{36}:[a-f0-9]{8}$/);
    const env = { ...process.env, CORECLR_ENABLE_PROFILING: '1', CORECLR_PROFILER: '{27DC5775-369D-4AAF-9A82-3FC3D75D8832}',
      CORECLR_PROFILER_PATH_64: native, TRACE_RW_SPIKE_TARGETS: parserTarget, TRACE_RW_SPIKE_CALLSITE: '1',
      TRACE_RW_SPIKE_CALLSITE_ONLY: '1', COMPlus_ReadyToRun: '0', COMPlus_TieredCompilation: '0' };
    const run = (expected, path = setPath) => {
      let raw;
      try { raw = execFileSync(exe, ['--owned', path, native, expected], { env, windowsHide: true, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch (error) { raw = error.stdout?.toString() || '{}'; }
      const row = JSON.parse(raw.trim());
      assert.notEqual(row.state, 'FAILED', [row.code, row.stage, row.failureType, row.gate, row.templateBinding, row.sourceCards, row.diagnostic, row.lifecycle, JSON.stringify(row.completionDiagnostic)].join(':'));
      assert.equal(row.wrongConfirmed, 0); assert.equal(row.rootTrusted, true); assert.equal(row.observedRequestCount, 0);
      return row;
    };
    let product, metric;
    await t.test('positive uses the real product card and independent template oracle', () => {
      product = run('PASS'); assert.equal(product.state, 'UI_SOURCE_CONFIRMED'); assert.equal(product.sourceCards, 1);
      const definition = { id: 'G8-SYNTHETIC-LOCAL', expectedEndpoint: 'YEREL_UI',
        expectedChain: ['UI|button#target', 'View|Web/Views/Owned.cshtml'], chainDepth: 2 };
      const step = { type: 'click', status: 'executed', trustedInputDispatched: true, infrastructure: [],
        clickObservationValid: product.clickObservationValid, observedTrustedClicks: product.observedTrustedClicks,
        requests: [], trace: product.trace };
      // Independently count UTF16 source columns from the fixed fixture bytes.
      const start = literal.indexOf('<button'); const end = literal.indexOf('>', start) + 1;
      metric = judgeTwinCase(definition, [step], { cases: [{ caseId: definition.id, file: 'Web/Views/Owned.cshtml', line: 1,
        repoId: 'synthetic', column: start, endLine: 1, endColumn: end, sourceSha256: hash(literal) }] });
      assert.equal(metric.firstStop.code, 'LOCAL_UI_SOURCE_TARGET_REACHED'); assert.equal(metric.wrongConfirmed, false);
    });
    for (const mode of ['MISSING', 'REVOKED', 'MUTATED', 'EARLY_MUTATED', 'REPLACED', 'FOREIGN_CORRELATION']) await t.test(mode + ' cannot issue a source card', () => {
      const row = run(mode); assert.equal(row.state, 'BOUNDARY_REJECTED'); assert.equal(row.sourceCards, 0);
      if (mode === 'EARLY_MUTATED') assert.equal(row.observedParseEndMutationCount, 1);
    });
    await t.test('same literal tag with a foreign snapshot checksum is rejected', async () => {
      const changed = { ...bytes, 'Web/Views/Owned.cshtml': Buffer.from(literal.replace('ş😀', 'other')) };
      const path = join(work, 'foreign-hash-set.json'); await writeFile(path, makeSet(changed).body);
      const row = run('MISMATCH', path); assert.equal(row.sourceCards, 0); assert.equal(row.gate, 'G8');
    });
    await t.test('ambiguous snapshot candidate does not reuse an otherwise valid compiler proof', async () => {
      const duplicated = { ...bytes, 'Web/Views/Twin.cshtml': Buffer.from(literal) };
      const duplicatePath = join(work, 'duplicate-set.json'); await writeFile(duplicatePath, makeSet(duplicated).body);
      const row = run('G3_AMBIGUOUS', duplicatePath); assert.equal(row.gate, 'G3'); assert.equal(row.sourceCards, 0);
    });
    await t.test('a script-bearing rendered document cannot use the literal certificate', async () => {
      const scripted = literal.replace('</body>', '<script>window.fixture=true</script></body>');
      const changed = { ...bytes, 'Web/Views/Owned.cshtml': Buffer.from(scripted) };
      const path = join(work, 'script-set.json'); await writeFile(path, makeSet(changed).body);
      await writeFile(join(work, 'Web/Views/Owned.cshtml'), scripted);
      const row = run('SCRIPT', path); assert.equal(row.sourceCards, 0);
      await writeFile(join(work, 'Web/Views/Owned.cshtml'), literal);
    });
    await t.test('a conflicting meta charset cannot use the strict UTF8 literal certificate', async () => {
      const conflicting = literal.replace('charset="utf-8"', 'charset="windows-1252"');
      const changed = { ...bytes, 'Web/Views/Owned.cshtml': Buffer.from(conflicting) };
      const path = join(work, 'charset-set.json'); await writeFile(path, makeSet(changed).body);
      await writeFile(join(work, 'Web/Views/Owned.cshtml'), conflicting);
      const row = run('CHARSET', path); assert.equal(row.sourceCards, 0);
      await writeFile(join(work, 'Web/Views/Owned.cshtml'), literal);
    });
    if (process.env.TRACE_G8_OWNED_PRODUCT_OUTPUT) await writeFile(process.env.TRACE_G8_OWNED_PRODUCT_OUTPUT,
      JSON.stringify({ scope: 'TRACE_OWNED_LITERAL_RAZOR_DOCUMENT', product, metric, wrongConfirmed: 0, bodyPersisted: false }, null, 2));
  } finally {
    const root = resolve(tmpdir()), target = resolve(work), rel = relative(root, target);
    assert.ok(rel && !isAbsolute(rel) && !rel.startsWith('..') && rel.startsWith('trace-g8-owned-product-'));
    await rm(target, { recursive: true, force: true });
  }
});
