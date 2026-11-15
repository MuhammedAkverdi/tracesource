#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_FAMILIES,
  classifyContentFamilies,
  mapFileToFamilies,
  mapReasonToFamily
} from './lib/test-graph-lib.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    base: null,
    target: 'HEAD',
    repoRoot: REPO_ROOT,
    json: false,
    list: false
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--base' && i + 1 < args.length) {
      options.base = args[++i];
    } else if (a === '--target' && i + 1 < args.length) {
      options.target = args[++i];
    } else if (a === '--repo-root' && i + 1 < args.length) {
      options.repoRoot = resolve(args[++i]);
    } else if (a === '--json') {
      options.json = true;
    } else if (a === '--list') {
      options.list = true;
    }
  }

  if (!options.base) {
    options.base = 'HEAD~1';
  }
  return options;
}

export function getGitDiffFiles(baseSha, targetSha = 'HEAD', repoRoot = REPO_ROOT) {
  try {
    const output = execFileSync('git', ['diff', '--name-only', baseSha, targetSha], {
      cwd: repoRoot,
      encoding: 'utf8'
    }).trim();
    if (!output) return [];
    return output.split(/\r?\n/).map(s => s.trim().replace(/\\/g, '/')).filter(Boolean);
  } catch (err) {
    throw new Error(`Failed to run git diff against base ${baseSha}: ${err.message}`);
  }
}

export function getGitDiffReasonCodes(baseSha, targetSha = 'HEAD', repoRoot = REPO_ROOT) {
  try {
    const diffText = execFileSync('git', ['diff', baseSha, targetSha], {
      cwd: repoRoot,
      encoding: 'utf8'
    });
    // Extract reason-code-like tokens in added/modified lines
    const reasonRegex = /^[+]line\s*.*|\+[^+].*\b([A-Z][A-Z0-9_]{3,}_(?:PROVEN|UNRESOLVED|FAILED|REQUIRED|CANDIDATE|MATCH|DISPATCH|ISOLATION|ALLOWLIST|REJECTED|DETECTED|ACTIVE|FALLBACK|UNVERIFIED|AMBIGUOUS|READ|TARGET))\b/gm;
    const matches = new Set();
    let m;
    while ((m = reasonRegex.exec(diffText)) !== null) {
      if (m[1]) matches.add(m[1]);
    }
    return [...matches];
  } catch {
    return [];
  }
}

export function classifyAllTestPackages(repoRoot = REPO_ROOT) {
  const testsDir = join(repoRoot, 'tests');
  const files = readdirSync(testsDir)
    .filter(f => (f.startsWith('conf-map') || f.startsWith('trace-map')) && (f.endsWith('.test.mjs') || f.endsWith('.test.js')))
    .map(f => `tests/${f}`);

  const packageMap = new Map();
  for (const f of files) {
    const content = readFileSync(join(repoRoot, f), 'utf8');
    const families = classifyContentFamilies(content);
    packageMap.set(f, families);
  }
  return packageMap;
}

export function selectTests(baseSha, targetSha = 'HEAD', repoRoot = REPO_ROOT) {
  const changedFiles = getGitDiffFiles(baseSha, targetSha, repoRoot);
  const changedReasons = getGitDiffReasonCodes(baseSha, targetSha, repoRoot);

  const affectedFamilies = new Set();
  let failClosedToAll = false;
  let failClosedReason = null;

  if (changedFiles.length === 0) {
    return {
      baseSha,
      changedFiles: [],
      affectedFamilies: [],
      selectedPackages: [],
      failClosed: false,
      reason: 'No files changed'
    };
  }

  // 1. Map changed files
  for (const file of changedFiles) {
    const families = mapFileToFamilies(file);
    if (families.size === ALL_FAMILIES.length) {
      failClosedToAll = true;
      failClosedReason = `Foundational or unmapped file changed: ${file}`;
      for (const fam of ALL_FAMILIES) affectedFamilies.add(fam);
      break;
    }
    for (const fam of families) {
      affectedFamilies.add(fam);
    }
  }

  // 2. Map changed reason codes
  for (const r of changedReasons) {
    const fam = mapReasonToFamily(r);
    if (fam) affectedFamilies.add(fam);
  }

  // 3. Select matching test packages
  const testPackageMap = classifyAllTestPackages(repoRoot);
  const selected = new Set();

  // If a test file itself was changed, always select it
  for (const file of changedFiles) {
    if ((file.startsWith('tests/conf-map') || file.startsWith('tests/trace-map')) && (file.endsWith('.test.mjs') || file.endsWith('.test.js'))) {
      selected.add(file);
    }
  }

  if (failClosedToAll) {
    for (const pkg of testPackageMap.keys()) {
      selected.add(pkg);
    }
  } else {
    for (const [pkg, families] of testPackageMap.entries()) {
      if (families.some(f => affectedFamilies.has(f))) {
        selected.add(pkg);
      }
    }
  }

  return {
    baseSha,
    changedFiles,
    changedReasons,
    affectedFamilies: [...affectedFamilies].sort(),
    selectedPackages: [...selected].sort(),
    failClosed: failClosedToAll,
    failClosedReason
  };
}

async function main() {
  const options = parseArgs();
  const result = selectTests(options.base, options.target, options.repoRoot);

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (options.list) {
    for (const pkg of result.selectedPackages) {
      console.log(pkg);
    }
    return;
  }

  console.log(`[TEST-SELECT] Base SHA: ${result.baseSha}`);
  console.log(`[TEST-SELECT] Changed files (${result.changedFiles.length}):`);
  for (const f of result.changedFiles) console.log(`  - ${f}`);
  
  if (result.failClosed) {
    console.log(`[TEST-SELECT] FAIL-CLOSED ACTIVATED: ${result.failClosedReason}`);
  }
  
  console.log(`[TEST-SELECT] Affected families (${result.affectedFamilies.length}): ${result.affectedFamilies.join(', ')}`);
  console.log(`[TEST-SELECT] Selected packages (${result.selectedPackages.length} / 144):`);
  for (const pkg of result.selectedPackages.slice(0, 15)) {
    console.log(`  - ${pkg}`);
  }
  if (result.selectedPackages.length > 15) {
    console.log(`  ... and ${result.selectedPackages.length - 15} more packages.`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch(err => {
    console.error('[TEST-SELECT] Fatal error:', err);
    process.exit(1);
  });
}
