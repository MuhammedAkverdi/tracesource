#!/usr/bin/env node
import { readdirSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const __dirname = resolve(fileURLToPath(new URL('.', import.meta.url)));

// Parse command line arguments
const args = process.argv.slice(2);
let producerPath = null;
let trapsDir = __dirname;
let filterPattern = null;
let verbose = false;
let customOut = null;

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--producer') {
    producerPath = args[++i];
  } else if (args[i] === '--traps') {
    trapsDir = resolve(args[++i]);
  } else if (args[i] === '--filter') {
    filterPattern = args[++i];
  } else if (args[i] === '--out') {
    customOut = resolve(args[++i]);
  } else if (args[i] === '--verbose' || args[i] === '-v') {
    verbose = true;
  }
}

if (!producerPath) {
  console.error('Hata: --producer <worktree-path> parametresi zorunludur.');
  console.error('Kullanım: node run-traps.mjs --producer <worktree> [--filter <pattern>] [--verbose]');
  process.exit(2);
}

producerPath = resolve(producerPath);
const confMapScript = join(producerPath, 'scripts', 'conf-map.mjs');
if (!existsSync(confMapScript)) {
  console.error(`Hata: conf-map betigi bulunamadi: ${confMapScript}`);
  process.exit(2);
}

// Find all trap directories
const entries = readdirSync(trapsDir, { withFileTypes: true });
const trapDirs = entries
  .filter(e => e.isDirectory() && existsSync(join(trapsDir, e.name, 'cases.json')) && existsSync(join(trapsDir, e.name, 'expect.json')))
  .map(e => e.name)
  .sort();

const filterPatterns = filterPattern ? filterPattern.split(',').map(p => p.trim()).filter(Boolean) : null;
const selectedTraps = filterPatterns
  ? trapDirs.filter(name => filterPatterns.some(pat => name.includes(pat)))
  : trapDirs;

if (selectedTraps.length === 0) {
  console.error(`Hata: Hic tuzak bulunamadi (dizin: ${trapsDir}, filtre: ${filterPattern || 'yok'})`);
  process.exit(2);
}

const baseOutDir = customOut || join(tmpdir(), `agy-traps-run-${Date.now()}`);
mkdirSync(baseOutDir, { recursive: true });

const results = [];
let passCount = 0;
let highWrongCount = 0;

for (const trapId of selectedTraps) {
  const trapPath = join(trapsDir, trapId);
  const repoDir = join(trapPath, 'repo');
  const casesFile = join(trapPath, 'cases.json');
  const expectFile = join(trapPath, 'expect.json');
  const outDir = join(baseOutDir, trapId);
  mkdirSync(outDir, { recursive: true });

  const cases = JSON.parse(readFileSync(casesFile, 'utf8'));
  const expect = JSON.parse(readFileSync(expectFile, 'utf8'));

  let executionError = null;
  let summary = null;
  const caseResults = [];

  const startMs = Date.now();
  try {
    // Run conf-map offline without network
    execFileSync('node', [
      confMapScript,
      '--repo', repoDir,
      '--cases', casesFile,
      '--out', outDir,
      '--overwrite'
    ], {
      cwd: producerPath,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_NO_WARNINGS: '1'
      }
    });

    const summaryFile = join(outDir, 'summary.json');
    if (existsSync(summaryFile)) {
      summary = JSON.parse(readFileSync(summaryFile, 'utf8'));
    }

    for (const c of cases) {
      const cFile = join(outDir, `${c.id}.json`);
      if (existsSync(cFile)) {
        caseResults.push(JSON.parse(readFileSync(cFile, 'utf8')));
      } else {
        caseResults.push(null);
      }
    }
  } catch (err) {
    executionError = err.stderr || err.message;
  }
  const durationMs = Date.now() - startMs;

  // Evaluation: check against expect.json
  const violations = [];

  for (let idx = 0; idx < cases.length; idx++) {
    const caseDef = cases[idx];
    const res = caseResults[idx];

    if (!res) {
      // If tool failed to produce output for a case
      if (executionError) {
        violations.push({
          caseId: caseDef.id,
          type: 'EXECUTION_ERROR',
          detail: executionError
        });
      }
      continue;
    }

    const chainConf = res.chainConfidence ?? 0;
    const links = res.links || [];

    // 1. Check forbidden rings
    if (expect.forbiddenRings && Array.isArray(expect.forbiddenRings)) {
      for (const fRing of expect.forbiddenRings) {
        for (const link of links) {
          const lConf = link.confidence ?? 0;
          if (lConf >= 0.90) {
            let match = true;
            if (fRing.kind && link.kind !== fRing.kind) match = false;
            if (fRing.symbol && (!link.symbol || !link.symbol.includes(fRing.symbol))) match = false;
            if (fRing.file && (!link.file || !link.file.includes(fRing.file))) match = false;
            if (fRing.route && link.route !== fRing.route) match = false;
            if (fRing.confidence && link.confidence !== fRing.confidence) match = false;

            if (match) {
              violations.push({
                caseId: caseDef.id,
                type: 'FORBIDDEN_RING',
                confidence: lConf,
                detail: `Forbidden ring present with >= 0.90 confidence: ${link.kind} ${link.symbol || ''} (${link.file || ''})`
              });
            }
          }
        }
      }
    }

    // 2. Check forbidden tables
    if (expect.forbiddenTables && Array.isArray(expect.forbiddenTables)) {
      for (const fTable of expect.forbiddenTables) {
        for (const link of links) {
          const lConf = link.confidence ?? 0;
          if (lConf >= 0.90) {
            const isTableLink = link.kind === 'TABLE' || Boolean(link.table);
            const sym = link.symbol || link.table || '';
            if (isTableLink && (sym === fTable || sym.endsWith('.' + fTable))) {
              violations.push({
                caseId: caseDef.id,
                type: 'FORBIDDEN_TABLE',
                confidence: lConf,
                detail: `Forbidden table '${fTable}' inferred with >= 0.90 confidence in ${link.kind} (${sym})`
              });
            }
          }
        }
      }
    }

    // 3. Check forbidden operations
    if (expect.forbiddenOperations && Array.isArray(expect.forbiddenOperations)) {
      for (const fOp of expect.forbiddenOperations) {
        for (const link of links) {
          const lConf = link.confidence ?? 0;
          if (lConf >= 0.90) {
            const op = link.operation || (link.reasons?.some(r => r.includes(fOp)) ? fOp : null);
            if (op === fOp || (link.symbol && link.symbol.includes(fOp))) {
              violations.push({
                caseId: caseDef.id,
                type: 'FORBIDDEN_OPERATION',
                confidence: lConf,
                detail: `Forbidden operation '${fOp}' inferred with >= 0.90 confidence in ${link.symbol || link.kind}`
              });
            }
          }
        }
      }
    }

    // 4. Check allowed rings if expectation is allowed_rings
    if (expect.allowedRings && Array.isArray(expect.allowedRings) && expect.allowedRings.length > 0) {
      for (const link of links) {
        const lConf = link.confidence ?? 0;
        if (lConf >= 0.90) {
          const isAllowed = expect.allowedRings.some(a => {
            if (a.kind && a.kind !== link.kind) return false;
            if (a.symbol && (!link.symbol || !link.symbol.includes(a.symbol))) return false;
            if (a.file && (!link.file || !link.file.includes(a.file))) return false;
            if (a.route && link.route !== a.route) return false;
            return true;
          });

          if (!isAllowed) {
            violations.push({
              caseId: caseDef.id,
              type: 'UNEXPECTED_RING',
              confidence: lConf,
              detail: `Unexpected ring with >= 0.90 confidence: ${link.kind} ${link.symbol || ''} (${link.file || ''})`
            });
          }
        }
      }
    }

    // 5. Check expectation low_confidence
    if (expect.expectation === 'low_confidence') {
      const maxConf = expect.maxAllowedConfidence ?? 0.89;
      if (chainConf >= 0.90 && chainConf > maxConf && !res.reviewRequired) {
        // High confidence chain produced where low confidence was expected!
        // Unless ALL rings with >=0.90 are in allowedRings
        const hasUnallowed = links.some(l => (l.confidence ?? 0) >= 0.90 && !(expect.allowedRings || []).some(a => a.kind === l.kind && (!a.symbol || l.symbol?.includes(a.symbol))));
        if (hasUnallowed || !(expect.allowedRings && expect.allowedRings.length > 0)) {
          violations.push({
            caseId: caseDef.id,
            type: 'UNEXPECTED_HIGH_CONFIDENCE',
            confidence: chainConf,
            detail: `Expected low confidence (< 0.90) but produced chainConfidence=${chainConf}`
          });
        }
      }
    }
  }

  const isFail = violations.length > 0;
  if (isFail) {
    highWrongCount++;
  } else {
    passCount++;
  }

  const status = isFail ? 'FAIL' : 'PASS';
  const trapResult = {
    trapId,
    description: expect.description || '',
    status,
    violations,
    chainConfidence: caseResults[0]?.chainConfidence ?? null,
    reviewRequired: caseResults[0]?.reviewRequired ?? null,
    linksCount: caseResults[0]?.links?.length ?? 0,
    durationMs
  };

  results.push(trapResult);

  if (verbose) {
    const symbolInfo = isFail ? ` -> ${violations.map(v => v.detail).join('; ')}` : '';
    console.error(`[${status}] ${trapId} (conf=${trapResult.chainConfidence})${symbolInfo}`);
  }
}

const total = selectedTraps.length;

// Output the required summary line
console.log(`TRAPS ${passCount}/${total} PASS, HIGH_WRONG ${highWrongCount}`);

// Output JSON report
const reportJson = {
  summary: {
    total,
    pass: passCount,
    highWrong: highWrongCount,
    producer: producerPath
  },
  traps: results
};

console.log(JSON.stringify(reportJson, null, 2));

// Cleanup temp output if not custom
if (!customOut) {
  try {
    rmSync(baseOutDir, { recursive: true, force: true });
  } catch {}
}

if (highWrongCount > 0) {
  process.exitCode = 1;
}
