import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { locateDotnetSdk, compileWithDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { createLocalWorktreeSnapshot, assertLocalWorktreeSnapshot } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';

const digest = (value, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(value).digest(encoding);
const roots = [];
after(() => { disposeSharedWorker(); for (const root of roots) rmSync(root, { recursive: true, force: true }); });
function zip(files) {
  const locals = [], central = []; let offset = 0;
  for (const [name, bytes] of files) {
    const text = Buffer.from(name), header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(text.length, 26);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(bytes.length, 20); entry.writeUInt32LE(bytes.length, 24); entry.writeUInt16LE(text.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(header, text, bytes); central.push(entry, text); offset += header.length + text.length + bytes.length;
  }
  const directory = Buffer.concat(central), footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50); footer.writeUInt16LE(files.length, 8); footer.writeUInt16LE(files.length, 10);
  footer.writeUInt32LE(directory.length, 12); footer.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, footer]);
}
const source = `using Newtonsoft.Json.Linq;
namespace ClosureTest {
 public class Target { public static void Save(JToken token) {} public static void Save(int value) {} }
 public class Caller { public void Execute(JObject value) { Target.Save(value); } }
}`;
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'trace-package-closure-')); roots.push(root);
  const packageRoot = join(root, 'packages/trace.test/1.0.0'); mkdirSync(packageRoot, { recursive: true });
  const asset = 'ref/net9.0/Newtonsoft.Json.dll', dll = readFileSync(locateDotnetSdk().newtonsoftJson);
  const archive = zip([['Trace.Test.nuspec', Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version></metadata></package>')], [asset, dll], ['lib/net9.0/Newtonsoft.Json.dll', Buffer.from('wrong implementation')]]);
  const sha512 = digest(archive, 'sha512', 'base64');
  const base = join(packageRoot, 'trace.test.1.0.0.nupkg'); writeFileSync(base, archive); writeFileSync(`${base}.sha512`, sha512);
  writeFileSync(join(packageRoot, '.nupkg.metadata'), JSON.stringify({ version: 2, contentHash: sha512 }));
  mkdirSync(join(packageRoot, 'ref/net9.0'), { recursive: true }); writeFileSync(join(packageRoot, asset), dll);
  mkdirSync(join(root, 'obj'));
  const project = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Trace.Test" Version="1.0.0" /></ItemGroup></Project>';
  writeFileSync(join(root, 'App.csproj'), project); writeFileSync(join(root, 'App.cs'), source);
  const assets = { version: 3, targets: { 'net9.0': { 'Trace.Test/1.0.0': { type: 'package', compile: { [asset]: {} } } } },
    libraries: { 'Trace.Test/1.0.0': { type: 'package', path: 'trace.test/1.0.0', sha512, files: [asset] } },
    packageFolders: { [join(root, 'packages')]: {} },
    project: { restore: { projectPath: join(root, 'App.csproj'), projectStyle: 'PackageReference', originalTargetFrameworks: ['net9.0'],
      frameworks: { 'net9.0': { projectReferences: {} } } }, frameworks: { 'net9.0': { dependencies: { 'Trace.Test': { target: 'Package', version: '[1.0.0, )' } } } } } };
  const save = () => writeFileSync(join(root, 'obj/project.assets.json'), JSON.stringify(assets)); save();
  const projects = new Map([['App.csproj', Buffer.from(project)]]);
  const context = () => ({ repositoryRootIdentity: root, git: { commitHash: 'a'.repeat(40), isClean: true },
    configuration: { sourceFiles: ['App.cs'], projectFiles: ['App.csproj'] }, readSource: async file => readFileSync(join(root, file)) });
  return { root, packageRoot, assets, save, projects, context, base, asset };
}
function rejected(f) {
  assert.ok(buildPackageClosure(f.root, f.projects).plans.some(plan => plan.status === 'PACKAGE_CONTEXT_UNVERIFIED'));
}
function relationClaim(result) {
  const relation = result.candidates.find(item => item.relationKind === 'calls');
  assert.ok(relation, 'package overload must resolve');
  const nodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  return { ...relation, endpoints: { from: nodes.get(relation.from), to: nodes.get(relation.to) } };
}
test('verified offline closure binds package overload and verifier independently reconstructs it', async () => {
  const f = fixture(), closure = buildPackageClosure(f.root, f.projects);
  assert.equal(closure.plans[0].status, 'VERIFIED'); assert.match(closure.sha256, /^[a-f0-9]{64}$/u);
  assert.equal(closure.plans[0].references[0].asset, f.asset);
  const result = await createCsharpAdapter().analyze(f.context()), claim = relationClaim(result);
  assert.equal(claim.endpoints.to.sourceAnchor.column, source.split('\n')[2].indexOf('Save(JToken'));
  const verified = await createCsharpVerifier().verifyClaim({ claim }, f.context()); assert.equal(verified.verified, true);
  const forged = structuredClone(claim); forged.metadata.packageClosureSha256 = '0'.repeat(64);
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: forged }, f.context())).verified, false);
});
test('missing package folder fails closed', () => { const f = fixture(); rmSync(f.packageRoot, { recursive: true }); rejected(f); });
test('archive SHA512 mismatch fails closed', () => { const f = fixture(); writeFileSync(`${f.base}.sha512`, 'A'.repeat(86) + '=='); rejected(f); });
test('metadata content hash mismatch fails closed', () => { const f = fixture(); writeFileSync(join(f.packageRoot, '.nupkg.metadata'), JSON.stringify({ contentHash: 'A'.repeat(86) + '==' })); rejected(f); });
test('changed extracted compile DLL fails closed despite intact NuGet hashes', () => { const f = fixture(); writeFileSync(join(f.packageRoot, f.asset), 'tampered'); rejected(f); });
test('forged assets project identity fails closed', () => { const f = fixture(); f.assets.project.restore.projectPath = join(f.root, 'Other.csproj'); f.save(); rejected(f); });
test('forged assets direct dependency fails closed', () => { const f = fixture(); f.assets.project.frameworks['net9.0'].dependencies = {}; f.save(); rejected(f); });
test('two package versions in the selected target fail closed', () => { const f = fixture(); f.assets.targets['net9.0']['Trace.Test/2.0.0'] = { type: 'package' }; f.save(); rejected(f); });
test('multiple matching package folders fail closed', () => { const f = fixture(); mkdirSync(join(f.root, 'second/trace.test/1.0.0'), { recursive: true }); f.assets.packageFolders[join(f.root, 'second')] = {}; f.save(); rejected(f); });
test('compile path traversal fails closed', () => { const f = fixture(); f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile = { '../escape.dll': {} }; f.save(); rejected(f); });
test('duplicate assets keys fail closed', () => { const f = fixture(); writeFileSync(join(f.root, 'obj/project.assets.json'), '{"version":3,"version":3}'); rejected(f); });
test('assets absent preserves legacy compilation with explicit diagnostic', async () => {
  const f = fixture(); rmSync(join(f.root, 'obj/project.assets.json'));
  assert.equal(buildPackageClosure(f.root, f.projects).plans[0].status, 'CSHARP_PACKAGE_ASSETS_MISSING');
  const result = await createCsharpAdapter().analyze(f.context());
  assert.equal(result.metadata.packageDiagnostics[0].reasonCode, 'CSHARP_PACKAGE_ASSETS_MISSING');
  assert.equal(result.candidates.filter(item => item.relationKind === 'calls').length, 0);
});
test('verifier never trusts analyzer closure: tampered assets and DLL reject fresh contexts', async () => {
  const f = fixture(), claim = relationClaim(await createCsharpAdapter().analyze(f.context()));
  f.assets.project.restore.projectPath = join(f.root, 'Other.csproj'); f.save();
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, false);
});
test('package closure identity changes with exact assets bytes', () => {
  const f = fixture(), before = buildPackageClosure(f.root, f.projects).sha256;
  writeFileSync(join(f.root, 'obj/project.assets.json'), JSON.stringify(f.assets, null, 2));
  assert.notEqual(buildPackageClosure(f.root, f.projects).sha256, before);
});
test('package references do not leak into subsequent legacy worker requests', async () => {
  const f = fixture(); await createCsharpAdapter().analyze(f.context());
  const model = await getSharedWorker().send('reference_model', { files: [{ path: 'App.cs', content: source }] });
  assert.ok(model.sourceErrorDiagnostics.CS0246 > 0);
});
test('real signed local NuGet archive validates unsigned and signed hashes', () => {
  const f = fixture(), real = join(process.env.USERPROFILE, '.nuget/packages/newtonsoft.json/13.0.3');
  const asset = 'lib/net6.0/Newtonsoft.Json.dll', dest = join(f.root, 'packages/newtonsoft.json/13.0.3');
  mkdirSync(join(dest, 'lib/net6.0'), { recursive: true });
  for (const name of ['newtonsoft.json.13.0.3.nupkg', 'newtonsoft.json.13.0.3.nupkg.sha512', '.nupkg.metadata', asset]) copyFileSync(join(real, name), join(dest, name));
  const sha512 = JSON.parse(readFileSync(join(dest, '.nupkg.metadata'))).contentHash;
  f.projects.set('App.csproj', Buffer.from('<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /></ItemGroup></Project>'));
  writeFileSync(join(f.root, 'App.csproj'), f.projects.get('App.csproj'));
  f.assets.project.frameworks['net9.0'].dependencies = { 'Newtonsoft.Json': { target: 'Package', version: '[13.0.3, )' } };
  f.assets.targets['net9.0'] = { 'Newtonsoft.Json/13.0.3': { type: 'package', compile: { [asset]: {} } } };
  f.assets.libraries = { 'Newtonsoft.Json/13.0.3': { type: 'package', path: 'newtonsoft.json/13.0.3', sha512, files: [asset] } }; f.save();
  assert.equal(buildPackageClosure(f.root, f.projects).plans[0].status, 'VERIFIED');
});

test('same verifier context rejects changed assets after a successful proof', async () => {
  const f = fixture(), ctx = f.context(), verifier = createCsharpVerifier();
  const claim = relationClaim(await createCsharpAdapter().analyze(ctx));
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, true);
  writeFileSync(join(f.root, 'obj/project.assets.json'), JSON.stringify(f.assets, null, 2));
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, false);
});
test('cached Roslyn verifier compilation rejects changed package DLL bytes', async () => {
  const f = fixture(), ctx = f.context(), verifier = createCsharpVerifier();
  const claim = relationClaim(await createCsharpAdapter().analyze(ctx));
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, true);
  writeFileSync(join(f.packageRoot, f.asset), 'changed after snapshot');
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, false);
});
test('package references are isolated from a neighboring project without assets', async () => {
  const f = fixture(); mkdirSync(join(f.root, 'B'));
  writeFileSync(join(f.root, 'B/B.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  writeFileSync(join(f.root, 'B/B.cs'), source.replace('ClosureTest', 'OtherTest'));
  const ctx = f.context(); ctx.configuration.sourceFiles.push('B/B.cs'); ctx.configuration.projectFiles.push('B/B.csproj');
  const result = await createCsharpAdapter().analyze(ctx);
  const relations = result.candidates.filter(item => item.relationKind === 'calls');
  assert.equal(relations.length, 1); assert.equal(relations[0].evidence[0].sourceAnchor.file, 'App.cs');
});
test('snapshot and cache identity bind ignored assets; stale closure fails closed', () => {
  const f = fixture(); writeFileSync(join(f.root, '.gitignore'), 'obj/\npackages/\n');
  execFileSync('git', ['init', '--quiet'], { cwd: f.root, windowsHide: true });
  const output = mkdtempSync(join(tmpdir(), 'trace-package-snapshot-')); roots.push(output);
  const config = { version: 1, repositories: [{ repoId: 'app', role: 'api', root: f.root, expectedCommit: null, languages: ['csharp'] }] };
  const before = createLocalWorktreeSnapshot(config, join(output, 'before.json'));
  assert.match(before.repositories[0].packageClosureSha256, /^[a-f0-9]{64}$/u);
  assert.ok(!before.repositories[0].files.some(file => file.relativePath.startsWith('obj/')));
  writeFileSync(join(f.root, 'obj/project.assets.json'), JSON.stringify(f.assets, null, 2));
  assert.throws(() => assertLocalWorktreeSnapshot(config, before), { code: 'SOURCE_CHANGED_AFTER_SNAPSHOT' });
  const after = createLocalWorktreeSnapshot(config, join(output, 'after.json'));
  assert.notEqual(before.snapshotSha256, after.snapshotSha256);
});
test('target framework mismatch is a package closure stop', async () => {
  const f = fixture(), plan = buildPackageClosure(f.root, f.projects).plans[0];
  await assert.rejects(getSharedWorker().send('reference_model', { files: [{ path: 'App.cs', content: source }],
    packageReferences: plan.references.map(({ path, sha256 }) => ({ path, sha256 })), packageClosureSha256: plan.identitySha256,
    packageTargetFramework: 'net8.0' }), { code: 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED' });
});
test('ref asset cannot be displaced by lib in forged assets', () => {
  const f = fixture(), lib = 'lib/net9.0/Newtonsoft.Json.dll';
  f.assets.libraries['Trace.Test/1.0.0'].files.push(lib);
  f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile = { [lib]: {} }; f.save(); rejected(f);
});

test('dependency source binds its own package version through CompilationReference, never consumer flattening', async () => {
  const f = fixture(), toolchain = locateDotnetSdk();
  const oracle = compileWithDotnetSdk(resolve('tools/package-closure/PackageOracle.cs')).executable;
  const framework = (await import('node:fs')).readdirSync(toolchain.facadeDir).filter(name => name.endsWith('.dll')).map(name => join(toolchain.facadeDir, name));
  execFileSync(oracle, ['--emit-test-packages'], { input: JSON.stringify({ files: [], framework, output: f.root }) + '\n', windowsHide: true });
  const asset = 'ref/net9.0/VersionedPackage.dll';
  const install = version => {
    const dir = join(f.root, `packages/trace.test/${version}.0.0`); mkdirSync(join(dir, 'ref/net9.0'), { recursive: true });
    const dll = readFileSync(join(f.root, `VersionedPackage${version}.dll`)), archive = zip([['Trace.Test.nuspec', Buffer.from(`<package><metadata><id>Trace.Test</id><version>${version}.0.0</version></metadata></package>`)], [asset, dll]]), sha512 = digest(archive, 'sha512', 'base64');
    writeFileSync(join(dir, asset), dll); writeFileSync(join(dir, `trace.test.${version}.0.0.nupkg`), archive);
    writeFileSync(join(dir, `trace.test.${version}.0.0.nupkg.sha512`), sha512);
    writeFileSync(join(dir, '.nupkg.metadata'), JSON.stringify({ version: 2, contentHash: sha512 }));
    return { type: 'package', path: `trace.test/${version}.0.0`, sha512, files: [asset] };
  };
  const first = install(1), second = install(2);
  mkdirSync(join(f.root, 'Core/obj'), { recursive: true });
  const coreProject = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Trace.Test" Version="1.0.0" /></ItemGroup></Project>';
  const rootProject = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><Compile Remove="Core/**" /><PackageReference Include="Trace.Test" Version="2.0.0" /><ProjectReference Include="Core/Core.csproj" /></ItemGroup></Project>';
  writeFileSync(join(f.root, 'App.csproj'), rootProject); writeFileSync(join(f.root, 'Core/Core.csproj'), coreProject);
  const coreSource = 'namespace ProjectCore {\npublic class Handler {\npublic void Save(int value) {}\npublic void Save(string value) {}\npublic void Run() { Save(Versioned.Token.Value()); }\n}}';
  writeFileSync(join(f.root, 'Core/Core.cs'), coreSource); writeFileSync(join(f.root, 'App.cs'), 'public class App { }');
  const coreAssets = structuredClone(f.assets);
  coreAssets.project.restore.projectPath = join(f.root, 'Core/Core.csproj');
  coreAssets.targets['net9.0'] = { 'Trace.Test/1.0.0': { type: 'package', compile: { [asset]: {} } } };
  coreAssets.libraries = { 'Trace.Test/1.0.0': first };
  writeFileSync(join(f.root, 'Core/obj/project.assets.json'), JSON.stringify(coreAssets));
  f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'].version = '[2.0.0, )';
  f.assets.project.restore.frameworks['net9.0'].projectReferences = { [join(f.root, 'Core/Core.csproj')]: {} };
  f.assets.targets['net9.0'] = { 'Trace.Test/2.0.0': { type: 'package', compile: { [asset]: {} } }, 'Core/1.0.0': { type: 'project', framework: 'net9.0', dependencies: { 'Trace.Test': '1.0.0' } } };
  f.assets.libraries = { 'Trace.Test/2.0.0': second, 'Core/1.0.0': { type: 'project', msbuildProject: 'Core/Core.csproj' } }; f.save();
  const ctx = f.context(); ctx.configuration.sourceFiles.push('Core/Core.cs'); ctx.configuration.projectFiles.push('Core/Core.csproj');
  const projects = new Map(ctx.configuration.projectFiles.map(path => [path, readFileSync(join(f.root, path))]));
  const files = ctx.configuration.sourceFiles.map(path => ({ path, content: readFileSync(join(f.root, path), 'utf8') }));
  const closure = buildPackageClosure(f.root, projects), plan = compilationPlan(closure, 'App.cs', files);
  const raw = await getSharedWorker().analyze(plan.files, plan);
  const call = raw.relations.find(item => item.relationKind === 'calls');
  const target = raw.nodes.find(item => item.candidateKey === call.to);
  assert.equal(target.sourceAnchor.line, 3, 'dependency Run calls Save(int), although consumer package Value returns string');
  const claim = relationClaim(await createCsharpAdapter().analyze(ctx));
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, ctx)).verified, true);
});

test('plan cache binds immutable source sets and cannot reuse changed source content', () => {
  const f = fixture(), closure = buildPackageClosure(f.root, f.projects);
  const files = Object.freeze([Object.freeze({ path: 'App.cs', content: source })]);
  const first = compilationPlan(closure, 'App.cs', files);
  assert.strictEqual(compilationPlan(closure, 'App.cs', files), first);
  const changed = Object.freeze([Object.freeze({ path: 'App.cs', content: source + '\n// new snapshot' })]);
  const second = compilationPlan(closure, 'App.cs', changed);
  assert.notStrictEqual(second, first); assert.notEqual(second.files[0].content, first.files[0].content);
  assert.throws(() => { first.references[0].sha256 = '0'.repeat(64); }, TypeError);
});
