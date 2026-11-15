// BANK HOTFIX-015: the full nopCommerce pilot analysis stopped with PILOT_CHILD_REJECTED /
// CSHARP_INVALID_SEMANTIC_CANDIDATE. The C# endpoint key was endpoint:<file>:<METHOD>:<route>
// without declaration identity, and a template-less [Http*] action of a controller without a
// [Route] was claimed as the attribute route "/" although it is conventionally routed.
// Containment only: the duplicate-key validator stays strict, conventional routes are never
// claimed (ENDPOINT_CONVENTIONAL_ROUTE_UNSUPPORTED) but still block direct binding as unproven
// competitors, and every proven endpoint key names its exact selector attribute anchor.
// ASP.NET Core facts pinned here were measured on Microsoft.AspNetCore.App 9.0.20 (see
// docs/BANK-HOTFIX-015-ENDPOINT-IDENTITY-CONTAINMENT.md). Synthetic sources only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  createLanguageAdapterRegistry,
  createLanguageAnalysisContext,
  createLanguageVerifierRegistry,
  runLanguageAdapter
} from '../../packages/language-adapter-sdk/src/index.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { disposeSharedWorker, runOneShot } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import {
  createJavaScriptAdapter, createJavaScriptVerifier, createTypeScriptAdapter, createTypeScriptVerifier
} from '../../packages/javascript-typescript-adapter/src/index.js';
import { CHILD_FAILURE_CODES, createLocalWorktreeSnapshot, analyzeMultiRepoWorkspace, runMultiRepoWorkspaceContract,
  runCrossRepoOpenApiBridge, disposeSharedPilotCsharpWorker } from '../../packages/multi-repo-workspace/src/index.js';

const CONVENTIONAL = 'ENDPOINT_CONVENTIONAL_ROUTE_UNSUPPORTED';
const TEMPLATE = 'ENDPOINT_ROUTE_TEMPLATE_UNSUPPORTED';
const MULTIPLE = 'ENDPOINT_MULTIPLE_ROUTE_SELECTORS_UNSUPPORTED';
const COMMIT = '1'.repeat(40);
const temp = mkdtempSync(join(tmpdir(), 'trace-hotfix015-'));
let wrongConfirmed = 0;
after(() => {
  disposeSharedWorker();
  disposeSharedPilotCsharpWorker();
  rmSync(temp, { recursive: true, force: true });
  assert.equal(wrongConfirmed, 0, 'HOTFIX_015_WRONG_CONFIRMED must remain 0');
});

function contextFor(sources) {
  const sourceFiles = Object.keys(sources).filter(file => /\.cs$/iu.test(file)).sort((a, b) => a.localeCompare(b, 'en'));
  return createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: COMMIT, isClean: true },
    configuration: { sourceFiles },
    readSource: async file => Buffer.from(sources[file], 'utf8')
  });
}

// Producer + independent verifier (every CONFIRMED candidate carries a receipt).
async function runVerified(sources) {
  const adapter = createCsharpAdapter();
  return runLanguageAdapter({
    registry: createLanguageAdapterRegistry([adapter]),
    adapterId: adapter.descriptor.adapterId,
    context: contextFor(sources),
    verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier()]),
    verifierId: 'trace.csharp-semantic-verifier'
  });
}

// 1-based line, 0-based column of the n-th occurrence of `needle` (an attribute name or a
// method identifier), the exact Roslyn anchor of that declaration.
function anchorOf(source, needle, occurrence = 0) {
  let index = -1;
  for (let count = 0; count <= occurrence; count += 1) {
    index = source.indexOf(needle, index + 1);
    assert.ok(index >= 0, `fixture contains ${needle} #${occurrence}`);
  }
  const before = source.slice(0, index);
  return { line: before.split('\n').length, column: index - before.lastIndexOf('\n') - 1 };
}

const endpointsOf = result => result.candidates.filter(item => item.nodeKind === 'endpoint');
const routesOf = result => result.candidates.filter(item => item.relationKind === 'routes_to');
const endpointRejections = result => (result.analysisMetadata?.rejections || []).filter(item => item.kind === 'endpoint');
const byKey = (result, key) => result.candidates.find(item => item.candidateKey === key);

// Any endpoint node at an attribute the test declares unresolved, any route "/" claimed for
// a conventional action, or any routes_to whose handler differs from its selector's own
// declaration is WRONG CONFIRMED.
function countWrong(result, { unresolvedAnchors = [], handlerOfAnchor = new Map() } = {}) {
  for (const endpoint of endpointsOf(result)) {
    const at = `${endpoint.sourceAnchor.file}:${endpoint.sourceAnchor.line}:${endpoint.sourceAnchor.column}`;
    if (unresolvedAnchors.includes(at)) wrongConfirmed += 1;
  }
  for (const relation of routesOf(result)) {
    const from = byKey(result, relation.from);
    const to = byKey(result, relation.to);
    const at = `${from.sourceAnchor.file}:${from.sourceAnchor.line}:${from.sourceAnchor.column}`;
    if (handlerOfAnchor.has(at) && handlerOfAnchor.get(at) !== to.canonicalSymbol) wrongConfirmed += 1;
  }
}

function endpointClaim(file, source, anchor, method, route, key) {
  return {
    candidateKey: key ?? `endpoint:${file}:${method}:${route}:${anchor.line}:${anchor.column}`,
    candidateType: 'NODE', languageId: 'csharp', nodeKind: 'endpoint',
    name: `${method} ${route}`, canonicalSymbol: `${method} ${route}`,
    sourceAnchor: { file, line: anchor.line, column: anchor.column },
    metadata: { httpMethod: method, route }
  };
}

function routesToClaim(endpoint, callable) {
  return {
    candidateKey: `routes_to:${endpoint.candidateKey}:${callable.candidateKey}`,
    candidateType: 'RELATION', languageId: 'csharp', relationKind: 'routes_to',
    from: endpoint.candidateKey, to: callable.candidateKey,
    evidence: [{ type: 'EXACT_RELATION', verificationState: 'CONFIRMED',
      sourceAnchor: { file: endpoint.sourceAnchor.file, line: endpoint.sourceAnchor.line, column: endpoint.sourceAnchor.column }, proof: 'AST_ROUTE' }],
    endpoints: { from: endpoint, to: callable }
  };
}

const filesOf = sources => Object.entries(sources).map(([path, content]) => ({ path, content }));

// Raw engine verdict (keeps the engine reason) plus the production JS verifier verdict.
async function verdict(sources, claim) {
  const action = claim.candidateType === 'NODE' ? 'verify_node' : 'verify_relation';
  const raw = runOneShot(action, { claim, files: filesOf(sources) });
  const production = await createCsharpVerifier().verifyClaim({ claim }, contextFor(sources));
  assert.equal(production.verified, raw.verified, 'engine and production verifier agree');
  return raw;
}

async function assertRejected(sources, claim, reasonCode, label) {
  const raw = await verdict(sources, claim);
  assert.equal(raw.verified, false, label);
  if (raw.verified) wrongConfirmed += 1;
  if (reasonCode !== undefined) assert.equal(raw.reasonCode, reasonCode, label);
}

const ORIGINAL = `using Microsoft.AspNetCore.Mvc;
public class HomeController : Controller
{
    [HttpPost]
    public IActionResult A() => Ok();

    [HttpPost]
    public IActionResult B() => Ok();
}
`;

const CLASS_ROUTE = `using Microsoft.AspNetCore.Mvc;
[Route("api/home")]
public class HomeController : Controller
{
    [HttpPost]
    public IActionResult A() => Ok();

    [HttpPost]
    public IActionResult B() => Ok();
}
`;

const ACTION_TEMPLATES = `using Microsoft.AspNetCore.Mvc;
[Route("api/home")]
public class HomeController : Controller
{
    [HttpPost("a")]
    public IActionResult A() => Ok();

    [HttpPost("b")]
    public IActionResult B() => Ok();
}
`;

test('HOTFIX-015 §11 original 2-action repro: analysis completes, 0 endpoints, 2 conventional diagnostics, no POST /', async () => {
  const file = 'Web/Controllers/HomeController.cs';
  const sources = { [file]: ORIGINAL };
  const result = await runVerified(sources);
  const a = anchorOf(ORIGINAL, 'HttpPost', 0);
  const b = anchorOf(ORIGINAL, 'HttpPost', 1);
  countWrong(result, { unresolvedAnchors: [`${file}:${a.line}:${a.column}`, `${file}:${b.line}:${b.column}`] });
  assert.equal(endpointsOf(result).length, 0, 'no CONFIRMED endpoint for a conventional action');
  assert.equal(routesOf(result).length, 0, 'no routes_to for a conventional action');
  assert.equal(JSON.stringify(result.candidates).includes('POST /'), false, 'no fake POST / anywhere');
  const rejections = endpointRejections(result);
  assert.deepEqual(rejections.map(item => [item.reasonCode, item.httpMethod, item.sourceAnchor.line, item.sourceAnchor.column]),
    [[CONVENTIONAL, 'POST', a.line, a.column], [CONVENTIONAL, 'POST', b.line, b.column]]);
  // The actions themselves remain analyzed normally.
  const callables = result.candidates.filter(item => item.nodeKind === 'callable').map(item => item.canonicalSymbol).sort();
  assert.deepEqual(callables, ['HomeController.A', 'HomeController.B']);
  assert.deepEqual(rejections.map(item => byKey(result, item.from)?.canonicalSymbol), ['HomeController.A', 'HomeController.B']);
  // Deterministic: a second run produces the identical diagnostics.
  assert.deepEqual(endpointRejections(await runVerified(sources)), rejections);
});

test('HOTFIX-015 §12 class-route variant: two exact identities share POST /api/home; each routes only to its own handler', async () => {
  const file = 'Web/Controllers/HomeController.cs';
  const sources = { [file]: CLASS_ROUTE };
  const result = await runVerified(sources);
  const a = anchorOf(CLASS_ROUTE, 'HttpPost', 0);
  const b = anchorOf(CLASS_ROUTE, 'HttpPost', 1);
  const handlerOfAnchor = new Map([[`${file}:${a.line}:${a.column}`, 'HomeController.A'], [`${file}:${b.line}:${b.column}`, 'HomeController.B']]);
  countWrong(result, { handlerOfAnchor });
  const endpoints = endpointsOf(result);
  assert.deepEqual(endpoints.map(item => item.candidateKey).sort(), [
    `endpoint:${file}:POST:/api/home:${a.line}:${a.column}`, `endpoint:${file}:POST:/api/home:${b.line}:${b.column}`]);
  assert.ok(endpoints.every(item => item.name === 'POST /api/home' && item.verificationReceipt), 'both independently verified');
  assert.equal(new Set(result.candidates.map(item => item.candidateKey)).size, result.candidates.length, 'no candidateKey collision');
  const pairs = routesOf(result).map(item => [byKey(result, item.from).sourceAnchor.line, byKey(result, item.to).canonicalSymbol]).sort();
  assert.deepEqual(pairs, [[a.line, 'HomeController.A'], [b.line, 'HomeController.B']].sort());
  assert.deepEqual(endpointRejections(result), []);
});

test('HOTFIX-015 §13 action template control: POST /api/home/a and /api/home/b stay independently CONFIRMED', async () => {
  const file = 'Web/Controllers/HomeController.cs';
  const sources = { [file]: ACTION_TEMPLATES };
  const result = await runVerified(sources);
  const a = anchorOf(ACTION_TEMPLATES, 'HttpPost', 0);
  const b = anchorOf(ACTION_TEMPLATES, 'HttpPost', 1);
  countWrong(result, { handlerOfAnchor: new Map([[`${file}:${a.line}:${a.column}`, 'HomeController.A'], [`${file}:${b.line}:${b.column}`, 'HomeController.B']]) });
  assert.deepEqual(endpointsOf(result).map(item => [item.candidateKey, item.name, item.metadata.route]).sort(), [
    [`endpoint:${file}:POST:/api/home/a:${a.line}:${a.column}`, 'POST /api/home/a', '/api/home/a'],
    [`endpoint:${file}:POST:/api/home/b:${b.line}:${b.column}`, 'POST /api/home/b', '/api/home/b']]);
  assert.deepEqual(routesOf(result).map(item => [byKey(result, item.from).name, byKey(result, item.to).canonicalSymbol]).sort(),
    [['POST /api/home/a', 'HomeController.A'], ['POST /api/home/b', 'HomeController.B']]);
  assert.ok(routesOf(result).every(item => item.verificationReceipt));
});

test('HOTFIX-015 §14 absent vs explicit "" template are tracked separately (ASP.NET-measured semantics)', async () => {
  // Measured: [HttpPost] without any class template = CONVENTIONAL; [HttpPost("")] = ATTRIBUTE
  // route "" (root); under [Route("api/home")] both are "api/home"; [Route("")] + [HttpPost] = "".
  const cases = [
    { name: 'absent, no class template', source: 'using Microsoft.AspNetCore.Mvc;\npublic class AController : Controller\n{\n    [HttpPost]\n    public IActionResult E() => Ok();\n}\n',
      expected: { reason: CONVENTIONAL } },
    { name: 'explicit null constant, no class template', source: 'using Microsoft.AspNetCore.Mvc;\npublic class AController : Controller\n{\n    [HttpPost(null)]\n    public IActionResult E() => Ok();\n}\n',
      expected: { reason: TEMPLATE } },
    { name: 'explicit null constant with class template', source: 'using Microsoft.AspNetCore.Mvc;\n[Route("api/home")]\npublic class AController : Controller\n{\n    [HttpPost(null)]\n    public IActionResult E() => Ok();\n}\n',
      expected: { reason: TEMPLATE } },
    { name: 'explicit null constant with separate action template', source: 'using Microsoft.AspNetCore.Mvc;\npublic class AController : Controller\n{\n    [Route("x")][HttpPost(null)]\n    public IActionResult E() => Ok();\n}\n',
      expected: { reason: TEMPLATE, rejectedSelectors: 2 } },
    { name: 'explicit "", no class template', source: 'using Microsoft.AspNetCore.Mvc;\npublic class AController : Controller\n{\n    [HttpPost("")]\n    public IActionResult E() => Ok();\n}\n',
      expected: { route: '/' } },
    { name: 'absent, class template', source: 'using Microsoft.AspNetCore.Mvc;\n[Route("api/home")]\npublic class AController : Controller\n{\n    [HttpPost]\n    public IActionResult E() => Ok();\n}\n',
      expected: { route: '/api/home' } },
    { name: 'explicit "", class template', source: 'using Microsoft.AspNetCore.Mvc;\n[Route("api/home")]\npublic class AController : Controller\n{\n    [HttpPost("")]\n    public IActionResult E() => Ok();\n}\n',
      expected: { route: '/api/home' } },
    { name: 'absent, explicit "" class template', source: 'using Microsoft.AspNetCore.Mvc;\n[Route("")]\npublic class AController : Controller\n{\n    [HttpPost]\n    public IActionResult E() => Ok();\n}\n',
      expected: { route: '/' } }
  ];
  for (const { name, source, expected } of cases) {
    const file = 'Api/AController.cs';
    const result = await runVerified({ [file]: source });
    const anchor = anchorOf(source, 'HttpPost');
    if (expected.reason) {
      countWrong(result, { unresolvedAnchors: [`${file}:${anchor.line}:${anchor.column}`] });
      assert.equal(endpointsOf(result).length, 0, name);
      assert.deepEqual(endpointRejections(result).map(item => [item.reasonCode, item.httpMethod]).sort(),
        (expected.rejectedSelectors === 2 ? [[expected.reason, '*'], [expected.reason, 'POST']] : [[expected.reason, 'POST']]).sort(), name);
      await assertRejected({ [file]: source }, endpointClaim(file, source, anchor, 'POST', '/'), expected.reason, `${name}: forged POST /`);
    } else {
      assert.deepEqual(endpointsOf(result).map(item => item.candidateKey),
        [`endpoint:${file}:POST:${expected.route}:${anchor.line}:${anchor.column}`], name);
      assert.ok(endpointsOf(result)[0].verificationReceipt, name);
      assert.equal(routesOf(result).length, 1, name);
      assert.deepEqual(endpointRejections(result), [], name);
    }
  }
});

test('HOTFIX-015 §15 forged claims: conventional "/", wrong line/column, sibling anchor, cross-pairing, route/handler drift', async () => {
  const file = 'Web/Controllers/HomeController.cs';
  const conventional = { [file]: ORIGINAL };
  const ca = anchorOf(ORIGINAL, 'HttpPost', 0);
  // Conventional endpoint forged as POST / — new and legacy key shapes, at the attribute and at the method.
  await assertRejected(conventional, endpointClaim(file, ORIGINAL, ca, 'POST', '/'), CONVENTIONAL, 'conventional forged as POST / (exact key shape)');
  await assertRejected(conventional, endpointClaim(file, ORIGINAL, ca, 'POST', '/', `endpoint:${file}:POST:/`), CONVENTIONAL, 'legacy base key for POST /');
  await assertRejected(conventional, endpointClaim(file, ORIGINAL, anchorOf(ORIGINAL, ' A()'), 'POST', '/'), undefined, 'anchored at the method instead');
  const callableA = (await runVerified(conventional)).candidates.find(item => item.canonicalSymbol === 'HomeController.A');
  const forgedRoot = endpointClaim(file, ORIGINAL, ca, 'POST', '/');
  await assertRejected(conventional, routesToClaim(forgedRoot, callableA), CONVENTIONAL, 'routes_to from a forged conventional endpoint');

  const sources = { [file]: CLASS_ROUTE };
  const result = await runVerified(sources);
  const [epA, epB] = endpointsOf(result).sort((x, y) => x.sourceAnchor.line - y.sourceAnchor.line);
  const handlerA = result.candidates.find(item => item.canonicalSymbol === 'HomeController.A');
  const handlerB = result.candidates.find(item => item.canonicalSymbol === 'HomeController.B');
  // Genuine claims verify (control).
  assert.equal((await verdict(sources, epA)).verified, true);
  assert.equal((await verdict(sources, routesToClaim(epA, handlerA))).verified, true);
  assert.equal((await verdict(sources, routesToClaim(epB, handlerB))).verified, true);
  const at = (endpoint, line, column) => ({ ...endpoint, sourceAnchor: { ...endpoint.sourceAnchor, line, column } });
  const keyed = (endpoint, line, column) => ({ ...endpoint, candidateKey: `endpoint:${file}:POST:/api/home:${line}:${column}` });
  const { line, column } = epA.sourceAnchor;
  await assertRejected(sources, keyed(epA, line + 1, column), undefined, 'key with wrong line');
  await assertRejected(sources, keyed(epA, line, column + 1), undefined, 'key with wrong column');
  await assertRejected(sources, at(keyed(epA, line + 1, column), line + 1, column), undefined, 'key and anchor moved off the attribute');
  await assertRejected(sources, at(epA, epB.sourceAnchor.line, epB.sourceAnchor.column), undefined, 'correct route, sibling anchor, own key');
  await assertRejected(sources, { ...epA, candidateKey: `endpoint:${file}:POST:/api/home` }, undefined, 'legacy key without declaration identity');
  await assertRejected(sources, routesToClaim(epA, handlerB), undefined, 'routes_to cross-paired to sibling handler');
  await assertRejected(sources, routesToClaim(epB, handlerA), undefined, 'routes_to cross-paired the other way');
  await assertRejected(sources, { ...routesToClaim(epA, handlerA), to: handlerB.candidateKey, endpoints: { from: epA, to: handlerB } },
    undefined, 'handler changed while endpoint and relation key kept');
  const drifted = { ...epA, metadata: { httpMethod: 'POST', route: '/api/other' } };
  await assertRejected(sources, drifted, undefined, 'route changed while key kept (node)');
  await assertRejected(sources, routesToClaim(drifted, handlerA), undefined, 'route changed while key kept (routes_to)');
  const renamed = { ...epA, name: 'POST /api/other', canonicalSymbol: 'POST /api/other' };
  await assertRejected(sources, renamed, undefined, 'endpoint name changed while key kept');
  await assertRejected(sources, routesToClaim(renamed, handlerA), undefined, 'routes_to name changed while key kept');
  await assertRejected(sources, { ...epA, metadata: { httpMethod: 'GET', route: '/api/home' } }, undefined, 'method changed while key kept');
});

test('HOTFIX-015 §10 several selectors on one action, inherited/override/token templates: fail closed, never order-chosen', async () => {
  // Measured ASP.NET: [HttpGet][HttpPost] conventional GET+POST; [HttpGet("g1")][HttpGet("g2")] two
  // endpoints; [Route("y")][HttpGet("w")] two endpoints; two class [Route]s cross product;
  // inherited base [Route] applies (api/base/x); "/root" and "~/tilde" override the class
  // template; [action] is a token. [Route("x")][HttpPost] is one POST x selector.
  const file = 'Api/Mixed.cs';
  const source = `using Microsoft.AspNetCore.Mvc;
public class MixController : Controller
{
    [HttpGet][HttpPost]
    public IActionResult H() => Ok();
    [Route("x")][HttpPost]
    public IActionResult M() => Ok();
}
[Route("api/ro")]
public class RouteOnlyController : Controller
{
    [HttpGet("g1")][HttpGet("g2")]
    public IActionResult TwoGets() => Ok();
    [Route("y")][HttpGet("w")]
    public IActionResult RouteAndTemplated() => Ok();
    [Route("z")]
    public IActionResult Z() => Ok();
}
[Route("r1")][Route("r2")]
public class MultiClassController : Controller
{
    [HttpPost("m")]
    public IActionResult M() => Ok();
}
[Route("api/base")]
public abstract class RoutedBase : Controller { }
public class InheritedController : RoutedBase
{
    [HttpPost("x")]
    public IActionResult X() => Ok();
    [HttpPost]
    public IActionResult Y() => Ok();
}
[Route("api/own")]
public class OverrideController : RoutedBase
{
    [HttpPost("o")]
    public IActionResult O() => Ok();
}
[Route("api/abs")]
public class AbsController : Controller
{
    [HttpPost("/root")]
    public IActionResult R() => Ok();
    [HttpPost("~/tilde")]
    public IActionResult T() => Ok();
}
[Route("api/[controller]/[action]")]
public class TokController : Controller
{
    [HttpPost]
    public IActionResult Go() => Ok();
}
public class NoClassAbsController : Controller
{
    [HttpPost("/solo")]
    public IActionResult S() => Ok();
}
`;
  const result = await runVerified({ [file]: source });
  assert.deepEqual(endpointsOf(result).map(item => item.name).sort(),
    ['GET /api/ro/z', 'POST /api/own/o', 'POST /solo', 'POST /x'], 'only single proven selectors become endpoints');
  assert.ok(endpointsOf(result).every(item => item.verificationReceipt));
  const owner = item => byKey(result, item.from).canonicalSymbol;
  assert.deepEqual(endpointRejections(result).map(item => [owner(item), item.reasonCode, item.httpMethod]).sort(), [
    ['AbsController.R', TEMPLATE, 'POST'],
    ['AbsController.T', TEMPLATE, 'POST'],
    ['InheritedController.X', TEMPLATE, 'POST'],
    ['InheritedController.Y', TEMPLATE, 'POST'],
    ['MixController.H', MULTIPLE, 'GET'],
    ['MixController.H', MULTIPLE, 'POST'],
    ['MultiClassController.M', MULTIPLE, 'POST'],
    ['RouteOnlyController.RouteAndTemplated', MULTIPLE, '*'],
    ['RouteOnlyController.RouteAndTemplated', MULTIPLE, 'GET'],
    ['RouteOnlyController.TwoGets', MULTIPLE, 'GET'],
    ['RouteOnlyController.TwoGets', MULTIPLE, 'GET'],
    ['TokController.Go', TEMPLATE, 'POST']
  ].sort());
  // The base engine's false routes (POST /x for an inherited template, /api/abs/root) are gone,
  // and a forged claim for them is rejected with the exact reason.
  for (const [attribute, method, route, reason] of [['HttpPost("x")', 'POST', '/x', TEMPLATE], ['HttpPost("/root")', 'POST', '/api/abs/root', TEMPLATE],
    ['HttpGet("g2")', 'GET', '/api/ro/g2', MULTIPLE], ['HttpPost]\n    public IActionResult Go', 'POST', '/api/tok/[action]', TEMPLATE]]) {
    await assertRejected({ [file]: source }, endpointClaim(file, source, anchorOf(source, attribute), method, route), reason, `forged ${method} ${route}`);
  }
});

test('HOTFIX-015 unresolved base type: a [Controller] class over an unknown base never proves its route', async () => {
  const file = 'Api/Orphan.cs';
  const source = 'using Microsoft.AspNetCore.Mvc;\n[Controller]\npublic class OrphanController : MissingBase\n{\n    [HttpPost("x")]\n    public IActionResult X() => null;\n}\n';
  const result = await runVerified({ [file]: source });
  assert.equal(endpointsOf(result).length, 0);
  assert.deepEqual(endpointRejections(result).map(item => [item.reasonCode, item.httpMethod]), [[TEMPLATE, 'POST']]);
  await assertRejected({ [file]: source }, endpointClaim(file, source, anchorOf(source, 'HttpPost'), 'POST', '/x'), TEMPLATE, 'forged /x over unknown base');
});

test('HOTFIX-015 privacy: endpoint rejection is bounded structural identity only', async () => {
  const file = 'Web/Controllers/HomeController.cs';
  const result = await runVerified({ [file]: ORIGINAL.replace('=> Ok()', '=> Ok("TraceSecretMarker")') });
  for (const rejection of endpointRejections(result)) {
    assert.deepEqual(Object.keys(rejection).sort(), ['candidateType', 'from', 'httpMethod', 'kind', 'reasonCode', 'rejectionKey', 'sourceAnchor']);
    assert.deepEqual(Object.keys(rejection.sourceAnchor).sort(), ['column', 'commitHash', 'file', 'line', 'sourceSha256']);
    assert.equal(JSON.stringify(rejection).includes('TraceSecretMarker'), false);
    assert.equal(JSON.stringify(rejection).includes('IActionResult'), false, 'no source text');
    assert.equal(/route|"\/"/u.test(JSON.stringify(rejection)), false, 'no route field and no "/"');
  }
});

// ------------------------------------------------------------------ pilot transport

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
  const config = { version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(),
    languages: ['csharp', 'typescript', 'javascript'] }], contracts: [] };
  return { repo, git, config, snapshot: () => createLocalWorktreeSnapshot(config, join(workspace, `snapshot-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)) };
}

const pilotRegistries = () => ({
  adapterRegistry: createLanguageAdapterRegistry([createCsharpAdapter()]),
  verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier()])
});

const ORDERS = 'using Microsoft.AspNetCore.Mvc;\n[Route("api/orders")]\npublic class OrdersController : ControllerBase\n{\n    [HttpPost]\n    public object Create() { return 1; }\n}\n';
const CONVENTIONAL_POST = 'using Microsoft.AspNetCore.Mvc;\npublic class HomeController : Controller\n{\n    [HttpPost]\n    public IActionResult Submit() => Ok();\n}\n';
const CONVENTIONAL_GET = CONVENTIONAL_POST.replace('HttpPost', 'HttpGet');
const ORDERS_UI = 'export function Orders(){\n const save = () => fetch("/api/orders", {method: "POST"});\n return <button onClick={save}>Save</button>;\n}';

async function pilot(name, files) {
  const { git, config, snapshot } = makeRepo(name, { 'Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>', ...files });
  const statusBefore = git('status', '--porcelain=v1', '--untracked-files=all');
  const input = { config, localSnapshot: snapshot(), ...pilotRegistries() };
  const workspace = await runMultiRepoWorkspaceContract(input);
  const bridge = await runCrossRepoOpenApiBridge({ ...input, workspaceResult: workspace });
  assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), statusBefore, 'customer repository read-only');
  return { workspace, bridge, child: workspace.children.find(item => item.languageId === 'csharp').result };
}

function bindingTo(bridge, path) {
  return bridge.bindings.filter(item => item.consumer.path === path);
}

test('HOTFIX-015 §11 pilot transport: original repro completes; conventional diagnostics are unverified competitors, never "/"', async () => {
  const { child } = await pilot('pilot-original', { 'Api/Controllers/HomeController.cs': ORIGINAL });
  assert.equal(child.ir.nodes.some(node => node.kind === 'endpoint'), false);
  assert.equal(child.ir.edges.some(edge => edge.kind === 'routes_to'), false);
  assert.deepEqual(child.coverage.unverifiedByReason, { [CONVENTIONAL]: 2 });
  const records = child.unverifiedCandidates.filter(item => item.kind === 'endpoint');
  assert.equal(records.length, 2);
  for (const record of records) {
    assert.deepEqual(Object.keys(record).sort(), ['candidateKey', 'candidateType', 'from', 'kind', 'reasonCode', 'unresolvedEndpoint', 'verificationState']);
    assert.deepEqual(record.unresolvedEndpoint, { httpMethod: 'POST' }, 'method only; no route is carried');
    assert.equal(record.verificationState, 'UNVERIFIED');
  }
});

test('HOTFIX-015 §16 BLOCKING: an unresolved conventional same-method competitor blocks binding to the proven POST /api/orders', async () => {
  // Control: the proven attribute route alone binds.
  const control = await pilot('competitor-control', { 'Api/OrdersController.cs': ORDERS, 'web/Orders.jsx': ORDERS_UI });
  assert.equal(bindingTo(control.bridge, '/api/orders').length, 1, 'control binds CONFIRMED without a competitor');
  assert.equal(control.bridge.interactionGraphs[0].nodes[3].type, 'CONTROLLER');

  // Attack: add one conventional [HttpPost] action whose route is unknown. It might serve
  // POST /api/orders (custom conventional route); TRACE cannot prove it does not.
  const attack = await pilot('competitor-attack', { 'Api/OrdersController.cs': ORDERS, 'Api/HomeController.cs': CONVENTIONAL_POST, 'web/Orders.jsx': ORDERS_UI });
  assert.equal(attack.child.ir.nodes.filter(node => node.kind === 'endpoint').map(node => node.name).join(), 'POST /api/orders',
    'the proven endpoint itself stays CONFIRMED');
  const bound = bindingTo(attack.bridge, '/api/orders');
  assert.equal(bound.length, 0, 'no CONFIRMED controller binding while the competitor is unresolved');
  if (bound.length) wrongConfirmed += 1;
  const graph = attack.bridge.interactionGraphs.find(item => item.nodes[2].pathname === '/api/orders');
  assert.equal(graph.level, 'TRACE_STOPPED');
  assert.equal(graph.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
  assert.equal(graph.nodes.some(node => node.type === 'CONTROLLER'), false);
  assert.deepEqual(attack.bridge.gaps.map(item => item.reason), ['HTTP_CONTROLLER_LINK_UNVERIFIED']);
  assert.equal(JSON.stringify(attack.bridge).includes(CONVENTIONAL), false, 'internal reason stays in child diagnostics');

  // A different-method conventional action is not a competitor for POST.
  const otherMethod = await pilot('competitor-get', { 'Api/OrdersController.cs': ORDERS, 'Api/HomeController.cs': CONVENTIONAL_GET, 'web/Orders.jsx': ORDERS_UI });
  assert.equal(bindingTo(otherMethod.bridge, '/api/orders').length, 1, 'GET conventional action does not block POST');

  // A verb-less [Route] competitor whose template is unresolved competes with every method.
  const anyVerb = await pilot('competitor-any', { 'Api/OrdersController.cs': ORDERS, 'web/Orders.jsx': ORDERS_UI,
    'Api/AnyController.cs': 'using Microsoft.AspNetCore.Mvc;\n[Route("api/abs")]\npublic class AnyController : Controller\n{\n    [Route("~/anything")]\n    public IActionResult Any() => Ok();\n}\n' });
  assert.equal(anyVerb.child.unverifiedCandidates.find(item => item.unresolvedEndpoint)?.unresolvedEndpoint.httpMethod, '*');
  assert.equal(bindingTo(anyVerb.bridge, '/api/orders').length, 0, 'verb-less unresolved competitor blocks POST');
});

test('HOTFIX-015 §9 same proven route, two handlers: both endpoints exist, direct binding fails closed (no first-wins)', async () => {
  const sameFile = await pilot('same-route-one-file', { 'Api/HomeController.cs': CLASS_ROUTE, 'web/Home.jsx': ORDERS_UI.replaceAll('/api/orders', '/api/home') });
  assert.equal(sameFile.child.ir.nodes.filter(node => node.kind === 'endpoint' && node.name === 'POST /api/home').length, 2);
  assert.equal(sameFile.child.ir.edges.filter(edge => edge.kind === 'routes_to').length, 2);
  assert.equal(bindingTo(sameFile.bridge, '/api/home').length, 0);
  const second = 'using Microsoft.AspNetCore.Mvc;\n[Route("api/home")]\npublic class OtherController : Controller\n{\n    [HttpPost]\n    public IActionResult C() => Ok();\n}\n';
  const twoFiles = await pilot('same-route-two-files', { 'Api/OrdersController.cs': ORDERS.replace('api/orders', 'api/home'),
    'Api/OtherController.cs': second, 'web/Home.jsx': ORDERS_UI.replaceAll('/api/orders', '/api/home') });
  assert.equal(twoFiles.child.ir.nodes.filter(node => node.kind === 'endpoint' && node.name === 'POST /api/home').length, 2);
  const bound = bindingTo(twoFiles.bridge, '/api/home');
  assert.equal(bound.length, 0, 'ambiguous provider choice never binds');
  if (bound.length) wrongConfirmed += 1;
  assert.equal(twoFiles.bridge.interactionGraphs[0].stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
});

test('HOTFIX-015 duplicate candidateKey validator stays strict (no dedupe, no first/last-wins)', async () => {
  const { config, snapshot } = makeRepo('duplicate-validator', { 'Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>', 'Api/OrdersController.cs': ORDERS });
  const real = createCsharpAdapter();
  // An adapter that re-emits one genuine endpoint candidate: the exact pre-HOTFIX-015 failure shape.
  const duplicating = { descriptor: real.descriptor, async analyze(context) {
    const raw = await real.analyze(context);
    const endpoint = raw.candidates.find(item => item.nodeKind === 'endpoint');
    return { ...raw, candidates: [...raw.candidates, { ...endpoint }] };
  } };
  await assert.rejects(analyzeMultiRepoWorkspace({ config, localSnapshot: snapshot(),
    adapterRegistry: createLanguageAdapterRegistry([duplicating]), verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier()]) }),
  error => error.code === 'PILOT_CHILD_REJECTED' && error.details?.innerCode === CHILD_FAILURE_CODES.INVALID_CANDIDATE);
  // An endpoint rejection without a valid selector method is an integrity failure, not a silent competitor loss.
  const methodless = { descriptor: real.descriptor, async analyze(context) {
    const raw = await real.analyze(context);
    const rejection = { rejectionKey: 'rejected:NODE:endpoint:x:ENDPOINT_CONVENTIONAL_ROUTE_UNSUPPORTED:0', candidateType: 'NODE', kind: 'endpoint',
      from: 'x', reasonCode: CONVENTIONAL, httpMethod: null, sourceAnchor: raw.candidates[0].evidence[0].sourceAnchor };
    return { ...raw, metadata: { rejections: [...raw.metadata.rejections, rejection] } };
  } };
  await assert.rejects(analyzeMultiRepoWorkspace({ config, localSnapshot: snapshot(),
    adapterRegistry: createLanguageAdapterRegistry([methodless]), verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier()]) }),
  error => error.code === 'PILOT_CHILD_REJECTED' && error.details?.innerCode === CHILD_FAILURE_CODES.INVALID_CANDIDATE);
});

test('HOTFIX-015 clean-commit SDK path and OpenAPI path: the same unresolved competitor blocks binding', async () => {
  const adapterRegistry = createLanguageAdapterRegistry([createJavaScriptAdapter(), createTypeScriptAdapter(), createCsharpAdapter()]);
  const verifierRegistry = createLanguageVerifierRegistry([createJavaScriptVerifier(), createTypeScriptVerifier(), createCsharpVerifier()]);
  const ui = 'export function Orders(){\n  const save = () => fetch(\'/api/orders\', { method: \'POST\' });\n  return <button onClick={save}>Save</button>;\n}\n';
  const openapi = JSON.stringify({ openapi: '3.0.0', info: { title: 'Orders', version: '1' }, paths: { '/api/orders': { post: {} } } });
  for (const withCompetitor of [false, true]) {
    const files = { 'src/App.tsx': ui, 'Api/OrdersController.cs': ORDERS, 'openapi.json': openapi,
      ...(withCompetitor ? { 'Api/HomeController.cs': CONVENTIONAL_POST } : {}) };
    const { git } = makeRepo(`clean-${withCompetitor}`, files);
    const root = join(temp, `clean-${withCompetitor}`);
    const repositories = [{ repoId: 'mono', role: 'frontend', root, expectedCommit: git('rev-parse', 'HEAD').trim(), languages: ['typescript', 'csharp'] }];
    const direct = { version: 1, repositories, contracts: [] };
    const result = await analyzeMultiRepoWorkspace({ config: direct, adapterRegistry, verifierRegistry });
    const bridge = await runCrossRepoOpenApiBridge({ workspaceResult: result, config: direct, adapterRegistry, verifierRegistry });
    assert.equal(bridge.bindings.length, withCompetitor ? 0 : 1, `clean-commit direct, competitor=${withCompetitor}`);
    if (withCompetitor && bridge.bindings.length) wrongConfirmed += 1;
    const contract = { version: 1, repositories, contracts: [{ contractId: 'orders', repoId: 'mono', file: 'openapi.json' }] };
    const contractResult = await analyzeMultiRepoWorkspace({ config: contract, adapterRegistry, verifierRegistry });
    const contractBridge = await runCrossRepoOpenApiBridge({ workspaceResult: contractResult, config: contract, adapterRegistry, verifierRegistry });
    assert.equal(contractBridge.bindings.length, withCompetitor ? 0 : 1, `OpenAPI contract, competitor=${withCompetitor}`);
    if (withCompetitor) {
      if (contractBridge.bindings.length) wrongConfirmed += 1;
      assert.deepEqual(contractBridge.gaps.map(item => item.reason), ['PROVIDER_CANDIDATE_UNVERIFIED']);
    }
  }
});
