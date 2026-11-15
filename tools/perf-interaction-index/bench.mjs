// Synthetic-scale before/after benchmark for buildBackendInteractionIndex.
// The old path is the frozen pre-optimization analyzer set, the new path is the
// production default. The run fails closed unless both paths are byte-identical.
// Usage: node tools/perf-interaction-index/bench.mjs --shape half|full
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DEFAULT_BACKEND_IMPL, buildBackendInteractionIndexWith } from '../../pilot/runtime/backend-interaction-index.mjs';
import { analyzeJavaScriptHttpEvidence as referenceAnalyzeJavaScriptHttpEvidence } from '../../packages/multi-repo-workspace/src/javascript-http-evidence.reference.js';
import { buildNetworkCausalityIndex } from '../../packages/multi-repo-workspace/src/network-causality-index.js';
import { canonicalJson } from '../../packages/multi-repo-workspace/src/canonical.js';
import { createLocalWorktreeSnapshot } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import { loadLocalWorkspaceConfig } from '../../packages/multi-repo-workspace/src/index.js';

const OLD_IMPL = Object.freeze({ analyzeJavaScriptHttpEvidence: referenceAnalyzeJavaScriptHttpEvidence, buildNetworkCausalityIndex });
const SHAPES = {
  quarter: { jsFiles: 90, handlers: 3, jsPadBytes: 4096, views: 90, viewButtons: 12, viewInline: 12, fillerMB: 1 },
  half: { jsFiles: 180, handlers: 3, jsPadBytes: 4096, views: 180, viewButtons: 20, viewInline: 20, fillerMB: 2 },
  full: { jsFiles: 350, handlers: 3, jsPadBytes: 4096, views: 350, viewButtons: 30, viewInline: 30, fillerMB: 4 }
};
const shapeName = (process.argv.find(item => item.startsWith('--shape=')) || '').split('=')[1] ||
  process.argv[process.argv.indexOf('--shape') + 1] || 'half';
const repeats = Number((process.argv.find(item => item.startsWith('--repeats=')) || '').split('=')[1] ||
  process.argv[process.argv.indexOf('--repeats') + 1] || 3);
const shape = SHAPES[shapeName];
if (!shape) {
  console.error(`unknown shape: ${shapeName}`);
  process.exit(2);
}

const letters = 'abcdefghijklmnopqrstuvwxyz';
const alpha = i => `${letters[i % 26]}${letters[Math.floor(i / 26)]}${letters[Math.floor(i / 676)]}`;
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe' }).trim();
const elapsed = start => Number((process.hrtime.bigint() - start) / 100000n) / 10;

const appFile = index => {
  const handlers = Array.from({ length: shape.handlers }, (_, h) => {
    const key = alpha(index * shape.handlers + h);
    return `
document.getElementById('button-${key}').addEventListener('click', handler${key});
function handler${key}() { fetch('/api/history-${key}', { method: 'GET' }); }
function save${key}() { fetch('/api/ledger-${key}', { method: 'POST' }); }
`;
  }).join('\n');
  return `${handlers}\n// ${'p'.repeat(shape.jsPadBytes)}\n`;
};

const viewFile = index => `<div>
${Array.from({ length: shape.viewButtons }, (_, i) => {
  const key = alpha(index * 1000 + i);
  return `<button id="button-${key}">Go ${key}</button>`;
}).join('\n')}
${Array.from({ length: shape.viewInline }, (_, i) => {
  const key = alpha(index * 1000 + 500 + i);
  return `<button onclick="fetch('/api/inline-${key}', { method: 'GET' });">Inline ${key}</button>`;
}).join('\n')}
</div>`;

const fillerChunk = Array.from({ length: 64 }, (_, i) => `var pad${i} = { marker: "${'x'.repeat(64)}" }; pad${i}.id = "pad-${i}"; // ${'y'.repeat(96)}\n`).join('');

const temp = mkdtempSync(join(tmpdir(), 'trace-perfidx-bench-'));
const repo = join(temp, 'customer');
const workspace = join(temp, 'work');
mkdirSync(workspace, { recursive: true });
const files = {};
for (let i = 0; i < shape.jsFiles; i++) files[`Web/wwwroot/js/app-${alpha(i)}.js`] = appFile(i);
for (let i = 0; i < shape.views; i++) files[`Web/Views/Home/View-${alpha(i)}.cshtml`] = viewFile(i);
files['Web/wwwroot/js/data-gen.js'] = fillerChunk.repeat(Math.max(1, Math.round((shape.fillerMB * 1024 * 1024) / fillerChunk.length)));
for (const [relative, content] of Object.entries(files)) {
  mkdirSync(dirname(join(repo, relative)), { recursive: true });
  writeFileSync(join(repo, relative), content);
}
git(repo, 'init', '-q');
git(repo, 'config', 'core.autocrlf', 'false');
git(repo, 'config', 'user.name', 'TRACE Synthetic');
git(repo, 'config', 'user.email', 'trace@example.invalid');
git(repo, 'add', '.');
git(repo, 'commit', '-q', '-m', 'perfidx synthetic benchmark corpus');

const manifest = join(workspace, 'trace-pilot.workspace.json');
writeFileSync(manifest, JSON.stringify({ version: 1, contracts: [], repositories: [{
  repoId: 'bank-web', role: 'frontend', root: repo, expectedCommit: git(repo, 'rev-parse', 'HEAD'), languages: ['javascript']
}] }));
const config = loadLocalWorkspaceConfig(manifest);
const snapshot = createLocalWorktreeSnapshot(config, join(workspace, 'local-worktree-snapshot.json'));
const sources = new Map(snapshot.repositories[0].files
  .filter(item => /\.(?:js|jsx|ts|tsx|cshtml|html?)$/iu.test(item.relativePath))
  .map(item => [item.relativePath, readFileSync(join(repo, ...item.relativePath.split('/')))]));

// Ground-truth claims (outside the timed section) so both paths face identical evidence.
const claims = referenceAnalyzeJavaScriptHttpEvidence({ repoId: 'bank-web', commitHash: null, sourceFiles: sources, localSnapshot: snapshot }).evidence;
const scriptClaims = claims.filter(item => item.sourceAnchor.file.endsWith('.js'));
const graphs = scriptClaims.map(consumer => ({
  level: 'TRACE_STOPPED', stopReason: 'HTTP_CONTROLLER_LINK_UNVERIFIED', commitLabel: 'perfidx-bench',
  nodes: [{ type: 'UI_ELEMENT' }, { type: 'UI_SOURCE' }, {
    type: 'HTTP', evidenceKey: consumer.evidenceKey, repoId: consumer.repoId,
    method: consumer.httpMethod, pathname: consumer.path, sourceAnchor: consumer.sourceAnchor
  }],
  edges: [{ type: 'UI_TO_SOURCE' }, { type: 'SOURCE_TO_HTTP' }]
}));
const evidence = {
  workspace: { authority: { snapshotSha256: snapshot.snapshotSha256 }, httpConsumers: structuredClone(claims) },
  bridge: { interactionGraphs: graphs }
};

const serializeIndex = index => canonicalJson({ snapshotSha256: index.snapshotSha256,
  byCallsite: [...index.byCallsite.entries()].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0) });

const measure = impl => {
  const start = process.hrtime.bigint();
  const index = buildBackendInteractionIndexWith(impl, evidence, config, snapshot);
  return { ms: elapsed(start), serialized: serializeIndex(index) };
};

console.log(`shape=${shapeName} repeats=${repeats} files=${Object.keys(files).length} scriptBytes=${[...sources.values()].reduce((sum, bytes) => sum + bytes.length, 0)} claims=${claims.length}`);
const samples = { old: [], new: [] };
let referenceSerialized = null;
for (let round = 0; round < repeats; round++) {
  const order = round % 2 === 0 ? [['old', OLD_IMPL], ['new', DEFAULT_BACKEND_IMPL]] : [['new', DEFAULT_BACKEND_IMPL], ['old', OLD_IMPL]];
  for (const [label, impl] of order) {
    const run = measure(impl);
    samples[label].push(run.ms);
    if (referenceSerialized === null) referenceSerialized = run.serialized;
    else if (referenceSerialized !== run.serialized) {
      console.error('EQUALITY BROKEN: runs disagree');
      process.exit(1);
    }
  }
}
const minimum = list => Math.min(...list);
const oldMs = minimum(samples.old);
const newMs = minimum(samples.new);
const matched = JSON.parse(referenceSerialized).byCallsite.filter(([, entry]) => entry.count > 0).length;
const result = { shape: shapeName, scriptBytes: [...sources.values()].reduce((sum, bytes) => sum + bytes.length, 0),
  files: Object.keys(files).length, claims: claims.length, matchedCallsites: matched,
  samples, oldMs, newMs, equality: 'IDENTICAL' };
console.log(JSON.stringify(result, null, 2));
writeFileSync(resolve(import.meta.dirname, '../../.trace/perfidx-bench-results.json'),
  JSON.stringify(result) + '\n', { flag: 'a' });
rmSync(temp, { recursive: true, force: true });