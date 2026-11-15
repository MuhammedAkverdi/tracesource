// gate-run -> node tests/fixtures/observe-hybrid-byte-equality.mjs <base-sha> [fresh-output]
// Compare the original implementation with one prepared session, using identical inputs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareHybridObserveAnalysis, runHybridObserveAnalysis } from '../../packages/cli/src/trace-map/observe-chain.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const base = process.argv[2];
assert.match(base || '', /^[a-f0-9]{7,40}$/i, 'an explicit baseline commit is required');
const baselineSha = execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`], {
  cwd: root, encoding: 'utf8', windowsHide: true
}).trim();
const output = resolve(process.argv[3] || join(root, '.trace', `observe-byte-${randomUUID()}`));
assert.equal(existsSync(output), false, 'fresh comparison output required');
mkdirSync(output, { recursive: true });

// Keep relative imports/import.meta.url identical to the production module; never overwrite a file.
const baselineModule = join(root, 'packages/cli/src/trace-map', `.observe-byte-${randomUUID()}.js`);
let ownsBaselineModule = false;
try {
  writeFileSync(baselineModule, execFileSync('git', [
    'show', `${baselineSha}:packages/cli/src/trace-map/observe-chain.js`
  ], { cwd: root, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }), { flag: 'wx' });
  ownsBaselineModule = true;
  const { runHybridObserveAnalysis: originalRun } = await import(pathToFileURL(baselineModule).href);
  const repo = join(root, 'tests/observe-app');
  const preparedStatic = prepareHybridObserveAnalysis({ repo, out: join(output, 'prepare') });
  const traceId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const parent = 'bbbbbbbbbbbbbbbb';
  const spans = [
    { traceId, spanId: 'cccccccccccccccc', parentSpanId: parent, kind: 'SERVER', serviceName: 'ObserveBank.Web', httpMethod: 'POST', urlPath: '/Banking/Transfer', httpRoute: 'Banking/Transfer' },
    { traceId, spanId: 'dddddddddddddddd', parentSpanId: 'cccccccccccccccc', kind: 'CLIENT', serviceName: 'ObserveBank.Web', httpMethod: 'POST', urlFull: 'http://127.0.0.1:5192/api/bank/transfers' },
    { traceId, spanId: 'eeeeeeeeeeeeeeee', parentSpanId: 'dddddddddddddddd', kind: 'SERVER', serviceName: 'ObserveBank.Api', httpMethod: 'POST', urlPath: '/api/bank/transfers', httpRoute: 'api/bank/transfers' },
    { traceId, spanId: 'ffffffffffffffff', parentSpanId: 'eeeeeeeeeeeeeeee', kind: 'CLIENT', dbSystem: 'sqlite', dbStatement: 'UPDATE "Accounts" SET "Balance" = @p0' },
    { traceId, spanId: '1111111111111111', parentSpanId: parent, kind: 'SERVER', serviceName: 'ObserveBank.Web', httpMethod: 'GET', urlPath: '/Banking/Balance', httpRoute: 'Banking/Balance' },
    { traceId, spanId: '2222222222222222', parentSpanId: '1111111111111111', kind: 'CLIENT', dbSystem: 'sqlite', dbStatement: 'SELECT "Id" FROM "Accounts"' }
  ];
  const clicks = [
    { selector: '#btn-transfer', interaction: 'click', method: 'POST', url: '/Banking/Transfer', traceparent: `00-${traceId}-${parent}-01` },
    { selector: '#not-discovered', interaction: 'click', method: 'POST', url: '/Banking/Transfer', traceparent: `00-${traceId}-${parent}-01` },
    { selector: '#btn-balance', interaction: 'click', networkCandidates: [] }
  ];
  const multi = {
    selector: '#btn-transfer', interaction: 'click', networkCandidates: [
      { method: 'GET', url: '/Banking/Balance', traceparent: `00-${traceId}-${parent}-01` },
      { method: 'POST', url: '/Banking/Transfer', traceparent: `00-${traceId}-${parent}-01` }
    ]
  };
  clicks.push(multi, { ...multi, hasConcurrentClicks: true });
  let cases = 0;
  for (const [index, click] of clicks.entries()) {
    const beforeOut = join(output, `before-${index}`);
    const afterOut = join(output, `after-${index}`);
    const input = { repo, spansInput: spans, clicksInput: [click] };
    const before = originalRun({ ...input, out: beforeOut });
    const after = runHybridObserveAnalysis({ ...input, out: afterOut, preparedStatic });
    assert.deepEqual(readFileSync(join(afterOut, 'hybrid-zincirler.json')), readFileSync(join(beforeOut, 'hybrid-zincirler.json')));
    assert.deepEqual(after.liveCases, before.liveCases);
    assert.deepEqual(after.buildLiveCase(click, 1), before.buildLiveCase(click, 1));
    assert.equal(after.buildLiveCase(click, 1).observedBound, index !== 2 && index !== 4);
    if (index === 3) {
      assert.equal(after.buildLiveCase(click, 1).mainRequest, 'POST /Banking/Transfer');
      assert.equal(after.buildLiveCase(click, 1).sideRequests.length, 1);
    }
    cases += after.cases.length;
  }
  const result = { baselineSha, runs: clicks.length, cases, hybridByteDiff: 0, liveCaseDiff: 0 };
  writeFileSync(join(output, 'comparison.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally {
  if (ownsBaselineModule) unlinkSync(baselineModule);
}
