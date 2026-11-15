// Validation script for tests/bank-twin-v3/web-action-gt.json
// Verifies that every ground truth entry points to the real Web controller action
// declaration in Bank.Web controllers for all 24 backend cases.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const gtPath = 'tests/bank-twin-v3/web-action-gt.json';
const corpusPath = 'tests/bank-twin-v3/corpus.json';

const CONTROLLER_TYPE_MAP = {
  AccountsController: 'Bank.Web.Controllers.AccountsController',
  CardsController: 'Bank.Web.Controllers.CardsController',
  DashboardController: 'Bank.Web.Controllers.DashboardController',
  TransactionsController: 'Bank.Web.Controllers.TransactionsController',
  TransfersController: 'Bank.Web.Controllers.TransfersController'
};

export function validateWebActionGt(gt, corpus, options = { verbose: false }) {
  assert.ok(gt && typeof gt === 'object', 'Ground truth must be an object');
  assert.ok(corpus && Array.isArray(corpus.cases), 'Corpus must have cases array');

  const backendCorpusCases = corpus.cases.filter(c => c.expectedEndpoint !== 'YEREL_UI');
  assert.equal(backendCorpusCases.length, 24, 'Corpus must have exactly 24 backend cases');

  const gtCases = gt.cases ?? gt;
  assert.ok(Array.isArray(gtCases), 'Ground truth must contain a cases array');
  assert.equal(gtCases.length, 24, 'Ground truth must contain exactly 24 cases');

  const gtCaseMap = new Map();
  for (const item of gtCases) {
    const id = item.caseId ?? item.id;
    assert.ok(id, 'Each GT entry must have caseId/id');
    assert.ok(!gtCaseMap.has(id), `Duplicate GT entry for case ${id}`);
    gtCaseMap.set(id, item);
  }

  // Ensure all 24 backend corpus cases are present and no local UI case is included
  for (const c of corpus.cases) {
    if (c.expectedEndpoint === 'YEREL_UI') {
      assert.ok(!gtCaseMap.has(c.id), `Local UI case ${c.id} must not be present in web-action-gt`);
    } else {
      assert.ok(gtCaseMap.has(c.id), `Backend case ${c.id} must be present in web-action-gt`);
    }
  }

  // Cache controller file lines
  const fileCache = new Map();
  function getFileLines(filePath) {
    const candidatePaths = [
      filePath,
      resolve('tests/bank-twin-v3', filePath),
      resolve(filePath.startsWith('src/') ? 'tests/bank-twin-v3/' + filePath : filePath),
      resolve('C:/Users/ALİ/Desktop/trace-external/bank-twin-v3-repo', filePath.replace(/^tests\/bank-twin-v3\//, ''))
    ];
    let resolved = null;
    for (const p of candidatePaths) {
      if (existsSync(p)) {
        resolved = p;
        break;
      }
    }
    assert.ok(resolved, `Controller file must exist on disk: ${filePath}`);
    if (!fileCache.has(resolved)) {
      const text = readFileSync(resolved, 'utf8');
      fileCache.set(resolved, text.split(/\r?\n/u));
    }
    return fileCache.get(resolved);
  }

  let passCount = 0;

  for (const corpusCase of backendCorpusCases) {
    const item = gtCaseMap.get(corpusCase.id);
    const id = corpusCase.id;

    assert.equal(item.caseId, id, `${id}: caseId mismatch`);
    assert.equal(item.role, 'WEB', `${id}: role must be 'WEB'`);

    // Verify controller type name
    const ctrlClassName = item.controller.split('.').pop();
    assert.ok(CONTROLLER_TYPE_MAP[ctrlClassName], `${id}: unknown controller class ${ctrlClassName}`);
    assert.equal(item.controller, CONTROLLER_TYPE_MAP[ctrlClassName], `${id}: controller must be full namespace type name`);

    // Verify HTTP method
    assert.ok(['GET', 'POST', 'PUT', 'DELETE'].includes(item.httpMethod), `${id}: invalid httpMethod ${item.httpMethod}`);
    if (item.method) {
      assert.equal(item.method, item.httpMethod, `${id}: method must match httpMethod`);
    }

    // Verify endpoint route alignment
    const epParts = corpusCase.expectedEndpoint.split(' ');
    assert.equal(item.httpMethod, epParts[0], `${id}: GT httpMethod must match corpus expectedEndpoint method`);

    // Verify file and line in actual C# source
    assert.ok(item.file, `${id}: file is required`);
    const lines = getFileLines(item.file);
    assert.ok(Number.isInteger(item.line) && item.line >= 1 && item.line <= lines.length,
      `${id}: line ${item.line} out of range [1, ${lines.length}] in ${item.file}`);

    const declLine = lines[item.line - 1].trim();
    // Verify that the line declares the expected action
    const actionPattern = new RegExp(`\\b${item.action}\\s*\\(`, 'u');
    assert.ok(actionPattern.test(declLine),
      `${id}: line ${item.line} does not contain action declaration for '${item.action}'. Found: '${declLine}'`);
    assert.ok(declLine.includes('IActionResult'),
      `${id}: line ${item.line} does not return IActionResult. Found: '${declLine}'`);

    // Verify attribute line if provided
    if (item.attributeLine != null) {
      assert.ok(Number.isInteger(item.attributeLine) && item.attributeLine >= 1 && item.attributeLine <= lines.length,
        `${id}: attributeLine ${item.attributeLine} out of range in ${item.file}`);
      const attrLine = lines[item.attributeLine - 1].trim();
      const expectedAttrPrefix = `[Http${item.httpMethod.charAt(0) + item.httpMethod.slice(1).toLowerCase()}`;
      assert.ok(attrLine.startsWith(expectedAttrPrefix),
        `${id}: attributeLine ${item.attributeLine} does not start with '${expectedAttrPrefix}'. Found: '${attrLine}'`);
    }

    // Form POST cases check: must be POST action, not redirect GET action
    if (corpusCase.category === 'form-post' || (corpusCase.interaction?.kind === 'form-submit' && item.httpMethod === 'POST')) {
      assert.equal(item.httpMethod, 'POST', `${id}: Form POST case must expect POST action`);
      assert.notEqual(item.action, 'Detail', `${id}: Form POST case must not be redirect GET action (Detail)`);
    }

    // Multi-action check: Transfers.Create GET must select Create action, not Index
    if (id === 'BT2-031' || id === 'BT2-034') {
      assert.equal(item.action, 'Create', `${id}: Multi-action route must select 'Create' action`);
      assert.equal(item.httpMethod, 'GET', `${id}: Multi-action route must be GET`);
    }

    passCount++;
    if (options.verbose) {
      console.log(`[PASS] ${id.padEnd(8)} ${item.role} ${item.httpMethod.padEnd(5)} ${(item.controller + '.' + item.action).padEnd(45)} ${item.file}:${item.line}`);
    }
  }

  return { passCount, totalBackendCases: 24 };
}

// CLI execution
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  assert.ok(existsSync(gtPath), `Ground truth file must exist at ${gtPath}`);
  assert.ok(existsSync(corpusPath), `Corpus file must exist at ${corpusPath}`);

  const gt = JSON.parse(readFileSync(gtPath, 'utf8'));
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));

  console.log('=== TRACE BankTwin v3 Web Action Ground Truth Validation ===');
  console.log(`Corpus cases: ${corpus.cases.length}, backend cases: ${corpus.cases.filter(c => c.expectedEndpoint !== 'YEREL_UI').length}`);
  console.log(`GT meta: totalBackendCases=${gt.meta?.totalBackendCases ?? gt.cases?.length}`);

  const result = validateWebActionGt(gt, corpus, { verbose: true });

  console.log(`\nAll ${result.passCount}/24 backend cases passed validation with zero errors!`);
  console.log(`WRONG CONFIRMED = 0. UNKNOWN = 0.`);
}
