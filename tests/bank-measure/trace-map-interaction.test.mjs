import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { request } from 'node:http';
import { once } from 'node:events';
import vm from 'node:vm';
import { sourceFingerprint, countsOnlySummary } from '../../pilot/runtime/trace-map-source.mjs';
import { createTraceMapLookup, handleTraceMapRequest, parseTraceMapQuery, normalizePage, routeContinuations, traceMapCaseTimeout, runSingleCase } from '../../pilot/runtime/trace-map-interaction.mjs';
import { verifyTraceMapInput } from '../../tools/bank-measure/pack-zip.mjs';

const base = mkdtempSync(join(tmpdir(), 'trace-bank5-unit-'));
test.after(() => rmSync(base, { recursive: true, force: true }));
const link = { kind: 'UI', file: 'Page.html', line: 1, symbol: 'button #open', confidence: .96, reasons: ['SELECTOR_UNIQUE'], source: 'MUST_NOT_LEAVE' };
function fixture(name, { records, runCase } = {}) {
  const root = join(base, name), repo = join(root, 'repo'), out = join(root, 'out');
  mkdirSync(repo, { recursive: true }); mkdirSync(join(out, 'motor'), { recursive: true });
  writeFileSync(join(repo, 'Page.html'), '<button id="open">x</button>');
  const record = { id: 'open', page: '/Home', selector: '#open', interaction: 'click', links: [link], chainConfidence: .96 };
  writeFileSync(join(out, 'zincirler.json'), JSON.stringify({ schemaVersion:'trace.map/1',evidenceClass:'STATIC_ESTIMATE',cases: records ?? [record] }));
  writeFileSync(join(out, 'motor', 'summary.json'), JSON.stringify({ sourceFiles: [{ file: 'Page.html', sha256: createHash('sha256').update(readFileSync(join(repo, 'Page.html'))).digest('hex') }] }));
  const pointerPath = join(root, 'current.json');
  writeFileSync(pointerPath, JSON.stringify({ schemaVersion: 'trace.map.current/1', repo, out, engineDir: join(root, 'engine') }));
  return { repo, out, pointerPath, lookup: createTraceMapLookup({ pointerPath, expectedRoots: [repo], runCase }) };
}
const query = { page: '/home', selector: '#open', interaction: 'click' };

test('single case timeout defaults to 90 seconds and accepts only bounded integer milliseconds', () => {
  assert.equal(traceMapCaseTimeout({}), 90000);
  for (const value of ['10000', '90000', '120000', '600000']) {
    assert.equal(traceMapCaseTimeout({ TRACE_MAP_CASE_TIMEOUT_MS: value }), Number(value));
  }
  for (const value of ['', '9999', '600001', '-1', '0', 'NaN', 'Infinity', '1e5', '10000.5', ' 10000 ', '90000ms', '9007199254740993']) {
    assert.equal(traceMapCaseTimeout({ TRACE_MAP_CASE_TIMEOUT_MS: value }), 90000, value);
  }
});

test('single case runner applies environment timeout and logs only numeric engine elapsedMs', async t => {
  const previous = process.env.TRACE_MAP_CASE_TIMEOUT_MS;
  t.after(() => {
    if (previous === undefined) delete process.env.TRACE_MAP_CASE_TIMEOUT_MS;
    else process.env.TRACE_MAP_CASE_TIMEOUT_MS = previous;
  });
  const logged = [];
  t.mock.method(console, 'error', value => logged.push(value));
  const f = fixture('runner-options');
  const pointer = JSON.parse(readFileSync(f.pointerPath));
  for (const [value, expected] of [[undefined, 90000], ['10000', 10000], ['600000', 600000], ['9999', 90000], ['600001', 90000]]) {
    if (value === undefined) delete process.env.TRACE_MAP_CASE_TIMEOUT_MS;
    else process.env.TRACE_MAP_CASE_TIMEOUT_MS = value;
    const record = await runSingleCase(pointer, query, { execute: (_node, args, options, done) => {
      assert.equal(options.timeout, expected);
      assert.equal(options.windowsHide, true);
      assert.deepEqual(JSON.parse(readFileSync(args[args.indexOf('--cases') + 1])), [{ id: 'browser-interaction', ...query }]);
      const output = args[args.indexOf('--out') + 1]; mkdirSync(output);
      writeFileSync(join(output, 'browser-interaction.json'), JSON.stringify({ links: [link], chainConfidence: .96 }));
      done(null, JSON.stringify({ elapsedMs: 16400, path: 'PRIVATE_PATH', selector: 'PRIVATE_SELECTOR' }), 'PRIVATE_STDERR');
    } });
    assert.equal(record.chainConfidence, .96);
  }
  assert.deepEqual(logged, Array(5).fill('TRACE_MAP_CASE_ELAPSED_MS=16400'));
  logged.length = 0;
  for (const stderr of ['{"elapsedMs":42,"path":"PRIVATE"}', '{"elapsedMs":"PRIVATE"}', '{"elapsedMs":-1}', '{"elapsedMs":1.5}', 'PRIVATE_RAW', '{"elapsedMs":1e99}']) {
    const killed = Object.assign(new Error('PRIVATE_ERROR'), { killed: true });
    await assert.rejects(runSingleCase(pointer, query, { execute: (_node, _args, _options, done) => done(killed, '', stderr) }), error => error === killed);
  }
  assert.deepEqual(logged, ['TRACE_MAP_CASE_ELAPSED_MS=42']);
});

test('exported summary keeps counters and MOTOR_SHA only and refuses unexpected text or confirmation claims', () => {
  const counters = 'ADAY_SAYISI=3\nCONFIRMED=0\n';
  const withSha = counters + 'MOTOR_SHA=' + 'a'.repeat(40) + '\n';
  assert.equal(countsOnlySummary(withSha), withSha);
  for (const bad of [counters + 'REPO=C:/private\n', counters + 'COOKIE=private\n', counters + 'ADAY_SAYISI=4\n',
    counters.replace('CONFIRMED=0','CONFIRMED=1'), 'WRONG_CONFIRMED=0\n', counters + 'MOTOR_SHA=invalid\n']) {
    assert.throws(() => countsOnlySummary(bad), /TRACE_MAP_SUMMARY_INVALID/);
  }
});

test('scan launcher refuses storage inside customer source before creating any files', () => {
  const f = fixture('storage-inside-source');
  const engine = join(base, 'storage-engine'); mkdirSync(engine);
  const before = sourceFingerprint(f.repo);
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../../pilot/runtime/run-trace-map.mjs', import.meta.url)), engine, f.repo], {
    env: { ...process.env, LOCALAPPDATA: f.repo }, windowsHide: true, encoding: 'utf8'
  });
  assert.equal(run.status, 1); assert.match(run.stderr, /TRACE_MAP_SCAN_FAILED/);
  assert.equal(existsSync(join(f.repo, 'TRACE')), false);
  assert.equal(sourceFingerprint(f.repo), before);
});

test('scan launcher resolves a storage junction before enforcing read-only source', () => {
  const f = fixture('storage-alias-source');
  const engine = join(base, 'alias-engine'), alias = join(base, 'storage-alias'); mkdirSync(engine);
  symlinkSync(f.repo, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../../pilot/runtime/run-trace-map.mjs', import.meta.url)), engine, f.repo], {
    env: { ...process.env, LOCALAPPDATA: alias }, windowsHide: true, encoding: 'utf8'
  });
  assert.equal(run.status, 1); assert.match(run.stderr, /TRACE_MAP_SCAN_FAILED/);
  assert.equal(existsSync(join(f.repo, 'TRACE')), false);
});
test('page case, trailing slash and query normalize', () => {
  assert.equal(normalizePage('/HOME/?private=ignored'), '/home');
  assert.deepEqual(parseTraceMapQuery('/trace-map/interaction?page=%2FHOME%2F%3Fx%3D1&selector=%23open&event=click'), query);
});
test('exact match exposes allow-listed fields only', async () => {
  const result = await fixture('exact').lookup(query);
  assert.equal(result.chainConfidence, .96); assert.equal(result.reviewRequired, false);
  assert.equal(result.links[0].symbol, 'button #open');
  assert.equal(JSON.stringify(result).includes('MUST_NOT_LEAVE'), false);
  assert.equal(result.evidenceClass, 'STATIC_ESTIMATE');
});
test('page mismatch preserves candidates and caps confidence', async () => {
  const result = await fixture('mismatch').lookup({ ...query, page: '/elsewhere' });
  assert.equal(result.chainConfidence, .65); assert.equal(result.reviewRequired, true);
  assert.ok(result.links[0].reasons.includes('SAYFA_ESLESMEDI'));
});
test('ambiguous exact matches stay review only', async () => {
  const r = { ...query, links: [link], chainConfidence: .96 };
  const result = await fixture('ambiguous', { records: [r, r] }).lookup(query);
  assert.equal(result.candidateCount, 2); assert.equal(result.chainConfidence, .65);
});
test('missing candidate invokes one case once, persists, and reloads', async () => {
  let calls = 0;
  const f = fixture('demand', { records: [], runCase: async (_p, q) => { calls++; assert.deepEqual(q, query); return { links: [link], chainConfidence: .96 }; } });
  assert.equal((await f.lookup(query)).chainConfidence, .96);
  assert.equal((await f.lookup(query)).chainConfidence, .96); assert.equal(calls, 1);
  const reloaded = createTraceMapLookup({ pointerPath: f.pointerPath, expectedRoots: [f.repo], runCase: () => { throw new Error(); } });
  assert.equal((await reloaded(query)).chainConfidence, .96);
  assert.equal(JSON.parse(readFileSync(join(f.out, 'browser-cases.json'))).cases.length, 1);
});
test('timeout returns visible zero confidence link and is cached', async () => {
  let calls = 0;
  const f = fixture('timeout', { records: [], runCase: async () => { calls++; throw Object.assign(new Error(), { killed: true }); } });
  const result = await f.lookup(query);
  assert.equal(result.chainConfidence, 0); assert.ok(result.reviewRequired);
  assert.ok(result.links[0].reasons.includes('TRACE_MAP_TIMEOUT'));
  await f.lookup(query); assert.equal(calls, 1);
});

test('empty and malformed chains never retain high confidence', async () => {
  for (const [name, links] of [['empty', []], ['null', [null]], ['unsafe-file', [{ ...link, file: '../private' }]],
    ['unknown-kind', [{ ...link, kind: 'NOT_A_LINK' }]], ['bad-score', [{ ...link, confidence: 2 }]],
    ['no-reasons', [{ ...link, reasons: [] }]], ['oversize', Array(201).fill(link)]]) {
    const f = fixture(name, { records: [{ ...query, links, chainConfidence: .99 }] });
    const result = await f.lookup(query);
    assert.equal(result.chainConfidence, 0, name); assert.equal(result.reviewRequired, true, name);
    assert.equal(result.links[0].kind, 'UNRESOLVED', name);
  }
});

test('concurrent unknown interactions do not launch multiple engines', async () => {
  let release, calls = 0;
  const f = fixture('busy', { records: [], runCase: () => { calls++; return new Promise(ok => { release = ok; }); } });
  const pending = f.lookup(query);
  const busy = await f.lookup({ ...query, selector: '#other' });
  assert.ok(busy.links[0].reasons.includes('TRACE_MAP_BUSY'));
  assert.equal(busy.chainConfidence, 0); assert.equal(busy.reviewRequired, true);
  assert.equal(busy.links.length, 1); assert.equal(busy.links[0].kind, 'UNRESOLVED');
  release({ links: [link], chainConfidence: .96 });
  assert.equal((await pending).chainConfidence, .96); assert.equal(calls, 1);
});

test('source changes during on-demand analysis discard its result', async () => {
  const f = fixture('during-demand', { records: [], runCase: async () => {
    writeFileSync(join(f.repo, 'Page.html'), 'changed during analysis');
    return { links: [link], chainConfidence: .96 };
  } });
  const pointer = JSON.parse(readFileSync(f.pointerPath));
  pointer.sourceHash = sourceFingerprint(f.repo); writeFileSync(f.pointerPath, JSON.stringify(pointer));
  assert.ok((await f.lookup(query)).links[0].reasons.includes('TRACE_MAP_SOURCE_CHANGED'));
});
test('changed source cannot reuse high confidence or cached case', async () => {
  const f = fixture('stale'); await f.lookup(query);
  writeFileSync(join(f.repo, 'Page.html'), 'changed');
  const result = await f.lookup(query);
  assert.equal(result.chainConfidence, 0); assert.ok(result.links[0].reasons.includes('TRACE_MAP_SOURCE_CHANGED'));
});
test('pointer for a different customer repository is refused', async () => {
  const f = fixture('wrong-root');
  const lookup = createTraceMapLookup({ pointerPath: f.pointerPath, expectedRoots: [join(base, 'different')] });
  assert.equal((await lookup(query)).chainConfidence, 0);
});
test('source inventory detects additions, including all-unknown scan output', async () => {
  const f = fixture('addition');
  const pointer = JSON.parse(readFileSync(f.pointerPath));
  pointer.sourceHash = sourceFingerprint(f.repo); writeFileSync(f.pointerPath, JSON.stringify(pointer));
  await f.lookup(query);
  writeFileSync(join(f.repo,'new.js'), 'function extra(){}');
  assert.ok((await f.lookup(query)).links[0].reasons.includes('TRACE_MAP_SOURCE_CHANGED'));
});
test('production capture prioritizes id, unique class, data-name and ignores synthetic events/frames', () => {
  const source = readFileSync(new URL('../../pilot/browser/src/TraceBrowser/Trace/CaptureScript.cs',import.meta.url),'utf8');
  const script = source.match(/ConfidenceScript = """([\s\S]*?)""";/u)[1];
  function capture({ id = '', classes = [], attrs = [], unique = [], trusted = true, frame = false, connected = true, wrongElement = false }) {
    const listeners = {}, messages = [];
    class Element { closest() { return this; } }
    const el = Object.assign(new Element(), { id, classList: classes, attributes: attrs.map(name=>({name})), tagName: 'BUTTON', isConnected: connected });
    for (const name of ['value','textContent','innerHTML']) Object.defineProperty(el,name,{get(){throw new Error('PRIVATE_DATA_READ');}});
    const window = { chrome: { webview: { postMessage: m=>messages.push(m) } } }; window.top = frame ? {} : window;
    vm.runInNewContext(script,{ window, Element, location:{pathname:'/home'}, document:{querySelectorAll:s=>unique.includes(s)?[wrongElement?{}:el]:[el,el],addEventListener:(name,fn)=>{listeners[name]=fn;}} });
    listeners.click?.({isTrusted:trusted,type:'click',composedPath:()=>[el]});
    return messages;
  }
  assert.equal(capture({id:'save',classes:['primary'],unique:['#save','button.primary']})[0].selector,'#save');
  assert.equal(capture({id:'duplicate',classes:['primary'],unique:['button.primary']})[0].selector,'button.primary');
  assert.equal(capture({attrs:['data-action'],unique:['button[data-action]']})[0].selector,'button[data-action]');
  assert.equal(capture({})[0].selector,'button');
  assert.equal(capture({trusted:false}).length,0); assert.equal(capture({frame:true}).length,0);
  assert.equal(capture({id:'save',unique:['#save']})[0].observed,true);
  for (const args of [{}, {id:'duplicate'}, {id:'save',unique:['#save'],connected:false}, {classes:['primary'],unique:['button.primary'],connected:false},
    {id:'save',unique:['#save'],wrongElement:true}, {attrs:['data-action'],unique:['button[data-action]'],wrongElement:true}]) assert.equal(capture(args)[0].observed,false);
  for (const args of [{id:'save',unique:['#save'],trusted:false},{classes:['primary'],unique:['button.primary'],trusted:false}]) assert.equal(capture(args).length,0);
});

test('route metadata comes only from an exact static identity and continuations deduplicate exact actions', async () => {
  const action = { kind:'WEB_ACTION', file:'Controller.cs', line:5, symbol:'Save', confidence:.9, reasons:['STATIC_ROUTE'], method:'POST', route:'/save/{id:int}' };
  const endpoint = { ...action, kind:'ENDPOINT', file:'Page.html', line:2 };
  const record = { id:'route', ...query, links:[link,endpoint,action], chainConfidence:.9 };
  const f = fixture('route-metadata', {records:[record]});
  writeFileSync(join(f.out,'motor','route.json'),JSON.stringify({links:[link,endpoint,action]}));
  const result = await f.lookup(query);
  assert.equal(result.links[1].method,'POST'); assert.equal(result.links[1].route,'/save/{id:int}');
  assert.equal(result.continuations.length,1); assert.equal(result.continuations[0][0].kind,'WEB_ACTION');
  assert.equal(routeContinuations([record,record],f.out).length,1);
  assert.equal(result.evidenceClass,'STATIC_ESTIMATE');
});

test('duplicate DLL locations recover component symbols only from a complete matching ordered chain', async () => {
  const component = {kind:'UNRESOLVED',file:'lib/Bank.Core.dll',line:null,confidence:.45,
    reasons:['DLL_METADATA','DLL_BODY_UNAVAILABLE','SOURCE_LINE_UNAVAILABLE']};
  const symbols = ['DLL: Bank.Core!Bank.Core.ViewComponents.MenuViewComponent.Invoke()',
    'DLL: Bank.Core!Bank.Core.ViewComponents.NotificationAlertsViewComponent.Invoke()'];
  const record = {id:'components',...query,links:[link,component,component],chainConfidence:.45};
  const detail = {...record,links:[link,...symbols.map(symbol=>({...component,symbol}))]};
  const f = fixture('component-symbols',{records:[record]});
  writeFileSync(join(f.out,'motor','components.json'),JSON.stringify(detail));
  const result = await f.lookup(query);
  assert.deepEqual(result.links.slice(1).map(l=>l.symbol),symbols);
  assert.equal(result.chainConfidence,.45);
  assert.equal(result.evidenceClass,'STATIC_ESTIMATE');
  const variants = [
    {...detail,id:'other'}, {...detail,chainConfidence:.65}, {...detail,links:detail.links.slice(0,2)},
    {...detail,links:[{...link,line:2},...detail.links.slice(1)]},
    {...detail,links:[link,{...detail.links[1],confidence:.65},detail.links[2]]},
    {...detail,links:[link,{...detail.links[1],reasons:['SERVICE_UNRESOLVED']},detail.links[2]]},
    {...detail,links:[...detail.links.slice(1),link]}
  ];
  for (const [i,changed] of variants.entries()) {
    const negative = fixture('component-symbols-negative-'+i,{records:[record]});
    writeFileSync(join(negative.out,'motor','components.json'),JSON.stringify(changed));
    assert.deepEqual((await negative.lookup(query)).links.slice(1).map(l=>l.symbol),[null,null]);
  }
});

test('different static actions and contradictory tails remain ambiguous', () => {
  const action = {kind:'WEB_ACTION',file:'Controller.cs',line:5,symbol:'Save',confidence:.9,reasons:['STATIC_ROUTE'],method:'POST',route:'/save'};
  const first = {links:[action],chainConfidence:.9};
  for (const second of [{...action,file:'Other.cs'}, {...action,line:7}]) assert.equal(routeContinuations([first,{links:[second],chainConfidence:.9}],base).length,2);
  for (const change of [{...action,confidence:.7},{...action,reasons:['CONFLICT']}]) assert.equal(routeContinuations([first,{links:[change],chainConfidence:.7}],base).length,2);
});

test('unsafe route metadata is excluded and a nonmatching detail cannot supply a route', async () => {
  for (const [name, change] of [['query',{route:'/save?private=value'}],['host',{route:'https://external.invalid/save'}],['method',{method:'SECRET'}]]) {
    const endpoint = {...link,kind:'ENDPOINT',method:'POST',route:'/save',...change};
    const f = fixture('unsafe-route-'+name,{records:[{...query,links:[link,endpoint],chainConfidence:.9}]});
    const result = await f.lookup(query); assert.equal(result.links[1].route,undefined); assert.equal(result.links[1].method,undefined);
  }
  for (const change of [{line:2},{file:'Other.html'}]) {
    const f = fixture('wrong-identity-'+Object.keys(change)[0],{records:[{id:'detail',...query,links:[link],chainConfidence:.96}]});
    writeFileSync(join(f.out,'motor','detail.json'),JSON.stringify({links:[{...link,...change,method:'POST',route:'/save'}]}));
    assert.equal((await f.lookup(query)).links[0].route,undefined);
  }
});
test('HTTP auth, grammar, method, body, headers and positive lookup', async t => {
  const { lookup } = fixture('http');
  const token = 'a'.repeat(64);
  const server = createServer(async (req, res) => { if (!await handleTraceMapRequest(req, res, { token, lookup })) res.writeHead(404).end(); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const path = '/trace-map/interaction?page=%2FHOME%2F&selector=%23open&event=click';
  const get = (p = path, options = {}) => fetch(origin + p, { headers: { 'x-trace-token': token }, ...options });
  assert.equal((await get(path, { headers: {} })).status, 401);
  for (const invalid of [path + '&extra=1', path + '&event=click', path.replace('%23open','%23open%3Bbody'), path.replace('click','keydown'), path.replace('%2FHOME%2F','%2F%2Fevil'), path.replace('%23open','%ZZ')]) {
    assert.equal((await get(invalid)).status, 400);
  }
  assert.equal((await get(path, { method: 'POST', body: 'x' })).status, 405);
  const withBody = await new Promise((ok, fail) => {
    const req = request(origin + path, { method: 'GET', headers: { 'x-trace-token': token, 'content-length': '1' } }, res => {
      res.resume(); res.on('end', () => ok(res.statusCode));
    });
    req.on('error', fail); req.end('x');
  });
  assert.equal(withBody, 400);
  const response = await get();
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await response.json()).chainConfidence, .96);
});
test('trace-map package rejects unsafe manifest paths before copying', () => {
  const root = join(base, 'bad-package'); mkdirSync(root);
  writeFileSync(join(root, 'manifest.json'), JSON.stringify({ schemaVersion: 'trace.conf-map-package/1', engineCommit: 'a'.repeat(40), files: [{ file: '../outside', bytes: 1, sha256: 'b'.repeat(64) }] }));
  assert.throws(() => verifyTraceMapInput(root), /TRACE_MAP_PACKAGE_INVALID/);
});

test('trace-map package verifies every supplied byte before staging', () => {
  const root = join(base, 'valid-package'); mkdirSync(root);
  const files = ['trace-map.cmd','scripts/trace-map.mjs','scripts/conf-map.mjs','runtime/node/node.exe','conf-map-schema.md'].map(file => {
    const content = Buffer.from('synthetic package byte ' + file);
    mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), content);
    return { file, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') };
  });
  writeFileSync(join(root, 'manifest.json'), JSON.stringify({ schemaVersion: 'trace.conf-map-package/1', engineCommit: 'a'.repeat(40), files }));
  assert.equal(verifyTraceMapInput(root).files.length, files.length + 1);
  writeFileSync(join(root, 'trace-map.cmd'), 'changed');
  assert.throws(() => verifyTraceMapInput(root), /TRACE_MAP_PACKAGE_INVALID/);
});
