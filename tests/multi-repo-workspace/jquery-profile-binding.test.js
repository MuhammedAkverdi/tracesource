import test from 'node:test';
import assert from 'node:assert/strict';
import { validateJqueryProfileBinding } from '../../packages/multi-repo-workspace/src/jquery-profile-binding.js';

const catalog = [
  { id: 'jquery@1:a.js', distribution: 'jquery', sha256: 'a'.repeat(64) },
  { id: 'jquery@2:b.js', distribution: 'jquery', sha256: 'b'.repeat(64) },
  { id: 'jquery@3:alias.js', distribution: 'jquery', sha256: 'a'.repeat(64) },
  { id: 'migrate@1:m.js', distribution: 'jquery-migrate', sha256: 'c'.repeat(64) }
];
function profile(jquery = catalog[0], migrate = catalog[3]) {
  return { status: 'PROFILE_EXTRACTED', id: jquery.id + (migrate ? '+' + migrate.id : ''),
    jquery: jquery.id, migrate: migrate?.id ?? null,
    scriptHashes: [jquery, migrate].filter(Boolean).map(e => ({ entryId: e.id, hash: e.sha256 })) };
}
test('product boundary accepts exact catalog tuple without callback authority', () => {
  const result = validateJqueryProfileBinding(profile(), catalog);
  assert.equal(result.authority, 'HASH_INDEX_ONLY_NOT_CALLBACK_PROOF');
  assert.ok(Object.isFrozen(result.scriptHashes[0]));
  assert.equal(Object.hasOwn(result, 'claim'), false);
});
test('bare profile needs explicit absent Migrate and exact single script', () => {
  assert.equal(validateJqueryProfileBinding(profile(catalog[0], null), catalog).scriptHashes.length, 1);
});
test('same-byte aliases preserve distinct identities', () => {
  const first = validateJqueryProfileBinding(profile(catalog[0], null), catalog);
  const alias = validateJqueryProfileBinding(profile(catalog[2], null), catalog);
  assert.notEqual(first.profileId, alias.profileId);
  assert.equal(first.scriptHashes[0].hash, alias.scriptHashes[0].hash);
});
const attacks = [
  ['identity swap', p => { p.jquery = catalog[1].id; }, /PROFILE_ID_TUPLE_CONFLICT/],
  ['coherent relabel retaining wrong bytes', p => { p.jquery = catalog[1].id; p.id = p.jquery + '+' + p.migrate; p.scriptHashes[0].entryId = p.jquery; }, /PROFILE_CATALOG_SCRIPT_BINDING/],
  ['missing hash', p => { delete p.scriptHashes[0].hash; }, /PROFILE_CATALOG_SCRIPT_BINDING/],
  ['wrong entry ID', p => { p.scriptHashes[0].entryId = catalog[2].id; }, /PROFILE_CATALOG_SCRIPT_BINDING/],
  ['wrong hash', p => { p.scriptHashes[0].hash = 'd'.repeat(64); }, /PROFILE_CATALOG_SCRIPT_BINDING/],
  ['wrong order', p => { p.scriptHashes.reverse(); }, /PROFILE_CATALOG_SCRIPT_BINDING/],
  ['missing member', p => { p.scriptHashes.pop(); }, /PROFILE_CATALOG_SCRIPT_BINDING/],
  ['extra member', p => { p.scriptHashes.push(p.scriptHashes[0]); }, /PROFILE_CATALOG_SCRIPT_BINDING/],
  ['wrong jquery role', p => { p.jquery = p.migrate; }, /PROFILE_JQUERY_ROLE/],
  ['wrong migrate role', p => { p.migrate = p.jquery; }, /PROFILE_MIGRATE_ROLE/],
  ['missing migrate identity', p => { delete p.migrate; }, /UNKNOWN_MIGRATE/],
  ['unknown catalog identity', p => { p.jquery = 'jquery@9:unknown.js'; }, /UNKNOWN_JQUERY/],
  ['unavailable profile', p => { p.status = 'UNVERIFIED'; }, /PROFILE_UNAVAILABLE/]
];
for (const [name, mutate, code] of attacks) test(name + ' fails closed', () => {
  const p = profile(); mutate(p);
  assert.throws(() => validateJqueryProfileBinding(p, catalog), code);
});
test('duplicate catalog identities fail closed even if bytes agree', () => {
  assert.throws(() => validateJqueryProfileBinding(profile(), [...catalog, catalog[0]]), /PROFILE_CATALOG_DUPLICATE/);
});
test('catalog digest cannot be replaced with a non-hash', () => {
  const entries = structuredClone(catalog); entries[0].sha256 = 'invalid';
  assert.throws(() => validateJqueryProfileBinding(profile(), entries), /PROFILE_CATALOG_DIGEST/);
});
