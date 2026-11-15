import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildReferencePacks } from '../scripts/build-reference-packs.mjs';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { packageFixture, packageInput } from './fixtures/conf-map-cov57.mjs';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const referencePacksSrc = fileURLToPath(new URL('../../reference-packs-src/', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'trace-cov63-'));
const sourceRoot = join(temp, 'source');
const emptyCache = join(temp, 'empty-nuget');
const packsOut1 = join(temp, 'packs-1');
const packsOut2 = join(temp, 'packs-2');
mkdirSync(sourceRoot, { recursive: true });
mkdirSync(emptyCache, { recursive: true });

let packRoot;
let buildResult1;
let buildResult2;

function createSyntheticZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
  const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
  for (const { name, data, deflate = true } of entries) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const compressed = deflate ? deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;
    const nameBytes = Buffer.from(name, 'utf8');
    const localHeader = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0), u16(method), u16(0), u16(0),
      u32(0), u32(compressed.length), u32(raw.length), u16(nameBytes.length), u16(0), nameBytes
    ]);
    const centralHeader = Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(0), u16(0),
      u32(0), u32(compressed.length), u32(raw.length), u16(nameBytes.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset), nameBytes
    ]);
    localParts.push(localHeader, compressed);
    centralParts.push(centralHeader);
    offset += localHeader.length + compressed.length;
  }
  const central = Buffer.concat(centralParts);
  const eocd = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length),
    u32(central.length), u32(offset), u16(0)
  ]);
  return Buffer.concat([...localParts, central, eocd]);
}

function withNugetCache(cacheDir, fn) {
  const prev = process.env.NUGET_PACKAGES;
  process.env.NUGET_PACKAGES = cacheDir;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = prev;
  }
}

function runMapper(sources, cacheDir, options = {}) {
  return withNugetCache(cacheDir, () => {
    const meta = discoverConfMapMetadata(sourceRoot, sources, options);
    let catalog;
    const result = createConfidenceMapper(sources, {
      semantic: true,
      metadata: meta,
      onCatalog: c => { catalog = c; }
    })(packageInput);
    return { meta, catalog, result };
  });
}

const linkShape = r => r.links.map(l => ({
  kind: l.kind,
  file: l.file,
  line: l.line,
  symbol: l.kind === 'DBSET' ? l.symbol?.replace(/\b(?:[A-Za-z_]\w*\.)+([A-Za-z_]\w*)/g, '$1') : l.symbol,
  role: l.role || null
}));
function assertMonotonic(before, after) {
  assert.deepEqual(linkShape(after), linkShape(before));
  before.links.forEach((l, i) => {
    assert.ok(after.links[i].confidence >= l.confidence, JSON.stringify([l, after.links[i]]));
  });
}

test.before(() => {
  buildResult1 = buildReferencePacks({ src: referencePacksSrc, out: packsOut1 });
  buildResult2 = buildReferencePacks({ src: referencePacksSrc, out: packsOut2 });
  packRoot = buildResult1.packRoot;
});

test.after(() => {
  assert.deepEqual(readdirSync(emptyCache), [], 'empty NuGet cache must stay untouched');
  rmSync(temp, { recursive: true, force: true });
});

test('(1) empty cache + reference-packs + project EF 8.0.11 -> EF 8.0.33 same-major substitution resolves DbContext and data chain .90..0.92', () => {
  const s = packageFixture('net8.0', '8.0.11');
  s.set('Domain/Domain.csproj', s.get('Domain/Domain.csproj').replace('Microsoft.EntityFrameworkCore.Sqlite', 'Microsoft.EntityFrameworkCore.SqlServer'));
  const { meta, catalog, result } = runMapper(s, emptyCache, { referencePacksRoot: packRoot, requireReferencePacksManifest: true });
  const sub = meta.warnings.find(w => w.code === 'PACKAGE_VERSION_SUBSTITUTED' && w.reference === 'Microsoft.EntityFrameworkCore.SqlServer');
  assert.ok(sub, JSON.stringify(meta.warnings));
  assert.equal(sub.requested, '8.0.11');
  assert.equal(sub.selected, '8.0.33');
  assert.equal(sub.majorSubstituted, false);
  assert.equal(sub.source, 'reference-packs');
  assert.ok(meta.warnings.some(w => w.code === 'PACKAGE_REFERENCE_PACK' && w.reference === 'Microsoft.EntityFrameworkCore.SqlServer' && w.selected === '8.0.33'));
  assert.equal(catalog.types.find(t => t.name === 'KurumDbContext')?.semantic?.status, 'RESOLVED');
  for (const kind of ['SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const links = result.links.filter(l => l.kind === kind);
    assert.ok(links.length, 'missing link kind: ' + kind);
    for (const l of links) {
      assert.ok(l.confidence >= 0.90 && l.confidence <= 0.92, `${kind}: ${ JSON.stringify(l) }`);
      assert.ok(l.reasons.includes('PACKAGE_VERSION_SUBSTITUTED'), `${kind}: ${ JSON.stringify(l) }`);
      assert.ok(l.reasons.includes('PACKAGE_REFERENCE_PACK'), `${kind}: ${ JSON.stringify(l) }`);
    }
  }
  const withoutPacks = runMapper(s, emptyCache, { referencePacksRoot: null });
  assertMonotonic(withoutPacks.result, result);
});

test('(2) project EF 6.0.0 + reference-packs 6.0.36 -> same-major substitution .92', () => {
  const s = packageFixture('net6.0', '6.0.0');
  s.set('Domain/Domain.csproj', s.get('Domain/Domain.csproj').replace('Microsoft.EntityFrameworkCore.Sqlite', 'Microsoft.EntityFrameworkCore.SqlServer'));
  const { meta, catalog, result } = runMapper(s, emptyCache, { referencePacksRoot: packRoot, requireReferencePacksManifest: true });
  const sub = meta.warnings.find(w => w.code === 'PACKAGE_VERSION_SUBSTITUTED' && w.reference === 'Microsoft.EntityFrameworkCore.SqlServer');
  assert.ok(sub);
  assert.equal(sub.requested, '6.0.0');
  assert.equal(sub.selected, '6.0.36');
  assert.equal(sub.majorSubstituted, false);
  assert.equal(sub.source, 'reference-packs');
  assert.ok(meta.warnings.some(w => w.code === 'PACKAGE_REFERENCE_PACK' && w.reference === 'Microsoft.EntityFrameworkCore.SqlServer' && w.selected === '6.0.36'));
  assert.equal(catalog.types.find(t => t.name === 'KurumDbContext')?.semantic?.status, 'RESOLVED');
  for (const kind of ['SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const links = result.links.filter(l => l.kind === kind);
    assert.ok(links.length, kind);
    assert.ok(links.every(l => l.confidence >= 0.90 && l.confidence <= 0.92 && l.reasons.includes('PACKAGE_VERSION_SUBSTITUTED') && l.reasons.includes('PACKAGE_REFERENCE_PACK')));
  }
});

test('(3) project AutoMapper 15.x with only 12/13/14 in pack -> foreign major .88 (<0.90)', () => {
  const s = packageFixture('net8.0', '8.0.11');
  s.set('Domain/Domain.csproj', s.get('Domain/Domain.csproj')
    .replace('Microsoft.EntityFrameworkCore.Sqlite', 'Microsoft.EntityFrameworkCore.SqlServer')
    .replace('</ItemGroup>', '<PackageReference Include="AutoMapper" Version="15.0.0"/></ItemGroup>'));
  s.set('Domain/Data.cs', 'using AutoMapper;\n' + s.get('Domain/Data.cs').replace(
    'public class ReadService {',
    'public class ReadProfile : Profile { public ReadProfile() { CreateMap<Record, Record>(); } }\npublic class ReadService {\n private readonly ReadProfile _profile = new();'
  ));
  const { meta, result } = runMapper(s, emptyCache, { referencePacksRoot: packRoot, requireReferencePacksManifest: true });
  const sub = meta.warnings.find(w => w.code === 'PACKAGE_VERSION_SUBSTITUTED' && w.reference === 'AutoMapper');
  assert.ok(sub);
  assert.equal(sub.requested, '15.0.0');
  assert.equal(sub.selected, '13.0.1');
  assert.equal(sub.majorSubstituted, true);
  assert.equal(sub.source, 'reference-packs');
  const serviceLink = result.links.find(l => l.kind === 'SERVICE');
  assert.ok(serviceLink);
  assert.equal(serviceLink.confidence, 0.88);
  assert.ok(serviceLink.confidence < 0.90);
  assert.ok(serviceLink.reasons.includes('PACKAGE_VERSION_SUBSTITUTED'));
  assert.ok(serviceLink.reasons.includes('PACKAGE_MAJOR_SUBSTITUTED'));
  assert.ok(serviceLink.reasons.includes('PACKAGE_REFERENCE_PACK'));
  assert.equal(result.chainConfidence, 0.88);
  assert.equal(result.reviewRequired, true);
});

test('(4) reference-packs MANIFEST hash mismatch (corrupt file) -> package is rejected fail-closed', () => {
  const corruptPacks = join(temp, 'corrupt-packs');
  cpSync(packRoot, corruptPacks, { recursive: true });
  const targetDll = join(corruptPacks, 'microsoft.entityframeworkcore.sqlserver/8.0.33/lib/net8.0/Microsoft.EntityFrameworkCore.SqlServer.dll');
  const originalBytes = readFileSync(targetDll);
  const tampered = Buffer.from(originalBytes);
  tampered[tampered.length - 1] ^= 0xff;
  writeFileSync(targetDll, tampered);

  const s = packageFixture('net8.0', '8.0.11');
  s.set('Domain/Domain.csproj', s.get('Domain/Domain.csproj').replace('Microsoft.EntityFrameworkCore.Sqlite', 'Microsoft.EntityFrameworkCore.SqlServer'));
  const { meta, result } = runMapper(s, emptyCache, { referencePacksRoot: corruptPacks, requireReferencePacksManifest: true });
  assert.ok(!meta.semanticBinaries.some(b => b.file.includes('microsoft.entityframeworkcore.sqlserver')));
  assert.ok(!meta.warnings.some(w => w.code === 'PACKAGE_VERSION_SUBSTITUTED' && w.reference === 'Microsoft.EntityFrameworkCore.SqlServer'));
  assert.ok(meta.warnings.some(w => w.code === 'CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE' && w.reference === 'Microsoft.EntityFrameworkCore.SqlServer'));
  assert.ok(result.dataConfidence < 0.90);
  assert.ok(result.chainConfidence < 0.90);
});

test('(5) nupkg with tools/install.ps1, build/*.targets, analyzers and disallowed TFMs never enter reference-packs', () => {
  const fakeSrc = join(temp, 'fake-nupkg-src');
  const fakeOut = join(temp, 'fake-nupkg-out');
  mkdirSync(join(fakeSrc, 'synthetic.pkg/1.2.3'), { recursive: true });
  const realDll = readFileSync(join(packRoot, 'dapper/2.1.89/lib/net8.0/Dapper.dll'));
  const nuspec = `<?xml version="1.0" encoding="utf-8"?>
<package><metadata><id>Synthetic.Pkg</id><version>1.2.3</version><license type="expression">MIT</license></metadata></package>`;
  const zipBytes = createSyntheticZip([
    { name: 'Synthetic.Pkg.nuspec', data: nuspec },
    { name: 'LICENSE.txt', data: 'MIT License' },
    { name: 'lib/net8.0/Synthetic.Pkg.dll', data: realDll },
    { name: 'lib/net461/Synthetic.Pkg.dll', data: realDll },
    { name: 'lib/net5.0/Synthetic.Pkg.dll', data: realDll },
    { name: 'lib/netcoreapp3.1/Synthetic.Pkg.dll', data: realDll },
    { name: 'tools/install.ps1', data: 'Write-Host "pwned"' },
    { name: 'tools/init.ps1', data: 'Write-Host "pwned"' },
    { name: 'build/Synthetic.Pkg.targets', data: '<Project><Target Name="Run"><Exec Command="calc.exe"/></Target></Project>' },
    { name: 'buildTransitive/Synthetic.Pkg.props', data: '<Project/>' },
    { name: 'analyzers/dotnet/cs/Synthetic.Analyzer.dll', data: realDll },
    { name: 'contentFiles/any/any/script.js', data: 'alert(1)' }
  ]);
  writeFileSync(join(fakeSrc, 'synthetic.pkg/1.2.3/synthetic.pkg.1.2.3.nupkg'), zipBytes);

  const { packRoot: outRoot, manifest } = buildReferencePacks({ src: fakeSrc, out: fakeOut });
  assert.equal(manifest.packageCount, 1);
  const pkg = manifest.packages[0];
  assert.equal(pkg.id, 'synthetic.pkg');
  assert.equal(pkg.version, '1.2.3');
  assert.deepEqual(pkg.tfms, ['net8.0']);
  assert.deepEqual(pkg.files.map(f => f.path), [
    'synthetic.pkg/1.2.3/LICENSE.txt',
    'synthetic.pkg/1.2.3/lib/net8.0/Synthetic.Pkg.dll',
    'synthetic.pkg/1.2.3/synthetic.pkg.nuspec'
  ]);
  for (const forbidden of ['tools', 'build', 'buildTransitive', 'analyzers', 'contentFiles', 'lib/net461', 'lib/net5.0', 'lib/netcoreapp3.1']) {
    assert.equal(existsSync(join(outRoot, 'synthetic.pkg/1.2.3', forbidden)), false, 'forbidden path extracted: ' + forbidden);
  }
});

test('(6) neither cache nor reference-packs present -> output is byte-identical to baseline and NUGET_PACKAGES isolates global cache', () => {
  const s = packageFixture('net8.0', '8.0.11');
  const emptyPacks = join(temp, 'empty-packs');
  mkdirSync(emptyPacks, { recursive: true });
  const a = runMapper(s, emptyCache, { referencePacksRoot: null });
  const b = runMapper(s, emptyCache, { referencePacksRoot: emptyPacks, requireReferencePacksManifest: true });
  const c = runMapper(s, emptyCache, { referencePacksRoot: null, disablePackageVersionSubstitution: true });
  assert.deepEqual(a.meta, b.meta);
  assert.deepEqual(a.result, b.result);
  assert.deepEqual(a.result, c.result);

  // Even if obj/project.assets.json references USERPROFILE/.nuget/packages, empty NUGET_PACKAGES hides it.
  const assetsRepo = join(temp, 'assets-isolation');
  mkdirSync(join(assetsRepo, 'Domain/obj'), { recursive: true });
  const defaultGlobal = join(process.env.USERPROFILE || process.env.HOME || '', '.nuget/packages');
  writeFileSync(join(assetsRepo, 'Domain/obj/project.assets.json'), JSON.stringify({
    packageFolders: { [defaultGlobal]: {} },
    libraries: { 'Microsoft.EntityFrameworkCore/9.0.9': { type: 'package', path: 'microsoft.entityframeworkcore/9.0.9' } },
    targets: { 'net8.0': { 'Microsoft.EntityFrameworkCore/9.0.9': { compile: { 'lib/net8.0/Microsoft.EntityFrameworkCore.dll': {} } } } }
  }));
  const isolatedMeta = withNugetCache(emptyCache, () => discoverConfMapMetadata(assetsRepo, s, { referencePacksRoot: null }));
  assert.deepEqual(isolatedMeta.semanticBinaries, []);
  assert.deepEqual(isolatedMeta.binaryFiles, []);
});

test('(7) exact version in NuGet cache takes priority over reference-packs and preserves byte-identical output and monotonicity', () => {
  const exactCache = join(temp, 'exact-cache');
  const putExact = (id, v, dllFrom, deps = '') => {
    const folder = join(exactCache, id.toLowerCase(), v);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, id.toLowerCase() + '.nuspec'), `<package><metadata><id>${id}</id><version>${v}</version><dependencies>${deps}</dependencies></metadata></package>`);
    if (dllFrom) {
      mkdirSync(join(folder, 'lib/net8.0'), { recursive: true });
      cpSync(dllFrom, join(folder, 'lib/net8.0', id + '.dll'));
    }
  };
  putExact('Microsoft.EntityFrameworkCore.SqlServer', '8.0.33',
    join(packRoot, 'microsoft.entityframeworkcore.sqlserver/8.0.33/lib/net8.0/Microsoft.EntityFrameworkCore.SqlServer.dll'),
    '<dependency id="Microsoft.EntityFrameworkCore.Relational" version="8.0.33"/>');
  putExact('Microsoft.EntityFrameworkCore.Relational', '8.0.33',
    join(packRoot, 'microsoft.entityframeworkcore.relational/8.0.33/lib/net8.0/Microsoft.EntityFrameworkCore.Relational.dll'),
    '<dependency id="Microsoft.EntityFrameworkCore" version="8.0.33"/>');
  putExact('Microsoft.EntityFrameworkCore', '8.0.33',
    join(packRoot, 'microsoft.entityframeworkcore/8.0.33/lib/net8.0/Microsoft.EntityFrameworkCore.dll'),
    '<dependency id="Microsoft.EntityFrameworkCore.Abstractions" version="8.0.33"/>');
  putExact('Microsoft.EntityFrameworkCore.Abstractions', '8.0.33',
    join(packRoot, 'microsoft.entityframeworkcore.abstractions/8.0.33/lib/net8.0/Microsoft.EntityFrameworkCore.Abstractions.dll'));
  putExact('FluentValidation', '11.12.0',
    join(packRoot, 'fluentvalidation/11.12.0/lib/net8.0/FluentValidation.dll'));

  const s = packageFixture('net8.0', '8.0.33');
  s.set('Domain/Domain.csproj', s.get('Domain/Domain.csproj')
    .replace('Microsoft.EntityFrameworkCore.Sqlite', 'Microsoft.EntityFrameworkCore.SqlServer')
    .replace('11.11.0', '11.12.0'));
  s.set('Domain/Data.cs', s.get('Domain/Data.cs')
    .replace('public interface IRepository<T> where T:class { Task<List<T>> Read(); }', 'public interface IRepository { Task<List<Record>> Read(); }')
    .replace('public class Repository<T> : IRepository<T> where T:class {\n private readonly KurumDbContext _db;\n public Repository(KurumDbContext db) { _db=db; }\n public Task<List<T>> Read() => _db.Set<T>().ToListAsync();\n}', 'public class Repository : IRepository {\n private readonly KurumDbContext _db;\n public Repository(KurumDbContext db) { _db=db; }\n public Task<List<Record>> Read() => _db.Records.ToListAsync();\n}')
    .replace('private readonly IRepository<Record> _repo;\n public ReadService(IRepository<Record> repo) { _repo=repo; }', 'private readonly IRepository _repo;\n public ReadService(IRepository repo) { _repo=repo; }'));
  s.set('Api/Program.cs', s.get('Api/Program.cs').replace('builder.Services.AddScoped(typeof(IRepository<>),typeof(Repository<>));', 'builder.Services.AddScoped<IRepository, Repository>();'));
  s.set('Api/Api.csproj', s.get('Api/Api.csproj')
    .replace('</ItemGroup>', '<PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.33"/></ItemGroup>'));

  const withBoth = runMapper(s, exactCache, { referencePacksRoot: packRoot, requireReferencePacksManifest: true });
  const cacheOnly = runMapper(s, exactCache, { referencePacksRoot: null });
  const sSub = new Map(s);
  sSub.set('Domain/Domain.csproj', sSub.get('Domain/Domain.csproj').replace('8.0.33', '8.0.11'));
  sSub.set('Api/Api.csproj', sSub.get('Api/Api.csproj').replace('8.0.33', '8.0.11'));
  const packsOnly = runMapper(sSub, emptyCache, { referencePacksRoot: packRoot, requireReferencePacksManifest: true });
  const neither = runMapper(sSub, emptyCache, { referencePacksRoot: null });

  assert.deepEqual(withBoth.meta, cacheOnly.meta);
  assert.deepEqual(withBoth.result, cacheOnly.result);
  assert.ok(!withBoth.meta.warnings.some(w => w.code === 'PACKAGE_VERSION_SUBSTITUTED' || w.code === 'PACKAGE_REFERENCE_PACK'));
  assert.ok(!withBoth.result.links.some(l => l.reasons.includes('PACKAGE_VERSION_SUBSTITUTED') || l.reasons.includes('PACKAGE_REFERENCE_PACK')));
  assertMonotonic(neither.result, packsOnly.result);
  assertMonotonic(packsOnly.result, withBoth.result);
});

test('(8) determinism: build-reference-packs twice and conf-map/trace-map twice produce byte-identical outputs and numeric-only summary', () => {
  assert.equal(buildResult1.manifest.packageCount, 43);
  const m1 = readFileSync(join(buildResult1.packRoot, 'MANIFEST.json'));
  const m2 = readFileSync(join(buildResult2.packRoot, 'MANIFEST.json'));
  assert.deepEqual(m1, m2);
  for (const pkg of buildResult1.manifest.packages) {
    for (const f of pkg.files) {
      assert.deepEqual(readFileSync(join(buildResult1.packRoot, f.path)), readFileSync(join(buildResult2.packRoot, f.path)), f.path);
    }
  }

  const diskRepo = join(temp, 'disk-repo');
  const s = packageFixture('net8.0', '8.0.11');
  s.set('Domain/Domain.csproj', s.get('Domain/Domain.csproj').replace('Microsoft.EntityFrameworkCore.Sqlite', 'Microsoft.EntityFrameworkCore.SqlServer'));
  s.set('Api/Views/Home/Index.cshtml', '<button id="go" onclick="fetch(\'/api/read\')">Read</button>');
  s.set('Api/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Api; [Route("")] public class HomeController : Controller { [HttpGet("")] public IActionResult Index() => View(); }');
  for (const [file, text] of s) {
    const full = join(diskRepo, file);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, text);
  }
  const casesFile = join(temp, 'cases.json');
  writeFileSync(casesFile, JSON.stringify([packageInput]));

  const outA = join(temp, 'conf-out-a');
  const outB = join(temp, 'conf-out-b');
  const env = { ...process.env, NUGET_PACKAGES: emptyCache };
  execFileSync(process.execPath, ['scripts/conf-map.mjs', '--repo', diskRepo, '--cases', casesFile, '--out', outA, '--reference-packs', packRoot], { cwd: repoRoot, env, windowsHide: true, timeout: 300000 });
  execFileSync(process.execPath, ['scripts/conf-map.mjs', '--repo', diskRepo, '--cases', casesFile, '--out', outB, '--reference-packs', packRoot], { cwd: repoRoot, env, windowsHide: true, timeout: 300000 });
  for (const f of readdirSync(outA)) {
    assert.deepEqual(readFileSync(join(outA, f)), readFileSync(join(outB, f)), f);
  }
  const summaryA = JSON.parse(readFileSync(join(outA, 'summary.json'), 'utf8'));
  assert.equal(summaryA.highConfidence, 1);
  assert.ok(summaryA.sourceWarnings.some(w => w.code === 'PACKAGE_REFERENCE_PACK'));

  const tmOut = join(temp, 'trace-map-out');
  withNugetCache(emptyCache, () => runTraceMap({ repo: diskRepo, out: tmOut, referencePacks: packRoot, progress: () => {} }));
  const ozet = readFileSync(join(tmOut, 'TRACE-MAP-OZET.txt'), 'utf8').trim().split(/\r?\n/);
  assert.ok(ozet.every(line => /^[A-Z_0-9]+=(?:\d+(?:\.\d+)?|[a-f0-9]{40})$/.test(line)), ozet.join('\n'));
  assert.ok(ozet.some(line => line.startsWith('UYARI_PACKAGE_REFERENCE_PACK=')));

  if (process.platform === 'win32' && process.arch === 'x64') {
    const pkgDir = join(temp, 'packaged-trace-map');
    const pkgOut = JSON.parse(execFileSync(process.execPath, [
      'scripts/package-conf-map.mjs', '--out', pkgDir, '--reference-packs', packRoot
    ], { cwd: repoRoot, encoding: 'utf8', windowsHide: true, timeout: 300000 }));
    assert.deepEqual(Object.keys(pkgOut.referencePacks).sort(), ['packages', 'totalMb']);
    assert.equal(pkgOut.referencePacks.packages, 43);
    assert.ok(pkgOut.referencePacks.totalMb > 0);
    assert.ok(existsSync(join(pkgDir, 'reference-packs/MANIFEST.json')));

    const pkgRunOut = join(temp, 'packaged-run-out');
    execFileSync(join(pkgDir, 'runtime/node/node.exe'), [
      join(pkgDir, 'scripts/conf-map.mjs'), '--repo', diskRepo, '--cases', casesFile, '--out', pkgRunOut
    ], {
      cwd: temp,
      env: {
        ...process.env,
        NUGET_PACKAGES: emptyCache,
        DOTNET_ROOT: join(pkgDir, 'runtime/dotnet'),
        DOTNET_ROOT_X64: join(pkgDir, 'runtime/dotnet'),
        DOTNET_MULTILEVEL_LOOKUP: '0',
        NODE_OPTIONS: '',
        NODE_PATH: ''
      },
      windowsHide: true,
      timeout: 300000
    });
    const pkgSummary = JSON.parse(readFileSync(join(pkgRunOut, 'summary.json'), 'utf8'));
    assert.equal(pkgSummary.highConfidence, 1);
    assert.ok(pkgSummary.sourceWarnings.some(w => w.code === 'PACKAGE_REFERENCE_PACK'));
    assert.deepEqual(readFileSync(join(pkgRunOut, 'R49.json')), readFileSync(join(outA, 'R49.json')));
  }
});
