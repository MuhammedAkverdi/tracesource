import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function loadBackground(fetchImplementation) {
  const source = readFileSync(resolve(import.meta.dirname, '../../background.js'), 'utf8')
    .replace(/import\.meta\.env/gu, '{}')
    .replace(/import\.meta/gu, '{}');
  let listener;
  const chrome = {
    runtime: {
      id: 'trace-test-extension',
      onMessage: { addListener(value) { listener = value; } }
    }
  };
  new Function('chrome', 'fetch', 'crypto', 'TextDecoder', 'URL', 'Uint8Array', source)(
    chrome, fetchImplementation, webcrypto, TextDecoder, URL, Uint8Array
  );
  return { listener, chrome };
}

function send(listener, chrome, message) {
  return new Promise((resolveResponse, reject) => {
    const pending = listener(message, {
      id: chrome.runtime.id,
      url: `chrome-extension://${chrome.runtime.id}/panel.html`
    }, resolveResponse);
    if (pending !== true) reject(new Error('background listener did not retain response channel'));
  });
}

test('background hashes the exact artifact response bytes it parses', async () => {
  const origin = 'http://127.0.0.1:5174';
  const token = 'a'.repeat(64);
  const commitHash = 'b'.repeat(40);
  const javaIndex = { git: { commitHash, isClean: true }, records: [] };
  const javaBytes = Buffer.from(JSON.stringify(javaIndex), 'utf8');
  const manifest = {
    version: 1,
    buildId: 'c'.repeat(64),
    git: { commitHash, isClean: true, evidenceLevel: 'CONFIRMED' },
    provenance: { version: 1, javaIndexSha256: createHash('sha256').update(javaBytes).digest('hex') },
    mappings: [],
    edges: []
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const requests = [];
  const background = loadBackground(async (url, options) => {
    requests.push({ url, token: options.headers['X-Trace-Token'] });
    if (url.endsWith('/manifest.json')) return new Response(manifestBytes);
    if (url.endsWith('/java-index.json')) return new Response(javaBytes);
    return new Response('', { status: 404 });
  });
  const response = await send(background.listener, background.chrome, {
    type: 'TRACE_FETCH_EVIDENCE', origin, token
  });

  assert.equal(response.success, true, JSON.stringify(response));
  assert.deepEqual(response.artifactIntegrity, {
    manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
    javaIndexSha256: createHash('sha256').update(javaBytes).digest('hex')
  });
  assert.equal(response.manifest.buildId, manifest.buildId);
  assert.equal(response.javaIndex.git.commitHash, commitHash);
  assert.equal(requests.every((request) => request.token === token), true);
  assert.equal(JSON.stringify(response).includes(token), false);
});

// BANK HOTFIX 009: pilot evidence is queried per exact traceId; the whole-evidence
// authority checks run on the local server (see bank-hotfix-009 suite).
const traceId = '1'.repeat(64);
function slice(graphs, { matchCount = graphs.length, id = traceId } = {}) {
  return { schemaVersion: 'trace.pilot.interaction-slice/1', traceId: id, evidenceSha256: '9'.repeat(64), matchCount,
    pilotEvidence: { schemaVersion: 'trace.real-bank-pilot/1', bridge: { bindings: [], interactionGraphs: graphs } } };
}
function graph(id = traceId) {
  return { traceId: id, buildIdentity: '2'.repeat(64), level: 'TRACE_STOPPED', stopReason: 'HTTP_CONTROLLER_LINK_UNVERIFIED',
    nodes: [{ type: 'UI_ELEMENT', verificationState: 'CONFIRMED' }, { type: 'UI_SOURCE', verificationState: 'CONFIRMED' }, { type: 'HTTP', method: 'GET', pathname: '/api/accounts', verificationState: 'CONFIRMED' }],
    edges: [{ type: 'MAPS_TO', verificationState: 'CONFIRMED' }, { type: 'CALLS', verificationState: 'CONFIRMED' }] };
}

test('background fetches only the bounded interaction slice from the fixed local pilot endpoint', async () => {
  const token = 'd'.repeat(64);
  const bytes = Buffer.from(JSON.stringify(slice([graph()])), 'utf8');
  const requests = [];
  const background = loadBackground(async (url, options) => {
    requests.push({ url, token: options.headers['X-Trace-Token'] });
    return new Response(bytes);
  });
  const response = await send(background.listener, background.chrome, {
    type: 'TRACE_FETCH_PILOT_EVIDENCE', token, traceId
  });

  assert.equal(response.success, true, JSON.stringify(response));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `http://127.0.0.1:8082/__trace/pilot-interaction?traceId=${traceId}`);
  assert.equal(requests.some(request => request.url.includes('pilot-evidence.json')), false, 'full evidence is never requested');
  assert.equal(requests[0].token, token);
  assert.equal(response.artifactIntegrity.interactionResponseSha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(response.artifactIntegrity.pilotEvidenceSha256, '9'.repeat(64));
  assert.equal(response.pilotEvidence.bridge.interactionGraphs[0].traceId, traceId);
  assert.equal(JSON.stringify(response).includes(token), false);
});

test('background rejects a missing/invalid traceId before any request', async () => {
  for (const bad of [undefined, null, '', 'A'.repeat(64), '1'.repeat(63), `${'1'.repeat(64)}&x=1`]) {
    let requested = 0;
    const background = loadBackground(async () => { requested++; return new Response('{}'); });
    const response = await send(background.listener, background.chrome, { type: 'TRACE_FETCH_PILOT_EVIDENCE', token: 'd'.repeat(64), traceId: bad });
    assert.equal(response.success, false); assert.notEqual(response.unavailable, true);
    assert.equal(requested, 0, String(bad));
  }
});

test('background rejects malformed or unrelated interaction slices without marking them unavailable', async () => {
  const cases = [
    ['not a slice', { schemaVersion: 'trace.real-bank-pilot/1', workspace: {}, bridge: { bindings: [{}] } }],
    ['other traceId echoed', slice([graph('3'.repeat(64))], { id: '3'.repeat(64) })],
    ['unrelated graph returned', slice([graph('3'.repeat(64))])],
    ['count mismatch', slice([graph()], { matchCount: 0 })],
    ['more than two items', slice([graph(), graph(), graph()])],
    ['unverified node', slice([{ ...graph(), nodes: graph().nodes.map((node, i) => i === 2 ? { ...node, verificationState: 'UNVERIFIED' } : node) }])],
    ['bindings smuggled with graphs', { ...slice([graph()]), pilotEvidence: { schemaVersion: 'trace.real-bank-pilot/1', bridge: { bindings: [{}], interactionGraphs: [graph()] } } }],
    ['oversized string', slice([{ ...graph(), stopReason: 'x'.repeat(5000) }])]
  ];
  for (const [label, payload] of cases) {
    const background = loadBackground(async () => new Response(JSON.stringify(payload)));
    const response = await send(background.listener, background.chrome, { type: 'TRACE_FETCH_PILOT_EVIDENCE', token: 'e'.repeat(64), traceId });
    assert.equal(response.success, false, label);
    assert.notEqual(response.unavailable, true, label);
  }
});

test('background keeps the 5 MiB ingestion cap for the interaction response', async () => {
  const oversized = Buffer.alloc(5 * 1024 * 1024 + 1, 0x20);
  for (const withLength of [true, false]) {
    const background = loadBackground(async () => new Response(oversized, withLength ? { headers: { 'content-length': String(oversized.length) } } : {}));
    const response = await send(background.listener, background.chrome, { type: 'TRACE_FETCH_PILOT_EVIDENCE', token: 'e'.repeat(64), traceId });
    assert.equal(response.success, false); assert.equal(response.error, 'EVIDENCE_TOO_LARGE');
  }
});

test('HOTFIX003 changed/missing snapshot response stops panel resolution', async () => {
  for (const reason of ['SOURCE_CHANGED_AFTER_SNAPSHOT', 'SOURCE_MISSING_AFTER_SNAPSHOT', 'SOURCE_OUTSIDE_REPOSITORY_AUTHORITY',
    'PILOT_EVIDENCE_REJECTED', 'PILOT_INTERACTION_RESPONSE_TOO_LARGE']) {
    const background = loadBackground(async () => new Response(JSON.stringify({ state: 'TRACE_STOPPED', reason }), { status: 409 }));
    const response = await send(background.listener, background.chrome, { type: 'TRACE_FETCH_PILOT_EVIDENCE', token: '4'.repeat(64), traceId });
    assert.equal(response.success, false); assert.equal(response.error, reason); assert.notEqual(response.unavailable, true);
  }
  const forged = loadBackground(async () => new Response(JSON.stringify({ state: 'TRACE_STOPPED', reason: 'ANYTHING_ELSE' }), { status: 409 }));
  assert.equal((await send(forged.listener, forged.chrome, { type: 'TRACE_FETCH_PILOT_EVIDENCE', token: '4'.repeat(64), traceId })).error, 'PILOT_FORGED_AUTHORITY');
});
