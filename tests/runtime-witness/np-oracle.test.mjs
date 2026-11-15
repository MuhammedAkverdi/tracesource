import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeTwinCase } from '../bank-twin/twin-metrics.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const corpus = JSON.parse(readFileSync(resolve(root, 'tests/bank-twin-v3/corpus.json'), 'utf8'));
const rawWebActionGt = JSON.parse(readFileSync(resolve(root, 'tests/bank-twin-v3/web-action-gt.json'), 'utf8'));

const caseDef = corpus.cases.find(c => c.id === 'BT2-020');
const gt = rawWebActionGt.cases.find(c => c.caseId === 'BT2-020');
const pathId = path => createHash('sha256').update(path).digest('hex');

const makeStep = (cards = []) => {
  const pId = pathId('/accounts/1/settings');
  return {
    status: 'executed',
    trustedInputDispatched: true,
    type: 'click',
    caseId: 'BT2-020',
    requests: [{ method: 'POST', path: '/accounts/1/settings', pathId: pId, type: 'Document', staticAsset: false }],
    trace: {
      observed: true,
      cards,
      networkCausality: {
        confirmedCount: 1,
        operations: [{ method: 'POST', path: '/accounts/1/settings', pathId: pId, status: 'NETWORK_CAUSALITY_CONFIRMED' }]
      },
      execution: { isSealed: true, rootTrusted: true, runtimeHandlerExecution: 'CONFIRMED' }
    }
  };
};

// ====================================================================
// HAKEM ORACLE TESTLERI (np-oracle.test.mjs)
// Engel N: Native form root kabulu (BT2-020 form POST action)
// Engel P: POST->redirect hop (BT2-020 POST Settings -> 302 -> GET Detail)
// ====================================================================

test('N pozitif kontrat: BT2-020 form POST action (Settings POST) CONTROLLER linkini dogrular', () => {
  assert.equal(gt.role, 'WEB');
  assert.equal(gt.controller, 'Bank.Web.Controllers.AccountsController');
  assert.equal(gt.action, 'Settings');
  assert.equal(gt.httpMethod, 'POST');

  const correctCard = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: gt.role,
    controller: gt.controller,
    action: gt.action,
    httpMethod: gt.httpMethod,
    file: gt.file,
    line: gt.line
  };

  const step = makeStep([correctCard]);
  const r = judgeTwinCase(caseDef, [step], null, rawWebActionGt);
  assert.equal(r.wrongConfirmed, false, 'Dogru POST action kartinda wrongConfirmed false olmalidir');
  assert.ok(r.confirmedLinks.includes('CONTROLLER'), 'CONTROLLER seviyesi onaylanmalidir');
  assert.equal(r.contradictions.length, 0);
});

test('N negatif: kimliksiz veya UNVERIFIED kart CONTROLLER linkini onaylamaz, WRONG=0 kalir', () => {
  const unverifiedCard = {
    type: 'CONTROLLER',
    state: 'UNVERIFIED',
    role: 'WEB'
  };

  const step = makeStep([unverifiedCard]);
  const r = judgeTwinCase(caseDef, [step], null, rawWebActionGt);
  // UNVERIFIED kart çelişki üretmez, fail-closed kalır
  assert.equal(r.wrongConfirmed, false);
  assert.ok(!r.confirmedLinks.includes('CONTROLLER'));
});

test('P pozitif kontrat: POST->redirect vakasinda oracle beklenen karti POST action (Settings), redirect GET degil', () => {
  assert.equal(gt.action, 'Settings');
  assert.equal(gt.httpMethod, 'POST');
  assert.notEqual(gt.action, 'Detail');
  assert.notEqual(gt.httpMethod, 'GET');
});

test('P negatif 1: redirect hedef action\'i (Detail GET) kart olursa -> CONFIRMED_WRONG_CONTROLLER (WRONG=1)', () => {
  const wrongCard = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'WEB',
    controller: 'Bank.Web.Controllers.AccountsController',
    action: 'Detail',       // YANLIS: redirect hedef action'i
    httpMethod: 'GET',      // YANLIS: redirect GET fiili
    file: 'src/Bank.Web/Controllers/AccountsController.cs',
    line: 34
  };

  const step = makeStep([wrongCard]);
  const r = judgeTwinCase(caseDef, [step], null, rawWebActionGt);
  assert.equal(r.wrongConfirmed, true, 'Redirect hedef action kart yapilirsa WRONG sayilmalidir');
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'), 'CONFIRMED_WRONG_CONTROLLER celiskisi uretilmelidir');
  assert.ok(!r.confirmedLinks.includes('CONTROLLER'));
});

test('P negatif 2: yanlis rol (API yerine WEB) kart olursa -> CONFIRMED_WRONG_CONTROLLER (WRONG=1)', () => {
  const wrongRoleCard = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'API',            // YANLIS: WEB yerine API verilmis
    controller: 'Bank.Web.Controllers.AccountsController',
    action: 'Settings',
    httpMethod: 'POST',
    file: 'src/Bank.Web/Controllers/AccountsController.cs'
  };

  const step = makeStep([wrongRoleCard]);
  const r = judgeTwinCase(caseDef, [step], null, rawWebActionGt);
  assert.equal(r.wrongConfirmed, true);
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));
  assert.ok(!r.confirmedLinks.includes('CONTROLLER'));
});
