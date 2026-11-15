import assert from 'node:assert/strict';

// Source identity only. This boundary does not prove callback execution, runtime
// registration, native root, or host verification and cannot emit CONFIRMED.
export function validateJqueryProfileBinding(profile, catalogEntries) {
  assert.ok(Array.isArray(catalogEntries), 'PROFILE_CATALOG_MISSING');
  const entries = new Map();
  for (const entry of catalogEntries) {
    assert.ok(entry && typeof entry.id === 'string' && entry.id.length > 0, 'PROFILE_CATALOG_ID');
    assert.ok(!entries.has(entry.id), 'PROFILE_CATALOG_DUPLICATE');
    entries.set(entry.id, entry);
  }
  assert.ok(profile && profile.status === 'PROFILE_EXTRACTED', 'PROFILE_UNAVAILABLE');
  const jquery = entries.get(profile.jquery);
  assert.ok(jquery, 'UNKNOWN_JQUERY');
  assert.equal(jquery.distribution, 'jquery', 'PROFILE_JQUERY_ROLE');
  const migrate = profile.migrate === null ? null : entries.get(profile.migrate);
  if (profile.migrate !== null) {
    assert.ok(migrate, 'UNKNOWN_MIGRATE');
    assert.equal(migrate.distribution, 'jquery-migrate', 'PROFILE_MIGRATE_ROLE');
  }
  assert.equal(profile.id, profile.jquery + (migrate ? '+' + profile.migrate : ''), 'PROFILE_ID_TUPLE_CONFLICT');
  const tuple = [jquery, migrate].filter(Boolean).map(entry => {
    assert.ok(typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256), 'PROFILE_CATALOG_DIGEST');
    return { entryId: entry.id, hash: entry.sha256 };
  });
  assert.deepEqual(profile.scriptHashes, tuple, 'PROFILE_CATALOG_SCRIPT_BINDING');
  return Object.freeze({
    authority: 'HASH_INDEX_ONLY_NOT_CALLBACK_PROOF',
    profileId: profile.id,
    scriptHashes: Object.freeze(tuple.map(member => Object.freeze(member)))
  });
}
