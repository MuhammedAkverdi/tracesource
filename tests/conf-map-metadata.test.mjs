import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, readdirSync, rmSync, existsSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';

let temp, dll, pdb;
test.before(() => {
  temp = mkdtempSync(join(tmpdir(), 'conf-map-metadata-'));
  const source = join(temp, 'SyntheticMetadata7.cs');
  writeFileSync(source, `using System;
namespace Shared {
  [Microsoft.AspNetCore.Mvc.Route("[controller]")]
  public abstract class BaseController { [Microsoft.AspNetCore.Mvc.HttpGet("inherited")] public object Inherited() { throw new Exception("MUST NOT RUN"); } }
  public abstract class BaseDbContext { }
  public interface IOrdersService { object Load(int id); }
  public class OrdersService : IOrdersService { public object Load(int id) { return null; } public object Load(string id) { return null; } }
  public class BannerViewComponent : Microsoft.AspNetCore.Mvc.ViewComponent { public object Invoke() { return null; } }
  [Microsoft.AspNetCore.Razor.TagHelpers.HtmlTargetElement("external-button")]
  public class ButtonTagHelper { public void Process() { throw new Exception("MUST NOT RUN"); } }
  class Program { static void Main() { throw new Exception("MUST NOT RUN"); } }
}
namespace Microsoft.AspNetCore.Razor.TagHelpers {
  public class HtmlTargetElementAttribute : Attribute { public HtmlTargetElementAttribute(string tag) {} public string Attributes {get;set;} }
}
namespace Microsoft.AspNetCore.Mvc {
  public class ViewComponent {}
  public class RouteAttribute : Attribute { public RouteAttribute(string template) {} }
  public class HttpGetAttribute : Attribute { public HttpGetAttribute(string template) {} }
}`);
  const toolchain = locateDotnetSdk();
  const tool = compileWithDotnetSdk(source, { toolchain, run: (command, args, options) => execFileSync(command,
    args[0] === 'build' ? [...args, '-p:DebugType=portable', '-p:DebugSymbols=true'] : args,
    { ...options, windowsHide: true, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }) });
  dll = join(dirname(tool.executable), 'SyntheticMetadata7.dll');
  pdb = join(dirname(tool.executable), 'SyntheticMetadata7.pdb');
  assert.ok(existsSync(pdb));
});
test.after(() => rmSync(temp, { recursive: true, force: true }));

function snapshot(name, { binary = true, symbols = false } = {}) {
  const root = join(temp, name), sources = new Map(Object.entries({
    'Web/Web.csproj': '<Project><PropertyGroup><AssemblyName>Web</AssemblyName></PropertyGroup><ItemGroup><Reference Include="SyntheticMetadata7"><HintPath>../lib/SyntheticMetadata7.dll</HintPath></Reference></ItemGroup></Project>',
    'Web/Controllers.cs': `using Shared;
namespace Web;
[Route("orders")] public class OrdersController : Shared.BaseController {
 private readonly IRemote _remote;
 [HttpGet("")] public object Index() { return View(); }
 [HttpGet("{id:int}")] public object Details(int id) { return _remote.Load(id); }
}
public interface IRemote { [Get("/api/orders/{id}")] object Load(int id); }`,
    'Web/Views/Orders/Index.cshtml': '<a id="go" href="/orders/7">Go</a>\n<external-button id="opaque" onclick="alert(1)"></external-button>\n@await Component.InvokeAsync("Banner")',
    'Web/Views/_ViewImports.cshtml': '@addTagHelper *, SyntheticMetadata7',
    'Api/Api.csproj': '<Project/>',
    'Api/Controllers.cs': `using Shared;
namespace Api;
[Route("api/orders")] public class ApiController : Shared.BaseController {
 private readonly IOrdersService _service;
 [HttpGet("{id:int}")] public object Find(int id) { return _service.Load(id); }
}`,
    'Api/Program.cs': 'using Shared; services.AddControllers(); services.AddScoped<IOrdersService, OrdersService>(); app.MapControllers();'
  }));
  for (const [file, text] of sources) { const path = join(root, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
  if (binary) { mkdirSync(join(root, 'lib')); copyFileSync(dll, join(root, 'lib/SyntheticMetadata7.dll')); }
  if (symbols) copyFileSync(pdb, join(root, 'lib/SyntheticMetadata7.pdb'));
  return { root, sources };
}
function run(root, name, selector = '#go') {
  const cases = join(temp, name + '-inputs.json'), out = join(temp, name + '-out');
  writeFileSync(cases, JSON.stringify([{ id: 'synthetic', page: '/orders', selector, interaction: 'click' }]));
  const summary = traceConfMap({ repo: root, cases, out });
  return { summary, result: JSON.parse(readFileSync(join(out, 'synthetic.json'))), out };
}

test('PE signatures, targets, base types and identity-matched portable PDB are read without execution', () => {
  const { root, sources } = snapshot('metadata', { symbols: true });
  const meta = discoverConfMapMetadata(root, sources);
  assert.deepEqual(meta.warnings, []);
  const service = meta.types.find(t => t.name === 'OrdersService');
  assert.equal(service.methods.filter(m => m.name === 'Load').length, 2);
  assert.ok(service.methods.every(m => m.line === null)); // overload name alone is insufficient
  assert.ok(meta.types.find(t => t.name === 'BannerViewComponent').methods[0].line > 0);
  assert.equal(meta.types.find(t => t.name === 'ButtonTagHelper').attributes[0].value, 'external-button');
  const { result, summary } = run(root, 'metadata');
  assert.ok(summary.sourceWarnings.every(w => w.code === 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE'));
  assert.equal(summary.semanticProjects.length, 2);
  const serviceLink = result.links.find(l => l.kind === 'SERVICE' && l.symbol?.startsWith('DLL: SyntheticMetadata7!Shared.OrdersService.Load(int'));
  assert.ok(serviceLink); assert.equal(serviceLink.line, null); assert.ok(serviceLink.confidence < .9);
  assert.ok(serviceLink.reasons.includes('RECEIVER_ASSIGNMENT_UNVERIFIED'));
  assert.ok(serviceLink.reasons.includes('DLL_METHOD_IDENTITY'));
  assert.ok(result.links.some(l => l.role === 'BASE_TYPE'));
  assert.ok(result.links.some(l => l.kind === 'UNRESOLVED' && l.role === 'VIEW_COMPONENT'));
  assert.ok(result.links.some(l => l.kind === 'TABLE' && l.reasons.includes('DLL_BODY_UNAVAILABLE')));
  assert.ok(result.chainConfidence < .7);
  assert.equal(summary.confirmed, null); assert.equal(summary.wrongConfirmed, null); assert.equal(summary.wrongEvaluation, 'NOT_EVALUATED');
});

test('metadata-only TagHelper target never proves emitted markup or handler behavior', () => {
  const { root } = snapshot('helper');
  const { result } = run(root, 'helper', '#opaque');
  assert.ok(result.links.some(l => l.kind === 'TAG_HELPER' && l.role === 'TAG_HELPER' && l.line === null));
  assert.ok(result.links.filter(l => l.kind === 'UI').every(l => l.file === null || l.file.endsWith('.cshtml')));
  assert.ok(result.links.some(l => l.reasons.includes('DLL_TAG_HELPER_EFFECT_UNAVAILABLE')));
  assert.ok(result.chainConfidence < .7);
});

test('missing source and DLL produce an explicit unavailable warning and missing service', () => {
  const { root } = snapshot('absent', { binary: false });
  const { summary, result } = run(root, 'absent');
  assert.ok(summary.sourceWarnings.some(w => w.code === 'CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE'));
  assert.ok(result.links.some(l => l.kind === 'SERVICE' && l.confidence === 0));
  assert.equal(result.chainConfidence, 0);
});

test('bin copies are excluded; bad PE in lib fails closed', () => {
  const { root, sources } = snapshot('invalid');
  mkdirSync(join(root, 'Web/bin'), { recursive: true }); copyFileSync(dll, join(root, 'Web/bin/SyntheticMetadata7.dll'));
  writeFileSync(join(root, 'lib/bad.dll'), 'not a PE');
  writeFileSync(join(root, 'Web/bin/SyntheticMetadata7.pdb'), 'not a PDB');
  const meta = discoverConfMapMetadata(root, sources);
  assert.equal(meta.types.filter(t => t.name === 'OrdersService').length, 1);
  assert.ok(meta.warnings.some(w => w.code === 'CONF_MAP_METADATA_INVALID'));
  assert.ok(!meta.warnings.some(w => w.code === 'CONF_MAP_PDB_UNAVAILABLE' && w.file.startsWith('Web/bin/')));
});

test('DLL-only ASCII and Turkish spaced source roots produce byte-identical JSON', () => {
  const a = run(snapshot('ascii/source', { symbols: true }).root, 'ascii');
  const b = run(snapshot('Türkçe İı boşluk/kaynak', { symbols: true }).root, 'turkish');
  for (const file of readdirSync(a.out)) assert.deepEqual(readFileSync(join(a.out, file)), readFileSync(join(b.out, file)), file);
});

test('NuGet compile assets resolve a local DLL without source, network or absolute output paths', () => {
  const { root, sources } = snapshot('nuget', { binary: false });
  const cache = join(temp, 'yerel önbellek'), library = 'synthetic/1.0.0';
  mkdirSync(join(cache, library, 'lib/net9.0'), { recursive: true });
  copyFileSync(dll, join(cache, library, 'lib/net9.0/SyntheticMetadata7.dll'));
  mkdirSync(join(root, 'Web/obj'));
  writeFileSync(join(root, 'Web/obj/project.assets.json'), JSON.stringify({
    packageFolders: { [cache]: {} }, libraries: { 'Synthetic/1.0.0': { type: 'package', path: library } },
    targets: { net9: { 'Synthetic/1.0.0': { compile: { 'lib/net9.0/SyntheticMetadata7.dll': {} } } } }
  }));
  const meta = discoverConfMapMetadata(root, sources);
  assert.equal(meta.assemblies.length, 1); assert.deepEqual(meta.warnings, []);
  assert.equal(meta.binaryFiles[0].file, 'NUGET: synthetic/1.0.0/lib/net9.0/SyntheticMetadata7.dll');
  assert.ok(!JSON.stringify(meta.binaryFiles).includes(cache));
  assert.ok(run(root, 'nuget').result.links.some(l => l.kind === 'SERVICE' && l.file?.startsWith('NUGET:')));
});

test('Razor removeTagHelper disables metadata activation', () => {
  const { root } = snapshot('remove');
  writeFileSync(join(root, 'Web/Views/_ViewImports.cshtml'), '@addTagHelper *, SyntheticMetadata7\n@removeTagHelper Shared.ButtonTagHelper, SyntheticMetadata7');
  const { result } = run(root, 'remove', '#opaque');
  assert.ok(!result.links.some(l => l.role === 'TAG_HELPER'));
});

test('valid portable PDB with another content identity never supplies a line', () => {
  const { root, sources } = snapshot('pdb-mismatch', { symbols: true });
  const file = join(root, 'lib/SyntheticMetadata7.pdb'), bytes = readFileSync(file);
  const marker = bytes.indexOf(Buffer.from('#Pdb\0')); assert.ok(marker > 8);
  const offset = bytes.readUInt32LE(marker - 8); bytes[offset] ^= 1; writeFileSync(file, bytes);
  const meta = discoverConfMapMetadata(root, sources);
  assert.ok(meta.warnings.some(w => w.code === 'CONF_MAP_PDB_IDENTITY_MISMATCH'));
  assert.equal(meta.types.find(t => t.name === 'BannerViewComponent').methods[0].line, null);
});

test('oversize metadata input is skipped and counted before reading the PE image', () => {
  const { root, sources } = snapshot('oversize');
  const file = join(root, 'lib/huge.dll'); writeFileSync(file, ''); truncateSync(file, 64 * 1024 * 1024 + 1);
  const meta = discoverConfMapMetadata(root, sources);
  assert.ok(meta.warnings.some(w=>w.code==='CONF_MAP_FILE_LIMIT' && w.file==='lib/huge.dll'));
  assert.ok(!meta.binaryFiles.some(b=>b.file==='lib/huge.dll'));
  assert.deepEqual(meta.incompleteProjects,['*']);
});

test('source controller base absent from both source and DLL cannot retain high confidence', () => {
  const { root } = snapshot('base-absent', { binary: false });
  const result = run(root, 'base-absent').result;
  assert.ok(result.links.some(l => l.role === 'BASE_TYPE' && l.reasons.includes('BASE_TYPE_UNRESOLVED') && l.confidence < .7));
});

test('a project file without C# sources does not hide the available DLL fallback', () => {
  const { root, sources } = snapshot('project-only');
  sources.set('Shared/SyntheticMetadata7.csproj', '<Project/>');
  const meta = discoverConfMapMetadata(root, sources);
  assert.ok(meta.types.some(t => t.name === 'OrdersService'));
});

test('DLL base controller routes expose inherited declarations without executing the body', () => {
  const { root } = snapshot('dll-base-route');
  writeFileSync(join(root, 'Web/Views/Orders/Index.cshtml'), '<a id="inherited" href="/orders/inherited">Go</a>');
  const { result } = run(root, 'dll-base-route', '#inherited');
  const action = result.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(action.symbol.startsWith('DLL: SyntheticMetadata7!Shared.BaseController.Inherited('));
  assert.equal(action.line, null); assert.ok(action.reasons.includes('INHERITED_ACTION'));
  assert.ok(result.links.some(l => l.kind === 'TABLE' && l.reasons.includes('DLL_BODY_UNAVAILABLE')));
  assert.equal(result.chainConfidence, 0);
});

test('corrupt declared compile references keep a diagnosed syntax fallback instead of loading an assembly', () => {
  const { root } = snapshot('corrupt-reference');
  writeFileSync(join(root, 'lib/SyntheticMetadata7.dll'), 'invalid managed image');
  const { result, summary } = run(root, 'corrupt-reference');
  assert.ok(summary.sourceWarnings.some(w => w.code === 'CONF_MAP_METADATA_INVALID'));
  assert.ok(summary.sourceWarnings.some(w => w.code === 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE'));
  assert.ok(result.chainConfidence < .7);
});

test('conflicting transitive assembly candidates permit semantics only when Roslyn proves them unused', () => {
  const image = readFileSync(dll).toString('base64');
  const binaries = ['one.dll', 'two.dll'].map(file => ({file, image, projects:['App/App.csproj']}));
  for (const used of [false,true]) {
    const sources = new Map([
      ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
      ['App/Source.cs',`public class Reader ${used ? ': Shared.BaseController' : ''} { public object Read() => null; }`]
    ]);
    const catalog = buildConfidenceCatalog(sources,{semantic:true,binaries});
    assert.equal(catalog.semanticProjects[0].errors,0);
    assert.equal(catalog.semanticProjects[0].status,used ? 'REFERENCE_IDENTITY_AMBIGUOUS' : 'AVAILABLE');
    assert.equal(catalog.types[0].methods[0].semantic.status,used ? 'UNAVAILABLE' : 'RESOLVED');
  }
});
