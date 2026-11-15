import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper, routeMatches } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

// Independent synthetic audit examples. No twin, GT or expected corpus fields.
const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><DefineConstants>LIVE</DefineConstants></PropertyGroup></Project>';
const input = { id:'synthetic', page:'/board', selector:'#go', interaction:'click' };
function fixture(script = "$(document).on('click','#go',function(){alert(1);});") {
  return new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Source.cs', `using Microsoft.AspNetCore.Mvc;
namespace Harbor;
[Route("board")] public class BoardController : Controller {
 [HttpGet("")] public object Index() => View();
 [HttpGet("item/{key:int}")] public object Item(int key) => null;
#if LIVE
 [HttpGet("live")] public object Selected() => null;
#else
 [HttpGet("retired")] public object Selected() => null;
#endif
}
public class BoardModel { public string Key => "letters"; }
`],
    ['Portal/Views/Board/Index.cshtml', '@model Harbor.BoardModel\n<button id="go" type="button" data-href="/board/item/@Model.Key"></button><script src="/lib/jquery.js"></script><script src="~/app.js"></script>'],
    ['Portal/wwwroot/app.js', script]
  ]);
}
const reasons = r => r.links.flatMap(l => l.reasons);

test('B2-H01: syntax and SemanticModel select the same explicit preprocessor branch', () => {
  for (const semantic of [false, true]) {
    const sources = fixture("$(document).on('click','#go',function(){fetch('/board/retired');});");
    const catalog = buildConfidenceCatalog(sources, { semantic });
    const action = catalog.types.find(t => t.name === 'BoardController').methods.find(m => m.name === 'Selected');
    assert.equal(action.attributes[0].value, 'live');
    if (semantic) { assert.equal(catalog.semanticProjects[0].errors, 0); assert.equal(action.semantic.status, 'RESOLVED'); }
    const mapper = createConfidenceMapper(sources, { catalogBuilder:() => catalog });
    assert.ok(mapper(input).chainConfidence < .9);
    assert.ok(!mapper(input).links.some(l => l.kind === 'WEB_ACTION' && l.symbol));
    sources.set('Portal/wwwroot/app.js', "$(document).on('click','#go',function(){fetch('/board/live');});");
    assert.ok(createConfidenceMapper(sources, { catalogBuilder:() => catalog })(input).chainConfidence >= .9);
  }
});

test('B2-H01: conditional/imported/interpolated or missing project symbols remain uncertain', () => {
  for (const mode of ['condition','import','props','interpolation','missing','implicit']) {
    const sources = fixture("$(document).on('click','#go',function(){fetch('/board/live');});");
    if (mode === 'condition') sources.set('Portal/Portal.csproj', project.replace('<DefineConstants>', '<DefineConstants Condition="true">'));
    if (mode === 'import') sources.set('Portal/Portal.csproj', project.replace('</Project>', '<Import Project="custom.props" /></Project>'));
    if (mode === 'props') sources.set('Directory.Build.props', '<Project />');
    if (mode === 'interpolation') sources.set('Portal/Portal.csproj', project.replace('>LIVE<', '>$(Inherited);LIVE<'));
    if (mode === 'missing') sources.delete('Portal/Portal.csproj');
    if (mode === 'implicit') sources.set('Portal/Source.cs', sources.get('Portal/Source.cs').replace('#if LIVE', '#if NET9_0'));
    const r = createConfidenceMapper(sources)(input);
    assert.ok(r.chainConfidence < .9, mode);
    assert.ok(reasons(r).includes('PREPROCESSOR_SYMBOLS_UNRESOLVED'), mode);
  }
});

test('B2-H01: nested project ownership follows directory depth; competing project symbols stay low', () => {
  const sources = fixture("$(document).on('click','#go',function(){fetch('/board/live');});");
  sources.set('VeryLongParentProjectNameWithDifferentSymbols.csproj',project.replace('>LIVE<','>OTHER<'));
  assert.ok(createConfidenceMapper(sources)(input).chainConfidence>=.9);
  sources.set('Portal/Competing.csproj',project.replace('>LIVE<','>OTHER<'));
  const r = createConfidenceMapper(sources)(input);
  assert.ok(r.chainConfidence<.9); assert.ok(reasons(r).includes('PREPROCESSOR_SYMBOLS_UNRESOLVED'));
});

for (const [name, script] of [
  ['dead branch', "if(false){REGISTER}"],
  ['uncalled function', 'function neverCalled(){REGISTER}'],
  ['unknown condition', 'if(window.enabled){REGISTER}'],
  ['short circuit', 'false && REGISTER'],
  ['zero loop', 'for(let i=0;i<0;i++){REGISTER}'],
  ['after return', 'function init(){return; REGISTER}'],
  ['uninvoked arrow', 'const init=()=>{REGISTER}'],
  ['ready under unknown condition', 'if(window.enabled){$(function(){REGISTER});}']
]) test('B2-H02: registration activation requires support: '+name, () => {
  const r = createConfidenceMapper(fixture(script.replace('REGISTER', "$(document).on('click','#go',function(){alert(1);});")))(input);
  assert.ok(r.chainConfidence < .9);
  assert.ok(reasons(r).some(r => /^JQUERY_REGISTRATION_(?:UNREACHABLE|CONDITIONAL|ACTIVATION_UNRESOLVED)$/.test(r)));
  assert.equal(r.reviewRequired, true);
});

for (const wrapper of ['REGISTER', 'if(true){REGISTER}', '$(function(){REGISTER});', '$(document).ready(function(){REGISTER});']) {
  test('B2-H02: active registration positive: '+wrapper, () => {
    const r = createConfidenceMapper(fixture(wrapper.replace('REGISTER', "$(document).on('click','#go',function(){alert(1);});")))(input);
    assert.ok(r.chainConfidence >= .9); assert.ok(reasons(r).includes('JQUERY_REGISTRATION_ACTIVE'));
  });
}

for (const declaration of ['function hide(){fetch("/board/item/3");}', 'const hide=()=>fetch("/board/item/3");', 'function hide(){show();} function show(){fetch("/board/item/3");}']) {
  test('B2-H03: application function overrides local name: '+declaration.split('{')[0], () => {
    const r = createConfidenceMapper(fixture(declaration+"\n$(document).on('click','#go',function(){hide();});"))(input);
    assert.ok(r.chainConfidence >= .9); assert.equal(r.endpoint, undefined);
    assert.ok(r.links.some(l => l.kind === 'ENDPOINT' && l.symbol === 'GET /board/item/{key:int}'));
    assert.ok(r.links.some(l => l.kind === 'WEB_ACTION' && l.symbol.startsWith('BoardController.Item')));
  });
}
test('B2-H03: shadowed, missing and recursive functions cannot become local UI', () => {
  for (const script of [
    "$(document).on('click','#go',function(){hide();});",
    "function hide(){hide();} $(document).on('click','#go',function(){hide();});",
    "function hide(){fetch('/board/item/3');} $(document).on('click','#go',function(){const hide=window.callback; hide();});",
    "function alert(){fetch('/board/item/3');} var alert=window.callback; $(document).on('click','#go',function(){alert(1);});"
  ]) {
    const r = createConfidenceMapper(fixture(script))(input);
    assert.ok(r.chainConfidence < .9); assert.notEqual(r.endpoint, 'YEREL_UI');
  }
});

test('B2-H03: nearest local function is followed; unrelated member names keep their receiver', () => {
  const r = createConfidenceMapper(fixture("function hide(){alert(1);} $(document).on('click','#go',function(){function hide(){fetch('/board/item/3');} hide();});"))(input);
  assert.ok(r.links.some(l => l.kind === 'WEB_ACTION' && l.symbol?.startsWith('BoardController.Item')));
  assert.ok(r.chainConfidence >= .9);
  const local = createConfidenceMapper(fixture("function hide(){fetch('/board/item/3');} $(document).on('click','#go',function(){$(this).hide();});"))(input);
  assert.equal(local.endpoint,'YEREL_UI'); assert.ok(local.chainConfidence>=.9);
});

test('B2-H03: skipped library callbacks do not silently erase a possible HTTP continuation', () => {
  const r = createConfidenceMapper(fixture("$(document).on('click','#go',function(){$(this).hide(); $('.rows').each(function(){fetch('/board/item/3');});});"))(input);
  assert.ok(r.chainConfidence<.9); assert.notEqual(r.endpoint,'YEREL_UI');
  assert.ok(reasons(r).includes('CALLBACK_EFFECT_UNRESOLVED'));
});

test('B2-H04: constrained dynamic Razor paths need compatible model member types', () => {
  for (const type of ['string','int','long']) {
    const sources = fixture("$(document).on('click','#go',function(){window.location=$(this).data('href');});");
    if (type !== 'string') sources.set('Portal/Source.cs', sources.get('Portal/Source.cs').replace('string Key => "letters"', type+' Key => 3'));
    const r = createConfidenceMapper(sources, { semantic:true })(input);
    assert.equal(r.chainConfidence >= .9, type === 'int');
    assert.equal(reasons(r).includes('ROUTE_CONSTRAINT_UNVERIFIED'), type !== 'int');
  }
});

test('B2-H04: literal incompatible and unknown constraints cannot be promoted by shape', () => {
  for (const path of ['/board/item/letters', '/board/item/@Other.Key']) {
    const sources = fixture(); sources.set('Portal/Views/Board/Index.cshtml', `<a id="go" href="${path}"></a>`);
    assert.ok(createConfidenceMapper(sources)(input).chainConfidence < .9);
  }
});

test('B2-H04: int/long ranges and GUID structure are checked for literal routes', () => {
  for (const value of ['-2147483648','+2147483647','0']) assert.ok(routeMatches('/item/{key:int}','/item/'+value));
  for (const value of ['2147483648','-2147483649','letters']) assert.equal(routeMatches('/item/{key:int}','/item/'+value),false);
  assert.equal(routeMatches('/item/{key:long}','/item/9223372036854775808'),false);
  assert.ok(routeMatches('/item/{key:guid}','/item/12345678-1234-1234-1234-123456789abc'));
  assert.equal(routeMatches('/item/{key:guid}','/item/'+'-'.repeat(36)),false);
});

test('B2 CLI regressions: all five original high-confidence counterexamples and active control', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-b2-'));
  try {
    const variants = [
      "$(document).on('click','#go',function(){fetch('/board/retired');});",
      "if(false){$(document).on('click','#go',function(){alert(1);});}",
      "function neverCalled(){$(document).on('click','#go',function(){alert(1);});}",
      "function hide(){fetch('/board/item/3');} $(document).on('click','#go',function(){hide();});",
      "$(document).on('click','#go',function(){window.location=$(this).data('href');});",
      "$(document).on('click','#go',function(){alert(1);});",
      "$(document).on('click','#go',function(){alert(1);});"
    ];
    for (const [index, script] of variants.entries()) {
      const repo = join(root, 'repo-'+index), out = join(root, 'out-'+index), cases = join(root, 'cases.json');
      const sources = fixture(script);
      if (index === 6) {
        sources.set('Portal/Source.cs', sources.get('Portal/Source.cs').replace(/#if LIVE[\s\S]*?#endif/,''));
        sources.set('Portal/Portal.csproj',project.replace('>LIVE<','>$(Inherited);LIVE<'));
        sources.set('Portal/Startup.cs','#if LIVE\npublic class Active {}\n#endif');
      }
      for (const [file,text] of sources) { const path = join(repo,file); mkdirSync(join(path,'..'),{recursive:true}); writeFileSync(path,text); }
      writeFileSync(cases,JSON.stringify([input]));
      const summary = traceConfMap({repo,cases,out});
      if (index !== 6) assert.ok(summary.semanticProjects.every(p => p.status === 'AVAILABLE' && p.errors === 0));
      else assert.ok(summary.sourceWarnings.some(w => w.code === 'CONF_MAP_PREPROCESSOR_SYMBOLS_UNRESOLVED'));
      const r = JSON.parse(readFileSync(join(out,'synthetic.json'),'utf8'));
      assert.equal(r.chainConfidence >= .9, [3,5].includes(index));
      if (index === 3) assert.ok(r.links.some(l => l.kind === 'WEB_ACTION' && l.symbol.startsWith('BoardController.Item')));
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('B2-M01: qualified generic repository resolves across Domain and application projects', () => {
  const sources = new Map([
    ['Domain/Domain.csproj', project.replace('Sdk.Web','Sdk').replace('</Project>','<ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>')],
    ['Domain/Source.cs', `using Microsoft.EntityFrameworkCore; using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace Harbor;
public class Entry { public int Id {get;set;} }
public class StoreContext : DbContext { public DbSet<Entry> Entries {get;set;} protected override void OnModelCreating(ModelBuilder b) { b.ApplyConfiguration(new EntryConfig()); } }
public class EntryConfig : IEntityTypeConfiguration<Entry> { public void Configure(EntityTypeBuilder<Entry> b) => b.ToTable("Entries", "harbor"); }
public class GenericRepository<T> where T:class { private readonly StoreContext db; public object Read() => db.Set<T>().ToList(); }
public class ReaderService { private readonly GenericRepository<Entry> repository; public object Read() => repository.Read(); }
`],
    ['Portal/Portal.csproj',project.replace('</Project>','<ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup></Project>')],
    ['Portal/Source.cs',`using Microsoft.AspNetCore.Mvc; using Harbor;
namespace Portal;
[Route("board")] public class BoardController : Controller { private readonly ReaderService reader; [HttpGet("")] public object Index()=>View(); [HttpGet("read")] public object Read()=>reader.Read(); }`],
    ['Other/Other.csproj',project], ['Other/Source.cs','namespace Other; public class Unrelated {}'],
    ['Portal/Views/Board/Index.cshtml','<a id="go" href="/board/read"></a>']
  ]);
  const root = mkdtempSync(join(tmpdir(),'trace-b2-generic-'));
  try {
    const metadata = discoverConfMapMetadata(root,sources);
    const catalog = buildConfidenceCatalog(sources,{semantic:true,binaries:metadata.semanticBinaries});
    assert.ok(catalog.semanticProjects.every(p=>p.status==='AVAILABLE'&&p.errors===0));
    const r = createConfidenceMapper(sources,{semantic:true,metadata,catalogBuilder:()=>catalog})(input);
    assert.ok(r.links.some(l=>l.kind==='REPOSITORY'&&l.symbol.includes('Read()')));
    assert.ok(!reasons(r).includes('GENERIC_REPOSITORY_BINDING_UNRESOLVED'));
    assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='harbor.Entries'),JSON.stringify(r.links));
    // Closed generic method effects require separate EF instantiation evidence;
    // resolving its source identity alone must not certify unknown CRUD effects.
    assert.ok(r.dataConfidence<.9);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
