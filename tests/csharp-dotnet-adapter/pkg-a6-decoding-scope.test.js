import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { put, hash } from './fixtures/pkg-a2.mjs';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';

const roots = [];
let wrongConfirmed = 0;
after(() => {
  disposeSharedWorker();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  assert.equal(wrongConfirmed, 0, 'WRONG CONFIRMED = 0');
});
const project = refs => `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>${refs.length ? `<ItemGroup>${refs.map(ref => `<ProjectReference Include="${ref}" />`).join('')}</ItemGroup>` : ''}</Project>`;
const healthySource = 'namespace Healthy { public static class Target { public static void Save() {} } public class Caller { public void Run() { Target.Save(); } } }';
const dirtySource = 'namespace Dirty { public static class Target { public static string Save() { string Sipariş = null; return Sipariş; } } public class Caller { public void Run() { Target.Save(); } } }';
// Actual Windows-1254 bytes, not a UTF-8 fixture containing a literal replacement.
const cp1254 = text => Buffer.from([...text].map(ch => ch === 'ş' ? 0xFE : ch.charCodeAt(0)));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'trace-pkg-a6-')); roots.push(root);
  const projects = new Map(), sources = [];
  const f = {
    root, projects, sources,
    add(name, files, refs = []) {
      const path = `${name}/${name}.csproj`, body = project(refs);
      put(root, path, body); projects.set(path, Buffer.from(body));
      for (const [file, bytes] of Object.entries(files)) { const path = `${name}/${file}`; put(root, path, bytes); sources.push(path); }
      return f;
    },
    context() { return { repositoryRootIdentity: root, git: { commitHash: 'a'.repeat(40), isClean: true },
      configuration: { sourceFiles: [...sources], projectFiles: [...projects.keys()] }, readSource: async path => readFileSync(join(root, path)) }; },
    files() { return sources.map(path => ({ path, content: readFileSync(join(root, path)).toString('utf8') })); }
  };
  return f;
}
const bind = (candidate, result) => {
  const nodes = new Map(result.candidates.map(node => [node.candidateKey, node]));
  return candidate.candidateType === 'RELATION' ? { ...candidate, endpoints: { from: nodes.get(candidate.from), to: nodes.get(candidate.to) } } : candidate;
};
const calls = result => result.candidates.filter(candidate => candidate.relationKind === 'calls');
async function rejects(claim, context, reason = 'CSHARP_SOURCE_DECODING_UNVERIFIED') {
  const decision = await createCsharpVerifier().verifyClaim({ claim }, context);
  if (decision.verified) wrongConfirmed++;
  assert.equal(decision.verified, false);
  assert.equal(decision.reasonCode, reason);
}
function rebindBytes(claim, f) {
  const result = structuredClone(claim);
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    if (value.sourceAnchor?.file) value.sourceAnchor.sourceSha256 = hash(readFileSync(join(f.root, value.sourceAnchor.file)));
    Object.values(value).forEach(walk);
  };
  walk(result); return result;
}

test('A6 unrestored plans contain only owner and literal transitive dependencies, never siblings or reverse references', () => {
  const f = fixture().add('Healthy', { 'H.cs': healthySource }, ['../Core/Core.csproj'])
    .add('Core', { 'C.cs': 'public class CoreType {}' }, ['../Leaf/Leaf.csproj'])
    .add('Leaf', { 'L.cs': 'public class LeafType {}' })
    .add('Dirty', { 'D.cs': cp1254(dirtySource) });
  const closure = buildPackageClosure(f.root, f.projects);
  for (const [path, expected] of [['Healthy/H.cs', ['Healthy', 'Core', 'Leaf']], ['Core/C.cs', ['Core', 'Leaf']], ['Dirty/D.cs', ['Dirty']]]) {
    const plan = compilationPlan(closure, path, f.files());
    assert.deepEqual(plan.graph.map(item => item.project.split('/')[0]).sort(), [...expected].sort());
    assert.ok(plan.files.every(file => expected.includes(file.path.split('/')[0])));
  }
});

test('A6 actual cp1254 project leaves healthy CONFIRMED call intact; dirty nodes, contains and calls reject independently', async () => {
  const f = fixture().add('Healthy', { 'H.cs': healthySource }).add('Dirty', { 'D.cs': dirtySource });
  const baseline = await createCsharpAdapter().analyze(f.context());
  assert.equal(calls(baseline).length, 2);
  const healthy = bind(calls(baseline).find(call => call.evidence[0].sourceAnchor.file.startsWith('Healthy/')), baseline);
  put(f.root, 'Dirty/D.cs', cp1254(dirtySource));
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  assert.equal(calls(result).length, 1);
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: healthy }, context)).verified, true);
  assert.ok(result.candidates.every(candidate => !(candidate.sourceAnchor || candidate.evidence?.[0]?.sourceAnchor).file.startsWith('Dirty/')));
  assert.ok(result.metadata.rejections.some(item => item.reasonCode === 'CSHARP_SOURCE_DECODING_UNVERIFIED'));
  assert.ok(result.metadata.rejections.every(item => typeof item.kind === 'string'));
  const dirtyClaims = baseline.candidates.filter(candidate => (candidate.sourceAnchor || candidate.evidence?.[0]?.sourceAnchor).file.startsWith('Dirty/'));
  assert.ok(dirtyClaims.some(claim => claim.nodeKind === 'module'));
  assert.ok(dirtyClaims.some(claim => claim.relationKind === 'contains'));
  assert.ok(dirtyClaims.some(claim => claim.relationKind === 'calls'));
  for (const claim of dirtyClaims) await rejects(rebindBytes(bind(claim, baseline), f), context);
});

test('A6 cross-file and transitive cross-project taint: decoded target cannot confirm a healthy caller', async () => {
  const f = fixture().add('Healthy', { 'H.cs': healthySource })
    .add('Target', { 'T.cs': 'namespace Dirty { public static class Target { public static string Save() { string Sipariş = null; return Sipariş; } } }' })
    .add('Middle', { 'M.cs': 'public class MiddleType { public void Run() { Dirty.Target.Save(); } }' }, ['../Target/Target.csproj'])
    .add('Consumer', { 'C.cs': 'public class Caller { public void Run() { Dirty.Target.Save(); new MiddleType().Run(); } }' }, ['../Middle/Middle.csproj', '../Target/Target.csproj']);
  const baseline = await createCsharpAdapter().analyze(f.context());
  const consumerCalls = calls(baseline).filter(call => call.evidence[0].sourceAnchor.file === 'Consumer/C.cs');
  assert.equal(consumerCalls.length, 2);
  const call = bind(consumerCalls.find(call => bind(call, baseline).endpoints.to.sourceAnchor.file === 'Target/T.cs'), baseline);
  assert.ok(call.endpoints.to.sourceAnchor.file === 'Target/T.cs');
  put(f.root, 'Target/T.cs', cp1254(readFileSync(join(f.root, 'Target/T.cs'), 'utf8')));
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  assert.deepEqual(calls(result).map(call => call.evidence[0].sourceAnchor.file), ['Healthy/H.cs']);
  await rejects(rebindBytes(call, f), context);
  const transitive = bind(consumerCalls.find(call => bind(call, baseline).endpoints.to.sourceAnchor.file === 'Middle/M.cs'), baseline);
  await rejects(transitive, context);
  const worker = getSharedWorker(), closure = buildPackageClosure(f.root, f.projects), plan = compilationPlan(closure, 'Consumer/C.cs', f.files());
  const forged = rebindBytes(call, f);
  for (const decision of [await worker.verifyRelation(forged, plan.files, plan),
    await worker.verifyRelationWithFileSet(forged, { files: plan.files, sha256: (await import('../../packages/csharp-dotnet-adapter/src/verifier.js')).verificationFileSetSha256(plan.files) }, plan)]) {
    if (decision.verified) wrongConfirmed++;
    assert.deepEqual([decision.verified, decision.reasonCode], [false, 'CSHARP_SOURCE_DECODING_UNVERIFIED']);
  }
});

test('A6 same-project third-file taint blocks semantic calls even when both endpoint files are healthy', async () => {
  const f = fixture().add('App', { 'H.cs': healthySource, 'D.cs': 'public class Sipariş { public string Value() { return null; } }' });
  const baseline = await createCsharpAdapter().analyze(f.context()), call = bind(calls(baseline)[0], baseline);
  put(f.root, 'App/D.cs', cp1254(readFileSync(join(f.root, 'App/D.cs'), 'utf8')));
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  assert.equal(calls(result).length, 0);
  await rejects(call, context);
  // Declaration-only proofs from a healthy file remain available.
  const type = result.candidates.find(candidate => candidate.nodeKind === 'type' && candidate.sourceAnchor.file === 'App/H.cs');
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: type }, context)).verified, true);
});

test('A6 shared verifier snapshot does not spread unrelated project loss; syntax claims remain local', async () => {
  const f = fixture().add('Healthy', { 'H.cs': healthySource }).add('Dirty', { 'D.cs': cp1254(dirtySource) });
  const context = f.context(), result = await createCsharpAdapter().analyze(context), claim = bind(calls(result)[0], result);
  const closure = buildPackageClosure(f.root, f.projects), healthy = compilationPlan(closure, 'Healthy/H.cs', f.files()), dirty = compilationPlan(closure, 'Dirty/D.cs', f.files());
  const mixed = { ...healthy, files: f.files(), graph: [...healthy.graph, ...dirty.graph] };
  const worker = getSharedWorker();
  assert.equal((await worker.verifyRelation(claim, mixed.files, mixed)).verified, true);
  const { verificationFileSetSha256 } = await import('../../packages/csharp-dotnet-adapter/src/verifier.js');
  assert.equal((await worker.verifyRelationWithFileSet(claim, { files: mixed.files, sha256: verificationFileSetSha256(mixed.files) }, mixed)).verified, true);
});

test('A6 cp1254 replacement confined to comments preserves semantic proof', async () => {
  const f = fixture().add('Healthy', { 'H.cs': cp1254(`// Sipariş\n${healthySource}`) }).add('Other', { 'O.cs': 'public class Other {}' });
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  assert.equal(calls(result).length, 1);
  for (const candidate of result.candidates) assert.equal((await createCsharpVerifier().verifyClaim({ claim: bind(candidate, result) }, context)).verified, true);
});

test('A6 evidence decoding loss in identifiers, attributes, constants and char literals rejects fresh source claims', async () => {
  for (const source of ['public class Sipariş {}', '[System.Obsolete("Sipariş")] public class D {}',
    'public class D { public const string Value = "Sipariş"; }', "public class D { public char Value() { return 'ş'; } }"]) {
    const f = fixture().add('Healthy', { 'H.cs': healthySource }).add('Dirty', { 'D.cs': source });
    const baseline = await createCsharpAdapter().analyze(f.context());
    const module = baseline.candidates.find(candidate => candidate.nodeKind === 'module' && candidate.sourceAnchor.file === 'Dirty/D.cs');
    assert.ok(module);
    put(f.root, 'Dirty/D.cs', cp1254(source));
    const context = f.context(), result = await createCsharpAdapter().analyze(context);
    assert.deepEqual(calls(result).map(call => call.evidence[0].sourceAnchor.file), ['Healthy/H.cs']);
    assert.equal(result.candidates.some(candidate => candidate.sourceAnchor?.file === 'Dirty/D.cs'), false);
    await rejects(rebindBytes(module, f), context);
  }
});

function codePage(f, name, value) {
  const path = `${name}/${name}.csproj`;
  const body = f.projects.get(path).toString('utf8').replace('</PropertyGroup>', `<CodePage>${value}</CodePage></PropertyGroup>`);
  put(f.root, path, body); f.projects.set(path, Buffer.from(body)); return f;
}

test('A8 ordinary cp1254 strings require proven CodePage; undeclared loss stops locally while comments and lossless decoding remain safe', async () => {
  const source = '// Sipariş\npublic class Text { public string Value() { Consume("Sipariş"); return "Sipariş"; } public void Consume(string value) {} }';
  const f = fixture().add('App', { 'H.cs': healthySource, 'D.cs': source }).add('Api', { 'A.cs': healthySource });
  const baseline = await createCsharpAdapter().analyze(f.context());
  put(f.root, 'App/D.cs', cp1254(source));
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  assert.deepEqual(calls(result).map(call => call.evidence[0].sourceAnchor.file), ['Api/A.cs']);
  assert.equal(result.candidates.some(candidate => candidate.sourceAnchor?.file === 'App/D.cs'), false);
  const originalClaims = baseline.candidates.filter(candidate => candidate.sourceAnchor?.file === 'App/D.cs' ||
    candidate.evidence?.[0]?.sourceAnchor?.file === 'App/D.cs' ||
    candidate.relationKind === 'calls' && candidate.evidence[0].sourceAnchor.file === 'App/H.cs');
  assert.ok(originalClaims.length > 0);
  disposeSharedWorker();
  for (const candidate of originalClaims) await rejects(rebindBytes(bind(candidate, baseline), f), f.context());
  for (const candidate of result.candidates.filter(candidate => candidate.sourceAnchor?.file === 'Api/A.cs' ||
    candidate.evidence?.[0]?.sourceAnchor?.file === 'Api/A.cs')) {
    assert.equal((await createCsharpVerifier().verifyClaim({ claim: bind(candidate, result) }, context)).verified, true);
  }
  codePage(f, 'App', '1254');
  const declaredContext = f.context(), declared = await createCsharpAdapter().analyze(declaredContext);
  assert.equal(calls(declared).length, calls(baseline).length, 'lossless CodePage retains all baseline calls');
  assert.equal(declared.candidates.length, baseline.candidates.length, 'lossless CodePage retains full value');
  for (const candidate of declared.candidates) {
    assert.equal((await createCsharpVerifier().verifyClaim({ claim: bind(candidate, declared) }, declaredContext)).verified, true);
  }
  console.log(`PKG_A8_FIX2_LOSSLESS baselineCandidates=${baseline.candidates.length} verifiedCandidates=${declared.candidates.length} baselineCalls=${calls(baseline).length} verifiedCalls=${calls(declared).length} isolatedCalls=${calls(result).length} WRONG_CONFIRMED=${wrongConfirmed}`);
});

test('A7 declared CodePage1254 proves HesapÖzeti while undeclared identifiers stop; verifier reconstructs bytes and option', async () => {
  const source = 'public static class Target { public static void HesapÖzeti() {} } public class Caller { public void Run() { Target.HesapÖzeti(); } }';
  const f = codePage(fixture().add('Web', { 'W.cs': cp1254(source) }).add('Api', { 'A.cs': healthySource }), 'Web', '1254');
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  assert.equal(calls(result).length, 2);
  const claim = bind(calls(result).find(call => call.evidence[0].sourceAnchor.file === 'Web/W.cs'), result);
  assert.equal(claim.endpoints.to.name, 'HesapÖzeti');
  // Independent compiler witness: actual csc /codepage:1254 emits the same
  // non-ASCII method name into PE metadata, without restore or customer build.
  const sdk = locateDotnetSdk();
  const output = join(f.root, 'compiler-witness.dll');
  execFileSync(sdk.command, [join(sdk.roslynDir, 'csc.dll'), '/nologo', '/noconfig', '/nostdlib+', '/target:library',
    '/codepage:1254', `/reference:${join(sdk.facadeDir, 'System.Runtime.dll')}`, `/out:${output}`, join(f.root, 'Web/W.cs')],
  { windowsHide: true, stdio: 'pipe', env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1' } });
  assert.ok(readFileSync(output).includes(Buffer.from('HesapÖzeti\0')), 'compiler metadata preserves the exact identifier');
  assert.equal(claim.endpoints.to.sourceAnchor.sourceSha256, hash(readFileSync(join(f.root, 'Web/W.cs'))));
  for (const candidate of result.candidates) assert.equal((await createCsharpVerifier().verifyClaim({ claim: bind(candidate, result) }, context)).verified, true);
  const bytes = f.projects.get('Web/Web.csproj').toString().replace('<CodePage>1254</CodePage>', '');
  put(f.root, 'Web/Web.csproj', bytes); f.projects.set('Web/Web.csproj', Buffer.from(bytes));
  const changed = f.context(), undeclared = await createCsharpAdapter().analyze(changed);
  assert.deepEqual(calls(undeclared).map(call => call.evidence[0].sourceAnchor.file), ['Api/A.cs']);
  const decision = await createCsharpVerifier().verifyClaim({ claim }, changed);
  if (decision.verified) wrongConfirmed++;
  assert.equal(decision.verified, false, 'a stale/forged declared option cannot grant authority');
});

test('A7 compiler BOM precedence overrides declared cp1254 and unsupported CodePage fails closed locally', async () => {
  const source = 'public static class Target { public static void HesapÖzeti() {} } public class Caller { public void Run() { Target.HesapÖzeti(); } }';
  for (const bytes of [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(source)]), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(source, 'utf16le')])]) {
    const f = codePage(fixture().add('Web', { 'W.cs': bytes }), 'Web', '1254');
    const context = f.context(), result = await createCsharpAdapter().analyze(context);
    assert.equal(calls(result).length, 1);
    for (const candidate of result.candidates) assert.equal((await createCsharpVerifier().verifyClaim({ claim: bind(candidate, result) }, context)).verified, true);
  }
  for (const option of ['99999', '$(UnknownCodePage)']) {
    const f = codePage(fixture().add('Web', { 'W.cs': cp1254(source) }).add('Api', { 'A.cs': healthySource }), 'Web', option);
    const result = await createCsharpAdapter().analyze(f.context());
    assert.deepEqual(calls(result).map(call => call.evidence[0].sourceAnchor.file), ['Api/A.cs']);
    assert.ok(result.metadata.rejections.some(row => row.reasonCode === 'PACKAGE_CONTEXT_UNVERIFIED'));
  }
});

test('A7 loss in proof-bearing string arguments remains fail closed', async () => {
  const source = 'public class D { public void Run() { ToTable("Sipariş"); } public void ToTable(string value) {} }';
  const f = fixture().add('Web', { 'W.cs': source }).add('Api', { 'A.cs': healthySource });
  const baseline = await createCsharpAdapter().analyze(f.context());
  const module = baseline.candidates.find(candidate => candidate.nodeKind === 'module' && candidate.sourceAnchor.file === 'Web/W.cs');
  put(f.root, 'Web/W.cs', cp1254(source));
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  assert.deepEqual(calls(result).map(call => call.evidence[0].sourceAnchor.file), ['Api/A.cs']);
  await rejects(rebindBytes(module, f), context);
});

test('A7 transitive project sources use their own imported CodePage; a later project override wins', async () => {
  const target = 'public static class Target { public static void HesapÖzeti() {} }';
  const caller = 'public class Caller { public void Run() { Target.HesapÖzeti(); } }';
  const f = codePage(fixture().add('Core', { 'T.cs': cp1254(target) })
    .add('Api', { 'A.cs': caller }, ['../Core/Core.csproj']), 'Api', '65001');
  put(f.root, 'Directory.Build.props', '<Project><PropertyGroup><CodePage>1254</CodePage></PropertyGroup></Project>');
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  assert.equal(calls(result).length, 1);
  for (const candidate of result.candidates) assert.equal((await createCsharpVerifier().verifyClaim({ claim: bind(candidate, result) }, context)).verified, true);
  const closure = buildPackageClosure(f.root, f.projects);
  assert.equal(closure.plans.find(plan => plan.project === 'Core/Core.csproj').globalUsings.targets[0].parseOptions.codePage, 1254);
  assert.equal(closure.plans.find(plan => plan.project === 'Api/Api.csproj').globalUsings.targets[0].parseOptions.codePage, 65001);
});
