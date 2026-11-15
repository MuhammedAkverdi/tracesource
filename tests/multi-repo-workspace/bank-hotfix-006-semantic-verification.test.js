// BANK HOTFIX 006: C# "contains" semantic disagreement, candidate-level fail-closed
// scope and active-trace stopping. Synthetic repositories only; real Roslyn engine.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { disposeSharedWorker, getSharedWorker, CsharpEngineWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { createLanguageAdapterRegistry, createLanguageVerifierRegistry } from '../../packages/language-adapter-sdk/src/index.js';
import { CHILD_FAILURE_CODES, createLocalWorktreeSnapshot, analyzeMultiRepoWorkspace, runMultiRepoWorkspaceContract,
  runCrossRepoOpenApiBridge, disposeSharedPilotCsharpWorker } from '../../packages/multi-repo-workspace/src/index.js';
import { verificationCoverage, coverageLines, createPilotProgressReporter } from '../../pilot/runtime/progress-reporter.mjs';

const temp = mkdtempSync(join(tmpdir(), 'trace-hotfix006-'));
let wrongConfirmed = 0;
after(() => {
  disposeSharedWorker();
  disposeSharedPilotCsharpWorker();
  rmSync(temp, { recursive: true, force: true });
  assert.equal(wrongConfirmed, 0, 'WRONG CONFIRMED must remain 0');
});

const sha256 = data => createHash('sha256').update(data).digest('hex');
// Windows-1254 (Turkish ANSI) bytes: valid for csc, invalid as UTF-8.
const TR = { 'ş': 0xFE, 'ğ': 0xF0, 'ı': 0xFD, 'ü': 0xFC, 'ö': 0xF6, 'ç': 0xE7, 'İ': 0xDD, 'Ş': 0xDE };
const cp1254 = text => Buffer.from([...text].map(ch => TR[ch] ?? ch.charCodeAt(0)));

function makeRepo(name, files) {
  const repo = join(temp, name);
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
  git('config', 'core.autocrlf', 'false');
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
  git('add', '.'); git('commit', '-q', '-m', 'synthetic');
  const workspace = join(temp, `${name}-ws`);
  mkdirSync(workspace);
  const languages = Object.keys(files).some(file => /\.[jt]sx?$/u.test(file)) ? ['csharp', 'typescript', 'javascript'] : ['csharp'];
  const config = { version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(), languages }], contracts: [] };
  return { repo, git, config, snapshot: () => createLocalWorktreeSnapshot(config, join(workspace, `snapshot-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)) };
}

const registries = (verifier = createCsharpVerifier()) => ({
  adapterRegistry: createLanguageAdapterRegistry([createCsharpAdapter()]),
  verifierRegistry: createLanguageVerifierRegistry([verifier])
});

function countWrong(result) {
  // Any CONFIRMED item carrying undecodable text, or any unverified key also CONFIRMED, is wrong.
  for (const child of result.children) {
    const confirmedKeys = new Set(child.result.candidates.map(item => item.candidateKey));
    wrongConfirmed += (child.result.unverifiedCandidates || []).filter(item => confirmedKeys.has(item.candidateKey)).length;
    wrongConfirmed += child.result.ir.nodes.filter(node => /\uFFFD/u.test(JSON.stringify(node))).length;
    wrongConfirmed += child.result.ir.edges.filter(edge => /\uFFFD/u.test(JSON.stringify(edge))).length;
  }
}

test('Phase 1/2 exact reproducer: non-UTF-8 source rejected every contains relation although bytes matched the snapshot', async () => {
  // Pre-HOTFIX-006 the verifier hashed Buffer.from(bytes.toString("utf8")) for the
  // relation file: a lossy round trip for Windows-1254 bytes, never equal to the snapshot.
  const bytes = cp1254('// Müşteri hesabı işlemleri\npublic class Tr { public int M(){ return 1; } }');
  assert.notEqual(sha256(Buffer.from(bytes.toString('utf8'), 'utf8')), sha256(bytes), 'lossy round trip differs (the V5 disagreement)');
  const { config, snapshot } = makeRepo('repro', { 'Tr.cs': bytes });
  // Execute the actual V5 verifier, not a rewritten approximation of its hash
  // comparison. Only import locations change; the historical verifier bytes remain.
  const oldSource = execFileSync('git', ['show', 'd3d2aaef7e23d1b1ab7d59de1e00119571dd62e6:packages/csharp-dotnet-adapter/src/verifier.js'], { encoding: 'utf8', windowsHide: true });
  const oldModule = oldSource.replace(/from '(\.\/[^']+)'/gu, (_, path) => `from '${pathToFileURL(resolve('packages/csharp-dotnet-adapter/src', path)).href}'`);
  const { createCsharpVerifier: createV5Verifier } = await import(`data:text/javascript;base64,${Buffer.from(oldModule).toString('base64')}`);
  const legacy = await analyzeInMemory(new Map([['Tr.cs', bytes]]), createV5Verifier());
  for (const claim of legacy.claims.filter(item => item.candidateType === 'NODE')) assert.equal(await legacy.verify(claim), true);
  for (const claim of legacy.claims.filter(item => item.relationKind === 'contains')) assert.equal(await legacy.verify(claim), false);
  const result = await analyzeMultiRepoWorkspace({ config, localSnapshot: snapshot(), ...registries() });
  countWrong(result);
  const child = result.children[0].result;
  assert.deepEqual(child.coverage, { totalCandidates: 5, confirmed: 5, unverified: 0, infrastructureFailures: 0, unverifiedByReason: {} });
  assert.equal(child.ir.edges.filter(edge => edge.kind === 'contains').length, 2);
});

test('Direct verifier: raw snapshot bytes identify the relation file (UTF-8, BOM, CRLF, Windows-1254 comments)', async () => {
  const sources = new Map([
    ['a/Utf8.cs', Buffer.from('public class U { public int M(){ return 1; } }')],
    ['a/Bom.cs', Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('// Müşteri\npublic class B { public int M(){ return 1; } }')])],
    ['a/Crlf.cs', Buffer.from('public class C\r\n{\r\n  public int M() { return 1; }\r\n}\r\n')],
    ['a/Tr.cs', cp1254('/// <summary>Şube müdürü</summary>\npublic class T { /* açıklama */ public int M(){ return 1; } }')]
  ]);
  const { claims, verify } = await analyzeInMemory(sources);
  for (const relation of claims.filter(item => item.candidateType === 'RELATION')) {
    assert.equal(await verify(relation), true, `${relation.relationKind} must verify`);
  }
  // Tampered bytes still reject.
  const relation = claims.find(item => item.candidateType === 'RELATION' && item.evidence[0].sourceAnchor.file === 'a/Tr.cs');
  const tampered = structuredClone(relation);
  tampered.evidence[0].sourceAnchor.sourceSha256 = '0'.repeat(64);
  assert.equal(await verify(tampered), false);
});

// Analyze in memory with the real adapter, then verify/forge claims directly.
async function analyzeInMemory(sources, suppliedVerifier) {
  const adapter = createCsharpAdapter();
  const verifier = suppliedVerifier || createCsharpVerifier();
  const context = { repositoryRootIdentity: 'mem', git: { commitHash: null, isClean: false },
    configuration: { sourceFiles: [...sources.keys()] },
    readSource: async file => { if (!sources.has(file)) throw new Error('unknown'); return Buffer.from(sources.get(file)); } };
  const { candidates, metadata } = await adapter.analyze(context);
  const byKey = new Map(candidates.map(item => [item.candidateKey, item]));
  const verifyResult = async claim => {
    const full = claim.candidateType === 'RELATION' ? { ...claim, endpoints: { from: byKey.get(claim.from), to: byKey.get(claim.to) } } : claim;
    return verifier.verifyClaim({ claim: full }, context);
  };
  const verify = async claim => (await verifyResult(claim)).verified === true;
  return { claims: candidates, byKey, verify, verifyResult, metadata };
}

test('Phase 11 contains matrix: every analyzer containment verifies; forged containment never does', async () => {
  const sources = new Map([
    ['M/Shapes.cs', Buffer.from([
      'namespace N1 {',
      '  public class Outer { public int Y(){ return 2; } public class Inner { public int X(){ return 1; } } }',
      '  public class Sibling { public int S(){ return 3; } }',
      '  public class G { public int M(){ return 0; } public int M(int a){ return a; } }',
      '  public class Gen<T> { private T value; public T Get(){ return value; } }',
      '  public interface IS { int Q(); } public class Impl : IS { public int Q(){ return 1; } }',
      '  public static class Ext { public static int Twice(this int v){ return v * 2; } }',
      '}'].join('\n'))],
    ['M/Derived.cs', Buffer.from('namespace N1 { public class Derived : Outer { public int Z(){ return Y(); } } }')],
    ['M/Other.cs', Buffer.from('namespace N2 { public class Outer { public int Y(){ return 5; } } }')],
    ['M/P1.cs', Buffer.from('public partial class P { public int A(){ return 1; } }')],
    ['M/P2.cs', Buffer.from('public partial class P { public int B(){ return A(); } }')],
    ['A/Lib.cs', Buffer.from('namespace A { public class Lib { public int L(){ return 1; } } }')],
    ['B/Use.cs', Buffer.from('namespace A { public class Lib2 { public int L(){ return 2; } } }')],
    ['A/Duplicate.cs', Buffer.from('namespace Same { public class Duplicate { public int M(){ return 1; } } }')],
    ['B/Duplicate.cs', Buffer.from('namespace Same { public class Duplicate { public int M(){ return 2; } } }')]
  ]);
  const { claims, byKey, verify } = await analyzeInMemory(sources);
  const contains = claims.filter(item => item.candidateType === 'RELATION' && item.relationKind === 'contains');
  assert.ok(contains.length >= 20);
  for (const relation of contains) assert.equal(await verify(relation), true, 'real containment must verify');

  const node = (kind, file, canonical) => {
    const found = claims.filter(item => item.candidateType === 'NODE' && item.nodeKind === kind && item.sourceAnchor.file === file && item.canonicalSymbol === canonical);
    assert.equal(found.length, 1, `${kind} ${canonical} in ${file}`);
    return found[0];
  };
  const moduleOf = file => claims.find(item => item.candidateType === 'NODE' && item.nodeKind === 'module' && item.sourceAnchor.file === file);
  // A forged containment is internally consistent (relation anchor = child anchor),
  // the strongest shape an analyzer bug could emit.
  const forge = (from, to) => ({ ...contains[0], candidateKey: `contains:forged:${from.candidateKey}:${to.candidateKey}`, from: from.candidateKey, to: to.candidateKey,
    evidence: [{ ...contains[0].evidence[0], sourceAnchor: to.sourceAnchor }] });
  const outer = node('type', 'M/Shapes.cs', 'N1.Outer');
  const inner = node('type', 'M/Shapes.cs', 'N1.Outer.Inner');
  const negatives = {
    'nested member is not direct containment': forge(outer, node('callable', 'M/Shapes.cs', 'N1.Outer.Inner.X')),
    'outer member is not inside nested type': forge(inner, node('callable', 'M/Shapes.cs', 'N1.Outer.Y')),
    'inherited member is not containment': forge(node('type', 'M/Derived.cs', 'N1.Derived'), node('callable', 'M/Shapes.cs', 'N1.Outer.Y')),
    'sibling type is not containment': forge(node('type', 'M/Shapes.cs', 'N1.Sibling'), node('callable', 'M/Shapes.cs', 'N1.Outer.Y')),
    'same name, different namespace': forge(node('type', 'M/Other.cs', 'N2.Outer'), node('callable', 'M/Shapes.cs', 'N1.Outer.Y')),
    'partial part in another file': forge(node('type', 'M/P1.cs', 'P'), node('callable', 'M/P2.cs', 'P.B')),
    'same name, different project': forge(node('type', 'A/Lib.cs', 'A.Lib'), node('callable', 'B/Use.cs', 'A.Lib2.L')),
    'identical full symbol name in another project': forge(node('type', 'A/Duplicate.cs', 'Same.Duplicate'), node('callable', 'B/Duplicate.cs', 'Same.Duplicate.M')),
    'module of another file': forge(moduleOf('M/Other.cs'), outer),
    'interface does not contain implementation': forge(node('type', 'M/Shapes.cs', 'N1.IS'), node('callable', 'M/Shapes.cs', 'N1.Impl.Q')),
    'generic member of another type': forge(node('type', 'M/Shapes.cs', 'N1.Gen<T>'), node('callable', 'M/Shapes.cs', 'N1.Sibling.S'))
  };
  for (const [name, claim] of Object.entries(negatives)) {
    const verified = await verify(claim);
    if (verified) wrongConfirmed += 1;
    assert.equal(verified, false, name);
  }
  // Overloads: each overload is its own anchor; a relation whose anchor names the
  // other overload is rejected.
  const overloads = claims.filter(item => item.candidateType === 'NODE' && item.canonicalSymbol === 'N1.G.M');
  assert.equal(overloads.length, 2);
  const g = node('type', 'M/Shapes.cs', 'N1.G');
  const mismatched = { ...forge(g, overloads[0]), evidence: [{ ...contains[0].evidence[0], sourceAnchor: overloads[1].sourceAnchor }] };
  assert.equal(await verify(mismatched), false, 'overload anchor mismatch');
  assert.equal(await verify(forge(g, overloads[1])), true, 'exact overload containment');
  assert.ok(byKey.size > 0);
});

function nodeByCanonical(claims, kind, canonical) {
  return claims.filter(item => item.candidateType === 'NODE' && item.nodeKind === kind && item.canonicalSymbol === canonical);
}

test('Decoding guard: loss inside comments is safe; loss in identifiers, strings or routes is never CONFIRMED', async () => {
  const sources = new Map([
    ['Comment.cs', cp1254('// Müşteri\n/* İşlem */\n/// <summary>Şube</summary>\npublic class Comment { public int M(){ return 1; } }')],
    ['Ident.cs', cp1254('public class Müşteri { public int Bakiye(){ return 1; } }')],
    ['Str.cs', cp1254('public class Str { public string M(){ return "Müşteri"; } }')],
    ['Route.cs', cp1254('using Microsoft.AspNetCore.Mvc; [Route("api/şube")] public class RouteController : ControllerBase { [HttpGet] public object Get(){ return 1; } }')],
    ['Utf8Literal.cs', Buffer.from('public class Lit { public string M(){ return "\uFFFD"; } }', 'utf8')]
  ]);
  const { claims, verify, verifyResult, metadata } = await analyzeInMemory(sources);
  const cleanSources = new Map([...sources].map(([file, bytes]) => [file, file === 'Utf8Literal.cs'
    ? Buffer.from('public class Lit { public string M(){ return "safe"; } }')
    : Buffer.from(new TextDecoder('windows-1254').decode(bytes))]));
  const clean = await analyzeInMemory(cleanSources);
  assert.ok(claims.some(item => item.candidateType === 'NODE' && item.sourceAnchor.file === 'Comment.cs'));
  for (const claim of claims.filter(item => item.sourceAnchor?.file === 'Comment.cs' || item.evidence?.[0]?.sourceAnchor?.file === 'Comment.cs')) {
    if (claim.candidateType === 'NODE') assert.equal(await verify(claim), true, 'comment-only loss verifies');
  }
  for (const file of ['Ident.cs', 'Str.cs', 'Route.cs', 'Utf8Literal.cs']) {
    const nodes = claims.filter(item => item.candidateType === 'NODE' && item.nodeKind !== 'module' && item.sourceAnchor.file === file);
    assert.equal(nodes.length, 0, `${file}: analyzer must not publish lossy source claims`);
    assert.ok(metadata.rejections.some(item => item.sourceAnchor.file === file &&
      item.reasonCode === 'CSHARP_SOURCE_DECODING_UNVERIFIED'), `${file}: rejection retained`);
    const cleanNodes = clean.claims.filter(item => item.candidateType === 'NODE' && item.sourceAnchor.file === file);
    assert.ok(cleanNodes.length > 0, `${file}: non-vacuous fresh verifier negative`);
    for (const original of cleanNodes) {
      const claim = structuredClone(original);
      claim.sourceAnchor.sourceSha256 = sha256(sources.get(file));
      for (const evidence of claim.evidence) evidence.sourceAnchor.sourceSha256 = claim.sourceAnchor.sourceSha256;
      const decision = await verifyResult(claim);
      if (decision.verified) wrongConfirmed += 1;
      assert.equal(decision.verified, false, `${file} ${claim.nodeKind} must not verify current bytes`);
      assert.equal(decision.reasonCode, 'CSHARP_SOURCE_DECODING_UNVERIFIED');
    }
  }
  // The analyzer's view of the Windows-1254 identifier is a truncated/garbled name:
  // exactly the claim that must never become CONFIRMED.
  assert.equal(nodeByCanonical(claims, 'type', 'Müşteri').length, 0);
});

test('Phase 12 bulk: 100 candidates, 99 proven, 1 rejected => index completes, pilot alive, no PILOT_CHILD_REJECTED', async () => {
  const methods = count => Array.from({ length: count }, (_, i) => `public int M${i}(){ return ${i}; }`).join(' ');
  const { config, snapshot } = makeRepo('bulk100', { 'One.cs': `public class One { ${methods(24)} }`, 'Two.cs': `public class Two { ${methods(23)} }` });
  const real = createCsharpVerifier();
  let target = null;
  const verifier = { descriptor: real.descriptor, async verifyClaim(request, context) {
    // Deterministically refuse exactly one ordinary contains relation.
    if (request.claim.candidateType === 'RELATION' && request.claim.relationKind === 'contains' && /One\.cs:One:M7:/u.test(request.claim.to)) {
      target = request.claim.candidateKey;
      return { verified: false, evidence: null };
    }
    return real.verifyClaim(request, context);
  } };
  const input = { config, localSnapshot: snapshot(), ...registries(verifier) };
  const result = await runMultiRepoWorkspaceContract(input);
  countWrong(result);
  const child = result.children[0].result;
  assert.deepEqual(child.coverage, { totalCandidates: 100, confirmed: 99, unverified: 1, infrastructureFailures: 0,
    unverifiedByReason: { [CHILD_FAILURE_CODES.VERIFICATION_REJECTED]: 1 } });
  assert.equal(child.unverifiedCandidates[0].candidateKey, target);
  assert.equal(child.unverifiedCandidates[0].reasonCode, CHILD_FAILURE_CODES.VERIFICATION_REJECTED);
  assert.equal(child.ir.edges.some(edge => edge.metadata.candidateKey === target), false, 'rejected edge absent from evidence graph');
  assert.equal(child.candidates.some(item => item.candidateKey === target), false);
  const coverage = verificationCoverage(result);
  assert.deepEqual(coverageLines(coverage).slice(0, 5), ['[5.3] C# semantik dogrulama tamamlandi.', '      Toplam aday: 100',
    '      Dogrulanan: 99', '      Dogrulanamayan: 1', '      Altyapi hatasi: 0']);
  assert.doesNotMatch(coverageLines(coverage).join('\n'), /One|Two|M7|\.cs/u, 'operator output carries no customer identifiers');
});

test('Infrastructure/integrity still abort: nondeterministic verdict, source changed after snapshot', async () => {
  const { repo, config, snapshot } = makeRepo('integrity', { 'Svc.cs': 'public class Svc { public int Run(){ return 1; } }' });
  const real = createCsharpVerifier();
  let calls = 0;
  const flaky = { descriptor: real.descriptor, async verifyClaim(request, context) {
    const verdict = await real.verifyClaim(request, context);
    return request.claim.candidateType === 'RELATION' && (calls++ % 2 === 1) ? { verified: false, evidence: null } : verdict;
  } };
  const nondeterministic = await analyzeMultiRepoWorkspace({ config, localSnapshot: snapshot(), ...registries(flaky) }).then(() => null, e => e);
  assert.equal(nondeterministic?.code, 'PILOT_CHILD_REJECTED');
  assert.equal(nondeterministic.details.innerCode, CHILD_FAILURE_CODES.VERIFICATION_NONDETERMINISTIC);

  const localSnapshot = snapshot();
  let mutated = false;
  const mutating = { descriptor: real.descriptor, async verifyClaim(request, context) {
    if (!mutated && request.claim.candidateType === 'RELATION') { mutated = true; writeFileSync(join(repo, 'Svc.cs'), 'public class Svc { public int Run(){ return 2; } }'); }
    return real.verifyClaim(request, context);
  } };
  const changed = await analyzeMultiRepoWorkspace({ config, localSnapshot, ...registries(mutating) }).then(() => null, e => e);
  assert.equal(changed?.code, 'SOURCE_CHANGED_AFTER_SNAPSHOT', 'swallowed read failure must abort, never become a candidate rejection');
});

test('Bulk rejects corrupt engine proof as infrastructure, never as an unverified candidate', async () => {
  const { config, snapshot } = makeRepo('protocol-integrity', { 'Svc.cs': 'public class Svc { public int Run(){ return 1; } }' });
  const script = join(temp, 'corrupt-proof.cjs');
  writeFileSync(script, `console.log('READY'); require('readline').createInterface({input: process.stdin}).on('line', line => {
    const request = JSON.parse(line); console.log(JSON.stringify({id: request.id, status: 'ok', result: {verified: false}}));
  });`);
  const broken = new CsharpEngineWorker(process.execPath, { args: [script], requestTimeoutMs: 5000 });
  const shared = getSharedWorker();
  const original = shared.verifyRelation;
  shared.verifyRelation = (claim, files) => broken.verifyRelation(claim, files);
  try {
    const error = await analyzeMultiRepoWorkspace({ config, localSnapshot: snapshot(), ...registries() }).then(() => null, e => e);
    assert.equal(error?.code, 'PILOT_CHILD_REJECTED');
    assert.equal(error.details.innerCode, CHILD_FAILURE_CODES.ENGINE_PROTOCOL_CORRUPT);
  } finally { shared.verifyRelation = original; broken.dispose(); }
});

function bankLikeFiles() {
  return {
    '.gitignore': 'bin/\nobj/\nnode_modules/\n',
    'Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include="../Core/Core.csproj" /></ItemGroup></Project>',
    'Core/Core.csproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
    // Trace A: fully provable chain Controller -> Service -> Repository.
    'Api/Controllers/AccountsController.cs': 'using Microsoft.AspNetCore.Mvc; [Route("api/accounts")] public class AccountsController : ControllerBase { readonly AccountService service = new AccountService(); [HttpGet] public object Get(){ return service.Load(); } }',
    'Core/Services/AccountService.cs': '// Hesap servisi\npublic class AccountService { readonly AccountRepository repository = new AccountRepository(); public object Load(){ return repository.Read(); } }',
    'Core/Data/AccountRepository.cs': 'public class AccountRepository { public object Read(){ return new Account(); } }',
    'Core/Entities/Account.cs': 'using System.ComponentModel.DataAnnotations.Schema; [Table("Accounts")] public class Account { public long Id {get;set;} }',
    // Trace B: OrderService.Place calls a repository whose Windows-1254 file cannot be
    // decoded (string literal), and a provable audit helper. The chain must stop at
    // Place: never skip over the unproven call, never jump to Audit.
    'Api/Controllers/OrdersController.cs': 'using Microsoft.AspNetCore.Mvc; [Route("api/orders")] public class OrdersController : ControllerBase { readonly OrderService service = new OrderService(); [HttpGet] public object Get(){ return service.Place(); } }',
    'Core/Services/OrderService.cs': 'public class OrderService { readonly OrderRepository repository = new OrderRepository(); readonly Audit audit = new Audit(); public object Place(){ audit.Write(); return repository.Save(); } }',
    'Core/Services/Audit.cs': 'public class Audit { public int Write(){ return 1; } }',
    'Core/Data/OrderRepository.cs': cp1254('// Sipariş deposu\npublic class OrderRepository { public object Save(){ return "Sipariş kaydedildi"; } }'),
    // Unverified competitor: a second GET /api/branches provider in an undecodable file.
    'Api/Controllers/BranchesController.cs': 'using Microsoft.AspNetCore.Mvc; [Route("api/branches")] public class BranchesController : ControllerBase { [HttpGet] public object Get(){ return 1; } }',
    'Api/Controllers/LegacyBranchesController.cs': cp1254('using Microsoft.AspNetCore.Mvc; [Route("api/branches")] public class LegacyBranchesController : ControllerBase { [HttpGet] public object Get(){ return "Şube"; } }'),
    'web/src/Accounts.jsx': 'export function Accounts(){\n const load = () => fetch("/api/accounts", {method: "GET"});\n return <button onClick={load}>Accounts</button>;\n}',
    'web/src/Orders.jsx': 'export function Orders(){\n const load = () => fetch("/api/orders", {method: "GET"});\n return <button onClick={load}>Orders</button>;\n}',
    'web/src/Branches.jsx': 'export function Branches(){\n const load = () => fetch("/api/branches", {method: "GET"});\n return <button onClick={load}>Branches</button>;\n}'
  };
}

test('Phase 7/12/19 active trace: unsafe scoped compilation stops; a clean graph proves the independent chain', async () => {
  const { repo, git, config, snapshot } = makeRepo('banklike', bankLikeFiles());
  // Dirty local worktree: modified tracked + untracked source are snapshot authority.
  writeFileSync(join(repo, 'Core/Services/Audit.cs'), 'public class Audit { public int Write(){ return 2; } }');
  writeFileSync(join(repo, 'Core/Services/Untracked.cs'), 'public class Untracked { public int U(){ return 1; } }');
  const statusBefore = git('status', '--porcelain=v1', '--untracked-files=all');
  assert.match(statusBefore, /Audit\.cs/u);
  const localSnapshot = snapshot();
  const input = { config, localSnapshot, ...registries() };
  const workspace = await runMultiRepoWorkspaceContract(input);
  countWrong(workspace);
  const child = workspace.children[0].result;
  assert.ok(child.coverage.unverified > 0 && child.coverage.confirmed > 0);
  assert.equal(child.coverage.confirmed + child.coverage.unverified, child.coverage.totalCandidates);
  assert.ok(child.analysisMetadata.rejectionsByReason && typeof child.analysisMetadata.rejectionsByReason === 'object');
  const bridge = await runCrossRepoOpenApiBridge({ ...input, workspaceResult: workspace });
  const graphFor = path => bridge.interactionGraphs.find(item => item.nodes[2].pathname === path);

  const a = graphFor('/api/accounts');
  // A4: the proven project parse context makes the verifier use the scoped
  // compilation snapshot. Unsafe source bytes anywhere in this shared graph
  // cannot be skipped to recover a sibling chain from that snapshot.
  assert.equal(a.level, 'TRACE_STOPPED');
  assert.equal(a.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
  assert.deepEqual(a.nodes.map(item => item.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP']);

  const b = graphFor('/api/orders');
  assert.equal(b.level, 'TRACE_STOPPED');
  assert.equal(b.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
  assert.deepEqual(b.nodes.map(item => item.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP']);
  assert.equal(JSON.stringify(b).includes('Audit.Write'), false, 'never jumps to a sibling callee');
  assert.equal(JSON.stringify(b).includes('OrderRepository'), false, 'never skips over the unverified edge');
  assert.equal(bridge.bindings.length, 0);
  assert.equal(child.ir.edges.filter(edge => edge.kind === 'calls').length, 0);

  const branches = graphFor('/api/branches');
  assert.equal(branches.level, 'TRACE_STOPPED');
  assert.equal(branches.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED', 'an unverified competing provider blocks the binding');
  assert.equal(bridge.bindings.some(item => item.consumer.path === '/api/branches'), false);
  if (bridge.bindings.some(item => item.consumer.path === '/api/branches')) wrongConfirmed += 1;
  assert.ok(child.unverifiedCandidates.some(item => item.kind === 'endpoint' &&
    item.reasonCode === 'CSHARP_SOURCE_DECODING_UNVERIFIED' &&
    item.unresolvedEndpoint?.httpMethod === 'GET' && item.endpointSignature === undefined),
  'the lossy competitor keeps method-only authority; an unproven route is never carried');

  assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), statusBefore, 'customer repository read-only');

  // A separate, error-free graph retains the historical positive chain. The
  // only changed source bytes are the two undecodable synthetic files.
  const cleanFiles = bankLikeFiles();
  cleanFiles['Core/Data/OrderRepository.cs'] = 'public class OrderRepository { public object Save(){ return "saved"; } }';
  cleanFiles['Api/Controllers/LegacyBranchesController.cs'] = 'using Microsoft.AspNetCore.Mvc; [Route("api/branches")] public class LegacyBranchesController : ControllerBase { [HttpGet] public object Get(){ return "branch"; } }';
  const clean = makeRepo('banklike-clean', cleanFiles), cleanStatus = clean.git('status', '--porcelain=v1', '--untracked-files=all');
  const cleanInput = { config: clean.config, localSnapshot: clean.snapshot(), ...registries() };
  const cleanWorkspace = await runMultiRepoWorkspaceContract(cleanInput);
  countWrong(cleanWorkspace);
  const cleanBridge = await runCrossRepoOpenApiBridge({ ...cleanInput, workspaceResult: cleanWorkspace });
  const accounts = cleanBridge.interactionGraphs.find(item => item.nodes[2].pathname === '/api/accounts');
  assert.equal(accounts.level, 'TRACE_STOPPED');
  assert.equal(accounts.stopReason, 'REPOSITORY_ENTITY_UNRESOLVED');
  assert.deepEqual(accounts.nodes.map(item => item.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
  assert.deepEqual(accounts.nodes.slice(4).map(item => item.name), ['AccountService.Load', 'AccountRepository.Read']);
  assert.ok(accounts.edges.every(edge => edge.verificationState === 'CONFIRMED'));
  assert.equal(clean.git('status', '--porcelain=v1', '--untracked-files=all'), cleanStatus);
});

test('Undecodable endpoint route cannot hide a competitor behind a different decoded spelling', async () => {
  const { config, snapshot } = makeRepo('undecodable-competitor', {
    'Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
    'Api/UnicodeController.cs': 'using Microsoft.AspNetCore.Mvc; [Route("api/şube")] public class UnicodeController : ControllerBase { [HttpGet] public object Get(){ return 1; } }',
    'Api/LegacyUnicodeController.cs': cp1254('using Microsoft.AspNetCore.Mvc; [Route("api/şube")] public class LegacyUnicodeController : ControllerBase { [HttpGet] public object Get(){ return 1; } }'),
    'web/Unicode.jsx': 'export function Unicode(){\n const load = () => fetch("/api/şube", {method: "GET"});\n return <button onClick={load}>Unicode</button>;\n}'
  });
  const input = { config, localSnapshot: snapshot(), ...registries() };
  const workspace = await runMultiRepoWorkspaceContract(input);
  countWrong(workspace);
  const endpointRejections = workspace.children[0].result.unverifiedCandidates.filter(item => item.kind === 'endpoint');
  assert.ok(endpointRejections.length > 0, 'lossy endpoint remains an explicit competitor');
  assert.ok(endpointRejections.every(item => item.unresolvedEndpoint?.httpMethod === 'GET'));
  assert.ok(endpointRejections.every(item => item.endpointSignature === undefined), 'unproven route is not authority');
  const bridge = await runCrossRepoOpenApiBridge({ ...input, workspaceResult: workspace });
  assert.equal(bridge.bindings.length, 0);
  assert.equal(bridge.interactionGraphs[0].level, 'TRACE_STOPPED');
  assert.equal(bridge.interactionGraphs[0].stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
});

test('Progress reporter: unverified counter shown; completion event updates counters', () => {
  const out = [];
  const reporter = createPilotProgressReporter({ write: line => out.push(line), writeError: () => {}, now: () => 0,
    setIntervalFn: () => ({ unref() {} }), clearIntervalFn: () => {} });
  reporter.onEvent({ type: 'phase', phase: 'CSHARP_VERIFICATION', counters: { verifiedClaims: 0, unverifiedClaims: 0, totalClaims: 10 } });
  reporter.onEvent({ type: 'complete', phase: 'CSHARP_VERIFICATION', counters: { verifiedClaims: 9, unverifiedClaims: 1, totalClaims: 10 } });
  reporter.stop();
  assert.deepEqual(out, ['[5.3] C# semantik dogrulama - dogrulanan 0/10']);
  assert.deepEqual(coverageLines({ totalCandidates: 3, confirmed: 3, unverified: 0, infrastructureFailures: 0, byReason: {}, byKind: {}, unverifiedEvidence: 0 }).length, 5);
});
