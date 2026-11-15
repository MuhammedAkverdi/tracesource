import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverTraceMap } from '../packages/cli/src/trace-map-discover.js';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';

function fixture(t, create = 'return await Index(choice);', extra = '', partial = '') {
  const base = mkdtempSync(join(tmpdir(), 'trace-write-discover-')), repo = join(base, 'repo');
  const put = (file, text) => { const path = join(repo, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  t.after(() => rmSync(base, { recursive: true, force: true }));
  put('Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  put('Web/WizardController.cs', `using System.Threading.Tasks; using Microsoft.AspNetCore.Mvc;
  [Route("wizard")] public ${partial}class WizardController : Controller {
    [HttpGet("")] public async Task<IActionResult> Index(int? choice) { return View(new object()); }
    [HttpGet("create")] public async Task<IActionResult> Create(int? choice) { ${create} }
    [HttpPost("save")] public IActionResult Save() => Ok();
    ${extra}
  }`);
  for (const view of ['Index', 'Create']) put('Web/Views/Wizard/' + view + '.cshtml', '<form method="post" action="/wizard/save"><div class="modal"><button id="confirm" type="submit">Save</button></div></form>');
  return { base, repo, put };
}
const createCandidate = discovery => discovery.cases.find(c => c.source.file.endsWith('/Create.cshtml') && c.selector === '#confirm');

test('write S3: local async action delegation discovers and traces the requesting view', t => {
  const f = fixture(t), out = join(f.base, 'out');
  const summary = runTraceMap({ repo: f.repo, out, progress: () => {} });
  assert.equal(summary.pageUnknown, 0);
  const c = createCandidate(JSON.parse(readFileSync(join(out, 'zincirler.json'))));
  assert.equal(c.page, '/wizard/create');
  assert.deepEqual(c.flags, []);
  assert.ok(c.chainConfidence >= .9);
  assert.ok(c.links.some(l => l.kind === 'FORM' && l.file === 'Web/Views/Wizard/Create.cshtml'));
  assert.equal(c.links.some(l => l.kind === 'UI' && l.file.endsWith('/Index.cshtml')), false);
});

test('write S3: expression-bodied this-qualified forwarding preserves the requesting view', t => {
  const f = fixture(t);
  f.put('Web/WizardController.cs', '[Route("wizard")] public class WizardController : Controller { [HttpGet("")] public object Index()=>View(); [HttpGet("create")] public object Create()=>this.Index(); }');
  assert.equal(createCandidate(discoverTraceMap({ repo: f.repo })).page, '/wizard/create');
});

test('write S3: an action alias remains the requested view name through delegation', t => {
  const f = fixture(t);
  f.put('Web/WizardController.cs', '[Route("wizard")] public class WizardController : Controller { [HttpGet("")] public object Index()=>View(); [ActionName("Create")][HttpGet("create")] public object Start()=>this.Index(); }');
  assert.equal(createCandidate(discoverTraceMap({ repo: f.repo })).page, '/wizard/create');
});

for (const [name, body, extra, partial] of [
  ['overloaded target', 'return await Index(choice);', 'private Task<IActionResult> Index(string choice) => null;'],
  ['foreign receiver', 'return await other.Index(choice);'],
  ['wrong arity', 'return await Index();'],
  ['extra statements', 'Log(); return await Index(choice);'],
  ['conditional return', 'if (choice.HasValue) return await Index(choice); return NotFound();'],
  ['partial controller', 'return await Index(choice);', '', 'partial '],
  ['cycle', 'return await Again(choice);', '[HttpGet("again")] public async Task<IActionResult> Again(int? choice) { return await Create(choice); }']
]) test('write S3 negative: ' + name + ' remains PAGE_UNKNOWN', t => {
  const f = fixture(t, body, extra, partial);
  const c = createCandidate(discoverTraceMap({ repo: f.repo }));
  assert.equal(c.page, '');
  assert.ok(c.flags.includes('PAGE_UNKNOWN'));
});

test('write S3 negative: a virtual target does not prove the returned view', t => {
  const f = fixture(t);
  f.put('Web/WizardController.cs', '[Route("wizard")] public class WizardController : Controller { [HttpGet("")] public virtual object Index()=>View(); [HttpGet("create")] public object Create()=>Index(); }');
  assert.equal(createCandidate(discoverTraceMap({ repo: f.repo })).page, '');
});

test('write S3 negative: a delegate parameter shadowing the action name is not local action forwarding', t => {
  const f = fixture(t);
  f.put('Web/WizardController.cs', '[Route("wizard")] public class WizardController : Controller { [HttpGet("")] public object Index()=>View(); [HttpGet("create")] public object Create(Func<object> Index)=>Index(); }');
  assert.equal(createCandidate(discoverTraceMap({ repo: f.repo })).page, '');
});

test('write S3 negative: explicit named View results never fabricate a conventional Create view', t => {
  const f = fixture(t);
  f.put('Web/WizardController.cs', '[Route("wizard")] public class WizardController : Controller { [HttpGet("")] public object Index()=>View("Done"); [HttpGet("create")] public object Create()=>Index(); }');
  assert.equal(createCandidate(discoverTraceMap({ repo: f.repo })).page, '');
});
