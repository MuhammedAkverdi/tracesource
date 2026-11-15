#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeEngineHash, computeSourcesHash } from './lib/test-graph-lib.mjs';
import { GOLDEN_REGISTRY, createEngineEvaluator } from './lib/golden-registry.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_GOLDEN_DIR = join(REPO_ROOT, 'tests', 'golden');

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    packages: null,
    all: false,
    dest: DEFAULT_GOLDEN_DIR,
    repoRoot: REPO_ROOT
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--package' && i + 1 < args.length) {
      options.packages = args[++i].split(',').map(s => s.trim()).filter(Boolean);
    } else if (a === '--all') {
      options.all = true;
    } else if (a === '--dest' && i + 1 < args.length) {
      options.dest = resolve(args[++i]);
    } else if (a === '--repo-root' && i + 1 < args.length) {
      options.repoRoot = resolve(args[++i]);
    }
  }

  if (!options.packages && !options.all) {
    options.all = true;
  }
  return options;
}

export async function recordPackage(pkgDef, destDir, evaluator = null, repoRoot = REPO_ROOT, precomputedEngineHash = null) {
  mkdirSync(destDir, { recursive: true });
  const engineHash = precomputedEngineHash || computeEngineHash(null, repoRoot);
  const ev = evaluator || await createEngineEvaluator(repoRoot);
  const sources = await pkgDef.loadSources();
  const fixtureHash = computeSourcesHash(sources);

  const { outputs, deduplicated } = ev.evaluatePackage(pkgDef, sources, fixtureHash, pkgDef.cases);

  const record = {
    package: pkgDef.name,
    mode: pkgDef.mode || 'confidence-mapper',
    families: pkgDef.families,
    fixtureHash,
    engineHash,
    recordedAt: '2026-10-31T00:00:00.000Z',
    cases: outputs
  };

  const outPath = join(destDir, `${pkgDef.name}.json`);
  writeFileSync(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  const tag = deduplicated ? '[DEDUP_HIT]' : '[ENGINE_RUN]';
  console.log(`[GOLDEN-RECORD] ${tag} Wrote ${pkgDef.name} (${outputs.length} cases) -> ${outPath}`);
  return record;
}

async function main() {
  const options = parseArgs();
  const targets = options.packages
    ? GOLDEN_REGISTRY.filter(p => options.packages.includes(p.name))
    : GOLDEN_REGISTRY;

  if (targets.length === 0) {
    console.error(`[GOLDEN-RECORD] Package(s) not found: ${options.packages?.join(', ')}`);
    process.exit(1);
  }

  const evaluator = await createEngineEvaluator(options.repoRoot);
  const engineHash = computeEngineHash(null, options.repoRoot);
  console.log(`[GOLDEN-RECORD] Recording ${targets.length} packages into ${options.dest} (repoRoot: ${options.repoRoot})...`);
  for (const pkg of targets) {
    await recordPackage(pkg, options.dest, evaluator, options.repoRoot, engineHash);
  }
  const stats = evaluator.getStats();
  console.log(`[GOLDEN-RECORD] Done: ${targets.length} packages recorded | Unique fixtures evaluated: ${stats.uniqueEvaluations} | Shared fixture dedup hits: ${stats.dedupHits}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch(err => {
    console.error('[GOLDEN-RECORD] Fatal error:', err);
    process.exit(1);
  });
}
