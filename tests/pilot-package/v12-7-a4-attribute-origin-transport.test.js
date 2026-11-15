// V12.7-A4: the attribute origin index travels
//   snapshot sources -> pilot-cli analysis -> pilot evidence (aggregate hash)
//   -> pilot-server whole-index validation against the A3 index
//   -> GET /__trace/attribute-origins with a SHA-256 receipt bound to the A3 set,
// with the same token and pinned-authority re-proof as /__trace/template-origins.
// A missing, extra, reordered, relabelled or respanned record rejects the WHOLE
// index: a partial set could hide a duplicate, an injection-capable candidate or
// an unsupported expression form.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import {
  attributeOriginsResponse, buildAttributeOriginServedIndex, buildTemplateOriginServedIndex, EMPTY_ATTRIBUTE_ORIGIN_INDEX
} from '../../pilot/runtime/pilot-interaction-index.mjs';
import { a4FixtureSources } from '../../pilot/browser/tests/generate-a4-attribute-origins.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const temporary = mkdtempSync(join(tmpdir(), 'trace-v12-7-a4-transport-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const FILES = Object.fromEntries([...a4FixtureSources()].map(([file, bytes]) => [file, bytes.toString('utf8')]));

function fixtureRepository(name, files) {
  const repo = join(temporary, name);
  mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  return { repo, git };
}

function analyze(name, files) {
  const fixture = fixtureRepository(name, files);
  const workspace = join(temporary, name + '-workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'trace-pilot.workspace.json'), JSON.stringify({ version: 1, contracts: [],
    repositories: [{ repoId: 'bank-web', role: 'frontend', root: fixture.repo, expectedCommit: fixture.git('rev-parse', 'HEAD'), languages: ['javascript'] }] }));
  execFileSync(process.execPath, [join(productRoot, 'pilot/runtime/pilot-cli.mjs'), '--config', join(workspace, 'trace-pilot.workspace.json'),
    '--output', join(workspace, 'pilot-evidence.json')], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
  return { ...fixture, workspace, evidence: JSON.parse(readFileSync(join(workspace, 'pilot-evidence.json'), 'utf8')) };
}

const main = analyze('bank-web', FILES);
const attributeIndex = main.evidence.workspace.attributeOriginIndex;

function startServer(workspace) {
  const token = randomBytes(32).toString('hex');
  const port = 20500 + Math.floor(Math.random() * 700);
  const child = spawn(process.execPath, [join(productRoot, 'pilot/runtime/pilot-server.mjs')], { cwd: workspace, windowsHide: true, stdio: 'pipe',
    env: { ...process.env, TRACE_PILOT_EVIDENCE_PATH: join(workspace, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: String(port) } });
  const get = (path, withToken = true) => new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path, headers: withToken ? { 'X-Trace-Token': token } : {} }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
  });
  const ready = async () => {
    let answer = null;
    for (let attempt = 0; attempt < 100 && answer?.status !== 200; attempt++) {
      await new Promise(resolveWait => setTimeout(resolveWait, 150));
      answer = await get('/__trace/ready').catch(() => null);
    }
    return answer;
  };
  return { child, get, ready };
}

test('A4 T1: the analysis writes the attribute origin index, one record per A3 candidate, under the aggregate hash', () => {
  assert.equal(attributeIndex.schemaVersion, 'trace.pilot.attribute-origin-index/1');
  assert.equal(attributeIndex.grammarVersion, 'trace.a4.attribute-grammar/1');
  const templates = main.evidence.workspace.templateOriginIndex.candidates.map(item => item.candidateId).sort();
  assert.deepEqual(attributeIndex.candidates.map(item => item.candidateId), templates);
  assert.equal(attributeIndex.counts.injectionCandidates, 1);
  assert.deepEqual(attributeIndex.guards.map(item => item.reason), ['ATTRIBUTE_DICTIONARY_PRODUCER']);
  const { aggregateSha256, ...payload } = main.evidence.workspace;
  assert.match(aggregateSha256, /^[a-f0-9]{64}$/u);
  assert.ok(Object.hasOwn(payload, 'attributeOriginIndex'));
});

test('A4 T2: server status, token, receipt bound to the A3 set, byte-exact projection', async () => {
  const server = startServer(main.workspace);
  try {
    assert.equal((await server.ready())?.status, 200);
    const status = JSON.parse(readFileSync(join(main.workspace, 'pilot-server-startup-status.json'), 'utf8'));
    assert.equal(status.attributeOrigins.state, 'READY');
    assert.equal(status.attributeOrigins.candidates, attributeIndex.candidates.length);
    assert.equal((await server.get('/__trace/attribute-origins', false)).status, 401, 'no token, no set');
    const response = await server.get('/__trace/attribute-origins');
    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    const rawSet = response.body.slice(response.body.indexOf('"set":') + '"set":'.length, response.body.indexOf(',"setSha256":'));
    assert.equal(sha(rawSet), body.setSha256, 'receipt: hash of the exact bytes served');
    assert.equal(body.setSha256, status.attributeOrigins.setSha256);
    assert.equal(body.set.templateSetSha256, status.templateOrigins.setSha256, 'bound to the A3 set served by the same server');
    assert.equal(body.set.snapshotSha256, main.evidence.workspace.authority.snapshotSha256);
    const templates = buildTemplateOriginServedIndex(main.evidence, (repoId,file)=>Buffer.from(FILES[file]));
    assert.equal(response.body, attributeOriginsResponse(buildAttributeOriginServedIndex(main.evidence, templates)).body, 'projection is a pure function of the evidence');
    for (const value of ['TR330006100519786457841326', 'CUST-SECRET-9921', 'history-action', 'C:\\', '/Users/']) assert.ok(!response.body.includes(value), value);
  } finally {
    server.child.kill();
  }
});

test('A4 T3: one forged, missing, extra, respanned or relabelled record rejects the whole index', () => {
  const clone = () => structuredClone(main.evidence);
  const reject = (name, mutate, reason) => {
    const evidence = clone();
    mutate(evidence.workspace.attributeOriginIndex, evidence.workspace);
    const served = buildAttributeOriginServedIndex(evidence, buildTemplateOriginServedIndex(evidence, (repoId,file)=>Buffer.from(FILES[file])));
    assert.deepEqual([served.state, served.reason, served.setJson], ['REJECTED', reason, null], name);
    assert.match(attributeOriginsResponse(served).body, /"state":"REJECTED"/u, name);
  };
  const templates = new Map(main.evidence.workspace.templateOriginIndex.candidates.map(item => [item.candidateId, item]));
  const withAttributes = index => {
    // Candidate hashes include the synthetic snapshot: ordering varies between runs.
    // Exercise an anchorable dynamic candidate, never a TRANSFORM/PARSER_REPAIR record.
    const record = index.candidates.find(item => templates.get(item.candidateId)?.candidateClass === 'DYNAMIC_ATTRIBUTE' &&
      item.attributes.some(attribute => attribute.syntax === 'RAZOR_MEMBER'));
    assert.ok(record, 'fixture has an anchorable dynamic attribute candidate');
    return record;
  };
  const duplicate = index => index.candidates.find(item => item.attributes.some(attribute => attribute.occurrences === 2));
  reject('record removed', item => { item.candidates.splice(0, 1); }, 'ATTRIBUTE_ORIGIN_CANDIDATE_SET_MISMATCH');
  reject('record for an unknown candidate', item => { item.candidates[0].candidateId = sha('invented'); }, 'ATTRIBUTE_ORIGIN_CANDIDATE_SET_MISMATCH');
  reject('records reordered', item => { item.candidates.reverse(); }, 'ATTRIBUTE_ORIGIN_CANDIDATE_SET_MISMATCH');
  reject('candidate set digest forged', item => { item.candidateSetSha256 = sha('other'); }, 'ATTRIBUTE_ORIGIN_CANDIDATE_SET_MISMATCH');
  reject('duplicate twin dropped', item => { const record = duplicate(item); record.attributes.splice(record.attributes.findIndex(a => a.occurrences === 2), 1); },
    'ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED');
  reject('span moved outside the start tag', item => { withAttributes(item).attributes[0].start = { line: 999, column: 0 }; }, 'ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED');
  reject('unknown syntax class', item => { withAttributes(item).attributes[0].syntax = 'GUESSED'; }, 'ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED');
  reject('injection flag cleared by a changed flag grammar', item => { item.candidates[0].flags = 99; }, 'ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED');
  reject('attribute name A3 does not have', item => {
    const record = withAttributes(item);
    record.attributes[0].name = 'data-forged';
  }, 'ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED');
  reject('dynamic candidate relabelled as all-literal', item => {
    const record = withAttributes(item);
    for (const attribute of record.attributes) attribute.syntax = 'LITERAL';
  }, 'ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED');
  reject('extra field (page-style path)', item => { item.candidates[0].sourcePath = 'C:\\bank\\View.cshtml'; }, 'ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED');
  reject('stale snapshot authority', (item, workspace) => {
    workspace.authority.repositories[0].files.find(file => file.relativePath === 'Web/Views/Account/Attributes.cshtml').contentSha256 = sha('changed');
  }, 'ATTRIBUTE_ORIGIN_TEMPLATE_SET_UNAVAILABLE');
  reject('rejected A3 index, no A4 index', (item, workspace) => { workspace.templateOriginIndex.emissionModelVersion = 'x'; }, 'ATTRIBUTE_ORIGIN_TEMPLATE_SET_UNAVAILABLE');
  reject('guard with an unknown reason', item => { item.guards.push({ repoId: 'bank-web', file: 'Web/Models/AttributesModel.cs', reason: 'X' }); }, 'ATTRIBUTE_ORIGIN_GUARD_MALFORMED');
  reject('schema change', item => { item.grammarVersion = 'trace.a4.attribute-grammar/0'; }, 'ATTRIBUTE_ORIGIN_INDEX_MALFORMED');
  const absent = clone();
  delete absent.workspace.attributeOriginIndex;
  assert.equal(buildAttributeOriginServedIndex(absent, buildTemplateOriginServedIndex(absent)), EMPTY_ATTRIBUTE_ORIGIN_INDEX, 'pre-A4 evidence: ABSENT, never an empty READY set');
  assert.match(attributeOriginsResponse(EMPTY_ATTRIBUTE_ORIGIN_INDEX).body, /"state":"ABSENT"/u);
});

test('A4 T3b: TRANSFORM attribute-name mutations remain outside the A3 confirmation class',()=>{
  const evidence=structuredClone(main.evidence);
  const template=evidence.workspace.templateOriginIndex.candidates.find(c=>c.candidateClass==='TRANSFORM' &&
    evidence.workspace.attributeOriginIndex.candidates.some(r=>r.candidateId===c.candidateId && r.attributes.some(a=>a.syntax==='RAZOR_MEMBER')));
  assert.ok(template);
  assert.ok(template.details.includes('TAG_HELPER_ATTRIBUTE'), 'the dynamic helper stays TRANSFORM after the literal identity extension');
  assert.equal(template.details.includes('TAG_HELPER_IDENTITY_PRESERVED'), false, 'no closed identity claim for a dynamic source attribute');
  const record=evidence.workspace.attributeOriginIndex.candidates.find(r=>r.candidateId===template.candidateId);
  assert.equal(record.flags & 4, 4, 'the A4 helper veto survives source-name mutations');
  record.attributes[0].name='data-forged';
  assert.equal(template.reason,'UNVERIFIED_TEMPLATE_TRANSFORM');
  const served=buildAttributeOriginServedIndex(evidence,buildTemplateOriginServedIndex(evidence,(repoId,file)=>Buffer.from(FILES[file])));
  assert.equal(served.state,'READY');
});

test('A4 T4: source drift answers 409 and the customer repository is never mutated', async () => {
  const before = { head: main.git('rev-parse', 'HEAD'), status: main.git('status', '--porcelain=v1', '--untracked-files=all'),
    files: Object.keys(FILES).map(file => sha(readFileSync(join(main.repo, file)))).join(',') };
  const server = startServer(main.workspace);
  try {
    assert.equal((await server.ready())?.status, 200);
    assert.equal((await server.get('/__trace/attribute-origins')).status, 200);
    const after = { head: main.git('rev-parse', 'HEAD'), status: main.git('status', '--porcelain=v1', '--untracked-files=all'),
      files: Object.keys(FILES).map(file => sha(readFileSync(join(main.repo, file)))).join(',') };
    assert.deepEqual(after, before, 'repository unchanged by analysis and serving');
    const view = join(main.repo, 'Web/Views/Shared/_Badge.cshtml');
    const original = readFileSync(view);
    writeFileSync(view, '<span class="badge-target" data-badge="@Model.Other">Badge</span>\n');
    try {
      const drift = await server.get('/__trace/attribute-origins');
      assert.equal(drift.status, 409);
      assert.equal(JSON.parse(drift.body).reason, 'SOURCE_CHANGED_AFTER_SNAPSHOT');
    } finally {
      writeFileSync(view, original);
    }
  } finally {
    server.child.kill();
  }
});
