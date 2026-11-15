// Private values are compared in memory; no values or matching excerpts are exported.
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
export function scanPrivacy(files, values) {
  const patterns = [/\bBearer\s+[A-Za-z0-9_.-]{24,}/u, /-----BEGIN(?: RSA)? PRIVATE KEY-----/u,
    /\b(?:Password|Pwd)\s*=[^;\r\n]{8,}/u, /"(?:requestBody|responseBody|postData|cookie|authorization)"\s*:\s*"[^"\r\n]+"/iu];
  let privateValueHits = 0, prohibitedPatternHits = 0;
  for (const file of files) { const text = readFileSync(file, 'utf8'); if (values.some(v => text.includes(v))) privateValueHits++; if (patterns.some(p => p.test(text))) prohibitedPatternHits++; }
  return { filesScanned: files.length, privateValueHits, prohibitedPatternHits, outcome: privateValueHits + prohibitedPatternHits ? 'FAIL' : 'PASS' };
}
if (process.argv[1]?.endsWith('privacy-scan.mjs')) {
  const privatePath = join(tmpdir(), 'trace-nopcommerce-e1-private');
  const values = ['private.json', 'score-private.json', 'r2-private.json'].filter(f => existsSync(join(privatePath, f)))
    .flatMap(f => Object.entries(JSON.parse(readFileSync(join(privatePath, f)))).filter(([k, v]) => typeof v === 'string' &&
      (v.length > 8 && /Password|Email|addr|city/iu.test(k) || v.length >= 4 && /^(dbUser|dbName|dbPassword)$/u.test(k))).map(([, v]) => v));
  const walk = root => readdirSync(root, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(root, e.name)) : /\.(?:json|jsonl|log|md)$/u.test(e.name) ? [join(root, e.name)] : []);
  const files = ['docs/evidence/E1-SCOREBOARD.json', 'docs/evidence/E1-SCOREBOARD.md', 'docs/evidence/nopcommerce-4.90.8-corpus.json', 'docs/BANK-E1-SCOREBOARD-20261004.md', 'kesin_bilgiler/CURRENT_STATE.md', 'tests/external-gate/README.md',
    ...walk('dist/nopcommerce-e1')].filter(f => existsSync(f) && !f.endsWith('privacy-scan.json') && !f.includes('score-driver\\obj') && !f.includes('score-driver\\bin'));
  const canary = 'SCAN_CANARY_12345678'; const canaryFile = 'dist/nopcommerce-e1/privacy-canary.txt'; writeFileSync(canaryFile, canary);
  if (scanPrivacy([canaryFile], [canary]).privateValueHits !== 1) throw new Error('PRIVACY_SCANNER_COUNTERFACTUAL_FAILED');
  const result = { schema: 'trace.e1.privacy/1', ...scanPrivacy(files, values), counterfactualPassed: true };
  writeFileSync('dist/nopcommerce-e1/privacy-scan.json', JSON.stringify(result, null, 2) + '\n'); console.log(JSON.stringify(result));
  process.exitCode = result.outcome === 'PASS' ? 0 : 1;
}
