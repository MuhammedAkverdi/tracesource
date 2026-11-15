const dotnet = process.env.TRACE_RW_DOTNET_EXE ?? 'dotnet';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { startRuntimeWitnessBroker } from '../../pilot/runtime/runtime-witness-session.mjs';
import { launchBankApp } from '../../pilot/runtime/runtime-witness-launch.mjs';

// Runtime IDs and metadata names remain in memory. Reports contain fixture IDs, counts and codes.
export function measureTwin({ corpus, gt, cases, observations, renders, metadata }) {
  const method = node => metadata.find(m => m.mvid === node?.mvid)?.methods.find(m => m.metadataToken === node.metadataToken);
  const issues = [], results = [];
  if (corpus.length !== 40 || gt.length !== 40 || cases.length !== 40 ||
      new Set(cases.map(c => c.id)).size !== 40) issues.push('CASE_COUNT');
  for (const item of corpus) {
    const driver = cases.find(c => c.id === item.id), truth = gt.find(c => c.id === item.id);
    if (!driver || !truth) { issues.push('CASE_MISSING:' + item.id); continue; }
    const expectedPage = truth.file.slice(truth.file.indexOf('/Views/'));
    const render = renders.some(r => r.traceId === driver.pageTraceId && r.pages.some(p =>
      metadata.find(m => m.mvid === p.pageMvid)?.pages.some(v => v.metadataToken === p.pageToken && v.identity === expectedPage)));
    const local = item.expectedEndpoint === 'YEREL_UI';
    const edges = observations.filter(o => o.state === 'OBSERVED' && !o.background &&
      o.nodes[0]?.traceId === driver.interactionTraceId);
    const wc = item.expectedChain.find(s => s.startsWith('WebController |'))?.match(/\|\s*(\w+Controller)\.(\w+)/u);
    const rc = item.expectedChain.find(s => s.startsWith('Refit |'))?.match(/IBankApi\.(\w+)/u);
    const ac = item.expectedChain.find(s => s.startsWith('ApiController |'))?.match(/\|\s*(\w+Controller)\.(\w+)/u);
    const match = edges.some(o => {
      const [w, r, a] = o.nodes.map(method);
      return w?.type.endsWith('.' + wc?.[1]) && w?.name === wc?.[2] && r?.name === rc?.[1] &&
        a?.type.endsWith('.' + ac?.[1]) && a?.name === ac?.[2];
    });
    if (!render) issues.push('GT_PAGE_RENDER_MISSING:' + item.id);
    if (local && edges.length) issues.push('LOCAL_UI_MUST_NOT_USE_PAGE_LOAD_BACKEND:' + item.id);
    if (!driver.browserInput && edges.length) issues.push('FAILED_INPUT_HAS_EDGE:' + item.id);
    if (driver.browserInput && !local && !match) issues.push('EXPECTED_ACTION_OR_REFIT_MISMATCH:' + item.id);
    results.push({ id: item.id, local, browserInput: driver.browserInput, renderObserved: render,
      webApiObserved: !local && driver.browserInput && edges.length > 0, corpusApiMatch: !local && driver.browserInput && match });
  }
  const promoted = observations.some(o => o.state === 'CONFIRMED' || o.confirmedClaims !== 0 || o.uiRoot != null);
  if (promoted) issues.push('PROMOTION_FORBIDDEN');
  const counts = { render: results.filter(r => r.renderObserved).length,
    webApi: results.filter(r => r.webApiObserved).length, corpusApiMatch: results.filter(r => r.corpusApiMatch).length,
    localUi: results.filter(r => r.local).length, browserInput: results.filter(r => r.browserInput).length };
  const valuePass = counts.render === 40 && counts.webApi >= 22;
  if (!valuePass) issues.push('VALUE_REGRESSION');
  return { state: issues.length ? 'FAIL' : 'PASS', valueState: valuePass ? 'PASS' : 'FAIL',
    baseline: { render: 40, webApi: 22, corpusApiMatch: 20 }, counts, confirmedClaims: 0,
    wrongConfirmed: promoted ? 1 : 0, officialVerifyExit: issues.length ? 1 : 0, issues, cases: results };
}
const delay = ms => new Promise(r => setTimeout(r, ms));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
async function port() {
  const server = createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const value = server.address().port; await new Promise(r => server.close(r)); return value;
}
async function ready(origin) {
  for (let i = 0; i < 100; i++) {
    try { const response = await fetch(origin + '/accounts', { signal: AbortSignal.timeout(500) });
      await response.arrayBuffer(); if (response.ok) return; } catch { }
    await delay(100);
  } throw Error('CHILD_READY_TIMEOUT');
}
async function bench(origin) {
  for (let i = 0; i < 8; i++) { const r = await fetch(origin + '/accounts'); await r.arrayBuffer(); }
  const samples = [];
  for (let i = 0; i < 50; i++) {
    const start = performance.now(), r = await fetch(origin + '/accounts', { signal: AbortSignal.timeout(5000) });
    await r.arrayBuffer(); if (!r.ok) throw Error('BENCH_REQUEST_FAILED'); samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b); return { samples: 50, medianMs: samples[25], p95Ms: samples[47] };
}
export async function runTwin({ repo, work, manifestPath, offlinePin, output }) {
  const artifacts = ['Api', 'Web'].map(n => join(work, `src/Bank.${n}/bin/Release/net9.0/Bank.${n}.dll`));
  if (!manifestPath || !offlinePin || !existsSync(manifestPath) || artifacts.some(p => !existsSync(p))) {
    const result = { state: 'NOT_RUN', code: 'UNVERIFIED_RW_S1_TWIN_PACKAGE_OR_ARTIFACT_UNAVAILABLE', confirmedClaims: 0 };
    writeFileSync(output, JSON.stringify(result, null, 2) + '\n'); return 3;
  }
  const tracked = execFileSync('git', ['ls-files', 'tests/bank-twin-v3'], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/u);
  const snapshots = tracked.map(p => [join(repo, p), hash(join(repo, p))]);
  const compiled = artifacts.flatMap(p => readdirSync(dirname(p)).filter(f => /\.(dll|json)$/u.test(f)).map(f => join(dirname(p), f)));
  const before = compiled.map(p => [p, hash(p)]);
  const manifest = JSON.parse(readFileSync(manifestPath));
  if (!manifest.runtimeAcceptance?.includes(9)) {
    writeFileSync(output, JSON.stringify({ state: 'NOT_RUN', code: 'UNVERIFIED_RW_S1_RUNTIME_NOT_TESTED', confirmedClaims: 0 }, null, 2) + '\n'); return 3;
  }
  const receiver = resolve(dirname(manifestPath), manifest.receiver.file);
  const metadata = compiled.filter(p => p.endsWith('.dll')).flatMap(p => {
    try { return [JSON.parse(execFileSync(dotnet, [receiver, '--describe', p], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }))]; }
    catch { return []; }
  });
  const corpus = JSON.parse(readFileSync(join(repo, 'tests/bank-twin-v3/corpus.json'))).cases;
  const gt = JSON.parse(readFileSync(join(repo, 'tests/bank-twin-v3/template-source-gt.json'))).cases;
  const children = []; let broker, browser, result;
  try {
    const apiOrigin = 'http://127.0.0.1:' + await port(), webOrigin = 'http://127.0.0.1:' + await port();
    const args = i => ['--urls', i === 0 ? apiOrigin : webOrigin, ...(i === 1 ? ['--BankApi:BaseUrl', apiOrigin] : [])];
    for (const [i, dll] of artifacts.entries()) {
      children.push(spawn(dotnet, [dll, ...args(i)], { cwd: dirname(dll), windowsHide: true, stdio: 'ignore',
        env: { ...process.env, DOTNET_STARTUP_HOOKS: '', DOTNET_MODIFIABLE_ASSEMBLIES: '', TRACE_RW_PIPE: '',
          ASPNETCORE_ENVIRONMENT: 'Production', Logging__LogLevel__Default: 'None' } }));
    }
    await ready(webOrigin); const baseline = await bench(webOrigin);
    for (const p of children) await kill(p); children.length = 0;
    const locatorPath = join(work, 'broker-locator.json');
    broker = await startRuntimeWitnessBroker({ manifestPath, offlinePin, locatorPath });
    if (broker.state !== 'OBSERVED') throw Error('BROKER_UNAVAILABLE');
    for (const [i, dll] of artifacts.entries()) {
      const launch = launchBankApp(['--role', i === 0 ? 'API' : 'WEB', '--', dotnet, dll, ...args(i)], { locatorPath, packagePin: offlinePin });
      if (launch.exit !== 0) throw Error('LAUNCH_REFUSED');
    }
    await ready(webOrigin); const hook = await bench(webOrigin);
    const { createBrowser } = await import('./s1-browser.mjs'); browser = await createBrowser(webOrigin, work);
    const cases = [];
    const identity = () => ({ traceId: randomBytes(16).toString('hex'), parentSpanId: randomBytes(8).toString('hex') });
    for (const item of corpus) {
      const page = identity(); await browser.navigate(item.page, page);
      if (item.id === 'BT2-010') { await browser.click('#btn-open-help-modal'); await browser.settle(); }
      if (['BT2-014', 'BT2-026'].includes(item.id)) {
        await browser.c.evaluate("(()=>{document.querySelector('#input-target-iban').value='TEST';document.querySelector('#input-target-recipient').value='TEST';document.querySelector('#input-transfer-amount').value='1';})()");
        if (item.id === 'BT2-026') { await browser.click('#btn-open-transfer-confirm-modal'); await browser.settle(); }
      }
      if (item.id === 'BT2-027') await browser.c.evaluate("(()=>{document.querySelector('#quick-target-iban').value='TEST';document.querySelector('#quick-target-recipient').value='TEST';document.querySelector('#quick-amount').value='1';})()");
      const root = identity(); browser.setRoot(root); const load = browser.load(); let browserInput = true;
      try {
        if (item.interaction === 'click') await browser.click(item.selector);
        else {
          await browser.c.evaluate(`document.querySelector(${JSON.stringify(item.selector)}).focus()`);
          if (item.interaction === 'change') { await browser.key('ArrowDown', 'ArrowDown', 40); await browser.key('Tab', 'Tab', 9); }
          else { await browser.c.send('Input.insertText', { text: 'TEST' });
            if (item.interaction === 'enter-submit') await browser.key('Enter', 'Enter', 13); else await browser.key('a', 'KeyA', 65); }
        }
        await browser.settle(item.expectedEndpoint === 'YEREL_UI' ? null : load);
      } catch { browserInput = false; }
      cases.push({ id: item.id, pageTraceId: page.traceId, interactionTraceId: root.traceId, browserInput });
    }
    await delay(250);
    result = measureTwin({ corpus, gt, cases, observations: broker.observations(), renders: broker.renders(), metadata });
    result.performance = { state: 'MEASURED', baseline, hook, medianOverheadPercent: (hook.medianMs / baseline.medianMs - 1) * 100,
      p95OverheadPercent: (hook.p95Ms / baseline.p95Ms - 1) * 100, bankLoadCertification: 'NOT_RUN' };
    result.readonly = { state: [...snapshots, ...before].every(([p, digest]) => hash(p) === digest) ? 'PASS' : 'FAIL' };
    if (result.readonly.state !== 'PASS') { result.state = 'FAIL'; result.issues.push('REPO_WRITE_FORBIDDEN'); }
    result.processCounts = broker.counts();
    if (result.processCounts.stopped) { result.state = 'FAIL'; result.issues.push('PROCESS_EPOCH'); }
  } catch {
    result = { state: 'FAIL', code: 'TRACE_STOPPED_RW_S1_TWIN_RUNTIME_FAILED', confirmedClaims: 0 };
  } finally {
    if (browser) await browser.close();
    if (broker) await broker.close({ stopChildren: true });
    for (const p of children) await kill(p);
  }
  result.sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8', windowsHide: true }).trim();
  writeFileSync(output, JSON.stringify(result, null, 2) + '\n'); return result.state === 'PASS' ? 0 : 1;
}
async function kill(p) {
  if (p.exitCode !== null || p.signalCode !== null || !p.pid) return;
  execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await new Promise(r => p.exitCode !== null || p.signalCode !== null ? r() : p.once('exit', r));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const work = resolve(process.argv[2] ?? '.trace/rw-s1/twin-work'); mkdirSync(work, { recursive: true });
  process.exitCode = await runTwin({ repo, work, manifestPath: process.env.TRACE_RW_MANIFEST,
    offlinePin: process.env.TRACE_RW_PACKAGE_PIN, output: join(work, 'twin-summary.json') });
  console.log('RW_S1_TWIN_EXIT=' + process.exitCode);
}
