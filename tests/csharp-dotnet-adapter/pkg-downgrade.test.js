import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fixture, put, hash, zip, dlls, caller } from './fixtures/pkg-a2.mjs';
import { buildPackageClosure } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { getSharedWorker, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { locateAspNetCoreMetadataDir } from '../../packages/csharp-dotnet-adapter/src/compiler.js';

const roots = [], sdkRoots = [];
let wrongConfirmed = 0;
after(() => {
  assert.equal(wrongConfirmed, 0);
  console.log(`PKG_DOWNGRADE_WRONG_CONFIRMED=${wrongConfirmed}`);
  disposeSharedWorker();
  for (const root of [...roots, ...sdkRoots]) {
    assert.ok(resolve(root).startsWith(join(resolve(tmpdir()), 'trace-pkg-')));
    rmSync(root, { recursive: true, force: true });
  }
});
const plan = f => buildPackageClosure(f.root, f.projects).plans[0];
function install(f, id, requested = null) {
  const folder = `${id.toLowerCase()}/1.0.0`, root = join(f.root, 'packages', folder);
  const spec = `<package><metadata><id>${id}</id><version>1.0.0</version>${requested ? `<dependencies>${Object.entries(requested).map(([id, version]) => `<dependency id="${id}" version="${version}" />`).join('')}</dependencies>` : ''}</metadata></package>`;
  const files = id === 'Trace.Test' ? [[f.asset, dlls[0]]] : [];
  const archive = zip([[`${id}.nuspec`, Buffer.from(spec)], ...files]), sha512 = hash(archive, 'sha512', 'base64');
  const base = `${id.toLowerCase()}.1.0.0.nupkg`;
  put(root, base, archive); put(root, `${base}.sha512`, sha512);
  put(root, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: sha512 }));
  for (const [path, bytes] of files) put(root, path, bytes);
  f.assets.libraries[`${id}/1.0.0`] = { type: 'package', path: folder, sha512 };
  f.assets.targets['net9.0'][`${id}/1.0.0`] = { type: 'package', compile: Object.fromEntries(files.map(([path]) => [path, {}])), ...(requested ? { dependencies: requested } : {}) };
  f.save();
}
function downgrade(f, count = 1) {
  const dependencies = {};
  for (let index = 0; index < count; index++) {
    const id = `Trace.Dep${index}`; dependencies[id] = '2.0.0'; install(f, id);
  }
  install(f, 'Trace.Test', dependencies);
}
const stop = f => {
  const result = plan(f);
  assert.equal(result.status, 'PACKAGE_CONTEXT_UNVERIFIED');
  assert.equal(result.reason, 'TRANSITIVE_DEPENDENCY_MISMATCH');
  assert.deepEqual(result.references, []);
};

test('healthy package symbols bind the int overload before any downgrade', async () => {
  const f = fixture(roots);
  assert.equal(plan(f).status, 'VERIFIED');
  const result = await createCsharpAdapter().analyze(f.context());
  const nodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  const call = result.candidates.find(item => item.relationKind === 'calls');
  assert.ok(call);
  assert.equal(result.candidates.filter(item => item.relationKind === 'calls').length, 1, 'package internal invocation is outside the source call graph');
  const claim = { ...call, endpoints: { from: nodes.get(call.from), to: nodes.get(call.to) } };
  assert.equal(claim.endpoints.to.sourceAnchor.column, caller.indexOf('Save(int'));
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, true);
  downgrade(f);
  stop(f);
  const stale = await createCsharpVerifier().verifyClaim({ claim }, f.context());
  wrongConfirmed += Number(stale.verified); assert.equal(stale.verified, false);
  const rebound = structuredClone(claim);
  rebound.metadata.packageClosureSha256 = buildPackageClosure(f.root, f.projects).sha256;
  const fresh = await createCsharpVerifier().verifyClaim({ claim: rebound }, f.context());
  wrongConfirmed += Number(fresh.verified); assert.equal(fresh.verified, false);
  const calls = (await createCsharpAdapter().analyze(f.context())).candidates.filter(item => item.relationKind === 'calls').length;
  wrongConfirmed += calls; assert.equal(calls, 0);
});

test('NoWarn=NU1605 alone cannot authorize a hash-valid downgraded graph', () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('</PropertyGroup>', '<NoWarn>NU1605</NoWarn></PropertyGroup>'));
  downgrade(f); stop(f);
});

test('multiple downgraded packages fail closed as one project context', () => {
  const f = fixture(roots); downgrade(f, 2);
  assert.equal(Object.keys(f.assets.targets['net9.0']['Trace.Test/1.0.0'].dependencies).length, 2);
  stop(f);
});

test('central package versions do not promote a resolved downgrade', () => {
  const f = fixture(roots);
  f.setProject(f.project.replace(' Version="1.0.0"', ''));
  put(f.root, 'Directory.Packages.props', '<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup><ItemGroup><PackageVersion Include="Trace.Test" Version="1.0.0" /></ItemGroup></Project>');
  assert.equal(plan(f).status, 'VERIFIED');
  downgrade(f); stop(f);
});

const run = (root, args) => spawnSync('dotnet', args, { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024,
  env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1', NuGetAudit: 'false' } });
const text = result => `${result.stdout || ''}\n${result.stderr || ''}`;
test('changed package API signature gives the same CS1503 in real csc and TRACE Roslyn', async () => {
  const sdk = locateDotnetSdk();
  const root = mkdtempSync(join(tmpdir(), 'trace-pkg-signature-')); sdkRoots.push(root);
  const source = 'public class Probe { public void Run() { NeedsString(Versioned.Token.Value()); } public void NeedsString(string value) {} }';
  put(root, 'Probe.cs', source);
  const framework = readdirSync(sdk.facadeDir).filter(file => file.endsWith('.dll')).map(file => `-r:${join(sdk.facadeDir, file)}`);
  for (const [index, expected] of [[0, { CS1503: 1 }], [1, {}]]) {
    const path = join(root, 'VersionedPackage.dll'); put(root, 'VersionedPackage.dll', dlls[index]);
    const compiler = run(root, [join(sdk.roslynDir, 'csc.dll'), '-noconfig', '-nostdlib+', '-target:library', `-out:${join(root, `Probe${index}.dll`)}`, ...framework, `-r:${path}`, join(root, 'Probe.cs')]);
    assert.equal(compiler.status, index === 0 ? 1 : 0, text(compiler));
    assert.equal(/error CS1503/u.test(text(compiler)), index === 0);
    const model = await getSharedWorker().send('reference_model', { files: [{ path: 'Probe.cs', content: source }],
      packageReferences: [{ path, sha256: hash(dlls[index]) }], packageClosureSha256: hash(dlls[index]), packageTargetFramework: sdk.targetFramework });
    assert.deepEqual(model.sourceErrorDiagnostics, expected);
  }
});

test('successful NU1605 Web compilation uses a framework DLL different from assets; unsuppressed restore fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-pkg-sdk-downgrade-')); sdkRoots.push(root);
  const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Library</OutputType><NoWarn>NU1605</NoWarn><NuGetAudit>false</NuGetAudit></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.Extensions.DependencyInjection.Abstractions" Version="9.0.2" /><PackageReference Include="Microsoft.EntityFrameworkCore" Version="9.0.9" /></ItemGroup></Project>';
  const code = 'public class Probe { public void Run(Microsoft.Extensions.DependencyInjection.IServiceCollection services) { Microsoft.Extensions.DependencyInjection.ServiceCollectionServiceExtensions.AddSingleton<object>(services); } }';
  put(root, 'Probe.csproj', project); put(root, 'Probe.cs', code);
  const cache = join(process.env.USERPROFILE, '.nuget/packages');
  const restore = run(root, ['restore', 'Probe.csproj', '--source', cache, '-p:NuGetAudit=false']);
  assert.equal(restore.status, 0, text(restore));
  const assets = JSON.parse(readFileSync(join(root, 'obj/project.assets.json')));
  const selection = 'Microsoft.Extensions.DependencyInjection.Abstractions/9.0.2';
  const asset = Object.keys(assets.targets['net9.0'][selection].compile)[0];
  const assetPath = join(Object.keys(assets.packageFolders)[0], assets.libraries[selection].path, asset);
  const resolution = run(root, ['msbuild', 'Probe.csproj', '-target:ResolveReferences', '-getItem:ReferencePath']);
  assert.equal(resolution.status, 0, text(resolution));
  const paths = JSON.parse(text(resolution).slice(text(resolution).indexOf('{'))).Items.ReferencePath;
  const selected = paths.filter(item => basename(item.Identity) === basename(assetPath));
  assert.equal(selected.length, 1);
  assert.notEqual(hash(readFileSync(selected[0].Identity)), hash(readFileSync(assetPath)));
  assert.match(selected[0].Identity, /Microsoft\.AspNetCore\.App\.Ref/u);
  assert.equal(hash(readFileSync(join(locateAspNetCoreMetadataDir(), basename(assetPath)))), hash(readFileSync(selected[0].Identity)));
  const build = run(root, ['build', 'Probe.csproj', '--no-restore', '-p:UseSharedCompilation=false', '-verbosity:normal']);
  assert.equal(build.status, 0, text(build));
  const cscCommand = text(build).split(/\r?\n/u).find(line => line.includes('csc.dll'));
  assert.ok(cscCommand?.includes(`/reference:${selected[0].Identity}`) || cscCommand?.includes(`/reference:"${selected[0].Identity}"`), 'real csc must use the resolved reference');
  const packageReferences = Object.entries(assets.targets['net9.0']).flatMap(([name, target]) => Object.keys(target.compile || {}).filter(file => file.endsWith('.dll'))
    .map(file => { const path = join(Object.keys(assets.packageFolders)[0], assets.libraries[name].path, file); return { path, sha256: hash(readFileSync(path)) }; }));
  const model = await getSharedWorker().send('reference_model', { files: [{ path: 'Probe.cs', content: code }], packageReferences,
    packageClosureSha256: hash(JSON.stringify(packageReferences)), packageTargetFramework: 'net9.0', probeTypes: ['Microsoft.Extensions.DependencyInjection.IServiceCollection'] });
  assert.deepEqual(model.sourceErrorDiagnostics, {});
  assert.match(model.probeTypes['Microsoft.Extensions.DependencyInjection.IServiceCollection'], /^Microsoft\.Extensions\.DependencyInjection\.Abstractions,/u);
  const f = { root, projects: new Map([['Probe.csproj', Buffer.from(project)]]) };
  const resolved = plan(f);
  assert.equal(resolved.status, 'VERIFIED');
  assert.equal(resolved.compilerReferenceIdentity.authority, 'MSBUILD_REFERENCE_PATH');
  const compilerRef = resolved.references.filter(ref => basename(ref.path) === basename(assetPath));
  assert.equal(compilerRef.length, 1);
  assert.equal(compilerRef[0].sha256, hash(readFileSync(selected[0].Identity)));
  const authoritative = await getSharedWorker().send('reference_model', { files: [{ path: 'Probe.cs', content: code }],
    packageReferences: resolved.references.map(({path, sha256}) => ({path, sha256})), packageClosureSha256: resolved.identitySha256,
    packageTargetFramework: 'net9.0', referenceAuthority: 'MSBUILD_REFERENCE_PATH' });
  assert.deepEqual(authoritative.sourceErrorDiagnostics, {});

  put(root, 'Probe.csproj', project.replace('<NoWarn>NU1605</NoWarn>', ''));
  const unsuppressed = run(root, ['restore', 'Probe.csproj', '--source', cache, '-p:NuGetAudit=false', '--force']);
  assert.equal(unsuppressed.status, 1, text(unsuppressed));
  assert.match(text(unsuppressed), /error NU1605/u);
  const failedRestore = buildPackageClosure(root, new Map([['Probe.csproj', readFileSync(join(root, 'Probe.csproj'))]])).plans[0];
  assert.equal(failedRestore.status, 'PACKAGE_CONTEXT_UNVERIFIED');
  assert.deepEqual(failedRestore.references, []);
});
