import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, put, hash, zip, dlls } from './fixtures/pkg-a2.mjs';
import { analyzerMetadata, inertKnownGenerators } from '../../packages/csharp-dotnet-adapter/src/analyzer-metadata.js';
import { buildPackageClosure } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';

const roots = [];
const refitHash = '3809adefbd2b20ef04120400c283af39c003480eea316521ae651f103cce5076';
const refitPath = join(process.env.USERPROFILE, '.nuget/packages/refit/8.0.0/analyzers/dotnet/roslyn4.1/cs/InterfaceStubGeneratorV2.dll');
const generatorName = 'Refit.Generator.InterfaceStubGeneratorV2';
after(async () => {
  await disposeSharedWorker();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  console.log('PKG_REFPATH_SDK_GENERATORS_WRONG_CONFIRMED=0');
});

function webFixture() {
  const f = fixture(roots);
  f.setProject(f.project.replace('Microsoft.NET.Sdk"', 'Microsoft.NET.Sdk.Web"').replace('</PropertyGroup>', '<OutputType>Library</OutputType></PropertyGroup>'));
  return f;
}

function attachRefit(f) {
  const bytes = readFileSync(refitPath);
  assert.equal(hash(bytes), refitHash, 'reviewed local Refit 8.0.0 binary required');
  const asset = 'analyzers/dotnet/cs/InterfaceStubGeneratorV2.dll';
  const archive = zip([
    ['Trace.Test.nuspec', Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version></metadata></package>')],
    [f.asset, dlls[0]], ['ref/net8.0/VersionedPackage.dll', dlls[1]], ['lib/net9.0/VersionedPackage.dll', dlls[1]], [asset, bytes]
  ]);
  const sha512 = hash(archive, 'sha512', 'base64');
  put(f.pkg, 'trace.test.1.0.0.nupkg', archive);
  put(f.pkg, 'trace.test.1.0.0.nupkg.sha512', sha512);
  put(f.pkg, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: sha512 }));
  put(f.pkg, asset, bytes);
  f.assets.libraries['Trace.Test/1.0.0'].sha512 = sha512;
  f.assets.libraries['Trace.Test/1.0.0'].files.push(asset);
  f.save();
}

test('Web SDK alone preserves source-call analysis and verification', async () => {
  const f = webFixture(), plan = buildPackageClosure(f.root, f.projects).plans[0];
  assert.equal(plan.status, 'VERIFIED', plan.reason);
  const result = await createCsharpAdapter().analyze(f.context());
  const nodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  const call = result.candidates.find(item => item.relationKind === 'calls');
  assert.ok(call, 'Web SDK source call must remain available');
  const claim = { ...call, endpoints: { from: nodes.get(call.from), to: nodes.get(call.to) } };
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, true);
});

test('exact Refit metadata is a NuGet generator without an absence contract', () => {
  const metadata = analyzerMetadata([refitPath], []);
  assert.equal(metadata.analyzers[0].sha256, refitHash);
  assert.deepEqual(metadata.analyzers[0].generators, [generatorName]);
  assert.equal(inertKnownGenerators([generatorName], [], refitHash), false);
});

test('authenticated exact Refit binary stops Web even without Refit attributes', async () => {
  const f = webFixture();
  attachRefit(f);
  const plan = buildPackageClosure(f.root, f.projects).plans[0];
  assert.equal(plan.status, 'PACKAGE_CONTEXT_UNVERIFIED');
  assert.equal(plan.reason, 'REFERENCE_PATH_GENERATION_UNSUPPORTED');
  assert.deepEqual(plan.references, []);
  const result = await createCsharpAdapter().analyze(f.context());
  assert.equal(result.candidates.filter(item => item.relationKind === 'calls').length, 0);
  assert.ok(result.metadata.rejections.some(item => item.reasonCode === 'PACKAGE_CONTEXT_UNVERIFIED'));
});

test('adding the Refit generator invalidates an earlier verified Web source claim', async () => {
  const f = webFixture(), result = await createCsharpAdapter().analyze(f.context());
  const nodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  const call = result.candidates.find(item => item.relationKind === 'calls');
  assert.ok(call);
  const claim = { ...call, endpoints: { from: nodes.get(call.from), to: nodes.get(call.to) } };
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, true);
  attachRefit(f);
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, false);
});
