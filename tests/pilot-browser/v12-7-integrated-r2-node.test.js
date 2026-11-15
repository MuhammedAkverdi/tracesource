// Integrated V12.7 R2 - Node/harness gate: the production analysis and the authenticated pilot
// server over a synthetic customer-style bank, judged against construction-time ground truth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markerLine } from './fixtures/integrated-r2-bank.mjs';
import { ACTIONS, FAMILY, PRIVATE_VALUES, end, familyFiles, get, graphFor, newRun, offline, prepareBank, ready, repoState, root, sha, spawnLogged, tailTypes } from './integrated-r2-harness.mjs';

const TABLE_TAIL = ['HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'TABLE'];

test('integrated R2 static composition: exact families, lookalikes, stops and no fabricated ENTITY/TABLE', { timeout: 600000 }, async () => {
  assert.equal(process.platform, 'win32');
  const run = newRun('node');
  const bank = prepareBank(run);
  const { fixture, evidence } = bank;
  assert.equal(evidence.workspace.authority.authorityKind, 'LOCAL_WORKTREE_SNAPSHOT');

  // Every Razor action with a family resolves to exactly its own family chain.
  const familyOf = { historyAction: 'history', searchAction: 'search', attrAction: 'balance', overviewAction: 'overview', archiveAction: 'archive',
    legacyAction: 'legacy', siteB: 'history', mixedAction: 'balance', mismatchAction: 'overview' };
  for (const [id, key] of Object.entries(familyOf)) {
    const graphs = graphFor(evidence, fixture, id);
    assert.equal(graphs.length, 1, id + ' has exactly one static graph');
    const graph = graphs[0];
    assert.equal(graph.level, 'TABLE', id);
    assert.deepEqual(tailTypes(graph), TABLE_TAIL, id + ' direct ADO.NET chain without a fabricated ENTITY');
    const expected = familyFiles(FAMILY[key]);
    const files = graph.nodes.slice(3).map(node => node.file);
    assert.deepEqual(files, [expected.controller, expected.service, expected.repository, expected.repository], id + ' exact family files');
    assert.equal(graph.nodes.at(-1).name, expected.table, id + ' exact table');
    assert.ok(graph.nodes.every(node => node.verificationState === 'CONFIRMED') && graph.edges.every(edge => edge.verificationState === 'CONFIRMED'));
    // Lookalike isolation: no node of this chain belongs to another family's files or table.
    for (const [other, family] of Object.entries(FAMILY)) {
      if (other === key) continue;
      const foreign = familyFiles(family);
      for (const node of graph.nodes.slice(3)) {
        assert.ok(![foreign.controller, foreign.service, foreign.repository].includes(node.file), `${id}: foreign family ${other} file ${node.file}`);
        assert.notEqual(node.name, foreign.table, `${id}: foreign table ${other}`);
      }
    }
  }
  // Static stops keep the proven prefix and the exact reason; nothing downstream is invented.
  const stops = { statementAction: ['HTTP_CONTROLLER_LINK_UNVERIFIED', ['HTTP']], limitsAction: ['DOWNSTREAM_SOURCE_LINK_UNVERIFIED', ['HTTP', 'CONTROLLER']],
    auditAction: ['DYNAMIC_SQL_UNVERIFIED', ['HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']], helpAction: ['HTTP_CONTROLLER_LINK_UNVERIFIED', ['HTTP']],
    entityProbeAction: ['REPOSITORY_ENTITY_UNRESOLVED', ['HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']] };
  for (const [id, [reason, tail]] of Object.entries(stops)) {
    const [graph] = graphFor(evidence, fixture, id);
    assert.equal(graph.level, 'TRACE_STOPPED', id);
    assert.equal(graph.stopReason, reason, id);
    assert.deepEqual(tailTypes(graph), tail, id + ' proven prefix only');
  }
  // Ambiguous / fake persistence targets never confirm a TABLE or ENTITY (no naming heuristic).
  for (const id of ['ambiguousAction', 'fakeAction']) {
    const [graph] = graphFor(evidence, fixture, id);
    assert.equal(graph.level, 'TRACE_STOPPED', id + ' must not reach TABLE');
    assert.ok(!tailTypes(graph).includes('TABLE') && !tailTypes(graph).includes('ENTITY'), id);
    assert.ok(/^[A-Z][A-Z0-9_]+$/u.test(graph.stopReason), id + ' stop reason is a stop code: ' + graph.stopReason);
  }
  // `new Entity()` is not Repository -> Entity proof; and no graph anywhere contains ENTITY.
  for (const graph of evidence.bridge.interactionGraphs) assert.ok(!tailTypes(graph).includes('ENTITY'), 'no guessed ENTITY edge');
  // Local-only elements have no backend graph at all.
  for (const id of ['localPlain', 'localAction']) assert.equal(graphFor(evidence, fixture, id).length, 0, id + ' has no backend graph');
  console.log('INTEGRATED_R2_STATIC families=' + Object.keys(familyOf).length + ' stops=' + Object.keys(stops).length + ' analysisMs=' + Math.round(bank.analysisMs));

  // Privacy: analysis output and evidence carry no seeded value.
  for (const value of PRIVATE_VALUES) {
    assert.ok(!bank.evidenceBytes.includes(Buffer.from(value)), 'evidence privacy ' + value);
    assert.ok(!bank.analysisOutput.includes(value), 'analysis stdout privacy ' + value);
  }

  // Determinism: static identities of the same snapshot are reproduced exactly.
  const secondWork = join(run, 'workspace-second');
  mkdirSync(secondWork);
  writeFileSync(join(secondWork, 'trace-pilot.workspace.json'), readFileSync(join(bank.work, 'trace-pilot.workspace.json')));
  const second = join(secondWork, 'pilot-evidence.json');
  execFileSync(process.execPath, [join(root, 'pilot/runtime/pilot-cli.mjs'), '--config', join(secondWork, 'trace-pilot.workspace.json'), '--output', second],
    { encoding: 'utf8', env: offline, windowsHide: true, timeout: 300000, stdio: 'pipe' });
  const again = JSON.parse(readFileSync(second, 'utf8'));
  assert.equal(again.workspace.authority.snapshotSha256, evidence.workspace.authority.snapshotSha256);
  assert.deepEqual(again.bridge.interactionGraphs, evidence.bridge.interactionGraphs, 'static graphs and trace IDs are deterministic');
  assert.deepEqual(again.workspace.httpConsumers, evidence.workspace.httpConsumers, 'static HTTP consumers are deterministic');

  // Pilot server: A6 callsite classes and exact-callsite backend retrieval.
  const feedless = join(run, 'unused');
  mkdirSync(feedless);
  const token = randomBytes(32).toString('hex');
  const serverLog = join(run, 'server.log');
  const server = spawnLogged(process.execPath, [join(root, 'pilot/runtime/pilot-server.mjs')], { cwd: bank.work,
    env: { ...offline, TRACE_PILOT_EVIDENCE_PATH: join(bank.work, 'pilot-evidence.json'), TRACE_ACCESS_TOKEN: token, TRACE_PORT: '8082' }, windowsHide: true }, serverLog);
  try {
    await ready(() => get(8082, '/__trace/ready', token));
    assert.equal((await get(8082, '/__trace/ready')).status, 401, 'control plane requires the token');
    const network = JSON.parse((await get(8082, '/__trace/network-causality', token)).body);
    assert.equal(network.state, 'READY');
    const js = bank.fixture.files['Web/wwwroot/js/history.js'];
    const sites = network.set.callsites.filter(site => site.file === 'Web/wwwroot/js/history.js');
    const siteAt = marker => sites.find(site => site.breakAt.line === markerLine(js, marker));
    const supported = ['history', 'search', 'balance', 'overview', 'archive', 'legacy', 'siteB', 'statement', 'limits', 'audit', 'entityProbe', 'ambiguous', 'fake', 'help', 'mixed',
      'a7Shared', 'twin', 'repeat', 'bounds', 'background'];
    const unsupported = ['searchBody', 'dynRoute', 'dynMethod', 'control'];
    for (const marker of supported) assert.equal(siteAt(marker)?.support, 'SUPPORTED', 'A6 supports ' + marker);
    for (const marker of unsupported) assert.notEqual(siteAt(marker)?.support, 'SUPPORTED', 'A6 does not support ' + marker);
    // Method/path is not identity: history, siteB and background are three callsites of one route.
    const ids = ['history', 'siteB', 'background'].map(marker => siteAt(marker).callsiteId);
    assert.equal(new Set(ids).size, 3, 'same GET /api/accounts/history, three distinct callsites');
    // Exact retrieval: the static slice of a callsite is anchored at that exact line, or absent.
    const expectedMatches = { history: 1, siteB: 1, search: 1, balance: 1, overview: 1, archive: 1, legacy: 1, statement: 1, limits: 1, audit: 1, help: 1, mixed: 1, a7Shared: 1,
      background: 0 };
    for (const [marker, matches] of Object.entries(expectedMatches)) {
      const response = await get(8082, '/__trace/backend-interaction?callsiteId=' + siteAt(marker).callsiteId, token);
      assert.equal(response.status, 200, marker);
      const body = JSON.parse(response.body);
      assert.equal(body.matchCount, matches, marker + ' static matches');
      for (const candidate of body.candidates) {
        assert.equal(candidate.consumer.sourceAnchor.file, 'Web/wwwroot/js/history.js', marker);
        assert.equal(candidate.consumer.sourceAnchor.line, markerLine(js, marker), marker + ' exact callsite authority');
        assert.equal(candidate.consumer.httpMethod, siteAt(marker).method);
      }
      for (const value of PRIVATE_VALUES) assert.ok(!response.body.includes(value), marker + ' retrieval privacy');
    }
    // Unsupported / unknown callsites: nothing retrievable.
    assert.equal((await get(8082, '/__trace/backend-interaction?callsiteId=' + '0'.repeat(64), token)).status === 200 &&
      JSON.parse((await get(8082, '/__trace/backend-interaction?callsiteId=' + '0'.repeat(64), token)).body).matchCount, 0);
    assert.equal((await get(8082, '/__trace/backend-interaction?callsiteId=' + siteAt('history').callsiteId)).status, 401, 'retrieval requires the token');
    assert.ok(!ACTIONS.localAction, 'ground-truth table never lists local-only actions');
  } finally { await end(server); }
  const serverOutput = readFileSync(serverLog, 'utf8');
  for (const value of [...PRIVATE_VALUES, token]) assert.ok(!serverOutput.includes(value), 'server log privacy');

  // Customer repository is read-only for analysis and server.
  assert.deepEqual(repoState(fixture), bank.before, 'customer repository bytes / HEAD / status / index unchanged');
  writeFileSync(join(run, 'node-summary.json'), JSON.stringify({ schema: 'trace.integrated.r2.node-observation/1', snapshotSha256: evidence.workspace.authority.snapshotSha256,
    analysisMs: bank.analysisMs, evidenceSha256: sha(bank.evidenceBytes), before: bank.before, after: repoState(fixture) }, null, 2));
});
