import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const CANONICAL_PATH = resolve(REPO_ROOT, 'docs/TRACE-000-100-CANONICAL.md');
const PROJECT_STATE_PATH = resolve(REPO_ROOT, 'docs/PROJECT_STATE.md');
const ROADMAP_PATH = resolve(REPO_ROOT, 'docs/ROADMAP.md');
const AGENTS_PATH = resolve(REPO_ROOT, 'AGENTS.md');

test('TRACE Canonical Roadmap Verification Suite', async (t) => {
  // 1. Canonical file exists and is non-empty
  await t.test('1. canonical file exists and is non-empty', () => {
    assert.ok(existsSync(CANONICAL_PATH), 'docs/TRACE-000-100-CANONICAL.md must exist');
    const content = readFileSync(CANONICAL_PATH, 'utf8');
    assert.ok(content.length > 50000, 'docs/TRACE-000-100-CANONICAL.md must have substantive content');
  });

  const content = readFileSync(CANONICAL_PATH, 'utf8');
  const lines = content.split('\n');

  // 2. Exactly 101 main milestone headings exist: TRACE-000 through TRACE-100
  await t.test('2. exactly 101 main milestone headings exist (TRACE-000 through TRACE-100)', () => {
    const headings = content.match(/^## TRACE-\d{3} — .+/gm) || [];
    assert.equal(headings.length, 101, `Expected exactly 101 main milestone headings, found ${headings.length}`);
  });

  // 3. No milestone number missing from 000 through 100
  await t.test('3. no milestone number missing between 000 and 100', () => {
    const headings = content.match(/^## TRACE-(\d{3}) — .+/gm) || [];
    const foundNumbers = new Set(headings.map(h => h.match(/^## TRACE-(\d{3})/)[1]));
    const missing = [];
    for (let i = 0; i <= 100; i++) {
      const numStr = String(i).padStart(3, '0');
      if (!foundNumbers.has(numStr)) {
        missing.push(`TRACE-${numStr}`);
      }
    }
    assert.deepEqual(missing, [], `Missing milestones: ${missing.join(', ')}`);
  });

  // 4. No duplicate milestone number
  await t.test('4. no duplicate milestone number', () => {
    const headings = content.match(/^## TRACE-(\d{3}) — .+/gm) || [];
    const ids = headings.map(h => h.match(/^## TRACE-(\d{3})/)[1]);
    const seen = new Set();
    const duplicates = [];
    for (const id of ids) {
      if (seen.has(id)) {
        duplicates.push(`TRACE-${id}`);
      }
      seen.add(id);
    }
    assert.deepEqual(duplicates, [], `Duplicate milestones: ${duplicates.join(', ')}`);
  });

  // 5. TRACE-054 title
  await t.test('5. TRACE-054 = JetBrains Integration v1', () => {
    assert.ok(
      content.includes('## TRACE-054 — JetBrains Integration v1'),
      'TRACE-054 must have title "JetBrains Integration v1"'
    );
  });

  // 6. TRACE-058 title
  await t.test('6. TRACE-058 = Pull Request Trace Diff', () => {
    assert.ok(
      content.includes('## TRACE-058 — Pull Request Trace Diff'),
      'TRACE-058 must have title "Pull Request Trace Diff"'
    );
  });

  // 7. TRACE-032 title
  await t.test('7. TRACE-032 = Polyglot v1 Certification', () => {
    assert.ok(
      content.includes('## TRACE-032 — Polyglot v1 Certification'),
      'TRACE-032 must have title "Polyglot v1 Certification"'
    );
  });

  // 8. TRACE-048 title
  await t.test('8. TRACE-048 = Transaction / Outbox / CDC Lineage', () => {
    assert.ok(
      content.includes('## TRACE-048 — Transaction / Outbox / CDC Lineage'),
      'TRACE-048 must have title "Transaction / Outbox / CDC Lineage"'
    );
  });

  // 9. TRACE-076 title
  await t.test('9. TRACE-076 = Evidence Integrity & Cryptographic Snapshots', () => {
    assert.ok(
      content.includes('## TRACE-076 — Evidence Integrity & Cryptographic Snapshots'),
      'TRACE-076 must have title "Evidence Integrity & Cryptographic Snapshots"'
    );
  });

  // 10. TRACE-078 title
  await t.test('10. TRACE-078 = Air-Gapped / Fully On-Prem Deployment', () => {
    assert.ok(
      content.includes('## TRACE-078 — Air-Gapped / Fully On-Prem Deployment'),
      'TRACE-078 must have title "Air-Gapped / Fully On-Prem Deployment"'
    );
  });

  // 11. TRACE-100 title and distinct phase
  await t.test('11. TRACE-100 = TRACE Platform Core Certification GATE', () => {
    assert.ok(
      content.includes('## TRACE-100 — TRACE Platform Core Certification GATE'),
      'TRACE-100 must have title "TRACE Platform Core Certification GATE"'
    );
    const row = lines.find(l => l.startsWith('| TRACE-100 |'));
    assert.ok(row, 'TRACE-100 row must exist in table');
    assert.ok(
      row.includes('TRACE Platform Core Certification'),
      'TRACE-100 phase must be "TRACE Platform Core Certification"'
    );
  });

  // 12. TRACE-016A current state remains LOCKED_PASS
  await t.test('12. TRACE-016A current state remains LOCKED_PASS', () => {
    assert.ok(
      content.includes('TRACE-016A') && content.includes('LOCKED_PASS'),
      'TRACE-016A must be recorded as LOCKED_PASS in canonical roadmap'
    );
    const projectState = readFileSync(PROJECT_STATE_PATH, 'utf8');
    assert.ok(
      projectState.includes('TRACE-016A — COMPLETE / LOCKED PASS'),
      'PROJECT_STATE.md must preserve TRACE-016A as LOCKED PASS'
    );
  });

  // 13. TRACE-016B remains DESIGNED / NOT IMPLEMENTED
  await t.test('13. TRACE-016B remains DESIGNED / NOT IMPLEMENTED', () => {
    assert.ok(
      content.includes('TRACE-016B') && (content.includes('DESIGNED') || content.includes('NOT IMPLEMENTED')),
      'TRACE-016B must be recorded as DESIGNED / NOT IMPLEMENTED in canonical roadmap'
    );
    const projectState = readFileSync(PROJECT_STATE_PATH, 'utf8');
    assert.ok(
      projectState.includes('TRACE-016B — Released DevTools Full Persistence E2E Acceptance & Fail-Closed Gates'),
      'PROJECT_STATE.md must preserve TRACE-016B as next milestone'
    );
  });

  // 14. RUNTIME-* is absent from product milestone index table
  await t.test('14. RUNTIME-* is absent from product milestone index table and main headings', () => {
    const tableMatch = content.match(/\| Milestone \| Canonical Title \|[\s\S]*?\n\n/);
    assert.ok(tableMatch, 'Machine-readable index table must exist');
    const tableText = tableMatch[0];
    assert.ok(!/RUNTIME-\d+/i.test(tableText), 'RUNTIME-* milestone IDs must not appear in product milestone table');

    const headings = content.match(/^## TRACE-\d{3} — .+/gm) || [];
    for (const h of headings) {
      assert.ok(!/RUNTIME-\d+/i.test(h), 'RUNTIME-* milestone ID must not appear in milestone headings');
    }
  });

  // 15. TRACE-101–110 exists only in separate post-100 appendix
  await t.test('15. TRACE-101–110 exists only in separate post-100 appendix', () => {
    const parts = content.split(/# Appendix — TRACE-101–110 Deployable Product Layer/i);
    assert.equal(parts.length, 2, 'Must have exactly one Appendix section titled "# Appendix — TRACE-101–110 Deployable Product Layer"');
    const [body, appendix] = parts;
    assert.ok(!body.includes('## TRACE-101'), 'TRACE-101 must not be a main body milestone');
    assert.ok(!body.includes('## TRACE-110'), 'TRACE-110 must not be a main body milestone');
    assert.ok(appendix.includes('TRACE-101'), 'Appendix must contain TRACE-101');
    assert.ok(appendix.includes('TRACE-110'), 'Appendix must contain TRACE-110');
    assert.ok(!content.includes('Commercial Product Layer'), 'Appendix must not be called Commercial Product Layer');
  });

  // 16. Canonical invariants section exists
  await t.test('16. canonical invariants section exists', () => {
    assert.ok(
      content.includes('Immutable TRACE Principles') || content.includes('Immutable TRACE Invariants'),
      'Canonical invariants/principles section must exist'
    );
  });

  // 17. AI IS NOT EVIDENCE exists
  await t.test('17. AI IS NOT EVIDENCE exists', () => {
    assert.ok(content.includes('AI IS NOT EVIDENCE'), 'AI IS NOT EVIDENCE invariant must be prominently present');
  });

  // 18. WRONG CONFIRMED = 0 exists
  await t.test('18. WRONG CONFIRMED = 0 exists', () => {
    assert.ok(content.includes('WRONG CONFIRMED = 0'), 'WRONG CONFIRMED = 0 invariant must be prominently present');
  });

  // 19. Owner-reconfirmed source classification appears for newly reconfirmed milestones
  await t.test('19. owner-reconfirmed source classification appears for newly reconfirmed milestones', () => {
    const matches = content.match(/OWNER_RECONFIRMED_2026-09-04/g) || [];
    assert.ok(matches.length >= 27, `Expected at least 27 OWNER_RECONFIRMED_2026-09-04 occurrences, found ${matches.length}`);
  });

  // 20. No SOURCE_GAP remains and all milestones have valid source classification (Clone-Safe, zero external/ignored dependencies)
  await t.test('20. no SOURCE_GAP remains and all milestones have valid source classification (clone-safe)', () => {
    const allowedSourcePatterns = [
      /^docs\/ROADMAP\.md/,
      /^OWNER_CONVERSATION_RECOVERED$/,
      /^OWNER_RECONFIRMED_2026-09-04$/
    ];

    let sourceGapCount = 0;
    let validatedCount = 0;

    for (let i = 0; i <= 100; i++) {
      const id = 'TRACE-' + String(i).padStart(3, '0');
      const headIdx = lines.findIndex(l => l.startsWith('## ' + id + ' —'));
      assert.ok(headIdx !== -1, `Milestone ${id} heading not found`);

      const sourceLine = lines.slice(headIdx, headIdx + 6).find(l => l.includes('* **Canonical Source Classification:**'));
      assert.ok(sourceLine, `Milestone ${id} must have Canonical Source Classification line`);

      const sourceVal = sourceLine.replace('* **Canonical Source Classification:**', '').trim().replace(/`/g, '');
      assert.ok(!sourceVal.includes('SOURCE_GAP'), `Milestone ${id} must not have SOURCE_GAP`);
      if (sourceVal.includes('SOURCE_GAP')) sourceGapCount++;

      const isAllowed = allowedSourcePatterns.some(pat => pat.test(sourceVal));
      assert.ok(isAllowed, `Milestone ${id} has unexpected source classification: '${sourceVal}'`);
      validatedCount++;
    }

    assert.equal(sourceGapCount, 0, 'SOURCE_GAP count across all 101 milestones must be 0');
    assert.equal(validatedCount, 101, 'Exactly 101 milestones must be source-validated');
  });

  // 21. all 101 milestones contain required 14 subsections
  await t.test('21. all 101 milestones contain required 14 subsections', () => {
    const requiredSubsections = [
      'Purpose',
      'Problem Solved',
      'Scope',
      'Out of Scope',
      'Dependencies',
      'Implementation Candidate',
      'Independent Audit',
      'Deterministic Verification',
      'Fail-Closed Requirements',
      'Evidence Requirements',
      'Completion Gate',
      'Forbidden Shortcuts',
      'Expected Deliverable',
      'Canonical Source Classification'
    ];

    for (let i = 0; i <= 100; i++) {
      const id = 'TRACE-' + String(i).padStart(3, '0');
      const heading = '\n## ' + id + ' —';
      const sectionStart = content.indexOf(heading);
      assert.ok(sectionStart !== -1, `Heading for ${id} not found`);

      let sectionEnd = content.indexOf('\n## TRACE-', sectionStart + heading.length);
      if (sectionEnd === -1) {
        sectionEnd = content.indexOf('\n# Appendix');
      }
      const sectionText = content.substring(sectionStart, sectionEnd);

      for (const sub of requiredSubsections) {
        assert.ok(
          sectionText.includes(sub),
          `Milestone ${id} must include subsection '${sub}'`
        );
      }
    }
  });

  // 22. Exact 12 Canonical Core Phases verified
  await t.test('22. exact 12 canonical core phases verified', () => {
    const canonicalPhases = [
      { num: 1, range: [0, 8], name: 'Core Proof' },
      { num: 2, range: [9, 16], name: 'Productization / v1.0' },
      { num: 3, range: [17, 24], name: 'Large Enterprise Projects' },
      { num: 4, range: [25, 32], name: 'Multi-language Ecosystem' },
      { num: 5, range: [33, 40], name: 'Distributed Systems' },
      { num: 6, range: [41, 50], name: 'Database / Event / Message Trace' },
      { num: 7, range: [51, 60], name: 'IDE + CI/CD Integration' },
      { num: 8, range: [61, 70], name: 'Performance / Huge Monorepos' },
      { num: 9, range: [71, 80], name: 'Enterprise Governance' },
      { num: 10, range: [81, 90], name: 'Advanced Deterministic Analysis' },
      { num: 11, range: [91, 99], name: 'Production Maturity' },
      { num: 12, range: [100, 100], name: 'TRACE Platform Core Certification' }
    ];

    assert.equal(canonicalPhases.length, 12, 'Core phase count must be exactly 12');

    function getExpectedPhase(num) {
      for (const p of canonicalPhases) {
        if (num >= p.range[0] && num <= p.range[1]) return p.name;
      }
      return null;
    }

    // Verify each milestone in index table and body
    for (let i = 0; i <= 100; i++) {
      const id = 'TRACE-' + String(i).padStart(3, '0');
      const expectedPhase = getExpectedPhase(i);

      // Verify Table row
      const row = lines.find(l => l.startsWith('| ' + id + ' |'));
      assert.ok(row, `Table row for ${id} must exist`);
      const cols = row.split('|').map(s => s.trim()).filter(Boolean);
      assert.equal(cols[2], expectedPhase, `Table phase mismatch for ${id}: expected "${expectedPhase}", got "${cols[2]}"`);

      // Verify Body phase metadata
      const headIdx = lines.findIndex(l => l.startsWith('## ' + id + ' —'));
      assert.ok(headIdx !== -1, `Heading for ${id} not found`);
      const phaseLine = lines.slice(headIdx, headIdx + 5).find(l => l.includes('* **Phase:**'));
      assert.ok(phaseLine, `Phase metadata missing for ${id}`);
      const phaseVal = phaseLine.replace('* **Phase:**', '').trim();
      assert.equal(phaseVal, expectedPhase, `Body phase mismatch for ${id}: expected "${expectedPhase}", got "${phaseVal}"`);
    }

    // Verify Overview section lists exact 12 phases
    for (const p of canonicalPhases) {
      const rangeStr = p.range[0] === p.range[1]
        ? `TRACE-${String(p.range[0]).padStart(3, '0')}`
        : `TRACE-${String(p.range[0]).padStart(3, '0')}–${String(p.range[1]).padStart(3, '0')}`;
      assert.ok(
        content.includes(`${rangeStr}: ${p.name}`),
        `Phase overview must include "${rangeStr}: ${p.name}"`
      );
    }
  });

  // 23. ROADMAP.md and AGENTS.md reference canonical document
  await t.test('23. ROADMAP.md and AGENTS.md reference canonical document', () => {
    const roadmap = readFileSync(ROADMAP_PATH, 'utf8');
    assert.ok(roadmap.includes('TRACE-000-100-CANONICAL.md'), 'ROADMAP.md must point to TRACE-000-100-CANONICAL.md');

    const agents = readFileSync(AGENTS_PATH, 'utf8');
    assert.ok(agents.includes('docs/TRACE-000-100-CANONICAL.md'), 'AGENTS.md must list TRACE-000-100-CANONICAL.md in workflow');
  });
});
