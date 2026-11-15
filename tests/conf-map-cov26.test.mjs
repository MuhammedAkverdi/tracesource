import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';

const registrations = 'b.Services.AddScoped<IPayment,CardPayment>();b.Services.AddScoped<IPayment,WirePayment>();';
function run({ setup = registrations, body = 'var service = _services.FirstOrDefault(); if (service != null) { service.Pay(); }', field = 'IEnumerable<IPayment>', readonly = true, returnType = 'void', mutation = '', extra = '', otherSources = [] } = {}) {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs', `using Sample;using Microsoft.Extensions.DependencyInjection;using Microsoft.Extensions.DependencyInjection.Extensions;var b=WebApplication.CreateBuilder(args);${setup}var app=b.Build();app.MapControllers();`],
    ['App/Types.cs', `using System;using System.Linq;using System.Collections.Generic;using Microsoft.AspNetCore.Mvc;namespace Sample;
public interface IPayment{void Pay();}public class CardPayment:IPayment{public void Pay(){}}public class WirePayment:IPayment{public void Pay(){}}
public class ProbeController:Controller{private ${readonly ? 'readonly' : ''} ${field} _services;public ProbeController(${field} services){_services=services;}public ${returnType} Read(){${body}}${mutation}}${extra}`],
    ...otherSources,
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'ProbeController'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })
    ({ type, method: type.methods.find(m => m.name === 'Read') }, links, { controller: true });
  return { catalog, type, services: links.filter(l => l.kind === 'SERVICE') };
}

test('R22 FirstOrDefault selects first ordered descriptor through non-null guard', () => {
  const r = run();
  assert.deepEqual(r.services.filter(l => l.confidence >= .9).map(l => l.symbol), ['CardPayment.Pay()']);
  assert.ok(r.services.some(l => l.reasons.includes('DI_ENUMERABLE_ORDER_SELECTED')));
});

function selected(options, expected) {
  const r = run(options);
  assert.deepEqual(r.services.map(l => [l.symbol, l.confidence]), [[expected + '.Pay()', .92]], JSON.stringify(r.services));
  assert.ok(r.services[0].reasons.includes('DI_ENUMERABLE_ORDER_SELECTED'));
  assert.ok(!r.services[0].reasons.includes('DI_LAST_REGISTRATION_WINS'));
}
for (const selector of ['FirstOrDefault', 'First', 'LastOrDefault', 'Last']) {
  for (const invocation of ['service.Pay();', 'if (service != null) { service.Pay(); }', 'service?.Pay();']) {
    test(`R22 ${selector} / ${invocation}`, () => selected({ body: `var service = _services.${selector}();${invocation}` },
      selector.startsWith('First') ? 'CardPayment' : 'WirePayment'));
  }
}
test('R22 singular injection retains last-registration semantics', () => {
  const r = run({ field: 'IPayment', body: '_services.Pay();' });
  assert.deepEqual(r.services.map(l => l.symbol), ['WirePayment.Pay()']);
  assert.ok(r.services[0].confidence >= .9);
  assert.ok(r.services[0].reasons.includes('DI_LAST_REGISTRATION_WINS'));
});

for (const [name, options] of [
  ['predicate', { body: 'var service = _services.FirstOrDefault(s => DateTime.Now.Ticks > 0); service?.Pay();' }],
  ['ElementAt', { body: 'var service = _services.ElementAt(1); service.Pay();' }],
  ['Skip', { body: 'var service = _services.Skip(1).First(); service.Pay();' }],
  ['OrderBy', { body: 'var service = _services.OrderBy(s => s.GetHashCode()).First(); service.Pay();' }],
  ['conditional registration', { setup: 'b.Services.AddScoped<IPayment,CardPayment>();if(DateTime.Now.Ticks>0){b.Services.AddScoped<IPayment,WirePayment>();}' }],
  ['TryAddEnumerable', { setup: registrations + 'b.Services.TryAddEnumerable(ServiceDescriptor.Scoped<IPayment,CardPayment>());' }],
  ['keyed registration', { setup: registrations + 'b.Services.AddKeyedScoped<IPayment,WirePayment>("wire");' }],
  ['field second assignment', { readonly: false, mutation: 'public void Reset(IEnumerable<IPayment> value){_services=value;}' }],
  ['mutable field', { readonly: false }],
  ['empty collection', { setup: '' }],
  ['source selector lookalike', { extra: 'public static class Selectors{public static IPayment FirstOrDefault(this IEnumerable<IPayment> source)=>new WirePayment();}' }],
  ['compound null guard', { body: 'var service = _services.First();if(service != null && DateTime.Now.Ticks>0){service.Pay();}' }],
  ['deferred iterator body', { returnType: 'IEnumerable<int>', body: 'var service = _services.First();service.Pay();yield return 1;' }],
  ['local second assignment', { body: 'var service = _services.First(); service = new WirePayment(); service.Pay();' }],
  ['foreach', { body: 'foreach(var service in _services){service.Pay();}' }],
  ['extra feature branch', { body: 'var service = _services.First(); if(DateTime.Now.Ticks>0){service.Pay();}' }],
  ['conditional selection', { body: 'if(DateTime.Now.Ticks>0){var service = _services.First();service.Pay();}' }],
  ['unactivatable enumerated descriptor', { extra: 'public interface IMissing{}', mutation: '',
    otherSources: [['App/Broken.cs', 'namespace Sample; public class Broken:IPayment{public Broken(IMissing value){}public void Pay(){}}']],
    setup: registrations + 'b.Services.AddScoped<IPayment,Broken>();' }],
  ['different projects', { otherSources: [
    ['Other/Other.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../App/App.csproj"/></ItemGroup></Project>'],
    ['Other/Program.cs', 'using Sample;using Microsoft.Extensions.DependencyInjection;var b=WebApplication.CreateBuilder(args);b.Services.AddScoped<IPayment,WirePayment>();var app=b.Build();']
  ] }],
]) test('R22 fail closed: ' + name, () => {
  const r = run(options);
  assert.ok(r.services.every(l => l.confidence < .9), JSON.stringify(r.services));
  assert.ok(r.services.every(l => !l.reasons.includes('DI_ENUMERABLE_ORDER_SELECTED')));
});

for (const [name, setup, first, last] of [
  ['TryAdd skips existing contract', registrations + 'b.Services.TryAddScoped<IPayment,CardPayment>();', 'CardPayment', 'WirePayment'],
  ['RemoveAll resets descriptors', registrations + 'b.Services.RemoveAll<IPayment>();b.Services.AddScoped<IPayment,WirePayment>();b.Services.AddScoped<IPayment,CardPayment>();', 'WirePayment', 'CardPayment'],
  ['Replace removes first then appends', registrations + 'b.Services.Replace(ServiceDescriptor.Scoped<IPayment,CardPayment>());', 'WirePayment', 'CardPayment'],
]) for (const [selector, expected] of [['First', first], ['Last', last]]) test(`R22 descriptor replay ${name} / ${selector}`, () =>
  selected({ setup, body: `var service = _services.${selector}();service.Pay();` }, expected));

const appProject = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../Other/Other.csproj"/></ItemGroup></Project>';
function crossProject({ reverse = false, selector = 'FirstOrDefault', before = '', after = '', extensionBody = 'services.AddScoped<IPayment,WirePayment>();', otherProject, extraTypes = '', otherExtra = '', onlyExtension = false, startup = false, singular = false } = {}) {
  const direct = onlyExtension ? '' : 'b.Services.AddScoped<Other.IPayment,Other.CardPayment>();';
  const extension = 'b.Services.RegisterInOther();';
  const setup = before + (reverse ? extension + direct : direct + extension) + after;
  const input = singular ? 'Other.IPayment' : 'IEnumerable<Other.IPayment>';
  const body = singular ? '_services.Pay();' : `var service=_services.${selector}();service?.Pay();`;
  return run({ setup: before + (reverse ? extension + direct : direct + extension) + after,
    body: `var service = _services.${selector}();service?.Pay();`,
    otherSources: [
      ['App/App.csproj', appProject],
      ['App/Program.cs', startup ? `using Other;using Microsoft.Extensions.DependencyInjection;public class Startup{public void ConfigureServices(IServiceCollection services){${setup.replaceAll('b.Services', 'services')}}}` :
        `using Other;using Microsoft.Extensions.DependencyInjection;var b=WebApplication.CreateBuilder(args);${setup}var app=b.Build();app.MapControllers();`],
      ['App/Types.cs', `using System.Linq;using System.Collections.Generic;using Microsoft.AspNetCore.Mvc;namespace Sample;
public class ProbeController:Controller{private readonly ${input} _services;public ProbeController(${input} services){_services=services;}public void Read(){${body}}}${extraTypes}`],
      ['Other/Other.csproj', otherProject || '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
      ['Other/Other.cs', `using Microsoft.Extensions.DependencyInjection;namespace Other;
public interface IPayment{void Pay();}public class CardPayment:IPayment{public void Pay(){}}public class WirePayment:IPayment{public void Pay(){}}
public static class OtherExtensions{public static IServiceCollection RegisterInOther(this IServiceCollection services){${extensionBody}return services;}}${otherExtra}`],
    ] });
}
for (const reverse of [false, true]) for (const selector of ['FirstOrDefault', 'First', 'LastOrDefault', 'Last']) {
  test(`R22 cross-project source expansion reverse=${reverse} ${selector}`, () => {
    const r = crossProject({ reverse, selector });
    const first = reverse ? 'WirePayment' : 'CardPayment', last = reverse ? 'CardPayment' : 'WirePayment';
    assert.deepEqual(r.services.map(l => [l.symbol, l.confidence]), [[(selector.startsWith('First') ? first : last) + '.Pay()', .92]], JSON.stringify(r.services));
    assert.ok(r.services[0].reasons.includes('DI_ENUMERABLE_ORDER_SELECTED'));
  });
}
for (const [name, options] of [
  ['unknown vendor before', { before: 'b.Services.AddVendorPayments();' }],
  ['unknown vendor after', { after: 'b.Services.AddVendorPayments();' }],
  ['unknown vendor inside source', { extensionBody: 'services.AddVendorPayments();services.AddScoped<IPayment,WirePayment>();' }],
  ['conditional source call', { after: 'if(System.DateTime.Now.Ticks>0){b.Services.RegisterInOther();}' }],
  ['conditional extension registration', { extensionBody: 'if(System.DateTime.Now.Ticks>0){services.AddScoped<IPayment,WirePayment>();}' }],
  ['source collection escape', { extensionBody: 'var copy=services;copy.AddScoped<IPayment,WirePayment>();' }],
  ['root collection alias', { after: 'var copy=b.Services;copy.AddVendorPayments();' }],
  ['root collection passed to opaque helper', { after: 'Vendor.Configure(b.Services);' }],
  ['recursive extension', { extensionBody: 'services.RegisterInOther();services.AddScoped<IPayment,WirePayment>();' }],
  ['unresolved other project DI reference', { otherProject: '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>' }],
]) test('R22 expanded order fails closed: ' + name, () => {
  const r = crossProject(options);
  assert.ok(r.services.length > 0);
  assert.ok(r.services.every(l => l.confidence < .9), JSON.stringify(r.services));
  assert.ok(r.services.every(l => !l.reasons.includes('DI_ENUMERABLE_ORDER_SELECTED')));
});
test('R22 same short name in separate namespaces stays separate', () => {
  const r = crossProject({ extraTypes: 'public interface IPayment{void Pay();}public class WrongPayment:IPayment{public void Pay(){}}',
    after: 'b.Services.AddScoped<Sample.IPayment,Sample.WrongPayment>();' });
  assert.deepEqual(r.services.map(l => [l.symbol, l.confidence]), [['CardPayment.Pay()', .92]], JSON.stringify(r.services));
});
test('R22 typeof literal and generic descriptors retain equivalent order', () => {
  selected({ setup: 'b.Services.AddScoped(typeof(IPayment),typeof(CardPayment));b.Services.AddScoped<IPayment,WirePayment>();' }, 'CardPayment');
});
test('R22 unknown vendor invalidates otherwise direct registration order', () => {
  const r = run({ setup: registrations + 'b.Services.AddVendorPayments();' });
  assert.ok(r.services.every(l => l.confidence < .9), JSON.stringify(r.services));
});
for (const startup of [false, true]) test(`R22 source-only root startup=${startup}`, () => {
  const r = crossProject({ onlyExtension: true, startup });
  assert.deepEqual(r.services.map(l => [l.symbol, l.confidence]), [['WirePayment.Pay()', .92]], JSON.stringify(r.services));
});
test('R22 nested source extensions expand in invocation order', () => {
  const r = crossProject({ reverse: true, extensionBody: 'services.RegisterNested();',
    otherExtra: 'public static class NestedExtensions{public static IServiceCollection RegisterNested(this IServiceCollection services){services.AddScoped<IPayment,WirePayment>();return services;}}' });
  assert.deepEqual(r.services.map(l => [l.symbol, l.confidence]), [['WirePayment.Pay()', .92]], JSON.stringify(r.services));
});
test('R22 repeated source extension is replayed at each call site', () => {
  const r = crossProject({ reverse: true, after: 'b.Services.RegisterInOther();', selector: 'Last' });
  assert.deepEqual(r.services.map(l => [l.symbol, l.confidence]), [['WirePayment.Pay()', .92]], JSON.stringify(r.services));
});
test('R22 expansion does not authorize incomplete singular cross-project resolution', () => {
  const r = crossProject({ singular: true });
  assert.ok(r.services.length > 0);
  assert.ok(r.services.every(l => l.confidence < .9), JSON.stringify(r.services));
  assert.ok(r.services.every(l => !l.reasons.includes('DI_ENUMERABLE_ORDER_SELECTED')));
});
