import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  judgeTwinCase,
  aggregateTwinScore,
} from './twin-metrics.mjs';

const pathId = path => createHash('sha256').update(Buffer.from(path, 'utf8')).digest('hex');

const corpusV3 = JSON.parse(readFileSync('tests/bank-twin-v3/corpus.json', 'utf8'));
const webActionGt = JSON.parse(readFileSync('tests/bank-twin-v3/web-action-gt.json', 'utf8'));
const caseV3ById = id => corpusV3.cases.find(c => c.id === id);

const rowsV3 = () => corpusV3.cases.map(c => ({
  caseId: c.id,
  category: c.category,
  executionStatus: 'EXECUTED',
  groundTruth: { backendExpected: c.expectedEndpoint !== 'YEREL_UI', local: c.expectedEndpoint === 'YEREL_UI', endpointMatch: true, beyondGT: [], intentCheckPassed: true, expectedDepth: c.chainDepth },
  confirmedLinks: ['UI'],
  deepestConfirmedLink: 'UI',
  firstStop: { engine: 'A3', code: 'UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5' },
  wrongConfirmed: false,
}));

const step = (requests = [], cards = []) => ({
  type: 'click',
  status: 'executed',
  trustedInputDispatched: true,
  clickObservationValid: true,
  observedTrustedClicks: 1,
  infrastructure: [],
  requests,
  trace: {
    observed: true,
    status: 'OBSERVED_CONFIRMED',
    panelLiveInteraction: 'CONFIRMED',
    cards,
  },
});

const makeBackendStep = (caseId, method, path, cards = []) => {
  const pId = pathId(path);
  const s = step([{ method, path, pathId: pId, type: 'Document', staticAsset: false }], cards);
  s.caseId = caseId;
  s.trace.networkCausality = { confirmedCount: 1, operations: [{ method, path, pathId: pId, status: 'NETWORK_CAUSALITY_CONFIRMED' }] };
  return s;
};

// ---------------------------------------------------------------------------
// 1) Sürücü kaynak kodu (Driver.cs) CONTROLLER köprü ve alan kontrolleri
// ---------------------------------------------------------------------------
test('Driver.cs maintains CONTROLLER card identity extraction and fail-closed null preservation', () => {
  const source = readFileSync('tests/bank-twin/score-driver/Driver.cs', 'utf8');

  // CONTROLLER extraction check
  assert.ok(source.includes('ExtractEvidenceCards'), 'ExtractEvidenceCards helper must exist');
  assert.ok(source.includes('cardKind == "CONTROLLER" && cardState == "CONFIRMED"'), 'Must handle confirmed CONTROLLER cards');

  // Exact identity keys matching product EvidenceCard.Controller schema
  for (const key of ['role', 'controller', 'action', 'httpMethod', 'file']) {
    assert.ok(source.includes(`"${key}"`), `Driver must extract key: ${key}`);
  }

  // Fail-closed rule: absent fields must remain null (no fabrication)
  assert.ok(source.includes('fields[key] = null;'), 'Absent identity fields must default to null');

  // Strict schema: alternative and obsolete keys (Source/Node, method/controllerType/actionName, line/identity)
  // must NOT be searched or extracted in the CONTROLLER branch of ExtractEvidenceCards
  const controllerSection = source.slice(
    source.indexOf('cardKind == "CONTROLLER" && cardState == "CONFIRMED"'),
    source.indexOf('private static string? OpaqueFactId')
  );
  for (const alt of ['"controllerType"', '"actionName"', '"method"', '"Source"', '"Node"', '"line"', '"identity"']) {
    assert.ok(!controllerSection.includes(alt), `ExtractEvidenceCards CONTROLLER branch must NOT contain alternative/obsolete key ${alt}`);
  }

  // Existing anchors must be preserved
  assert.ok(source.includes('expectedInteractionId'), 'expectedInteractionId anchor preserved');
  assert.ok(source.includes('"sourceSha256", "snapshotSha256", "subject"'), 'UI_SOURCE metadata anchor preserved');
  assert.ok(source.includes('NativeSubmitObservation'), 'NativeSubmitObservation anchor preserved');
});

// ---------------------------------------------------------------------------
// 2) Sürücü segment raporu ve twin-metrics entegrasyon testleri
//    (a) Tam kimlikli kart -> rapora geçer, twin-metrics CONTROLLER sayar
// ---------------------------------------------------------------------------
test('driver-controller (a): tam kimlikli kart rapora gecer ve twin-metrics CONTROLLER sayar', () => {
  // BT2-016: GET /accounts/1 -> AccountsController.Detail
  const card016 = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'WEB',
    controller: 'Bank.Web.Controllers.AccountsController',
    action: 'Detail',
    httpMethod: 'GET',
    file: 'src/Bank.Web/Controllers/AccountsController.cs',
  };

  const s016 = makeBackendStep('BT2-016', 'GET', '/accounts/1', [card016]);
  const r016 = judgeTwinCase(caseV3ById('BT2-016'), [s016], null, webActionGt);

  assert.equal(r016.wrongConfirmed, false, 'Tam kimlikli kartta wrongConfirmed false olmalı');
  assert.ok(r016.confirmedLinks.includes('CONTROLLER'), 'CONTROLLER halkası onaylanmalı');
  assert.equal(r016.deepestConfirmedLink, 'CONTROLLER', 'En derin onaylı halka CONTROLLER olmalı');
  assert.equal(r016.contradictions.length, 0, 'Hiçbir çelişki üretilmemeli');

  // Toplu skor metrik kontrolü: agg.controller 1 artmalı
  const allRows016 = rowsV3();
  const idx016 = allRows016.findIndex(row => row.caseId === r016.caseId);
  allRows016[idx016] = r016;
  const agg016 = aggregateTwinScore(corpusV3, allRows016);
  assert.equal(agg016.controller, 1, 'Toplu skorda CONTROLLER 1 sayılmalı');

  // BT2-020: POST /accounts/1/settings -> AccountsController.Settings
  const card020 = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'WEB',
    controller: 'Bank.Web.Controllers.AccountsController',
    action: 'Settings',
    httpMethod: 'POST',
    file: 'src/Bank.Web/Controllers/AccountsController.cs',
  };
  const s020 = makeBackendStep('BT2-020', 'POST', '/accounts/1/settings', [card020]);
  const r020 = judgeTwinCase(caseV3ById('BT2-020'), [s020], null, webActionGt);
  assert.equal(r020.wrongConfirmed, false);
  assert.ok(r020.confirmedLinks.includes('CONTROLLER'));

  // BT2-039: GET /accounts/1 -> AccountsController.Detail
  const card039 = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'WEB',
    controller: 'Bank.Web.Controllers.AccountsController',
    action: 'Detail',
    httpMethod: 'GET',
    file: 'src/Bank.Web/Controllers/AccountsController.cs',
  };
  const s039 = makeBackendStep('BT2-039', 'GET', '/accounts/1', [card039]);
  const r039 = judgeTwinCase(caseV3ById('BT2-039'), [s039], null, webActionGt);
  assert.equal(r039.wrongConfirmed, false);
  assert.ok(r039.confirmedLinks.includes('CONTROLLER'));
});

// ---------------------------------------------------------------------------
// 2) Sürücü segment raporu ve twin-metrics entegrasyon testleri
//    (b) Kimliksiz kart -> UNKNOWN (fail-closed, CONTROLLER sayılmaz)
// ---------------------------------------------------------------------------
test('driver-controller (b): kimliksiz kart -> UNKNOWN (fail-closed, CONTROLLER sayilmaz)', () => {
  // Sürücü alan bulamadığında null atar: { type: 'CONTROLLER', state: 'CONFIRMED', role: null, ... }
  const anonymousCard = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: null,
    controller: null,
    action: null,
    httpMethod: null,
    file: null,
  };

  const s = makeBackendStep('BT2-016', 'GET', '/accounts/1', [anonymousCard]);
  const r = judgeTwinCase(caseV3ById('BT2-016'), [s], null, webActionGt);

  assert.equal(r.wrongConfirmed, null, 'Kimliksiz kart UNKNOWN kalmalı (wrongConfirmed null)');
  assert.ok(!r.confirmedLinks.includes('CONTROLLER'), 'Kimliksiz kart CONTROLLER halkasını kazanamaz');
  assert.notEqual(r.deepestConfirmedLink, 'CONTROLLER', 'En derin halka CONTROLLER olamaz');

  // Toplu skor kontrolü: CONTROLLER kesinlikle 0 kalmalı
  const allRowsB = rowsV3();
  const idxB = allRowsB.findIndex(row => row.caseId === r.caseId);
  allRowsB[idxB] = r;
  const aggB = aggregateTwinScore(corpusV3, allRowsB);
  assert.equal(aggB.controller, 0, 'Toplu skorda kimliksiz CONTROLLER 0 kalmalı');

  // Kısmi kimlikli kart (role ve controller var, action ve method null) -> yine fail-closed UNKNOWN
  const partialCard = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'WEB',
    controller: 'Bank.Web.Controllers.AccountsController',
    action: null,
    httpMethod: null,
    file: 'src/Bank.Web/Controllers/AccountsController.cs',
  };
  const sPartial = makeBackendStep('BT2-016', 'GET', '/accounts/1', [partialCard]);
  const rPartial = judgeTwinCase(caseV3ById('BT2-016'), [sPartial], null, webActionGt);
  assert.equal(rPartial.wrongConfirmed, null, 'Kısmi kimlikli kart UNKNOWN kalmalı');
  assert.ok(!rPartial.confirmedLinks.includes('CONTROLLER'));
});

// ---------------------------------------------------------------------------
// 2) Sürücü segment raporu ve twin-metrics entegrasyon testleri
//    (c) Yanlış action -> CONFIRMED_WRONG_CONTROLLER (WRONG)
// ---------------------------------------------------------------------------
test('driver-controller (c): yanlis action -> CONFIRMED_WRONG_CONTROLLER (WRONG)', () => {
  const cardWithWrongAction = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'WEB',
    controller: 'Bank.Web.Controllers.AccountsController',
    action: 'WrongActionName', // Beklenen: 'Detail'
    httpMethod: 'GET',
    file: 'src/Bank.Web/Controllers/AccountsController.cs',
  };

  const s = makeBackendStep('BT2-016', 'GET', '/accounts/1', [cardWithWrongAction]);
  const r = judgeTwinCase(caseV3ById('BT2-016'), [s], null, webActionGt);

  assert.equal(r.wrongConfirmed, true, 'Yanlış actionda wrongConfirmed true (WRONG) olmalı');
  assert.ok(r.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'), 'CONFIRMED_WRONG_CONTROLLER çelişkisi üretilmeli');
  assert.ok(!r.confirmedLinks.includes('CONTROLLER'), 'Yanlış action CONTROLLER halkasını alamaz');

  // Yanlış HTTP metodu (POST yerine GET veya tam tersi)
  const cardWithWrongMethod = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'WEB',
    controller: 'Bank.Web.Controllers.AccountsController',
    action: 'Detail',
    httpMethod: 'POST', // Beklenen: 'GET'
    file: 'src/Bank.Web/Controllers/AccountsController.cs',
  };
  const sMethod = makeBackendStep('BT2-016', 'GET', '/accounts/1', [cardWithWrongMethod]);
  const rMethod = judgeTwinCase(caseV3ById('BT2-016'), [sMethod], null, webActionGt);
  assert.equal(rMethod.wrongConfirmed, true);
  assert.ok(rMethod.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));

  // Yanlış controller tipi
  const cardWithWrongCtrl = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    role: 'WEB',
    controller: 'Bank.Web.Controllers.CardsController', // Beklenen: AccountsController
    action: 'Detail',
    httpMethod: 'GET',
    file: 'src/Bank.Web/Controllers/CardsController.cs',
  };
  const sCtrl = makeBackendStep('BT2-016', 'GET', '/accounts/1', [cardWithWrongCtrl]);
  const rCtrl = judgeTwinCase(caseV3ById('BT2-016'), [sCtrl], null, webActionGt);
  assert.equal(rCtrl.wrongConfirmed, true);
  assert.ok(rCtrl.contradictions.includes('CONFIRMED_WRONG_CONTROLLER'));
});

// ---------------------------------------------------------------------------
// 2) Sürücü segment raporu ve twin-metrics entegrasyon testleri
//    (d) Başka adla gelen alan okunmaz negatifi -> UNKNOWN (fail-closed)
// ---------------------------------------------------------------------------
test('driver-controller (d): baska adla gelen alan okunmaz negatifi -> UNKNOWN (fail-closed)', () => {
  // Sürücü mantığı simülasyonu: EvidenceCard.Controller dışındaki alternatif adlar
  // (Source/Node, method, controllerType, actionName, line, identity) okunmaz;
  // segment raporuna null geçer.
  const simulateDriverExtract = (card) => {
    const cardKind = card.Type ?? card.type;
    const cardState = card.State ?? card.state;
    if (cardKind !== 'CONTROLLER' || cardState !== 'CONFIRMED') return null;
    const fields = { type: 'CONTROLLER', state: 'CONFIRMED' };
    const controllerElement = card.Controller ?? card.controller ?? null;
    for (const key of ['role', 'controller', 'action', 'httpMethod', 'file']) {
      fields[key] = (controllerElement && controllerElement[key] !== undefined && controllerElement[key] !== null)
        ? controllerElement[key]
        : null;
    }
    return fields;
  };

  // Vaka 1: Alternatif adlar içeren kart (Controller nesnesi yok, alanlar kökte veya Source/Node altında)
  const legacyCard = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    Source: { role: 'WEB', controller: 'Bank.Web.Controllers.AccountsController' },
    controllerType: 'Bank.Web.Controllers.AccountsController',
    actionName: 'Detail',
    method: 'GET',
    line: 34,
    identity: 'token',
  };
  const extractedLegacy = simulateDriverExtract(legacyCard);
  assert.equal(extractedLegacy.role, null, 'Source altındaki role okunmamalı');
  assert.equal(extractedLegacy.controller, null, 'controllerType okunmamalı, controller null kalmalı');
  assert.equal(extractedLegacy.action, null, 'actionName okunmamalı, action null kalmalı');
  assert.equal(extractedLegacy.httpMethod, null, 'method okunmamalı, httpMethod null kalmalı');
  assert.equal(extractedLegacy.file, null);
  assert.equal(extractedLegacy.line, undefined, 'line alanı şemada olmamalı');
  assert.equal(extractedLegacy.identity, undefined, 'identity alanı şemada olmamalı');

  // Vaka 2: Controller nesnesi içinde alternatif ad kullanılmışsa yine okunmaz
  const altInsideController = {
    type: 'CONTROLLER',
    state: 'CONFIRMED',
    controller: {
      role: 'WEB',
      controllerType: 'Bank.Web.Controllers.AccountsController',
      actionName: 'Detail',
      method: 'GET',
      file: 'src/Bank.Web/Controllers/AccountsController.cs',
    },
  };
  const extractedAlt = simulateDriverExtract(altInsideController);
  assert.equal(extractedAlt.role, 'WEB');
  assert.equal(extractedAlt.controller, null, 'controllerType okunmamalı');
  assert.equal(extractedAlt.action, null, 'actionName okunmamalı');
  assert.equal(extractedAlt.httpMethod, null, 'method okunmamalı');

  // Sürücünün ürettiği bu kimliksiz kart twin-metrics'e gittiğinde:
  const s = makeBackendStep('BT2-016', 'GET', '/accounts/1', [extractedAlt]);
  const r = judgeTwinCase(caseV3ById('BT2-016'), [s], null, webActionGt);

  assert.equal(r.wrongConfirmed, null, 'Alternatif adlı alanlar null kaldığı için UNKNOWN olmalı');
  assert.ok(!r.confirmedLinks.includes('CONTROLLER'), 'Alternatif adlı kart CONTROLLER halkasını kazanamaz');
  assert.notEqual(r.deepestConfirmedLink, 'CONTROLLER');
});
