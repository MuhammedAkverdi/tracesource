import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildSbom, peFileVersion, SBOM_FILENAME } from '../tools/bank-measure/sbom.mjs';
import { PACKAGE_ALLOW_LIST } from '../tools/bank-measure/pack-zip.mjs';
import { PREPARE_COMMAND, resolveTestPackage, skipMessage } from './fixtures/test-env.mjs';

const repoRoot = resolve('.');
const pkg = resolveTestPackage();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const lf = text => text.split(String.fromCharCode(13, 10)).join(String.fromCharCode(10));

function usePackage(t) {
  if (pkg.state === 'STALE') assert.fail(`Bayat paket (${pkg.dir}): ${pkg.reason}. Yeniden kur: ${PREPARE_COMMAND}`);
  if (pkg.state === 'MISSING') { t.diagnostic(skipMessage(pkg.reason)); return false; }
  return true;
}

function assertValidSbom(sbom) {
  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.equal(sbom.specVersion, '1.5');
  assert.match(sbom.serialNumber, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  assert.ok(Array.isArray(sbom.components) && sbom.components.length > 0, 'bilesen sayisi > 0');
  const refs = new Set();
  for (const c of sbom.components) {
    assert.ok(c.name && typeof c.name === 'string', `ad eksik: ${JSON.stringify(c)}`);
    assert.ok(c.version && typeof c.version === 'string', `surum eksik: ${c.name}`);
    assert.ok(!refs.has(c['bom-ref']), `bom-ref tekil degil: ${c['bom-ref']}`);
    refs.add(c['bom-ref']);
    const lic = c.licenses?.[0]?.license;
    assert.ok(lic && (/^[A-Za-z0-9.+-]+$/u.test(lic.id || '') || lic.name === 'NOASSERTION'), `lisans: ${c.name}`);
    for (const h of c.hashes || []) assert.match(h.content, /^[a-f0-9]{64}$/u);
  }
}

test('W1-D1 SBOM: PE surum kaynagi okunur; surum kaynagi olmayan dosya null verir', () => {
  const buf = Buffer.alloc(64);
  Buffer.from([0xbd, 0x04, 0xef, 0xfe]).copy(buf, 8);
  buf.writeUInt32LE((13 << 16) | 0, 16);
  buf.writeUInt32LE((3 << 16) | 27908, 20);
  assert.deepEqual(peFileVersion(buf), [13, 0, 3, 27908]);
  assert.equal(peFileVersion(Buffer.alloc(32)), null);
});

test('W1-D1 SBOM: sentetik paket klasorunden gecerli CycloneDX 1.5; bilinmeyen lisans NOASSERTION, MANIFEST hash eklenir', () => {
  const dist = mkdtempSync(join(tmpdir(), 'w1d1-sbom-'));
  try {
    const put = (rel, text) => { const p = join(dist, ...rel.split('/')); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
    put('trace-map/manifest.json', JSON.stringify({ node: 'v24.18.0', dotnetRuntime: '9.0.20' }));
    put('trace-map/runtime/toolchain.json', JSON.stringify({ toolchain: { referencePackVersion: '9.0.20', aspNetCoreReferencePackVersion: '9.0.20' } }));
    put('trace-map/runtime/node/node.exe', 'x');
    put('trace-map/reference-packs/MANIFEST.json', JSON.stringify({ packages: [
      { packageId: 'AutoMapper', version: '13.0.1', license: 'MIT', nupkgSha256: 'a'.repeat(64) },
      { packageId: 'Vendor.Closed', version: '1.2.3', license: 'Contoso EULA', nupkgSha256: 'b'.repeat(64) }
    ] }));
    put('node_modules/typescript/package.json', JSON.stringify({ version: '5.9.3' }));
    const sbom = buildSbom({ distDir: dist, fileHashes: { 'trace-map/runtime/node/node.exe': 'c'.repeat(64) }, productVersion: '1.8.0', sourceCommit: 'd'.repeat(40), createdAt: '2026-11-10T00:00:00.000Z' });
    assertValidSbom(sbom);
    const byName = Object.fromEntries(sbom.components.map(c => [c.name, c]));
    assert.equal(byName['Node.js'].version, '24.18.0');
    assert.equal(byName['Node.js'].hashes[0].content, 'c'.repeat(64));
    assert.equal(byName['Microsoft.NETCore.App'].version, '9.0.20');
    assert.equal(byName.typescript.version, '5.9.3');
    assert.deepEqual(byName.AutoMapper.licenses[0], { license: { id: 'MIT' } });
    assert.deepEqual(byName['Vendor.Closed'].licenses[0], { license: { name: 'NOASSERTION' } });
    assert.equal(sbom.metadata.component.version, '1.8.0');
  } finally { rmSync(dist, { recursive: true, force: true }); }
});

test('W1-D1 SBOM: paket kokunde SBOM.cdx.json var, gecerli, MANIFEST hash\'i eslesir ve gerekli bilesenleri icerir', t => {
  if (!usePackage(t)) return;
  assert.ok(PACKAGE_ALLOW_LIST.includes(SBOM_FILENAME));
  const file = join(pkg.dir, SBOM_FILENAME);
  assert.ok(existsSync(file), 'SBOM.cdx.json paket kokunde olmali');
  const bytes = readFileSync(file);
  const sbom = JSON.parse(bytes.toString('utf8'));
  assertValidSbom(sbom);
  const manifest = JSON.parse(readFileSync(join(pkg.dir, 'MANIFEST.json'), 'utf8'));
  assert.equal(manifest.files[SBOM_FILENAME], sha256(bytes));
  const names = new Set(sbom.components.map(c => c.name));
  for (const required of ['Node.js', 'Microsoft.NETCore.App', 'OpenTelemetry .NET Automatic Instrumentation', 'Microsoft.Web.WebView2', 'Microsoft.CodeAnalysis', 'Newtonsoft.Json', 'typescript', 'AutoMapper'])
    assert.ok(names.has(required), `SBOM bileseni eksik: ${required}`);
  const node = sbom.components.find(c => c.name === 'Node.js');
  assert.equal(node.hashes[0].content, manifest.files['trace-map/runtime/node/node.exe']);
});

test('W1-D1 Node LICENSE: depodaki resmi kopya SOURCE.txt ile uyumlu; pakette trace-map/runtime/node/LICENSE var', t => {
  const dir = join(repoRoot, 'tools/bank-measure/third-party/node');
  const source = readFileSync(join(dir, 'SOURCE.txt'), 'utf8');
  const license = readFileSync(join(dir, 'LICENSE'), 'utf8');
  assert.match(source, /^URL=https:\/\/raw\.githubusercontent\.com\/nodejs\/node\/v\d+\.\d+\.\d+\/LICENSE$/mu);
  assert.match(source, /^DOWNLOADED=\d{4}-\d{2}-\d{2}$/mu);
  const hash = /^SHA256=([a-f0-9]{64})$/mu.exec(source)?.[1];
  assert.equal(sha256(Buffer.from(lf(license))), hash);
  assert.match(license, /^Node\.js is licensed for use as follows:/u);
  const version = /^NODE_VERSION=(v\d+\.\d+\.\d+)$/mu.exec(source)?.[1];
  assert.ok(source.includes(`/nodejs/node/${version}/LICENSE`));
  if (!usePackage(t)) return;
  const packaged = join(pkg.dir, 'trace-map/runtime/node/LICENSE');
  assert.ok(existsSync(packaged), 'paketlenen node.exe icin LICENSE var olmali');
  assert.equal(sha256(Buffer.from(lf(readFileSync(packaged, 'utf8')))), hash);
  const manifest = JSON.parse(readFileSync(join(pkg.dir, 'MANIFEST.json'), 'utf8'));
  assert.ok(manifest.files['trace-map/runtime/node/LICENSE'], 'MANIFEST.json LICENSE satirini icermeli');
  assert.ok(readFileSync(join(pkg.dir, 'THIRD-PARTY-NOTICES.txt'), 'utf8').includes('trace-map/runtime/node/LICENSE'));
});
