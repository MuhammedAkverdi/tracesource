import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import {
  renderFacts,
  uijsFacts,
  GraphAssembler,
  hashEvidenceGraph,
  legacyCaseToFacts,
  nativeUijsShadowPolicy,
  evaluateClaim,
  toConfMapV1,
  computeShadowDiff,
  extractSideBranches
} from '../packages/evidence-graph/index.js';
import { compareShadowOutputs } from '../scripts/m3-shadow-compare.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));

function run(sources, input) {
  const render = [], uijs = [], http = [];
  const legacy = createConfidenceMapper(sources, {
    semantic: true,
    onRenderAnalysis: (r) => render.push(r),
    onUijsAnalysis: (r) => uijs.push(r),
    onHttpAnalysis: (r) => http.push(r)
  })(input);
  const sha = (s) => createHash('sha256').update(s).digest('hex');
  const sourceFiles = [...sources]
    .map(([file, text]) => ({ file, sha256: sha(text) }))
    .sort((a, b) => a.file.localeCompare(b.file));
  const snapshot = { snapshotHash: sha(JSON.stringify(sourceFiles)), sourceFiles, projectIds: ['App'] };
  const facts = legacyCaseToFacts(snapshot, legacy, {
    nativeRender: true,
    renderAnalysis: render,
    nativeUijs: true,
    uijsAnalysis: uijs,
    nativeHttp: true,
    httpAnalysis: http
  });
  const graph = GraphAssembler.ingest(facts);
  const policy = nativeUijsShadowPolicy(facts, legacy);
  const root = facts.find((f) => f.type === 'NODE' && f.node.attributes.legacyLinkIndex === 0).node.id;
  const promotion = evaluateClaim(legacy.id, root, graph, policy);
  const out = toConfMapV1(promotion, graph);
  const diff = computeShadowDiff(snapshot, legacy, promotion, out, { graph, policy });
  return {
    legacy,
    render,
    uijs,
    snapshot,
    facts,
    graph,
    promotion,
    out,
    native: renderFacts(snapshot, render),
    nativeUijs: uijsFacts(snapshot, uijs),
    diff,
    sideBranches: extractSideBranches(graph, policy)
  };
}

const baseInput = { id: 'm3-15', page: '/Home/Index', selector: '#go', interaction: 'click' };

function buildSource(markup = '<button id="go" onclick="alert(1)">Go</button>', action = 'return View();') {
  return new Map([
    [
      'App/App.csproj',
      '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'
    ],
    [
      'App/Program.cs',
      'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapDefaultControllerRoute();app.Run();'
    ],
    [
      'App/Controllers/HomeController.cs',
      `using Microsoft.AspNetCore.Mvc; public class HomeController:Controller {public IActionResult Index()=>View();public IActionResult Show(string name){${action}}}`
    ],
    ['App/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['App/Views/Home/Index.cshtml', markup],
    ['App/Views/Home/Show.cshtml', '<span>Show</span>']
  ]);
}

function addComponent(s, name = 'Remote', body = 'remote.Read();', template = '<span>Component</span>') {
  if (!s.has('External/External.csproj')) {
    s.set(
      'External/External.csproj',
      '<Project Sdk="Microsoft.NET.Sdk.Razor"><PropertyGroup><TargetFramework>net8.0</TargetFramework><AddRazorSupportForMvc>true</AddRazorSupportForMvc></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App"/></ItemGroup></Project>'
    );
    s.set(
      'App/App.csproj',
      s.get('App/App.csproj').replace('</Project>', '<ItemGroup><ProjectReference Include="../External/External.csproj"/></ItemGroup></Project>')
    );
    s.set('External/IRemote.cs', 'using Refit; public interface IRemote {[Get("/api/items")]System.Threading.Tasks.Task<string> Read();}');
  }
  s.set(
    `External/${name}ViewComponent.cs`,
    `using Microsoft.AspNetCore.Mvc;public class ${name}ViewComponent:ViewComponent {public IRemote remote;public IViewComponentResult Invoke(){${body}return View();}}`
  );
  s.set(`External/Views/Shared/Components/${name}/Default.cshtml`, template);
}

test('Negative 1 (K12 Exception a): clicked button inside ViewComponent with missing/unverified component source blocks main path (HIGH_WRONG=0)', () => {
  const s = buildSource('@await Component.InvokeAsync("MissingComp")');
  s.set(
    'App/App.csproj',
    s.get('App/App.csproj').replace('</Project>', '<ItemGroup><Reference Include="CompiledRcl"><HintPath>lib/CompiledRcl.dll</HintPath></Reference></ItemGroup></Project>')
  );
  s.set('App/Views/Shared/Components/MissingComp/Default.cshtml', '<button id="go" onclick="alert(1)">Go</button>');
  const r = run(s, baseInput);
  assert.ok(r.out.chainConfidence < 0.9, 'HIGH_WRONG=0: main path must be blocked when UI is inside unverified ViewComponent');
  assert.equal(r.out.reviewRequired, true);
  assert.equal(r.diff.safety.gate.passed, true);
  assert.ok(r.render[0].renderEdges.some((e) => e.component && e.mainPath === true && e.mainPathReason === 'UI_INSIDE_COMPONENT'));
  assert.ok(r.native.some((f) => f.type === 'OBLIGATION' && f.code === 'RENDER_COMPONENT_SELECTION_UNVERIFIED'));

  // Also verify when component source exists but has an unverified effect call
  const s2 = buildSource('@await Component.InvokeAsync("Remote")');
  addComponent(s2, 'Remote', 'remote.Read();', '<button id="go" onclick="alert(1)">Go</button>');
  const r2 = run(s2, baseInput);
  assert.ok(r2.out.chainConfidence < 0.9, 'HIGH_WRONG=0: main path must be blocked when UI is inside effectful ViewComponent');
  assert.equal(r2.out.reviewRequired, true);
  assert.equal(r2.render[0].compositionComponents[0].mainPath, true);
  assert.equal(r2.render[0].compositionComponents[0].mainPathReason, 'UI_INSIDE_COMPONENT');
});

test('Negative 2 (K12 Exception b): handler URL comes from data-url produced by ViewComponent -> main path depends on component (HIGH_WRONG=0)', () => {
  const s = buildSource(
    '@await Component.InvokeAsync("UrlProvider")<button id="go" type="button">Go</button><script src="/js/site.js"></script>',
    'return Ok();'
  );
  s.set(
    'App/wwwroot/js/site.js',
    'document.getElementById("go").addEventListener("click", function() { var u = document.getElementById("comp-cfg").getAttribute("data-url"); fetch(u); });'
  );
  addComponent(
    s,
    'UrlProvider',
    'remote.Read();',
    '<div id="comp-cfg" data-url="/Home/Show"></div>'
  );
  const r = run(s, baseInput);
  assert.equal(r.render[0].compositionComponents[0].mainPath, true);
  assert.equal(r.render[0].compositionComponents[0].mainPathReason, 'HANDLER_INPUT_FROM_COMPONENT');
  assert.ok(r.out.chainConfidence < 0.9, 'HIGH_WRONG=0: main path must be blocked when handler reads data-url from component');
  assert.equal(r.out.reviewRequired, true);
  assert.equal(r.diff.safety.gate.passed, true);
});

test('Negative 3 (K12 Exception c): action returns ViewComponent("X") -> component is on the main path (HIGH_WRONG=0)', () => {
  const s = buildSource('<a id="go" href="/Home/Show">Show</a>', 'return ViewComponent("Remote");');
  addComponent(s, 'Remote', 'remote.Read();', '<span>Component body</span>');
  const r = run(s, baseInput);
  const actionRender = r.render.find((x) => x.mode === 'ACTION');
  assert.ok(actionRender, 'Expected ACTION mode render analysis for return ViewComponent("X")');
  assert.equal(actionRender.directComponentCall, true);
  assert.equal(actionRender.compositionComponents[0].mainPath, true);
  assert.equal(actionRender.compositionComponents[0].mainPathReason, 'ACTION_CALLS_COMPONENT');
  assert.ok(r.out.chainConfidence < 0.9, 'HIGH_WRONG=0: return ViewComponent("X") puts X on the main path');
  assert.equal(r.out.reviewRequired, true);
  assert.equal(r.diff.safety.gate.passed, true);
});

test('Negative 4 (K12 Side Branch): layout ViewComponent making HTTP/Refit call does NOT block main path AND is visible as INCOMPLETE/reviewRequired in sideBranches', () => {
  const s = buildSource('<button id="go" onclick="alert(1)">Go</button>');
  s.set('App/Views/_ViewStart.cshtml', '@{Layout="_Layout";}');
  s.set('App/Views/Shared/_Layout.cshtml', '@await Component.InvokeAsync("Remote") @RenderBody()');
  addComponent(s, 'Remote', 'remote.Read();', '<span>Layout Banner</span>');
  const r = run(s, baseInput);

  // Main path is pure local UI (#go -> alert(1)), unaffected by layout's RemoteViewComponent
  assert.ok(r.out.chainConfidence >= 0.9, `Expected main path >= 0.90, got ${r.out.chainConfidence}`);
  assert.equal(r.out.reviewRequired, false);
  assert.equal(r.promotion.trace.proofStatus, 'PROVEN_STATIC');
  assert.equal(r.diff.safety.gate.passed, true);
  assert.ok(!/"(?:confidence|score|legacyCap)":/.test(JSON.stringify(r.native)), 'Provider must never emit scores');

  // Side branch is NOT hidden: reported in diff.sideBranches with reviewRequired=true and INCOMPLETE
  assert.equal(r.diff.sideBranches.length, 1);
  const sb = r.diff.sideBranches[0];
  assert.equal(sb.kind, 'VIEW_COMPONENT');
  assert.equal(sb.file, 'External/RemoteViewComponent.cs');
  assert.equal(sb.renderViewFile, 'App/Views/Shared/_Layout.cshtml');
  assert.equal(sb.reviewRequired, true);
  assert.equal(sb.status, 'INCOMPLETE');
  assert.equal(sb.completeness, 'INCOMPLETE');
  assert.equal(sb.confidence, 0.65);
  assert.ok(sb.obligationCodes.includes('RENDER_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED'));
  assert.deepEqual(sb.effectCalls, ['Read']);
});

test('Negative 5 (Determinism): source, observation, fact, and ingestion permutations produce identical graph hash and sideBranches', () => {
  const s = buildSource('<button id="go" onclick="alert(1)">Go</button>');
  s.set('App/Views/_ViewStart.cshtml', '@{Layout="_Layout";}');
  s.set('App/Views/Shared/_Layout.cshtml', '@await Component.InvokeAsync("Remote") @await Component.InvokeAsync("Quiet") @RenderBody()');
  addComponent(s, 'Remote', 'remote.Read();', '<span>Remote</span>');
  addComponent(s, 'Quiet', '', '<span>Quiet</span>');

  const a = run(s, baseInput);
  const b = run(new Map([...s].reverse()), baseInput);
  assert.deepEqual(a.render, b.render);
  assert.deepEqual(a.facts, b.facts);
  assert.deepEqual(a.diff.sideBranches, b.diff.sideBranches);
  assert.deepEqual(
    renderFacts(a.snapshot, [...a.render, ...a.render].reverse()),
    renderFacts(a.snapshot, a.render)
  );
  const reversedGraph = GraphAssembler.ingest([...b.facts].reverse());
  assert.equal(hashEvidenceGraph(a.graph), hashEvidenceGraph(reversedGraph));
  assert.deepEqual(extractSideBranches(a.graph), extractSideBranches(reversedGraph));
});

test('missing component source and template remain visible as an unresolved side branch', () => {
  const s = buildSource('@await Component.InvokeAsync("Missing")<button id="go" onclick="alert(1)">Go</button>');
  const r = run(s, baseInput);
  const branch = r.sideBranches.find(b => b.symbol === 'Missing');
  assert.ok(branch, 'An unresolved invocation must survive without a render edge');
  assert.equal(branch.reviewRequired, true);
  assert.ok(branch.obligationCodes.includes('RENDER_COMPONENT_SELECTION_UNVERIFIED'));
});

test('a conditional side component retains its own composition uncertainty', () => {
  const s = buildSource('@if (ViewBag.Show) { @await Component.InvokeAsync("Quiet") }<button id="go" onclick="alert(1)">Go</button>');
  addComponent(s, 'Quiet', '');
  const r = run(s, baseInput);
  const branch = r.sideBranches.find(b => String(b.symbol).startsWith('QuietViewComponent.'));
  assert.ok(branch);
  assert.equal(branch.reviewRequired, true);
  assert.ok(branch.obligationCodes.includes('RENDER_COMPOSITION_EFFECT_UNVERIFIED'));
});

test('a side render selection cannot certify effect closure without its own terminal', () => {
  const s = buildSource('@await Component.InvokeAsync("Quiet")<button id="go" onclick="alert(1)">Go</button>');
  addComponent(s, 'Quiet', '');
  const r = run(s, baseInput);
  assert.ok(r.out.chainConfidence >= 0.9);
  assert.equal(r.out.reviewRequired, false);
  const branch = r.sideBranches.find(b => String(b.symbol).startsWith('QuietViewComponent.'));
  assert.ok(branch);
  assert.ok(branch.confidence < 0.9, 'A relationship proof alone must not certify the side claim');
  assert.equal(branch.status, 'INCOMPLETE');
  assert.equal(branch.reviewRequired, true);
  assert.ok(branch.closureBlockerCodes.some(c => c.includes('MISSING_TERMINAL')));
});

test('M3-15 real CLI bank-twin-v3: default 41/41 byte-equal, K7 safe, sideBranches visible', () => {
  const root = process.env.TRACE_M315_EVIDENCE_DIR || mkdtempSync(join(tmpdir(), 'trace-m315-shadow-'));
  mkdirSync(root, { recursive: true });
  try {
    const loader = join(root, 'base-loader.mjs');
    writeFileSync(
      loader,
      `import {execFileSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
const repo=${JSON.stringify(repo.replaceAll('\\', '/').replace(/\/$/, ''))};
export async function load(url,context,next){if(url.startsWith('file:')){const file=fileURLToPath(url).replaceAll('\\\\','/');
if(file.startsWith(repo+'/')){const relative=file.slice(repo.length+1);if(relative.startsWith('packages/'))return {format:'module',shortCircuit:true,source:execFileSync('git',['show','143c8721:'+relative],{cwd:repo,encoding:'utf8',windowsHide:true})};}}return next(url,context);}`
    );
    for (const mode of ['base', 'candidate', 'default']) {
      const args =
        mode === 'base'
          ? ['--import', `data:text/javascript,import {register} from 'node:module';register(${JSON.stringify(pathToFileURL(loader).href)});`]
          : [];
      const command = [...args, join(repo, 'scripts/conf-map.mjs'), '--twin', join(repo, 'tests/bank-twin-v3'), '--out', join(root, mode)];
      if (mode !== 'default') command.push('--shadow-out', join(root, mode + '-shadow'));
      writeFileSync(join(root, mode + '-cli.log'), execFileSync(process.execPath, command, { cwd: repo, timeout: 900000, windowsHide: true, stdio: 'pipe' }));
    }
    const files = readdirSync(join(root, 'base')).sort();
    assert.equal(files.length, 41);
    for (const mode of ['candidate', 'default']) {
      assert.deepEqual(readdirSync(join(root, mode)).sort(), files);
      for (const file of files) {
        assert.deepEqual(readFileSync(join(root, 'base', file)), readFileSync(join(root, mode, file)), `${mode}/${file}`);
      }
    }
    const read = (mode) => files.filter((f) => f !== 'summary.json').map((f) => JSON.parse(readFileSync(join(root, mode + '-shadow', f), 'utf8')));
    const before = read('base');
    const after = read('candidate');
    const count = (rows) => ({
      classes: Object.fromEntries(
        Object.keys(rows[0].safety.classCounts).map((k) => [
          k,
          {
            fields: rows.reduce((n, d) => n + (d.safety.classCounts[k] || 0), 0),
            cases: rows.filter((d) => d.safety.classCounts[k] > 0).length
          }
        ])
      ),
      green: rows.filter((d) => !d.graph.reviewRequired && d.graph.chain >= 0.9).length
    });
    const beforeStats = count(before);
    const afterStats = count(after);
    const k7 = compareShadowOutputs({
      legacy: join(root, 'candidate'),
      shadow: join(root, 'candidate-shadow'),
      json: join(root, 'compare.json')
    }).gate;
    writeFileSync(join(root, 'metrics.json'), JSON.stringify({
      base: '143c8721', defaultByteEqual: files.length, before: beforeStats, after: afterStats, k7,
      sideBranches: after.reduce((n, d) => n + d.sideBranches.length, 0),
      sideBranchReview: after.reduce((n, d) => n + d.sideBranches.filter(b => b.reviewRequired).length, 0)
    }, null, 2));

    assert.equal(k7.passed, true, JSON.stringify(k7));
    assert.equal(beforeStats.classes.NATIVE_RENDER_STRICTER.cases, 40);
    assert.equal(beforeStats.classes.NATIVE_RENDER_STRICTER.fields, 59);
    assert.ok(afterStats.classes.NATIVE_RENDER_STRICTER.cases < beforeStats.classes.NATIVE_RENDER_STRICTER.cases);
    assert.ok(afterStats.classes.NATIVE_RENDER_STRICTER.fields < beforeStats.classes.NATIVE_RENDER_STRICTER.fields);
    assert.equal(afterStats.classes.NATIVE_UIJS_STRICTER.cases, 0);
    assert.equal(afterStats.classes.NATIVE_DI_STRICTER.cases, 0);
    assert.equal(beforeStats.green, 0);
    assert.ok(afterStats.green > beforeStats.green);

    for (const d of after) {
      assert.equal(d.safety.gate.passed, true, d.caseId);
      assert.equal(d.graph.legacyEvidenceCountByFamily.UI_JS, 0, d.caseId);
      assert.ok(Array.isArray(d.sideBranches) && d.sideBranches.length >= 2, `${d.caseId}: expected sideBranches`);
      assert.ok(d.sideBranches.some((sb) => sb.reviewRequired === true && sb.status === 'INCOMPLETE'), `${d.caseId}: expected incomplete sideBranch`);
    }
    const bt11 = after.find((d) => d.caseId === 'BT2-011');
    // K12 does not manufacture a missing main-path terminal (NotificationAlerts).
    assert.equal(bt11.graph.reviewRequired, true);
    assert.ok(bt11.safety.changes.some(c => c.class === 'CLOSURE_TERMINAL_UNPROVEN'));
    assert.ok(!bt11.sideBranches.some((sb) => String(sb.symbol).startsWith('NotificationAlertsViewComponent.')));
    assert.ok(bt11.sideBranches.some((sb) => String(sb.symbol).startsWith('MenuViewComponent.') && sb.reviewRequired));
    assert.ok(bt11.sideBranches.some((sb) => String(sb.symbol).startsWith('AccountSummaryViewComponent.') && sb.reviewRequired));
  } finally {
    if (!process.env.TRACE_M315_EVIDENCE_DIR) rmSync(root, { recursive: true, force: true });
  }
});
