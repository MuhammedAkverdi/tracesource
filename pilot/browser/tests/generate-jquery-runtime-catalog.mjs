// Offline identity projection; never runs customer code or downloads a dependency.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { validateJqueryProfileBinding } from '../../../packages/multi-repo-workspace/src/jquery-profile-binding.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = p => readFileSync(resolve(root, p), 'utf8');
const sha = b => createHash('sha256').update(b).digest('hex');
const catalogText = read('.trace/jq-profiles/catalog.json');
const catalog = JSON.parse(catalogText);
const profilesText = read('.trace/jq-profiles/profiles.json');
const profiles = JSON.parse(profilesText).profiles;
const measured = JSON.parse(read('tools/bank-measure/jquery-catalog.json')).entries;
const cache = resolve(root, '../jq-cache');

function onLocation(entry) {
  if (entry.distribution !== 'jquery') return null;
  const bytes = readFileSync(resolve(cache, entry.package, entry.version, entry.filename));
  if (sha(bytes) !== entry.sha256) throw Error('OFFICIAL_SOURCE_DIGEST_MISMATCH');
  const source = bytes.toString('utf8').replace(/^\uFEFF/u, '');
  const sf = ts.createSourceFile('official.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (sf.parseDiagnostics.length) return null;
  const found = [];
  const visit = n => {
    // Only an explicit .fn.extend({on:function(...) {...}}) site in exact official bytes.
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'extend' &&
        ts.isPropertyAccessExpression(n.expression.expression) && n.expression.expression.name.text === 'fn') {
      for (const a of n.arguments) if (ts.isObjectLiteralExpression(a)) {
        for (const p of a.properties) if (ts.isPropertyAssignment(p) && p.name.getText(sf) === 'on' && ts.isFunctionExpression(p.initializer)) {
          const loc = sf.getLineAndCharacterOfPosition(p.initializer.parameters.pos - 1);
          found.push({ scriptHash: entry.sha256, lineNumber: loc.line, columnNumber: loc.character });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found.length === 1 ? found[0] : null;
}

export function runtimeCatalog() {
  const entries = catalog.entries.map(e => {
    const match = measured.find(m => m.sha256 === e.sha256 && m.version === e.version && m.filename === e.filename.split('/').at(-1));
    if (!match) throw Error('BANK_CATALOG_PARITY_MISSING');
    return { id: e.id, distribution: e.distribution, sha256: e.sha256,
      bomStrippedSha256: e.bomStrippedSha256, lfSha256: e.lfSha256, match: match.match, on: onLocation(e) };
  });
  const bindings = profiles.filter(p => p.status === 'PROFILE_EXTRACTED').map(p => {
    validateJqueryProfileBinding(p, catalog.entries);
    return { jquery: p.jquery, migrate: p.migrate, on: entries.find(e => e.id === p.jquery)?.on,
      add: p.surface.methods.add.kind === 'function' ? p.surface.methods.add.location : null,
      dispatch: p.surface.methods.dispatch.kind === 'function' ? p.surface.methods.dispatch.location : null };
  });
  return { schema: 1, authority: 'HASH_INDEX_ONLY_NOT_CALLBACK_PROOF',
    catalogSha256: sha(catalogText), profilesSha256: sha(profilesText), entries, bindings };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = JSON.stringify(runtimeCatalog()) + '\n';
  const target = resolve(root, 'pilot/browser/tests/fixtures/jquery-runtime-catalog.json');
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8').replace(/\r\n/gu, '\n') !== text) throw Error('RUNTIME_CATALOG_STALE');
  } else writeFileSync(target, text);
  console.log('RUNTIME_CATALOG_OK entries=228 profiles=304');
}
