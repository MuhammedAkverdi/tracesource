import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_BACKEND_IMPL, buildBackendInteractionIndexWith } from '../../pilot/runtime/backend-interaction-index.mjs';
import { analyzeJavaScriptHttpEvidence as referenceAnalyzeJavaScriptHttpEvidence } from '../../packages/multi-repo-workspace/src/javascript-http-evidence.reference.js';
import { buildNetworkCausalityIndex } from '../../packages/multi-repo-workspace/src/network-causality-index.js';
import { canonicalJson, sha256 } from '../../packages/multi-repo-workspace/src/canonical.js';
import { createLocalWorktreeSnapshot } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import { loadLocalWorkspaceConfig } from '../../packages/multi-repo-workspace/src/index.js';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '../..');
const temp = mkdtempSync(join(tmpdir(), 'trace-perfidx-equality-'));
test.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));

// The frozen pre-optimization analyzers: the old path. The new path is the
// production default. Every scenario below must agree byte for byte.
const OLD_IMPL = Object.freeze({ analyzeJavaScriptHttpEvidence: referenceAnalyzeJavaScriptHttpEvidence, buildNetworkCausalityIndex });

const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();

function makeRepo(name, files) {
  const repo = join(temp, name);
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, relative)), { recursive: true });
    writeFileSync(join(repo, relative), content);
  }
  git(repo, 'init', '-q');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'config', 'user.name', 'TRACE Synthetic');
  git(repo, 'config', 'user.email', 'trace@example.invalid');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'perfidx equality fixture');
  return repo;
}

function makeWorkspace(name, repositories) {
  const workspace = join(temp, name);
  mkdirSync(workspace, { recursive: true });
  const manifest = join(workspace, 'trace-pilot.workspace.json');
  writeFileSync(manifest, JSON.stringify({ version: 1, contracts: [], repositories: repositories.map(item => ({
    repoId: item.repoId, role: 'frontend', root: item.root, expectedCommit: git(item.root, 'rev-parse', 'HEAD'), languages: ['javascript']
  })) }));
  const config = loadLocalWorkspaceConfig(manifest);
  const snapshot = createLocalWorktreeSnapshot(config, join(workspace, 'local-worktree-snapshot.json'));
  return { config, snapshot };
}

const frontendSources = (repository, snapshot) => {
  const baseline = snapshot.repositories.find(item => item.repositoryId === repository.repoId);
  return new Map(baseline.files.filter(item => /\.(?:js|jsx|ts|tsx|cshtml|html?)$/iu.test(item.relativePath))
    .map(item => [item.relativePath, readFileSync(join(repository.root, ...item.relativePath.split('/')))]));
};

const claimGraphs = (consumers, repoId) => consumers.map(consumer => ({
  level: 'TRACE_STOPPED', stopReason: 'HTTP_CONTROLLER_LINK_UNVERIFIED', commitLabel: 'perfidx-fixture',
  nodes: [{ type: 'UI_ELEMENT' }, { type: 'UI_SOURCE' }, {
    type: 'HTTP', evidenceKey: consumer.evidenceKey, repoId: consumer.repoId || repoId,
    method: consumer.httpMethod, pathname: consumer.path, sourceAnchor: consumer.sourceAnchor
  }],
  edges: [{ type: 'UI_TO_SOURCE' }, { type: 'SOURCE_TO_HTTP' }]
}));

const evidenceOf = (snapshot, consumers, graphs) => ({
  workspace: { authority: { snapshotSha256: snapshot.snapshotSha256 }, httpConsumers: structuredClone(consumers) },
  bridge: { interactionGraphs: structuredClone(graphs) }
});

const serializeIndex = index => canonicalJson({ snapshotSha256: index.snapshotSha256,
  byCallsite: [...index.byCallsite.entries()].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0) });

function parity(label, evidence, config, snapshot) {
  const outcomes = [];
  for (const impl of [OLD_IMPL, DEFAULT_BACKEND_IMPL]) {
    try {
      outcomes.push({ ok: true, index: serializeIndex(buildBackendInteractionIndexWith(impl, evidence, config, snapshot)) });
    } catch (error) {
      outcomes.push({ ok: false, code: error.code || error.message });
    }
  }
  assert.deepEqual(outcomes[1], outcomes[0], `eski yol ve yeni yol farklı: ${label}`);
  return outcomes[0];
}

const letters = 'abcdefghijklmnopqrstuvwxyz';
const alpha = i => `${letters[i % 26]}${letters[Math.floor(i / 26)]}`;

const appScript = count => Array.from({ length: count }, (_, i) => `
document.getElementById('button-${i}').addEventListener('click', handler${i});
function handler${i}() { fetch('/api/history-${alpha(i)}', { method: 'GET' }); }
function save${i}() { fetch('/api/ledger-${alpha(i)}', { method: 'POST' }); }
`).join('\n');

const viewFile = count => `<div>${Array.from({ length: count }, (_, i) => `<button id="button-${i}">Go ${i}</button>`).join('\n')}
${Array.from({ length: count }, (_, i) => `<button onclick="fetch('/api/inline-${alpha(i)}', { method: 'GET' });">Inline ${i}</button>`).join('\n')}</div>`;

const fillerFile = megabytes => {
  const line = i => `var pad${i} = { marker: "${'x'.repeat(64)}" }; pad${i}.id = "pad-${i}"; // ${'y'.repeat(96)}\n`;
  const chunk = Array.from({ length: 64 }, (_, i) => line(i)).join('');
  return chunk.repeat(Math.max(1, Math.round((megabytes * 1024 * 1024) / chunk.length)));
};

const tinyRepo = makeRepo('tiny', {
  'Web/wwwroot/js/app.js': `${appScript(2)}\n`,
  'Web/Views/Home/Index.cshtml': viewFile(2)
});
const bigRepo = makeRepo('big', {
  'Web/wwwroot/js/app.js': `${appScript(24)}\n`,
  'Web/wwwroot/js/data-gen.js': fillerFile(1.5),
  'Web/Views/Home/Index.cshtml': viewFile(24),
  'Web/Views/Home/Details.cshtml': viewFile(24)
});
const tiny = makeWorkspace('tiny-work', [{ repoId: 'bank-web', root: tinyRepo }]);
const big = makeWorkspace('big-work', [{ repoId: 'bank-web', root: bigRepo }]);

const claimsOf = ({ config, snapshot }, repoId = 'bank-web') => {
  const repository = config.repositories.find(item => item.repoId === repoId);
  return referenceAnalyzeJavaScriptHttpEvidence({ repoId, commitHash: null, sourceFiles: frontendSources(repository, snapshot), localSnapshot: snapshot }).evidence;
};

// Only the wwwroot script claims can bind to an A6 fetch callsite; inline view
// claims are legitimate unmatched consumers and are kept for coverage parity.
const siteClaims = claims => claims.filter(item => item.sourceAnchor.file.endsWith('.js'));

const tinyClaims = claimsOf(tiny);
const bigClaims = claimsOf(big);

test('fixtures are non-vacuous: claims, supported sites and matched callsites exist at both scales', () => {
  assert.ok(tinyClaims.length >= 2, 'tiny claims');
  assert.ok(bigClaims.length >= 24, 'big claims');
  const repository = big.config.repositories[0];
  const sites = buildNetworkCausalityIndex({ repoId: 'bank-web', sources: frontendSources(repository, big.snapshot), localSnapshot: big.snapshot })
    .callsites.filter(item => item.support === 'SUPPORTED');
  assert.ok(sites.length >= 24, 'supported A6 sites');
  const matched = parity('big witness', evidenceOf(big.snapshot, bigClaims, claimGraphs(siteClaims(bigClaims), 'bank-web')), big.config, big.snapshot);
  assert.ok(matched.ok && matched.index.length > 2, 'index produced');
});

test('eski ve yeni yol büyük sentetik evidence ile birebir aynı indexi üretir', () => {
  const outcome = parity('big happy', evidenceOf(big.snapshot, bigClaims, claimGraphs(siteClaims(bigClaims), 'bank-web')), big.config, big.snapshot);
  const index = JSON.parse(outcome.index);
  assert.ok(index.byCallsite.some(([, entry]) => entry.count > 0), 'en az bir eşleşen callsite');
});

test('eski ve yeni yol rekabetçi tüketici, çift grafik ve farklı depo girişimlerinde aynı kararları verir', () => {
  const base = evidenceOf(tiny.snapshot, siteClaims(tinyClaims), claimGraphs(siteClaims(tinyClaims).slice(0, 1), 'bank-web'));
  const competing = structuredClone(base);
  competing.workspace.httpConsumers.push(structuredClone(competing.workspace.httpConsumers[0]));
  const duplicatedGraph = structuredClone(base);
  duplicatedGraph.bridge.interactionGraphs.push(structuredClone(duplicatedGraph.bridge.interactionGraphs[0]));
  const wrongAnchor = structuredClone(base);
  for (const mutate of [
    consumer => { consumer.sourceAnchor.line += 1; },
    consumer => { consumer.sourceAnchor.column += 1; },
    consumer => { consumer.sourceAnchor.sourceSha256 = '0'.repeat(64); },
    consumer => { consumer.repoId = 'other-repository'; },
    consumer => { consumer.sourceAnchor.file = 'Web/wwwroot/js/wrong.js'; }
  ]) {
    const changed = structuredClone(base);
    mutate(changed.workspace.httpConsumers[0]);
    parity('wrong anchor', changed, tiny.config, tiny.snapshot);
  }
  parity('competing consumer', competing, tiny.config, tiny.snapshot);
  parity('duplicated graph', duplicatedGraph, tiny.config, tiny.snapshot);
  parity('wrong anchor set', wrongAnchor, tiny.config, tiny.snapshot);
  const snapshotMismatch = structuredClone(base);
  snapshotMismatch.workspace.authority.snapshotSha256 = '0'.repeat(64);
  const mismatch = parity('snapshot mismatch', snapshotMismatch, tiny.config, tiny.snapshot);
  assert.deepEqual(mismatch, { ok: false, code: 'BACKEND_SNAPSHOT_MISMATCH' });
});

test('eski ve yeni yol sahte ve onarılmış makbuz girişimlerinde aynı hatayı verir', () => {
  const base = evidenceOf(tiny.snapshot, siteClaims(tinyClaims), claimGraphs(siteClaims(tinyClaims).slice(0, 1), 'bank-web'));
  for (const mutate of [
    evidence => { evidence.workspace.httpConsumers[0].verificationReceipt.receiptSha256 = '0'.repeat(64); },
    evidence => { evidence.workspace.httpConsumers[0].evidenceKey = 'forged'; evidence.bridge.interactionGraphs[0].nodes[2].evidenceKey = 'forged'; }
  ]) {
    const changed = structuredClone(base);
    mutate(changed);
    const outcome = parity('forgery', changed, tiny.config, tiny.snapshot);
    assert.deepEqual(outcome, { ok: false, code: 'BACKEND_HTTP_SOURCE_FORGERY' });
  }
  const repaired = structuredClone(base);
  const consumer = repaired.workspace.httpConsumers[0];
  consumer.evidenceKey = 'forged-repaired-key';
  const { verificationReceipt, verificationState, ...claim } = consumer;
  const payload = { verifier: verificationReceipt.verifier, repoId: consumer.repoId, commitHash: consumer.repoCommit,
    evidenceKey: consumer.evidenceKey, claimSha256: sha256(canonicalJson(claim)) };
  consumer.verificationReceipt = { ...payload, receiptSha256: sha256(canonicalJson(payload)) };
  repaired.bridge.interactionGraphs[0].nodes[2].evidenceKey = consumer.evidenceKey;
  repaired.bridge.interactionGraphs[0].edges[1].verificationReceipt = structuredClone(consumer.verificationReceipt);
  const outcome = parity('repaired forgery', repaired, tiny.config, tiny.snapshot);
  assert.deepEqual(outcome, { ok: false, code: 'BACKEND_HTTP_SOURCE_FORGERY' });
  for (const mutate of [
    graph => { graph.nodes[2].sourceAnchor.line++; },
    graph => { graph.nodes[2].sourceAnchor.column++; },
    graph => { graph.nodes[2].sourceAnchor.sourceSha256 = '0'.repeat(64); }
  ]) {
    const changed = structuredClone(base);
    mutate(changed.bridge.interactionGraphs[0]);
    const result = parity('graph forgery', changed, tiny.config, tiny.snapshot);
    assert.deepEqual(result, { ok: false, code: 'BACKEND_GRAPH_SOURCE_FORGERY' });
  }
});

test('eski ve yeni yol kaynak sürüklenmesinde aynı fail-closed kodunu verir', () => {
  const base = evidenceOf(tiny.snapshot, siteClaims(tinyClaims), claimGraphs(siteClaims(tinyClaims).slice(0, 1), 'bank-web'));
  const path = join(tinyRepo, 'Web', 'wwwroot', 'js', 'app.js');
  const original = readFileSync(path, 'utf8');
  try {
    writeFileSync(path, `${original}// drift\n`);
    const outcome = parity('source drift', base, tiny.config, tiny.snapshot);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.code, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
  } finally {
    writeFileSync(path, original);
    git(tinyRepo, 'checkout', '--', 'Web/wwwroot/js/app.js');
    git(tinyRepo, 'status', '--porcelain=v1', '--untracked-files=all');
  }
});

test('eski ve yeni yol çok depolu sentetik evidence ile aynı kalır', () => {
  const secondRepo = makeRepo('tiny-b', {
    'Web/wwwroot/js/app.js': `${appScript(2)}\n`,
    'Web/Views/Home/Index.cshtml': viewFile(2)
  });
  const multi = makeWorkspace('multi-work', [{ repoId: 'bank-web', root: tinyRepo }, { repoId: 'bank-web-b', root: secondRepo }]);
  const consumers = [...claimsOf(multi, 'bank-web'), ...claimsOf(multi, 'bank-web-b')];
  const evidence = evidenceOf(multi.snapshot, consumers, claimGraphs(siteClaims(consumers), 'bank-web'));
  parity('multi repo', evidence, multi.config, multi.snapshot);
});

test('PERFIDX-B1-F01 determinizm cift kosusunda bagimsiz program/checker kontrollu hatalari yakalar ve fail-closed durur (WRONG CONFIRMED = 0)', async () => {
  const modulePath = 'packages/multi-repo-workspace/src/javascript-http-evidence.js';
  const pilotUrl = pathToFileURL(resolve(root, 'packages/frontend-instrumenter/src/pilot-program.js')).href;
  const faultDir = join(temp, 'b1-fault-injection');
  mkdirSync(faultDir, { recursive: true });
  const wrapperPath = join(faultDir, 'fault-wrapper.mjs');
  writeFileSync(wrapperPath, `import { createPilotFrontendProgram as real, instrumentPilotFile } from '${pilotUrl}';
export { instrumentPilotFile };
export let calls = 0;
export let faultMode = null;
export function reset(mode = null) { calls = 0; faultMode = mode; }
export function createPilotFrontendProgram(files) {
  calls++;
  if (calls === 1 && faultMode === 'substituted-text') {
    const copy = new Map(files);
    for (const [file, bytes] of copy) {
      if (file.endsWith('.js')) {
        copy.set(file, Buffer.from(Buffer.from(bytes).toString('utf8').replace('/api/xaa', '/api/substituted')));
      }
    }
    return real(copy);
  }
  const p = real(files);
  if (calls === 1 && faultMode === 'checker-undefined') {
    const realLookup = p.checker.getSymbolAtLocation.bind(p.checker);
    const poisoned = new Map();
    p.checker.getSymbolAtLocation = node => {
      if (!poisoned.has(node)) poisoned.set(node, node.text === 'fetch' ? undefined : realLookup(node));
      return poisoned.get(node);
    };
  } else if (calls === 1 && faultMode === 'false-authority-shadowed') {
    const dom = p.program.getSourceFiles().find(f => f.fileName.endsWith('lib.dom.d.ts'));
    const decl = dom.statements.find(s => p.ts.isFunctionDeclaration(s) && s.name?.text === 'fetch');
    const builtin = p.checker.getSymbolAtLocation(decl.name);
    const realLookup = p.checker.getSymbolAtLocation.bind(p.checker);
    const cache = new Map();
    p.checker.getSymbolAtLocation = node => {
      if (!cache.has(node)) cache.set(node, node.text === 'fetch' ? builtin : realLookup(node));
      return cache.get(node);
    };
  }
  return p;
}
`);

  const reroute = text => text.replace(/from\s+(['"])(\.[^'"]+)\1/g,
    (_, q, rel) => `from ${q}${pathToFileURL(resolve(root, dirname(modulePath), rel)).href}${q}`)
    .replace(pilotUrl, pathToFileURL(wrapperPath).href);

  const testModulePath = join(faultDir, 'candidate-under-test.mjs');
  writeFileSync(testModulePath, reroute(readFileSync(resolve(root, modulePath), 'utf8')));

  const { analyzeJavaScriptHttpEvidence: candidateAnalyze } = await import(pathToFileURL(testModulePath).href);
  const fw = await import(pathToFileURL(wrapperPath).href);

  // Model 1: Birinci programda snapshot metin degisikligi (/api/xaa -> /api/substituted).
  // Ikinci taze program gercek metni alir. Determinizm kontrolu uyusmazligi yakalayip
  // PILOT_NONDETERMINISTIC ile fail-closed durmalidir; sahte path CONFIRMED olmamalidir.
  {
    const files = new Map([
      ['Web/wwwroot/js/app.js', Buffer.from("document.getElementById('b').addEventListener('click', h);\nfunction h(){ fetch('/api/xaa', { method: 'GET' }); }\n")],
      ['Web/Views/Home/Index.cshtml', Buffer.from('<button id="b">Go</button>\n<script src="/js/app.js"></script>\n')]
    ]);
    const input = { repoId: 'synthetic-sub', commitHash: '1'.repeat(40), sourceFiles: files };
    fw.reset('substituted-text');
    let thrown = null;
    try {
      candidateAnalyze(input);
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown, 'Model 1: determinizm kontrolu PILOT_NONDETERMINISTIC firlatmali');
    assert.equal(thrown.code, 'PILOT_NONDETERMINISTIC', 'Model 1 hata kodu PILOT_NONDETERMINISTIC olmali');
    assert.equal(fw.calls, 2, 'Model 1: iki bagimsiz program uretilmeli');
  }

  // Model 2: Birinci checker onbellegi fetch sembolu icin yanlis undefined dondurur.
  // Ikinci taze program gercek sembolu cozer. PILOT_NONDETERMINISTIC ile durmali.
  {
    const files = new Map([
      ['Web/wwwroot/js/app.js', Buffer.from("document.getElementById('b').addEventListener('click', h);\nfunction h(){ fetch('/api/xaa', { method: 'GET' }); }\n")],
      ['Web/Views/Home/Index.cshtml', Buffer.from('<button id="b">Go</button>\n<script src="/js/app.js"></script>\n')]
    ]);
    const input = { repoId: 'synthetic-undef', commitHash: '2'.repeat(40), sourceFiles: files };
    fw.reset('checker-undefined');
    let thrown = null;
    try {
      candidateAnalyze(input);
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown, 'Model 2: zehirlenen checker onbellegi durumunda PILOT_NONDETERMINISTIC firlatmali');
    assert.equal(thrown.code, 'PILOT_NONDETERMINISTIC', 'Model 2 hata kodu PILOT_NONDETERMINISTIC olmali');
    assert.equal(fw.calls, 2, 'Model 2: iki bagimsiz program uretilmeli');
  }

  // Model 3: B1 checker-false-authority reprosu: yerel golgeli fetch parametresi
  // zehirlenen ilk checker tarafindan lib.dom global fetch gibi gorulur.
  // Ikinci taze program dogru yerel sembolu tanir. Determinizm cift kosusu uyusmazligi
  // yakalar ve fail-closed durur: WRONG CONFIRMED = 0.
  {
    const files = new Map([
      ['Web/wwwroot/js/local.js', Buffer.from("function holder(fetch){ fetch('/api/local', { method: 'GET' }); }\n")]
    ]);
    const input = { repoId: 'synthetic-false-auth', commitHash: '3'.repeat(40), sourceFiles: files };
    fw.reset('false-authority-shadowed');
    let thrown = null;
    try {
      candidateAnalyze(input);
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown, 'Model 3: golgeli yerel sembol zehirlenmesinde PILOT_NONDETERMINISTIC firlatmali');
    assert.equal(thrown.code, 'PILOT_NONDETERMINISTIC', 'Model 3 hata kodu PILOT_NONDETERMINISTIC olmali');
    assert.equal(fw.calls, 2, 'Model 3: iki bagimsiz program uretilmeli');
  }

  // Model 4: Kontrol vakasi: hatasiz normal calisma. Iki bagimsiz program cagirilir,
  // golgeli yerel fetch asla CONFIRMED olmaz (FETCH_LOCAL_SHADOWED unsupported),
  // WRONG CONFIRMED = 0.
  {
    const files = new Map([
      ['Web/wwwroot/js/local.js', Buffer.from("function holder(fetch){ fetch('/api/local', { method: 'GET' }); }\n")]
    ]);
    const input = { repoId: 'synthetic-control', commitHash: '4'.repeat(40), sourceFiles: files };
    fw.reset(null);
    const result = candidateAnalyze(input);
    assert.equal(fw.calls, 2, 'Kontrol: iki bagimsiz program uretilmeli');
    const confirmed = (result.evidence || []).filter(e => e.verificationState === 'CONFIRMED');
    assert.equal(confirmed.length, 0, 'WRONG CONFIRMED must remain 0');
    assert.equal(result.coverage.httpCallsites.unsupported.FETCH_LOCAL_SHADOWED, 1, 'FETCH_LOCAL_SHADOWED sayilmalidir');
  }
});