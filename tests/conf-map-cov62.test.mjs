import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function fixture({ base = 'ControllerBase', attribute = '[ApiController]', depth = 1, nonController = false } = {}) {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs', 'var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app=builder.Build(); app.MapControllers(); app.Run();'],
    ['App/Controllers/BaseApiController.cs', `using Microsoft.AspNetCore.Mvc; namespace Example; ${attribute} public abstract class KurumApiController : ${base} { }`],
    ['App/Controllers/HesapController.cs', `using Microsoft.AspNetCore.Mvc; namespace Example;
${nonController ? '[NonController]' : ''} [Route("api/v{version:apiVersion}/HesapPaketleri")]
public class HesapPaketleriController : ${depth === 0 ? base : depth === 1 ? 'KurumApiController' : 'AraController'} {
  [HttpGet("{id:int}")] public IActionResult Detay(int id, CancellationToken ct) => Ok(id);
}`],
    ['App/Controllers/ProbeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Example; [Route("probe")] public class ProbeController:Controller { [HttpGet] public IActionResult Index()=>View(); }'],
    ['App/Views/Probe/Index.cshtml', `<script src="https://code.jquery.com/jquery-3.7.1.min.js"></script><button id="hesap-detay">Detay</button><script>$('#hesap-detay').on('click', function () { location.href = '/api/v1/HesapPaketleri/7'; });</script>`]
  ]);
  // Most cases isolate inheritance from version-package resolution.
  sources.set('App/Controllers/HesapController.cs', sources.get('App/Controllers/HesapController.cs').replace('{version:apiVersion}', '1'));
  if (depth === 2) sources.set('App/Controllers/AraController.cs', 'namespace Example; public abstract class AraController : KurumApiController {}');
  if (depth === 0) sources.delete('App/Controllers/BaseApiController.cs');
  return sources;
}
function run(sources, entry = 'browser', route = '/api/v1/HesapPaketleri/{id:int}') {
  return createConfidenceMapper(sources, { semantic: true, efModel: null })({
    id: 'cov62-' + entry, page: entry === 'browser' ? '/probe' : '/api/v1/HesapPaketleri/7',
    selector: entry === 'browser' ? '#hesap-detay' : 'GET ' + route, interaction: 'click'
  });
}
const action = result => result.links.find(l => ['API_ACTION', 'WEB_ACTION'].includes(l.kind) && l.symbol?.startsWith('HesapPaketleriController.Detay'));

for (const entry of ['browser', 'http']) {
  for (const [name, options, kind] of [
    ['inherited attribute and ControllerBase', {}, 'API_ACTION'],
    ['two source base levels', { depth: 2 }, 'API_ACTION'],
    ['ControllerBase without attribute', { attribute: '' }, 'API_ACTION'],
    ['view Controller without attribute', { base: 'Controller', attribute: '' }, 'WEB_ACTION'],
    ['inherited attribute on view Controller', { base: 'Controller' }, 'API_ACTION'],
    ['global framework base', { base: 'global::Microsoft.AspNetCore.Mvc.ControllerBase', attribute: '' }, 'API_ACTION'],
    ['direct global framework base', { base: 'global::Microsoft.AspNetCore.Mvc.ControllerBase', attribute: '', depth: 0 }, 'API_ACTION']
  ]) test(`R53 ${entry}: ${name}`, () => {
    const result = run(fixture(options), entry);
    assert.equal(action(result)?.kind, kind, JSON.stringify(result.links));
  });

  test(`R53 ${entry}: unresolved external base retains the previous action tier`, () => {
    const result = run(fixture({ base: 'ExternalApiController', attribute: '' }), entry);
    const target = action(result);
    assert.equal(target?.kind, entry === 'browser' ? 'WEB_ACTION' : 'API_ACTION', JSON.stringify(result.links));
    if (entry === 'http') {
      assert.ok(target.confidence <= .65);
      assert.ok(target.reasons.includes('HTTP_ENTRY_ACTION_KIND_UNVERIFIED'));
    }
    assert.ok(result.links.some(l => l.reasons.includes('BASE_TYPE_UNRESOLVED')));
  });

  test(`R53 ${entry}: an inherited attribute cannot bypass unresolved ancestry`, () => {
    const result = run(fixture({ base: 'ExternalApiController' }), entry);
    assert.equal(action(result)?.kind, entry === 'browser' ? 'WEB_ACTION' : 'API_ACTION', JSON.stringify(result.links));
    if (entry === 'http') assert.ok(action(result).reasons.includes('HTTP_ENTRY_ACTION_KIND_UNVERIFIED'));
  });

  test(`R53 ${entry}: NonController is never an action candidate`, () => {
    const result = run(fixture({ nonController: true }), entry);
    assert.equal(action(result), undefined, JSON.stringify(result.links));
    assert.ok(!result.links.some(l => ['API_ACTION', 'WEB_ACTION'].includes(l.kind) && l.confidence > 0 && l.file?.endsWith('/HesapController.cs')));
  });
}

test('R53 resolves global source base names through their declaration scope', () => {
  const sources = fixture({ depth: 2 });
  sources.set('App/Controllers/AraController.cs', sources.get('App/Controllers/AraController.cs').replace('KurumApiController', 'global::Example.KurumApiController'));
  assert.equal(action(run(sources))?.kind, 'API_ACTION');
});

test('R53 the versioned route and jQuery navigation retain inherited API identity', () => {
  const sources = fixture();
  sources.set('App/App.csproj', sources.get('App/App.csproj').replace('</Project>', '<ItemGroup><PackageReference Include="Asp.Versioning.Mvc" Version="8.1.0"/></ItemGroup></Project>'));
  sources.set('App/Program.cs', 'using Asp.Versioning; ' + sources.get('App/Program.cs').replace('var app=', 'builder.Services.AddApiVersioning(o=>{o.DefaultApiVersion=new ApiVersion(1,0);}).AddMvc(); var app='));
  sources.set('App/Controllers/HesapController.cs', 'using Asp.Versioning; ' + sources.get('App/Controllers/HesapController.cs').replace('[Route(', '[ApiVersion("1.0")] [Route(').replace('api/v1/', 'api/v{version:apiVersion}/'));
  assert.equal(action(run(sources))?.kind, 'API_ACTION');
});
