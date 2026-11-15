// Validation script for tests/bank-twin-v3/template-source-gt.json
// Verifies that every ground truth entry points to the real raw clicked element
// in the Razor template (or tag helper invocation line for synthesized outputs).
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseServerMarkup } from '../../packages/frontend-instrumenter/src/server-rendered.js';

const gtPath = 'tests/bank-twin-v3/template-source-gt.json';
const corpusPath = 'tests/bank-twin-v3/corpus.json';

const allowedScopes = new Set(['page', 'layout', 'partial', 'viewcomponent', 'rcl', 'taghelper-output']);

const PAGE_HOST_VIEWS = {
  '/': 'tests/bank-twin-v3/src/Bank.Web/Views/Dashboard/Index.cshtml',
  '/accounts': 'tests/bank-twin-v3/src/Bank.Web/Views/Accounts/Index.cshtml',
  '/cards': 'tests/bank-twin-v3/src/Bank.Web/Views/Cards/Index.cshtml',
  '/transfers': 'tests/bank-twin-v3/src/Bank.Web/Views/Transfers/Index.cshtml',
  '/transactions': 'tests/bank-twin-v3/src/Bank.Web/Views/Transactions/Index.cshtml',
  '/accounts/1': 'tests/bank-twin-v3/src/Bank.Web/Views/Accounts/Detail.cshtml',
  '/cards/1': 'tests/bank-twin-v3/src/Bank.Web/Views/Cards/Details.cshtml',
  '/transactions/101': 'tests/bank-twin-v3/src/Bank.Web/Views/Transactions/Detail.cshtml',
  '/accounts/1/settings': 'tests/bank-twin-v3/src/Bank.Web/Views/Accounts/Settings.cshtml'
};

export function validateTemplateSourceGt(gt, corpus, options = { verbose: false }) {
  assert.equal(gt.cases.length, 40, 'Must have exactly 40 ground truth cases');
  assert.equal(corpus.cases.length, 40, 'Corpus must have exactly 40 cases');
  assert.equal(gt.meta.unknownCount, 0, 'No cases should be UNKNOWN');
  assert.equal(gt.meta.confirmedCount, 40, 'All 40 cases must be CONFIRMED');
  assert.equal(gt.meta.loopCount, 12, 'Must record exactly 12 loop cases in meta');
  assert.equal(gt.meta.nonLoopCount, 28, 'Must record exactly 28 non-loop cases in meta');

  const fileCache = new Map();
  function getFileContent(file) {
    if (!fileCache.has(file)) {
      assert.ok(existsSync(file), `Template file must exist: ${file}`);
      const text = readFileSync(file, 'utf8');
      fileCache.set(file, {
        text,
        lines: text.split(/\r?\n/u),
        parsed: parseServerMarkup(text)
      });
    }
    return fileCache.get(file);
  }

  let passCount = 0;

  for (let i = 0; i < 40; i++) {
    const corpusCase = corpus.cases[i];
    const item = gt.cases[i];

    assert.equal(item.id, corpusCase.id, `Case index ${i} ID mismatch: ${item.id} vs ${corpusCase.id}`);
    assert.equal(item.selector, corpusCase.selector, `${item.id}: selector must match corpus`);
    assert.equal(item.status, 'CONFIRMED', `${item.id}: status must be CONFIRMED`);

    // Scope check
    assert.ok(allowedScopes.has(item.templateScope), `${item.id}: invalid templateScope ${item.templateScope}`);

    // Strictly enforce loop field presence and boolean type
    assert.ok('loop' in item && typeof item.loop === 'boolean', `${item.id}: loop field is required and must be boolean`);

    // Source object check
    const exp = item.expectedTemplateSource;
    assert.ok(exp, `${item.id}: expectedTemplateSource must exist`);
    assert.equal(exp.file, item.file, `${item.id}: file must match expectedTemplateSource.file`);
    assert.equal(exp.line, item.line, `${item.id}: line must match expectedTemplateSource.line`);
    assert.equal(exp.column, item.column, `${item.id}: column must match expectedTemplateSource.column`);
    assert.equal(exp.endLine, item.endLine, `${item.id}: endLine must match expectedTemplateSource.endLine`);
    assert.equal(exp.endColumn, item.endColumn, `${item.id}: endColumn must match expectedTemplateSource.endColumn`);
    assert.equal(exp.sourceAttribute, item.sourceAttribute, `${item.id}: sourceAttribute must match expectedTemplateSource.sourceAttribute`);
    assert.equal(exp.templateScope, item.templateScope, `${item.id}: scope must match expectedTemplateSource.templateScope`);

    // Strictly enforce loop field on expectedTemplateSource
    assert.ok('loop' in exp && typeof exp.loop === 'boolean', `${item.id}: expectedTemplateSource.loop is required and must be boolean`);
    assert.equal(exp.loop, item.loop, `${item.id}: loop must match expectedTemplateSource.loop`);

    // Loop cases must carry valid occurrence >= 1
    if (item.loop) {
      assert.ok(Number.isInteger(item.occurrence) && item.occurrence >= 1, `${item.id}: loop case must have integer occurrence >= 1`);
      assert.equal(exp.occurrence, item.occurrence, `${item.id}: expectedTemplateSource.occurrence must match item.occurrence`);
    }

    // Template file line checks
    const { text, lines, parsed } = getFileContent(item.file);
    assert.ok(item.line >= 1 && item.line <= lines.length, `${item.id}: line out of bounds: ${item.line} (total ${lines.length})`);

    const lineText = lines[item.line - 1];
    const startTagCol = lineText.indexOf('<');
    assert.equal(item.column, startTagCol, `${item.id}: column must be exact zero-based index of '<' start-tag (expected ${startTagCol}, got ${item.column})`);

    // Verify exact tag span termination
    const starts = [0];
    for (let idx = 0; idx < text.length; idx++) if (text[idx] === '\n') starts.push(idx + 1);
    const startOffset = starts[item.line - 1] + item.column;
    let quote = null, endOffset = startOffset + 1;
    for (; endOffset < text.length; endOffset++) {
      const ch = text[endOffset];
      if (quote) { if (ch === quote) quote = null; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') { endOffset++; break; }
    }
    const endLineIdx = starts.findLastIndex(p => p < endOffset);
    const calculatedEndLine = endLineIdx + 1;
    const calculatedEndCol = endOffset - starts[endLineIdx];
    assert.equal(item.endLine, calculatedEndLine, `${item.id}: endLine must match exact tag close line (${calculatedEndLine} vs ${item.endLine})`);
    assert.equal(item.endColumn, calculatedEndCol, `${item.id}: endColumn must match exact tag close column (${calculatedEndCol} vs ${item.endColumn})`);

    // Parser element check (verifies TRACE A3 emission model agrees)
    const el = parsed.elements.find(e => e.line === item.line && e.column === item.column);
    assert.ok(el, `${item.id}: element must be recognized by server-rendered parser at line ${item.line}, col ${item.column}`);

    // Loop check: either direct in-template loop or parent host view loop for partials
    let effectiveInLoop = el.inLoop;
    if (item.templateScope === 'partial') {
      const hostFile = PAGE_HOST_VIEWS[item.page];
      assert.ok(hostFile, `${item.id}: no host view mapped for page ${item.page}`);
      const hostContent = getFileContent(hostFile);
      const partialName = item.file.split(/[/\\]/u).pop().replace('.cshtml', '');
      const partialEl = hostContent.parsed.elements.find(e =>
        e.tagLower === 'partial' && hostContent.text.slice(e.offset, e.offset + 120).includes(partialName)
      );
      assert.ok(partialEl, `${item.id}: host view ${hostFile} must invoke partial ${partialName}`);
      effectiveInLoop = el.inLoop || partialEl.inLoop;
    }
    assert.equal(item.loop, effectiveInLoop, `${item.id}: loop boolean (${item.loop}) must match effective loop state (${effectiveInLoop})`);

    // Element identity verification
    if (item.templateScope === 'taghelper-output') {
      // BT2-011: <bank-alert ...> tag helper usage line
      assert.match(lineText, /<bank-alert\b/u, `${item.id}: taghelper-output must point to tag helper invocation`);
      assert.match(lineText, /dismissible="true"/u, `${item.id}: bank-alert must have dismissible="true" to emit .alert-dismiss-btn`);
      assert.ok(lineText.includes(`alert-id="${item.sourceId}"`), `${item.id}: line must contain alert-id="${item.sourceId}"`);
      assert.equal(item.sourceAttribute, 'alert-id', `${item.id}: taghelper-output declaration attribute must be alert-id`);
    } else {
      // Regular literal / template element
      const tagMatch = lineText.slice(item.column).match(/^<([a-zA-Z0-9_-]+)/u);
      assert.ok(tagMatch, `${item.id}: line must begin an HTML tag at column ${item.column}`);
      assert.equal(tagMatch[1].toLowerCase(), item.tag.toLowerCase(), `${item.id}: tag mismatch: expected <${item.tag}>, found <${tagMatch[1]}>`);

      // ID verification: convert dynamic template patterns like @card.Id to matchers
      const expectedSourceId = item.sourceId;
      assert.ok(lineText.includes(`id="${expectedSourceId}"`), `${item.id}: line must contain id="${expectedSourceId}"`);
      assert.equal(item.sourceAttribute, 'id', `${item.id}: regular element declaration attribute must be id`);

      // Verify rawTargetSelector matches runtime ID pattern
      const runtimeIdPattern = new RegExp('^' + expectedSourceId.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/@[\w\\.]+/gu, '[0-9]+') + '$', 'u');
      const rawTargetId = item.rawTargetSelector.startsWith('#')
        ? item.rawTargetSelector.slice(1).split(/\s+/)[0]
        : null;
      if (rawTargetId) {
        assert.ok(runtimeIdPattern.test(rawTargetId), `${item.id}: runtime ID ${rawTargetId} must match template pattern ${expectedSourceId}`);
      }
    }

    passCount++;
    if (options.verbose) {
      console.log(`[PASS] ${item.id.padEnd(8)} ${item.file.replace('tests/bank-twin-v3/', '').padEnd(52)} L${String(item.line).padStart(3)}:C${String(item.column).padStart(2)} [${item.templateScope.padEnd(16)}] loop=${String(item.loop).padEnd(5)} occ=${String(item.occurrence).padEnd(2)} <${item.tag}>`);
    }
  }

  // Count consistency check
  const actualLoopCount = gt.cases.filter(c => c.loop).length;
  const actualNonLoopCount = gt.cases.filter(c => !c.loop).length;
  assert.equal(actualLoopCount, 12, 'Ground truth must have exactly 12 loop cases');
  assert.equal(actualNonLoopCount, 28, 'Ground truth must have exactly 28 non-loop cases');

  // Check discrepancy list
  assert.ok(Array.isArray(gt.corpusDiscrepancies), 'corpusDiscrepancies array must exist');
  assert.equal(gt.corpusDiscrepancies.length, 7, 'Must record all 7 corpus discrepancies/special cases');

  return { passCount, actualLoopCount, actualNonLoopCount };
}

// Direct execution CLI
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  assert.ok(existsSync(gtPath), `Ground truth file must exist at ${gtPath}`);
  assert.ok(existsSync(corpusPath), `Corpus file must exist at ${corpusPath}`);

  const gt = JSON.parse(readFileSync(gtPath, 'utf8'));
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'));

  console.log('=== TRACE BankTwin v3 Template Source Ground Truth Validation ===');
  console.log(`Corpus version: ${corpus.meta.version}, cases: ${corpus.cases.length}`);
  console.log(`GT meta: totalCases=${gt.meta.totalCases}, confirmed=${gt.meta.confirmedCount}, unknown=${gt.meta.unknownCount}`);

  const result = validateTemplateSourceGt(gt, corpus, { verbose: true });

  console.log('\n--- Recorded Corpus Discrepancies ---');
  for (const d of gt.corpusDiscrepancies) {
    console.log(`- ${d.caseId}: Corpus L${d.corpusLine} -> GT L${d.groundTruthLine} [${d.type}] ${d.description}`);
  }

  console.log(`\nAll ${result.passCount}/40 cases passed validation with zero errors!`);
  console.log(`Loop cases: ${result.actualLoopCount}/40, Non-loop cases: ${result.actualNonLoopCount}/40`);
  console.log(`WRONG CONFIRMED = 0. UNKNOWN = 0.`);
}
