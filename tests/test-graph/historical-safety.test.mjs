import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectTests } from '../../scripts/test-select.mjs';
import { GOLDEN_REGISTRY } from '../../scripts/lib/golden-registry.mjs';
import { recordPackage } from '../../scripts/golden-record.mjs';
import { runGoldenCheck } from '../../scripts/golden-check.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const TMP_ROOT = 'C:/Users/ALİ/AppData/Local/Temp/opencode/t1-real-safety-test';

function withTempWorktree(name, sha, fn) {
  mkdirSync(TMP_ROOT, { recursive: true });
  const wtPath = join(TMP_ROOT, name).replace(/\\/g, '/');
  if (existsSync(wtPath)) {
    try { execFileSync('git', ['worktree', 'remove', '--force', wtPath], { cwd: REPO_ROOT }); } catch {}
    rmSync(wtPath, { recursive: true, force: true });
  }
  execFileSync('git', ['worktree', 'add', '--detach', wtPath, sha], { cwd: REPO_ROOT, stdio: 'pipe' });
  return Promise.resolve()
    .then(() => fn(wtPath))
    .finally(() => {
      try {
        execFileSync('git', ['worktree', 'remove', '--force', wtPath], { cwd: REPO_ROOT, stdio: 'pipe' });
      } catch {
        rmSync(wtPath, { recursive: true, force: true });
      }
    });
}

test('Real Historical Experiment (a): cov66 int3fix2 ceiling relaxation (parent 48ad732a -> buggy 442c09d6)', async () => {
  const selection = selectTests('48ad732a', '442c09d6', REPO_ROOT);
  assert.ok(selection.affectedFamilies.includes('ROUTE'));
  assert.ok(selection.selectedPackages.includes('tests/conf-map-int3fix2.test.mjs'));
  assert.ok(selection.selectedPackages.includes('tests/conf-map-cov66b.test.mjs'));

  const goldenDir = join(TMP_ROOT, 'golden-cov66');
  rmSync(goldenDir, { recursive: true, force: true });
  mkdirSync(goldenDir, { recursive: true });

  const pkgDef = GOLDEN_REGISTRY.find(p => p.name === 'conf-map-cov66b');
  const regDef = GOLDEN_REGISTRY.find(p => p.name === 'conf-map-cov66b-audit-regression');

  // 1. Record golden on parent commit 48ad732a using real engine
  await withTempWorktree('cov66-parent-48ad732a', '48ad732a', async (parentWt) => {
    await recordPackage(pkgDef, goldenDir, null, parentWt);
    await recordPackage(regDef, goldenDir, null, parentWt);
  });

  // 2. Check golden on buggy commit 442c09d6 using real engine
  const checkSummary = await withTempWorktree('cov66-buggy-442c09d6', '442c09d6', async (buggyWt) => {
    return runGoldenCheck({ goldenDir, repoRoot: buggyWt, force: true });
  });

  assert.equal(checkSummary.artis, 2, 'Both cov66b and cov66b-audit-regression must flag ARTIS ceiling relaxation');
  assert.equal(checkSummary.verdict, 'NEEDS_REVIEW');
  const cov66bRes = checkSummary.results.find(r => r.package === 'conf-map-cov66b');
  assert.ok(cov66bRes.differences.some(d => d.caseId === 'cov66b-mg' && d.type === 'CONFIDENCE_RISE'));
});

test('Real Historical Experiment (b): cov59 legacy local-effect & 6 twin chains dropped (parent b917c5a8 -> buggy 8a8624a9)', async () => {
  const selection = selectTests('b917c5a8', '8a8624a9', REPO_ROOT);
  assert.equal(selection.failClosed, true);
  assert.ok(selection.selectedPackages.includes('tests/conf-map-cov59.test.mjs'));

  const goldenDir = join(TMP_ROOT, 'golden-cov59');
  rmSync(goldenDir, { recursive: true, force: true });
  mkdirSync(goldenDir, { recursive: true });

  const pkgDef = GOLDEN_REGISTRY.find(p => p.name === 'conf-map-cov59');

  // 1. Record golden on parent commit b917c5a8 using real engine
  await withTempWorktree('cov59-parent-b917c5a8', 'b917c5a8', async (parentWt) => {
    await recordPackage(pkgDef, goldenDir, null, parentWt);
  });

  // 2. Check golden on buggy commit 8a8624a9 using real engine
  const checkSummary = await withTempWorktree('cov59-buggy-8a8624a9', '8a8624a9', async (buggyWt) => {
    return runGoldenCheck({ goldenDir, repoRoot: buggyWt, force: true });
  });

  assert.equal(checkSummary.dusus, 1, 'cov59 must flag DUSUS on dropped local-effect chains');
  assert.equal(checkSummary.verdict, 'FAIL');
  const cov59Res = checkSummary.results[0];
  assert.ok(cov59Res.differences.some(d => d.caseId === '#bt2-var-show' && d.type === 'CONFIDENCE_DROP' && d.before === 0.92 && d.after === 0));
});

test('Real Historical Experiment (c): cov61 Include missing second table RecordDetails (buggy 519453ff vs base b917c5a8 & fix 0d68f7fa, parent 973eb949)', async () => {
  // Verify git ancestry and test selection for 973eb949 -> 519453ff and b917c5a8 -> 519453ff
  const selParent = selectTests('973eb949', '519453ff', REPO_ROOT);
  assert.ok(selParent.affectedFamilies.includes('DATA/EF/Dapper'));
  assert.ok(selParent.selectedPackages.includes('tests/conf-map-cov61-navigation.test.mjs'));

  const goldenDir = join(TMP_ROOT, 'golden-cov61');
  rmSync(goldenDir, { recursive: true, force: true });
  mkdirSync(goldenDir, { recursive: true });

  const navDef = GOLDEN_REGISTRY.find(p => p.name === 'conf-map-cov61-navigation');

  // 1a. Verify branch base b917c5a8 -> 519453ff (Include+ProjectTo single-table promotion 0.65 -> 0.92 without RecordDetails)
  const baseGoldenDir = join(TMP_ROOT, 'golden-cov61-base');
  rmSync(baseGoldenDir, { recursive: true, force: true });
  mkdirSync(baseGoldenDir, { recursive: true });
  await withTempWorktree('cov61-base-b917c5a8', 'b917c5a8', async (baseWt) => {
    await recordPackage(navDef, baseGoldenDir, null, baseWt);
  });

  // 1b. Verify immediate parent 973eb949 -> 519453ff and fix 0d68f7fa -> 519453ff (missing second table RecordDetails: 7 links -> 6 links)
  await withTempWorktree('cov61-parent-973eb949', '973eb949', async (parentWt) => {
    await recordPackage(navDef, join(TMP_ROOT, 'golden-cov61-973eb949'), null, parentWt);
  });
  await withTempWorktree('cov61-fix-0d68f7fa', '0d68f7fa', async (fixWt) => {
    await recordPackage(navDef, goldenDir, null, fixWt);
  });

  // 2. Check golden on buggy commit 519453ff using real engine
  const { checkSummary, baseCheckSummary } = await withTempWorktree('cov61-buggy-519453ff', '519453ff', async (buggyWt) => {
    return {
      checkSummary: await runGoldenCheck({ goldenDir, repoRoot: buggyWt, force: true }),
      baseCheckSummary: await runGoldenCheck({ goldenDir: baseGoldenDir, repoRoot: buggyWt, force: true })
    };
  });

  assert.ok(baseCheckSummary.results[0].differences.some(d => d.caseId === 'conf-map-cov61-navigation-include-projectto' && d.type === 'CONFIDENCE_RISE' && d.before === 0.65 && d.after === 0.92));
  assert.equal(checkSummary.dusus, 1, 'cov61-navigation must flag DUSUS / LINKS_LOST for missing RecordDetails table');
  assert.equal(checkSummary.verdict, 'FAIL');
  const navRes = checkSummary.results[0];
  assert.ok(navRes.differences.some(d => d.caseId === 'conf-map-cov61-navigation-include-projectto' && d.type === 'LINKS_LOST' && d.before === 7 && d.after === 6));
});
