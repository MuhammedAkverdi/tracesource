import test from 'node:test';
import assert from 'node:assert/strict';
import { runCov27 } from './helpers/conf-map-cov27-fixture.mjs';

const repository = r => r.links.find(l => l.kind === 'REPOSITORY');
function high(r, expected = .92) {
  assert.equal(repository(r)?.confidence, expected, JSON.stringify(r.links));
  assert.equal(r.method.calls.find(c => c.name === 'GetByIdAsync').receiverFlow.status, 'DI');
  assert.ok(!repository(r).reasons.includes('RECEIVER_ASSIGNMENT_UNVERIFIED'));
  assert.ok(!repository(r).reasons.includes('DI_REGISTRATION_BINDING_UNVERIFIED'));
}
function low(r) {
  assert.ok(repository(r), JSON.stringify(r.links));
  assert.ok(r.links.filter(l => ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE'].includes(l.kind)).every(l => l.confidence < .9), JSON.stringify(r.links));
}
// LIDER-HAKEM 2026-10-22 R31b: unverified keyed parameter is isolated to its own contract; sibling repo chain stays 0.92.
function isolatedKeyedLow(r) {
  high(r);
  const services = (r.motorLinks || []).filter(l => l.kind === 'SERVICE');
  assert.ok(services.length > 0 && services.every(l => l.confidence < .9), JSON.stringify(r.motorLinks));
}

for (const [name, options] of [
  ['R23 literal keyed sibling + R17 closed reference constraint', {}],
  ['R23 sibling disabled', { keyed: false }],
  ['R17 closed registration instead of open', { open: false }],
  ['R17 interface constraint disabled, EF implementation constraint retained', { constraint: false }],
  ['R23 qualified framework attribute', { attribute: '[Microsoft.Extensions.DependencyInjection.FromKeyedServicesAttribute("a")] ' }],
  ['R23 integer literal key', { key: '7', motorRegistration: 'builder.Services.AddKeyedScoped<IMotor, Motor>(7);' }],
  ['R23 keyed sibling field need not be read by action', { assignments: '_repo = repo;' }],
]) test('cov27 positive: ' + name, () => high(runCov27(options)));

test('cov27 positive: resolved project preserves existing confidence', () => high(runCov27({ ef: false }), .94));

test('cov27 positive: unique nested keyed dependency activates', () => high(runCov27({
  motorCtor: 'public Motor([FromKeyedServices("b")] IOtherRepository other) {}',
  registrations: 'builder.Services.AddKeyedScoped<IOtherRepository, OtherRepository>("b");',
})));

test('cov27 isolated no EF package: receiver proven, EF activation independently unverified', () => {
  const r = runCov27({ packages: false });
  low(r);
  assert.equal(r.method.calls.find(c => c.name === 'GetByIdAsync').receiverFlow.status, 'DI');
  assert.ok(!repository(r).reasons.includes('RECEIVER_ASSIGNMENT_UNVERIFIED'));
  assert.ok(repository(r).reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));
});

const isolatedKeyedNegativeCases = [
  ['R23 dynamic requested key', { key: 'Keys.Value', extra: 'public static class Keys { public const string Value = "a"; }' }],
  ['R23 dynamic registered key', { motorRegistration: 'builder.Services.AddKeyedScoped<IMotor, Motor>(args[0]);' }],
  ['R23 missing requested key isolates keyed parameter without poisoning sibling repo', { key: '"missing"' }],
  ['R23 no keyed descriptor isolates keyed parameter without poisoning sibling repo', { motorRegistration: '' }],
  ['R23 duplicate literal keyed descriptors', { registrations: 'builder.Services.AddKeyedScoped<IMotor, OtherMotor>("a");' }],
  ['R23 conditional duplicate keyed descriptor', { registrations: 'if(args.Length > 0) builder.Services.AddKeyedScoped<IMotor, OtherMotor>("a");' }],
  ['R23 inaccessible keyed implementation ctor', { motorCtor: 'private Motor() {}' }],
  ['R23 missing dependency of keyed implementation', { motorCtor: 'public Motor(IMissing missing) {}', extra: 'public interface IMissing {}' }],
];
for (const [name, options] of isolatedKeyedNegativeCases) test('cov27 negative: ' + name, () => isolatedKeyedLow(runCov27(options)));

const negativeCases = [
  ['R23 field assigned twice in ctor', { assignments: '_repo = repo; _motor = motor; _repo = repo;' }],
  ['R23 mutable field reassigned in method', { field: 'private IRepository<Item> _repo;', extra: 'public void Change(IRepository<Item> other) { _repo = other; }' }],
  ['R23 conditional assignment', { assignments: 'if(repo != null) _repo = repo; _motor = motor;' }],
  ['R23 input parameter overwritten', { assignments: 'repo = null!; _repo = repo; _motor = motor;' }],
  ['R23 two public constructors', { extraCtor: 'public ProbeController(IRepository<Item> repo) { _repo = repo; }' }],
  ['R23 another public parameterless ctor', { extraCtor: 'public ProbeController() {}' }],
  ['R17 conditional second open descriptor', { registrations: 'if(args.Length > 0) builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));' }],
  ['R17 opaque helper second open descriptor', { registrations: 'Register(builder.Services);', setup: 'static void Register(IServiceCollection services) { services.AddScoped(typeof(IRepository<>), typeof(Repository<>)); }' }],
  ['R17 struct violates class constraint', { entity: 'public struct Item { public int Id { get; set; } }' }],
  ['R17 readonly struct violates class constraint', { entity: 'public readonly struct Item { public int Id { get; } }' }],
];
for (const [name, options] of negativeCases) test('cov27 negative: ' + name, () => low(runCov27(options)));

for (const controllerFirst of [false, true]) for (const duplicate of [false, true]) {
  test(`cov27 negative: nested keyed activation, controllerFirst=${controllerFirst}, duplicate=${duplicate}`, () => isolatedKeyedLow(runCov27({
    controllerFirst,
    motorCtor: 'public Motor([FromKeyedServices("b")] IOtherRepository other) {}',
    registrations: duplicate ? 'builder.Services.AddKeyedScoped<IOtherRepository, OtherRepository>("b");builder.Services.AddKeyedScoped<IOtherRepository, OtherRepository>("b");' : '',
  })));
}

test('cov27 upgrade-only: resolved keyed last-registration-wins remains high', () => high(runCov27({
  ef: false, registrations: 'builder.Services.AddKeyedScoped<IMotor, OtherMotor>("a");',
}), .94));
