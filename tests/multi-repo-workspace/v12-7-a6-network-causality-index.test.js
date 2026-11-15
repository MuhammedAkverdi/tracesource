import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNetworkCausalityIndex, mergeNetworkCausalityIndexes } from '../../packages/multi-repo-workspace/src/network-causality-index.js';
import { buildNetworkCausalityServedIndex, networkCausalityResponse } from '../../pilot/runtime/pilot-interaction-index.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { a6FixtureSources, a6FixtureText, buildA6NetworkCausalityFixture } from '../../pilot/browser/tests/generate-a6-network-causality.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const snapshot = 'a'.repeat(64);
const source = Buffer.from(`
const button = document.querySelector('button');
button.addEventListener('click', () => {
  fetch('/api/history');
  fetch('/api/history', {method: 'POST'});
  fetch('/api/history');
  fetch('/accounts/123456/history');
  fetch('/api/history?accountId=123456');
  fetch(new Request('/api/history'));
  fetch('/api/history', {method: 'POST', body: 'sensitive'});
  setTimeout(() => fetch('/api/background'), 0);
});
`);

function fixture(bytes = source) {
  const path = 'Web/wwwroot/js/a6.js';
  const index = buildNetworkCausalityIndex({ repoId: 'bank-web', sources: new Map([[path, bytes]]), localSnapshot: { snapshotSha256: snapshot } });
  const authority = { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: snapshot,
    repositories: [{ repositoryId: 'bank-web', files: [{ relativePath: path, contentSha256: sha(bytes) }] }] };
  return { index, evidence: { workspace: { networkCausalityIndex: index, authority } } };
}

test('A6 indexes distinct direct fetch source callsites and preserves static method/path', () => {
  const { index, evidence } = fixture();
  assert.equal(index.state, 'COMPLETE');
  assert.equal(index.callsites.length, 8);
  assert.equal(index.callsites.filter(item => item.support === 'SUPPORTED').length, 4);
  assert.equal(index.callsites.filter(item => item.method === 'GET').length, 3);
  assert.equal(index.callsites.filter(item => item.method === 'POST').length, 1);
  assert.equal(new Set(index.callsites.map(item => item.callsiteId)).size, 8);
  assert.ok(index.callsites.filter(item => item.support === 'SUPPORTED').every(item => item.path.startsWith('/api/')));
  const served = buildNetworkCausalityServedIndex(evidence);
  assert.equal(served.state, 'READY', served.reason);
  assert.equal(JSON.parse(networkCausalityResponse(served).body).setSha256, served.setSha256);
});

test('A6 rejects forged, stale and incomplete set identities', () => {
  const { index, evidence } = fixture();
  evidence.workspace.authority.snapshotSha256 = 'b'.repeat(64);
  assert.equal(buildNetworkCausalityServedIndex(evidence).reason, 'NETWORK_CAUSALITY_IDENTITY_CONFLICT');
  evidence.workspace.authority.snapshotSha256 = snapshot;
  const edited = structuredClone(index);
  edited.callsites[0].method = 'DELETE';
  evidence.workspace.networkCausalityIndex = edited;
  assert.equal(buildNetworkCausalityServedIndex(evidence).state, 'REJECTED');
  const removedFile = structuredClone(index);
  removedFile.files = [];
  evidence.workspace.networkCausalityIndex = removedFile;
  assert.equal(buildNetworkCausalityServedIndex(evidence).state, 'REJECTED');
});

test('A6 is deterministic and source byte or limit changes cannot reuse callsite identity', () => {
  const first = fixture().index;
  assert.deepEqual(first, fixture().index);
  const changed = fixture(Buffer.from(source.toString().replace("fetch('/api/history');", "fetch('/api/statement');"))).index;
  assert.notDeepEqual(first.callsites.map(item => item.callsiteId), changed.callsites.map(item => item.callsiteId));
  assert.equal(mergeNetworkCausalityIndexes([first]).callsites.length, first.callsites.length);
});

test('A6 committed fixture set is current and independent of checkout line endings', () => {
  const committed = readFileSync(new URL('../../pilot/browser/tests/fixtures/v127-a6/a6-network-causality.json', import.meta.url), 'utf8')
    .replace(/\r\n?/gu, '\n');
  const lf = a6FixtureSources(file => a6FixtureText(file).replace(/\r\n?/gu, '\n'));
  const crlf = a6FixtureSources(file => a6FixtureText(file).replace(/\r\n?/gu, '\n').replace(/\n/gu, '\r\n'));
  assert.equal(buildA6NetworkCausalityFixture(lf), committed, 'A6_FIXTURE_SET_STALE');
  assert.equal(buildA6NetworkCausalityFixture(crlf), committed, 'CRLF materialization changed the analyzed identity');
  const served = JSON.parse(committed).set.files;
  for (const [path, bytes] of lf) {
    assert.equal(served.find(item => item.file === path).servedSha256, sha(bytes));
    assert.ok(!bytes.includes(0x0d), `${path} is served with LF only`);
  }
});

test('A6 optional calls and lexical registry shadowing cannot become static callsite authority', () => {
  const optional = fixture(Buffer.from("fetch?.('/api/history');")).index;
  assert.equal(optional.callsites.length, 1);
  assert.equal(optional.callsites[0].support, 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED');
  for (const imported of ["import window from './other.js';", "import {fake as window} from './other.js';", "import * as globalThis from './other.js';"]) {
    const importedIndex = fixture(Buffer.from(imported + " fetch('/api/history');")).index;
    assert.equal(importedIndex.callsites[0].support, 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED');
    assert.ok(importedIndex.files[0].flags.includes('FILE_RESERVED_BINDING'));
  }
  const sources = new Map([
    ['Web/wwwroot/js/shadow.js', Buffer.from('const window = { top: null, __traceEventRegistryV2: {} };')],
    ['Web/wwwroot/js/consumer.js', Buffer.from("fetch('/api/history');")]
  ]);
  const index = buildNetworkCausalityIndex({ repoId: 'bank-web', sources, localSnapshot: { snapshotSha256: snapshot } });
  assert.equal(index.callsites[0].support, 'UNVERIFIED_NETWORK_CALLSITE_REQUIRED');
  assert.ok(index.files.every(file => file.flags.includes('FILE_RESERVED_BINDING')));
  sources.set('Web/wwwroot/js/shadow.js', Buffer.from('(function(window) { window.library = true; })(this);'));
  const localBinding = buildNetworkCausalityIndex({ repoId: 'bank-web', sources, localSnapshot: { snapshotSha256: snapshot } });
  assert.equal(localBinding.callsites[0].support, 'SUPPORTED', 'a different script local parameter has no global lexical authority');
});
