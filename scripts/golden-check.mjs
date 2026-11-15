#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeEngineHash, computeSourcesHash, compareOutputs } from './lib/test-graph-lib.mjs';
import { GOLDEN_REGISTRY, createEngineEvaluator } from './lib/golden-registry.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_GOLDEN_DIR = join(REPO_ROOT, 'tests', 'golden');

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    packages: null,
    families: null,
    goldenDir: DEFAULT_GOLDEN_DIR,
    repoRoot: REPO_ROOT,
    force: false,
    json: false
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--package' && i + 1 < args.length) {
      options.packages = args[++i].split(',').map(s => s.trim()).filter(Boolean);
    } else if ((a === '--family' || a === '--families') && i + 1 < args.length) {
      options.families = args[++i].split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    } else if (a === '--golden-dir' && i + 1 < args.length) {
      options.goldenDir = resolve(args[++i]);
    } else if (a === '--repo-root' && i + 1 < args.length) {
      options.repoRoot = resolve(args[++i]);
    } else if (a === '--force') {
      options.force = true;
    } else if (a === '--json') {
      options.json = true;
    }
  }

  return options;
}

export async function checkGoldenFile(goldenPath, currentEngineHash, force = false, evaluator = null, repoRoot = REPO_ROOT) {
  const golden = JSON.parse(readFileSync(goldenPath, 'utf8'));
  const regEntry = GOLDEN_REGISTRY.find(r => r.name === golden.package);
  if (!regEntry) {
    return {
      package: golden.package,
      status: 'YAPI',
      cacheHit: false,
      deduplicated: false,
      reason: `Package ${golden.package} not found in GOLDEN_REGISTRY`
    };
  }

  const sources = await regEntry.loadSources();
  const currentFixtureHash = computeSourcesHash(sources);

  const fixtureMatch = currentFixtureHash === golden.fixtureHash;
  const engineMatch = currentEngineHash === golden.engineHash;

  if (!force && fixtureMatch && engineMatch) {
    return {
      package: golden.package,
      families: golden.families,
      status: 'AYNI',
      cacheHit: true,
      deduplicated: false,
      differences: []
    };
  }

  const ev = evaluator || await createEngineEvaluator(repoRoot);
  const { outputs: currentCases, deduplicated } = ev.evaluatePackage(regEntry, sources, currentFixtureHash, golden.cases);

  const comparison = compareOutputs(golden.cases, currentCases);
  return {
    package: golden.package,
    families: golden.families,
    status: comparison.status,
    cacheHit: false,
    deduplicated,
    differences: comparison.differences
  };
}

export async function runGoldenCheck(options = {}) {
  const goldenDir = options.goldenDir || DEFAULT_GOLDEN_DIR;
  const repoRoot = options.repoRoot || REPO_ROOT;
  if (!existsSync(goldenDir)) {
    throw new Error(`Golden directory does not exist: ${goldenDir}. Run scripts/golden-record.mjs first.`);
  }

  const files = readdirSync(goldenDir).filter(f => f.endsWith('.json')).sort();
  if (files.length === 0) {
    throw new Error(`No golden records found in ${goldenDir}. Run scripts/golden-record.mjs first.`);
  }

  const currentEngineHash = computeEngineHash(null, repoRoot);
  const evaluator = await createEngineEvaluator(repoRoot);
  const results = [];

  const filterPackages = options.packages || (options.package ? [options.package] : null);

  for (const file of files) {
    const fullPath = join(goldenDir, file);
    const golden = JSON.parse(readFileSync(fullPath, 'utf8'));

    if (filterPackages && !filterPackages.includes(golden.package)) continue;

    if (options.families && options.families.length > 0) {
      const pkgFamilies = (golden.families || []).map(f => f.toUpperCase());
      const matches = options.families.some(f => pkgFamilies.includes(f));
      if (!matches) continue;
    }

    const check = await checkGoldenFile(fullPath, currentEngineHash, options.force, evaluator, repoRoot);
    results.push(check);
  }

  const stats = evaluator.getStats();
  const summary = {
    total: results.length,
    cacheHits: results.filter(r => r.cacheHit).length,
    uniqueFixturesEvaluated: stats.uniqueEvaluations,
    deduplicatedFixtureHits: stats.dedupHits,
    ayni: results.filter(r => r.status === 'AYNI').length,
    dusus: results.filter(r => r.status === 'DUSUS').length,
    artis: results.filter(r => r.status === 'ARTIS').length,
    yapi: results.filter(r => r.status === 'YAPI').length,
    verdict: results.some(r => r.status === 'DUSUS' || r.status === 'YAPI') ? 'FAIL' : (results.some(r => r.status === 'ARTIS') ? 'NEEDS_REVIEW' : 'PASS'),
    results
  };

  return summary;
}

async function main() {
  const options = parseArgs();
  if (!options.json) {
    console.log(`[GOLDEN-CHECK] Checking golden corpus in ${options.goldenDir} (repoRoot: ${options.repoRoot})...`);
    if (options.families) console.log(`[GOLDEN-CHECK] Filtered families: ${options.families.join(', ')}`);
    if (options.packages) console.log(`[GOLDEN-CHECK] Filtered packages: ${options.packages.join(', ')}`);
  }

  const summary = await runGoldenCheck(options);

  if (options.json) {
    console.log(JSON.stringify(summary, null, 2));
    process.exit(summary.verdict === 'FAIL' ? 1 : 0);
  }

  console.log('\n--- GOLDEN CHECK RESULTS ---');
  for (const r of summary.results) {
    const cacheTag = r.cacheHit ? '[CACHE_HIT]' : (r.deduplicated ? '[DEDUP_HIT]' : '[EVALUATED]');
    console.log(`${r.package.padEnd(36)} : ${r.status.padEnd(6)} ${cacheTag}`);
    if (r.differences && r.differences.length > 0) {
      for (const d of r.differences) {
        console.log(`   - ${d.type} on case ${d.caseId}: ${JSON.stringify(d)}`);
      }
    }
  }

  console.log('----------------------------');
  console.log(`Total: ${summary.total} | Cache hits: ${summary.cacheHits} | Unique fixtures run: ${summary.uniqueFixturesEvaluated} | Dedup hits: ${summary.deduplicatedFixtureHits} | AYNI: ${summary.ayni} | DUSUS: ${summary.dusus} | ARTIS: ${summary.artis} | YAPI: ${summary.yapi}`);
  console.log(`Verdict: ${summary.verdict}`);

  if (summary.verdict === 'FAIL') {
    console.error('[GOLDEN-CHECK] FAIL: DUSUS or YAPI detected! Violates BRIEF-RULES §3 additive-only.');
    process.exit(1);
  } else if (summary.verdict === 'NEEDS_REVIEW') {
    console.log('[GOLDEN-CHECK] NOTICE: ARTIS detected. Confidence increase requires lead review.');
    process.exit(0);
  } else {
    console.log('[GOLDEN-CHECK] ALL PASS: 100% identical deterministic output.');
    process.exit(0);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch(err => {
    console.error('[GOLDEN-CHECK] Fatal error:', err);
    process.exit(1);
  });
}
