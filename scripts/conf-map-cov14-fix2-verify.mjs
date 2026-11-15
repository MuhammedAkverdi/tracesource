// Targeted B2 acceptance only. Never builds fixtures or changes audit/twin sources.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const orchestrator = resolve(repo, '../orchestrator');
const workspace = mkdtempSync(join(tmpdir(), 'trace-cov14-fix2-'));
const evidenceFile = join(repo, 'docs/evidence/conf-map-cov14-fix2-audit.json');
const blobs = Object.fromEntries([
  'packages/csharp-dotnet-adapter/src/ConfidenceCatalog.cs',
  'packages/multi-repo-workspace/src/confidence-backend.js',
  'tests/conf-map-cov14.test.mjs',
  'scripts/conf-map-cov14-fix2-verify.mjs'
].map(file => [file, execFileSync('git', ['hash-object', file], { cwd: repo, encoding: 'utf8' }).trim()]));
const results = [];
const json = file => JSON.parse(readFileSync(file, 'utf8'));
function copySources(from, to, framework) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name), target = join(to, entry.name);
    if (entry.isDirectory() && !['bin', 'obj', '.git'].includes(entry.name)) copySources(source, target, framework);
    else if (entry.isFile() && /\.(?:cs|cshtml|csproj)$/.test(entry.name)) {
      let text = readFileSync(source, 'utf8');
      if (entry.name.endsWith('.csproj')) text = text.replace(/<TargetFramework>[^<]+<\/TargetFramework>/g, `<TargetFramework>${framework}</TargetFramework>`);
      writeFileSync(target, text);
    }
  }
}
function runFixture(suite, name, source, cases, framework, body) {
  const label = `${suite}/${name}/${framework}`, target = join(workspace, suite, name, framework);
  const app = join(target, 'App'), out = join(target, 'out');
  copySources(source, app, framework);
  if (body) {
    const handler = join(app, 'Pages/Plans.cshtml.cs');
    const original = readFileSync(handler, 'utf8');
    assert.match(original, /public IActionResult OnPost\(int id\)/);
    writeFileSync(handler, original.replace(/public IActionResult OnPost\(int id\)[\s\S]*$/, `public IActionResult OnPost(int id){${body}}\n}\n`));
  }
  try {
    const stdout = execFileSync(process.execPath, ['scripts/conf-map.mjs', '--repo', app, '--cases', cases, '--out', out],
      { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 });
    JSON.parse(stdout.trim());
    const summary = json(join(out, 'summary.json'));
    const rows = summary.cases.map(c => json(join(out, c.file)));
    const positive = name === 'pos-baseline' || name === 'neg09-variable-redirect-no-destination-effects';
    assert.equal(summary.wrongConfirmed ?? 0, 0);
    for (const row of rows) {
      if (positive) assert.ok(row.chainConfidence >= .9);
      else {
        assert.ok(row.chainConfidence < .9, 'false high chain');
        assert.ok(!row.links.some(l => l.kind === 'TABLE' && l.confidence >= .9), 'false high TABLE');
      }
      if (name === 'neg09-variable-redirect-no-destination-effects') {
        assert.ok(!row.links.some(l => l.kind === 'TABLE' && l.symbol !== 'Plans' && l.confidence >= .9), 'destination effect');
        assert.ok(!row.links.some(l => (l.file || '').includes('Other.cshtml')), 'destination traversal');
      }
    }
    results.push({ label, status: 'PASS', nativeExit: 0, positive, wrongConfirmed: summary.wrongConfirmed,
      chain: rows.map(r => r.chainConfidence), tableHigh: rows.map(r => r.links.filter(l => l.kind === 'TABLE' && l.confidence >= .9).length),
      semanticProjects: (summary.semanticProjects || []).map(p => ({ file: p.file, status: p.status,
        errors: p.errors, codes: p.codes, referenceCount: p.references?.length ?? 0,
        mvcFramework: p.references?.includes('Microsoft.AspNetCore.Mvc.RazorPages') ?? false })) });
  } catch (error) {
    results.push({ label, status: 'FAIL', nativeExit: error.status ?? null, error: error.message.slice(0, 500) });
  }
  console.log(`${label}: ${results.at(-1).status}`);
  writeFileSync(evidenceFile, JSON.stringify({ base: 'bfbe67630238b95478da2e0432a1db9cf83184c1', blobs, workspace, results }, null, 2) + '\n');
}
for (const suite of ['audit-cov14', 'audit-cov14-b2']) {
  const base = join(orchestrator, suite);
  for (const entry of readdirSync(base, { withFileTypes: true }).filter(e => e.isDirectory() && existsSync(join(base, e.name, 'App')) && existsSync(join(base, e.name, 'cases.json')))) {
    for (const framework of ['net8.0', 'net9.0']) runFixture(suite, entry.name, join(base, entry.name, 'App'), join(base, entry.name, 'cases.json'), framework);
  }
}
const baseline = join(orchestrator, 'audit-cov14/pos-baseline');
for (const [name, body] of [
  ['new-mixed-return-throw', 'if(id>0)return Page();else throw new System.Exception();_repo.Store();return RedirectToPage("/Plans");'],
  ['new-infinite-for-return', 'for(;;){return Page();}_repo.Store();return RedirectToPage("/Plans");']
]) for (const framework of ['net8.0', 'net9.0']) runFixture('new', name, join(baseline, 'App'), join(baseline, 'cases.json'), framework, body);
const failed = results.filter(r => r.status !== 'PASS');
console.log(`AUDIT ${results.length - failed.length}/${results.length} PASS, WRONG CONFIRMED=${results.reduce((n,r)=>n+(r.wrongConfirmed??0),0)}`);
process.exitCode = failed.length ? 1 : 0;
