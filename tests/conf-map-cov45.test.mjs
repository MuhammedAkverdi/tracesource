import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { registeredMediatR } from '../packages/multi-repo-workspace/src/confidence-recipes.js';
import { DI_FRAMEWORK_CATALOG, boundedFrameworkArguments } from '../packages/csharp-dotnet-adapter/src/confidence-di-framework-catalog.js';
import { fixture, input } from './fixtures/conf-map-cov45.mjs';

const edit = (s, file, from, to) => s.set(file, s.get(file).replace(from, to));
const append = (s, text) => edit(s, 'Web/Program.cs', 'var app = builder.Build();', text + '\nvar app = builder.Build();');
const catalog = s => buildConfidenceCatalog(s, { semantic: true, metadata: { types: [], assemblies: [], semanticBinaries: [] } });
const mapper = s => createConfidenceMapper(s, { semantic: true, efModel: null, metadata: { types: [], assemblies: [], semanticBinaries: [] } });
const service = (c, name) => c.singleServiceRegistrations.find(r => r.contract === name);
const addPackages = (s, text) => edit(s, 'Web/Web.csproj', '</ItemGroup>', text + '</ItemGroup>');
const positive = fixture();

test('R39 enterprise shared extension has no project-wide unknown effects without package binaries', () => {
  const c = catalog(positive);
  assert.deepEqual(c.diUnverifiedProjects, []);
  assert.ok(c.diFrameworkRegistrations.some(r => r.name === 'AddApiVersioning'));
  assert.ok(c.diFrameworkRegistrations.some(r => r.name === 'AddValidatorsFromAssemblyContaining' && r.scanning));
  assert.equal(service(c, 'IUnitOfWork').activationStatus, 'RESOLVED');
  const r = mapper(positive)(input('#browse'));
  assert.ok(r.links.some(l => l.kind === 'SERVICE' && l.symbol.startsWith('DeskGateway.') && l.confidence >= .92), JSON.stringify(r.links));
  assert.ok(r.links.some(l => l.kind === 'REFIT' && l.confidence >= .92), JSON.stringify(r.links));
});

test('R39 controller directly enters MediatR -> repository -> DbSet -> Table through shared registration', () => {
  const c = catalog(positive), type = c.types.find(t => t.name === 'ProbeController'), method = type.methods.find(m => m.name === 'Read');
  const links = [], link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(c, positive, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })({ type, method, verb: 'GET' }, links, { controller: true });
  for (const kind of ['SERVICE', 'REPOSITORY', 'DBSET', 'TABLE']) assert.ok(links.some(l => l.kind === kind && l.confidence >= .90), kind + ': ' + JSON.stringify(links));
});

for (const call of [
  'AddControllers()', 'AddControllersWithViews()', 'AddRazorPages()', 'AddMvc()', 'AddEndpointsApiExplorer()',
  'AddHttpContextAccessor()', 'AddMemoryCache()', 'AddDistributedMemoryCache()', 'AddResponseCaching()',
  'AddResponseCompression()', 'AddProblemDetails()', 'AddHealthChecks()', 'AddCors()', 'AddAuthentication()',
  'AddAuthorization()', 'AddAntiforgery()', 'AddSession()', 'AddLogging()', 'AddOptions()', 'AddDataProtection()',
  'AddLocalization()', 'AddSignalR()', 'Configure<ExtraOptions>(o => o.ResourcesPath = "x")',
]) test('R39 catalog preserves unrelated service: ' + call, () => {
  const s = fixture(); append(s, 'builder.Services.' + call + ';');
  s.set('Web/Options.cs', 'public class ExtraOptions { public string ResourcesPath { get; set; } }');
  const c = catalog(s);
  assert.deepEqual(c.diUnverifiedProjects, []);
  assert.equal(service(c, 'DeskGateway').mutationUnverified, false);
});

for (const [name, mutate, check] of [
  ['unknown third party', s => append(s, 'builder.Services.AddFooBar();'), c => assert.ok(c.diUnverifiedProjects.includes('Web'))],
  ['Scrutor scan', s => append(s, 'builder.Services.Scan(x => x.FromCallingAssembly());'), c => assert.ok(c.diUnverifiedProjects.includes('Web'))],
  ['source catalog lookalike mutates user contract', s => {
    s.set('Web/Override.cs', 'using Microsoft.Extensions.DependencyInjection; public static class Override { public static IServiceCollection AddApiVersioning(this IServiceCollection services) { services.Clear(); return services; } }');
    append(s, 'builder.Services.AddApiVersioning();');
  }, c => assert.ok(c.diUnverifiedProjects.includes('Web'))],
  ['captured collection in options callback', s => append(s, 'builder.Services.AddAuthentication(o => builder.Services.Clear());'), c => assert.ok(c.diUnverifiedProjects.includes('Web'))],
  ['package absent', s => append(s, 'builder.Services.AddAutoMapper(typeof(DeskGateway));'), c => assert.ok(c.diUnverifiedProjects.includes('Web'))],
  ['builder child package absent', s => append(s, 'builder.Services.AddAuthentication().AddJwtBearer();'), c => assert.ok(c.diUnverifiedProjects.includes('Web'))],
  ['conditional package', s => {
    addPackages(s, '<PackageReference Include="AutoMapper" Version="13.0.1" Condition="false"/>'); append(s, 'builder.Services.AddAutoMapper(typeof(DeskGateway));');
  }, c => assert.ok(c.diUnverifiedProjects.includes('Web'))],
  ['opaque instance only isolates its contract', s => append(s, 'builder.Services.AddSingleton<IDeskApi>(opaque);'), c => { assert.deepEqual(c.diUnverifiedProjects, []); assert.ok(service(c, 'IDeskApi').mutationUnverified); }],
  ['factory R30 remains contract scoped', s => append(s, 'builder.Services.AddSingleton<IDeskApi>(sp => opaque());'), c => { assert.deepEqual(c.diUnverifiedProjects, []); assert.ok(service(c, 'IDeskApi').mutationUnverified); }],
  ['mapper scan collides only with mapper contract', s => {
    addPackages(s, '<PackageReference Include="AutoMapper" Version="13.0.1"/>');
    s.set('Web/Map.cs', 'public interface IMapper {} public class LocalMapper : IMapper {}');
    append(s, 'builder.Services.AddAutoMapper(typeof(DeskGateway)); builder.Services.AddScoped<IMapper, LocalMapper>();');
  }, c => { assert.deepEqual(c.diUnverifiedProjects, []); assert.ok(service(c, 'IMapper').mutationUnverified); assert.equal(service(c, 'DeskGateway').mutationUnverified, false); }],
  ['validator scan collides only with closed validator', s => {
    edit(s, 'Core/Registration.cs', 'return services;', 'services.AddScoped<IValidator<Item>, CreateValidator>(); services.AddScoped<IValidator<Item>, CreateValidator>(); return services;');
  }, c => { assert.deepEqual(c.diUnverifiedProjects, []); assert.ok(service(c, 'IValidator<Item>').mutationUnverified); assert.equal(service(c, 'DeskGateway').mutationUnverified, false); }],
  ['replace stays local after versioning', s => {
    append(s, 'builder.Services.Replace(ServiceDescriptor.Scoped<DeskGateway, DeskGateway>());');
  }, c => { assert.ok(service(c, 'DeskGateway').mutationUnverified); }],
]) test('R39 fail-closed: ' + name, () => { const s = fixture(); mutate(s); check(catalog(s)); });

test('R39 missing delegating handler closes its Refit chain', () => {
  const s = fixture(); edit(s, 'Web/Program.cs', 'builder.Services.AddTransient<PortalHeaderHandler>();', '');
  const r = mapper(s)(input('#browse'));
  assert.ok(r.chainConfidence < .9, JSON.stringify(r.links));
  assert.ok(r.links.filter(l => l.kind === 'REFIT').every(l => l.confidence < .9), JSON.stringify(r.links));
});

test('R39 registered non-DelegatingHandler cannot prove its Refit chain', () => {
  const s = fixture(); edit(s, 'Web/Desk.cs', 'PortalHeaderHandler : DelegatingHandler', 'PortalHeaderHandler');
  const r = mapper(s)(input('#browse')); assert.ok(r.chainConfidence < .9, JSON.stringify(r.links));
});

test('R39 duplicate MediatR handlers cannot prove dispatch', () => {
  const s = fixture(); s.set('Core/Duplicate.cs', 'using MediatR; public class OtherHandler : IRequestHandler<ReadItems, Item> { public Task<Item> Handle(ReadItems r, CancellationToken ct) => null; }');
  const c = catalog(s), type = c.types.find(t => t.name === 'ProbeController'), method = type.methods.find(m => m.name === 'Read'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(c, s, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })({ type, method, verb: 'GET' }, links, { controller: true });
  assert.ok(!links.some(l => l.kind === 'REPOSITORY' && l.confidence >= .9), JSON.stringify(links));
});

test('R39 shared mediator replacement cannot be hidden behind a scan', () => {
  const s = fixture(); edit(s, 'Core/Registration.cs', '  return services;', '  services.AddSingleton<IMediator>(opaque); return services;');
  const c = catalog(s), type = c.types.find(t => t.name === 'ProbeController'), method = type.methods.find(m => m.name === 'Read'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(c, s, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })({ type, method, verb: 'GET' }, links, { controller: true });
  assert.ok(!links.some(l => l.kind === 'REPOSITORY' && l.confidence >= .9), JSON.stringify(links));
  assert.deepEqual(c.diUnverifiedProjects, []); assert.equal(service(c, 'DeskGateway').mutationUnverified, false);
});

test('R39 shared context initializer cannot activate repository', () => {
  const s = fixture(); edit(s, 'Core/Domain.cs', 'public class XDbContext : DbContext {', 'public class XDbContext : DbContext { private int failure = int.Parse("invalid");');
  const c = catalog(s); assert.ok(service(c, 'XRepository').mutationUnverified);
});

test('R39 untyped opaque instance in shared setup remains a row-level unknown', () => {
  const s = fixture(); edit(s, 'Core/Registration.cs', '  return services;', '  services.AddSingleton(opaque); return services;');
  const c = catalog(s); assert.deepEqual(c.diUnverifiedProjects, []);
  assert.equal(c.diUnverifiedRegistrationRows.length, 1); assert.equal(service(c, 'XRepository').activationStatus, 'RESOLVED');
});

for (const call of ['AddSingleton<Local>(new Local())', 'AddSingleton(new Local())']) test('R39 instance new expression extracts implementation: ' + call, () => {
  const s = fixture(); s.set('Web/Local.cs', 'public class Local {}'); append(s, 'builder.Services.' + call + ';');
  const c = catalog(s); assert.deepEqual(c.diUnverifiedProjects, []); assert.equal(service(c, 'Local').implementation, 'Local');
  assert.equal(service(c, 'DeskGateway').mutationUnverified, false);
});

test('R39 catalog entries always declare package and contract families', () => {
  for (const model of Object.values(DI_FRAMEWORK_CATALOG)) { assert.ok(model.package); assert.ok(model.families.length); }
});

for (const [packages, call] of [
  ['<PackageReference Include="Asp.Versioning.Mvc" Version="8.1.0"/><PackageReference Include="Asp.Versioning.Mvc.ApiExplorer" Version="8.1.0"/>', 'AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1, 0); o.AssumeDefaultVersionWhenUnspecified = true; }).AddMvc().AddApiExplorer(o => { o.GroupNameFormat = "VVV"; o.SubstituteApiVersionInUrl = true; })'],
  ['<PackageReference Include="Microsoft.AspNetCore.Authentication.JwtBearer" Version="8.0.8"/>', 'AddAuthentication("test").AddJwtBearer(o => { o.Authority = "https://auth.invalid"; o.Audience = "synthetic"; }).AddCookie()'],
  ['', 'AddHealthChecks().AddCheck<ProbeHealth>("probe")'],
  ['<PackageReference Include="AutoMapper" Version="13.0.1"/>', 'AddAutoMapper(c => c.AddProfile<XProfile>())'],
  ['<PackageReference Include="Swashbuckle.AspNetCore" Version="6.5.0"/>', 'AddSwaggerGen()'],
  ['<PackageReference Include="FluentValidation.AspNetCore" Version="11.3.0"/>', 'AddFluentValidationAutoValidation()'],
  ['<PackageReference Include="FluentValidation.DependencyInjectionExtensions" Version="11.9.0"/>', 'AddValidatorsFromAssemblies(new[] { typeof(DeskGateway).Assembly })'],
  ['<PackageReference Include="MediatR" Version="12.2.0"/>', 'AddMediatR(c => c.RegisterServicesFromAssemblies(typeof(DeskGateway).Assembly))'],
]) test('R39 bounded framework builder and scanning form: ' + call, () => {
  const s = fixture(); addPackages(s, packages); append(s, 'builder.Services.' + call + ';');
  const c = catalog(s); assert.deepEqual(c.diUnverifiedProjects, []); assert.equal(service(c, 'DeskGateway').mutationUnverified, false);
});

test('R39 instance variable extracts a row-scoped contract', () => {
  const s = fixture(); s.set('Web/Local.cs', 'public class Local {}'); append(s, 'var local = new Local(); builder.Services.AddSingleton(local);');
  const c = catalog(s); assert.deepEqual(c.diUnverifiedProjects, []); assert.equal(service(c, 'Local').implementation, null);
  assert.equal(service(c, 'DeskGateway').mutationUnverified, false);
});

for (const [name, from, to] of [
  ['conditional source setup', 'builder.Services.AddXCore();', 'if (args.Length > 0) builder.Services.AddXCore();'],
  ['opaque source setup statement', '  return services;', '  Opaque(); return services;'],
  ['captured collection in an instance constructor', 'new Mapper(new MapperConfiguration(c => c.AddProfile<XProfile>()))', 'new Mapper(Mutate(services))'],
]) test('R39 shared extension fail-closed: ' + name, () => {
  const s = fixture(), file = name === 'conditional source setup' ? 'Api/Program.cs' : 'Core/Registration.cs';
  edit(s, file, from, to); const c = catalog(s);
  assert.ok(c.diUnverifiedProjects.includes('Api') || c.diUnverifiedProjects.includes('Core') || service(c, 'XRepository').mutationUnverified);
});

test('R39 multiple proven scan origins cannot fall back to one textual startup registration', () => {
  const owner = { file: 'Api/Controller.cs', usings: ['MediatR'] }, call = { receiverType: 'MediatR.IMediator' };
  const sources = new Map([
    ['Api/Api.csproj', '<Project><ItemGroup><PackageReference Include="MediatR" Version="12.2.0"/></ItemGroup></Project>'],
    ['Api/Program.cs', 'builder.Services.AddMediatR(c => c.RegisterServicesFromAssembly(typeof(Registration).Assembly));'],
  ]);
  const c = { types: [], diFrameworkRegistrations: [{ name: 'AddMediatR', file: 'Core/Registration.cs', args: [], compositionFiles: ['Api/Program.cs', 'Api/Program.cs'] }] };
  assert.equal(registeredMediatR(call, owner, c, sources, f => f.split('/')[0]), false);
  c.diFrameworkRegistrations[0].compositionFiles.pop();
  assert.equal(registeredMediatR(call, owner, c, sources, f => f.split('/')[0]), true);
});

test('R39 scanning callback requires balanced braces and one statement', () => {
  const expression = 'c.RegisterServicesFromAssembly(typeof(Registration).Assembly)';
  assert.ok(boundedFrameworkArguments('AddMediatR', [], ['c=>{' + expression + ';}'], []));
  for (const callback of ['c=>{' + expression, 'c=>' + expression + '}', 'c=>{' + expression + ';Opaque();}'])
    assert.equal(boundedFrameworkArguments('AddMediatR', [], [callback], []), false);
});
