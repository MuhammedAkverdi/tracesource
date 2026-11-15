// HOTFIX015-B1-F01: unresolved providers compete within the proven direct-source
// repository boundary. Unknown identities remain competitors. Synthetic sources only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, sep } from 'node:path';
import { createLanguageAdapterRegistry, createLanguageVerifierRegistry } from '../../packages/language-adapter-sdk/src/index.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { createJavaScriptAdapter, createJavaScriptVerifier, createTypeScriptAdapter, createTypeScriptVerifier } from '../../packages/javascript-typescript-adapter/src/index.js';
import { createLocalWorktreeSnapshot, analyzeMultiRepoWorkspace, runCrossRepoOpenApiBridge,
  disposeSharedPilotCsharpWorker } from '../../packages/multi-repo-workspace/src/index.js';

const temp = mkdtempSync(join(tmpdir(), 'trace-hotfix015-scope-'));
let wrongConfirmed = 0;
after(() => {
  disposeSharedWorker();
  disposeSharedPilotCsharpWorker();
  assert.ok(resolve(temp).startsWith(`${resolve(tmpdir())}${sep}`));
  rmSync(temp, { recursive: true, force: true });
  console.log(`HOTFIX015_F01_WRONG_CONFIRMED=${wrongConfirmed}`);
  assert.equal(wrongConfirmed, 0);
});

const ORDERS = 'using Microsoft.AspNetCore.Mvc;\n[Route("api/orders")]\npublic class OrdersController : ControllerBase\n{\n    [HttpPost]\n    public object Create() { return 1; }\n}\n';
const UI = 'export function Orders(){\n const save = () => fetch("/api/orders", {method: "POST"});\n return <button onClick={save}>Save</button>;\n}';
const POST = 'using Microsoft.AspNetCore.Mvc;\npublic class ConventionalController : Controller\n{\n    [HttpPost]\n    public IActionResult Submit() => Ok();\n}\n';
const UNKNOWN = 'using Microsoft.AspNetCore.Mvc;\n[Route("api/abs")]\npublic class ConventionalController : Controller\n{\n    [Route("~/anything")]\n    public IActionResult Submit() => Ok();\n}\n';

function makeRepo(name, files) {
  const root = join(temp, name);
  mkdirSync(root);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
  });
  git('init', '-q');
  git('config', 'user.name', 'TRACE Synthetic');
  git('config', 'user.email', 'trace@example.invalid');
  git('config', 'core.autocrlf', 'false');
  for (const [file, content] of Object.entries({ 'Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>', ...files })) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  git('add', '.');
  git('commit', '-q', '-m', 'synthetic scope fixture');
  return { root, git, head: git('rev-parse', 'HEAD').trim() };
}

async function scenario(name, { location = 'other', unresolved = POST, method = 'POST', sdk = false } = {}) {
  const mono = makeRepo(`${name}-mono`, {
    'Api/OrdersController.cs': ORDERS.replace('HttpPost', method === 'GET' ? 'HttpGet' : 'HttpPost'),
    'src/Orders.tsx': UI.replace('"POST"', `"${method}"`),
    ...(location === 'mono' ? { 'Api/ConventionalController.cs': unresolved } : {})
  });
  const other = makeRepo(`${name}-other`, {
    ...(location === 'other' ? { 'Api/ConventionalController.cs': unresolved } : { 'Api/Empty.cs': 'public class Empty {}' })
  });
  const config = { version: 1, contracts: [], repositories: [
    { repoId: 'mono', role: 'frontend', root: mono.root, expectedCommit: mono.head, languages: ['csharp', 'typescript'] },
    { repoId: 'other', role: 'api', root: other.root, expectedCommit: other.head, languages: ['csharp'] }
  ] };
  const registries = {
    adapterRegistry: createLanguageAdapterRegistry([createCsharpAdapter(), createJavaScriptAdapter(), createTypeScriptAdapter()]),
    verifierRegistry: createLanguageVerifierRegistry([createCsharpVerifier(), createJavaScriptVerifier(), createTypeScriptVerifier()])
  };
  const before = [mono, other].map(repo => ({ head: repo.git('rev-parse', 'HEAD'), status: repo.git('status', '--porcelain=v1'), index: readFileSync(join(repo.root, '.git/index')) }));
  const input = { config, ...registries, ...(sdk ? {} : { localSnapshot: createLocalWorktreeSnapshot(config, join(temp, `${name}-snapshot.json`)) }) };
  const workspace = await analyzeMultiRepoWorkspace(input);
  const bridge = await runCrossRepoOpenApiBridge({ ...input, workspaceResult: workspace });
  for (const [index, repo] of [mono, other].entries()) {
    assert.equal(repo.git('rev-parse', 'HEAD'), before[index].head);
    assert.equal(repo.git('status', '--porcelain=v1'), before[index].status);
    assert.deepEqual(readFileSync(join(repo.root, '.git/index')), before[index].index, 'customer index unchanged');
  }
  return { input, workspace, bridge };
}

function expectBinding(bridge, expected) {
  wrongConfirmed += Math.max(0, bridge.bindings.length - expected);
  assert.equal(bridge.bindings.length, expected);
  assert.deepEqual(bridge.contracts, []);
  const graph = bridge.interactionGraphs[0];
  assert.ok(graph, 'real frontend consumer produces an interaction graph');
  assert.equal(graph.nodes.some(node => node.type === 'CONTROLLER'), expected === 1);
  if (expected) {
    const binding = bridge.bindings[0];
    assert.equal(binding.verificationState, 'CONFIRMED');
    assert.equal(binding.consumer.repoId, 'mono');
    assert.equal(binding.provider.repoId, 'mono');
    assert.equal(binding.proof.kind, 'SAME_REPO_VERIFIED_SOURCE_ROUTE');
    assert.equal(binding.provider.routeTemplate, '/api/orders');
    assert.ok(graph.edges.find(edge => edge.type === 'BINDS_SOURCE_ROUTE').verificationReceipt);
    assert.equal(graph.stopReason, 'DOWNSTREAM_SOURCE_LINK_UNVERIFIED');
  } else {
    assert.equal(bridge.state, 'TRACE_STOPPED');
    assert.equal(graph.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
    assert.deepEqual(bridge.gaps.map(gap => gap.reason), ['HTTP_CONTROLLER_LINK_UNVERIFIED']);
  }
}

let unrelated;
test('HOTFIX015-F01 unrelated unresolved POST does not block a proven local POST binding', async () => {
  unrelated = await scenario('unrelated-post');
  const child = unrelated.workspace.children.find(child => child.repoId === 'other' && child.languageId === 'csharp');
  assert.deepEqual(child.result.unverifiedCandidates.filter(item => item.unresolvedEndpoint).map(item => item.unresolvedEndpoint), [{ httpMethod: 'POST' }]);
  assert.equal(child.result.ir.nodes.some(node => node.kind === 'endpoint'), false);
  expectBinding(unrelated.bridge, 1);
});

test('HOTFIX015-F01 moving the same unresolved POST into the binding repository blocks', async () => {
  expectBinding((await scenario('same-post', { location: 'mono' })).bridge, 0);
});

test('HOTFIX015-F01 local unresolved GET does not block POST', async () => {
  expectBinding((await scenario('same-get', { location: 'mono', unresolved: POST.replace('HttpPost', 'HttpGet') })).bridge, 1);
});

for (const method of ['POST', 'GET']) {
  test(`HOTFIX015-F01 local unknown verb blocks ${method}`, async () => {
    const result = await scenario(`same-unknown-${method}`, { location: 'mono', unresolved: UNKNOWN, method });
    const child = result.workspace.children.find(child => child.repoId === 'mono' && child.languageId === 'csharp');
    assert.deepEqual(child.result.unverifiedCandidates.filter(item => item.unresolvedEndpoint).map(item => item.unresolvedEndpoint), [{ httpMethod: '*' }]);
    expectBinding(result.bridge, 0);
  });
}

// Exercise the internal derivation boundary on genuine verified inputs, then corrupt
// only repository identity. Load the complete unchanged production module with an
// extra test-only export; dependencies, source reads and graph derivation are real.
// The public wrapper independently rejects these forged workspaces before derivation.
const bridgeUrl = new URL('../../packages/multi-repo-workspace/src/contract-bridge.js', import.meta.url);
const bridgeSource = readFileSync(bridgeUrl, 'utf8').replace(/from '(\.[^']+)'/gu,
  (_, specifier) => `from '${new URL(specifier, bridgeUrl).href}'`);
const { directSourceBridge } = await import(`data:text/javascript;base64,${Buffer.from(`${bridgeSource}\nexport { directSourceBridge };`).toString('base64')}`);

test('HOTFIX015-F01 absent, malformed or unrecognized competitor repository identity blocks', async () => {
  // The first test may be red on predecessor bytes but still leaves this genuine workspace available.
  assert.ok(unrelated);
  for (const repoId of [undefined, null, '', ' ', 7, {}, 'unconfigured']) {
    const workspace = structuredClone(unrelated.workspace);
    const child = workspace.children.find(child => child.repoId === 'other' && child.languageId === 'csharp');
    if (repoId === undefined) delete child.repoId;
    else child.repoId = repoId;
    expectBinding(directSourceBridge(workspace, unrelated.input.config), 0);
    await assert.rejects(runCrossRepoOpenApiBridge({ ...unrelated.input, workspaceResult: workspace }));
  }
});

test('HOTFIX015-F01 clean-commit SDK direct path excludes the unrelated unresolved POST too', async () => {
  expectBinding((await scenario('sdk-unrelated-post', { sdk: true })).bridge, 1);
});
