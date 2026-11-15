// Static portions of the historical bank/product gates. No restore, publish,
// build or WebView2; runtime acceptance remains in the original E2E tests.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createIntegratedBank } from '../pilot-browser/fixtures/integrated-bank.mjs';
import { createHotfix011AspNetMvcBankFixture } from './fixtures/hotfix010-aspnet-mvc.mjs';
const temporary = mkdtempSync(join(tmpdir(), 'trace-pkg-a2-static-'));
after(() => { assert.ok(resolve(temporary).startsWith(join(resolve(tmpdir()), 'trace-pkg-a2-static-'))); rmSync(temporary, { recursive: true, force: true, maxRetries: 5 }); });
function analyze(fixture, name) {
  const work = join(temporary, name); mkdirSync(work);
  const config = join(work, 'config.json'), output = join(work, 'evidence.json');
  writeFileSync(config, JSON.stringify({ version: 1, contracts: [], repositories: [
    { repoId: 'bank', role: 'api', root: fixture.root, expectedCommit: fixture.head, languages: ['csharp', 'javascript'] }
  ] }));
  execFileSync(process.execPath, [resolve('pilot/runtime/pilot-cli.mjs'), '--config', config, '--output', output],
    { windowsHide: true, stdio: 'pipe', timeout: 180000, env: { ...process.env, TRACE_ANALYSIS_CACHE: 'off' } });
  return JSON.parse(readFileSync(output, 'utf8'));
}
test('A2 static integrated bank preserves genuine TABLE and three fail-closed tails without build', () => {
  const fixture = createIntegratedBank(join(temporary, 'integrated'), { backendCases: true, staticStops: true });
  const result = analyze(fixture, 'integrated-analysis');
  const graph = path => result.bridge.interactionGraphs.find(item => item.nodes[2].pathname === path && item.nodes[1].line === (path.endsWith('/history') ? 6 : item.nodes[1].line));
  const history = graph('/api/accounts/history');
  assert.equal(history.level, 'TABLE');
  assert.deepEqual(history.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'TABLE']);
  assert.ok(history.nodes.every(node => node.verificationState === 'CONFIRMED'));
  for (const [path, reason] of [['statement', 'HTTP_CONTROLLER_LINK_UNVERIFIED'], ['limits', 'DOWNSTREAM_SOURCE_LINK_UNVERIFIED'], ['audit', 'DYNAMIC_SQL_UNVERIFIED']]) {
    const stopped = graph('/api/accounts/' + path); assert.equal(stopped.level, 'TRACE_STOPPED'); assert.equal(stopped.stopReason, reason);
  }
});
test('A2 static HOTFIX011 four-project DI chain never upgrades construction to ENTITY/TABLE', () => {
  const fixture = createHotfix011AspNetMvcBankFixture(join(temporary, 'di'));
  const result = analyze(fixture, 'di-analysis');
  const graph = result.bridge.interactionGraphs.find(item => item.nodes[2].pathname === '/api/accounts/history');
  assert.equal(graph.level, 'TRACE_STOPPED'); assert.equal(graph.stopReason, 'REPOSITORY_ENTITY_UNRESOLVED');
  assert.deepEqual(graph.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
  assert.ok(graph.nodes.every(node => node.verificationState === 'CONFIRMED'));
});
