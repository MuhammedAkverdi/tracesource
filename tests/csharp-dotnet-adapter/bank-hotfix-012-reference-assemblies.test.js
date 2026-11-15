import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createLanguageAdapterRegistry,
  createLanguageAnalysisContext,
  createLanguageVerifierRegistry,
  runLanguageAdapter
} from '../../packages/language-adapter-sdk/src/index.js';
import {
  CSHARP_ERROR_CODES,
  createCsharpAdapter,
  createCsharpVerifier,
  disposeSharedWorker
} from '../../packages/csharp-dotnet-adapter/src/index.js';
import { getEngineExecutablePath, locateAspNetCoreMetadataDir } from '../../packages/csharp-dotnet-adapter/src/compiler.js';
import {
  comparePackVersions,
  locateDotnetSdk,
  selectAspNetCoreReferencePack
} from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { CsharpEngineWorker, getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { getPilotEngineExecutablePath } from '../../packages/multi-repo-workspace/pilot-csharp/compiler.js';

// BANK HOTFIX-012: Roslyn must bind against one coherent compile-time universe
// (.NET reference pack + matching ASP.NET Core reference pack), never the runtime
// System.Private.CoreLib mixed with reference assemblies (CS0518/CS0616 -> GET /).

const COMMIT = 'c'.repeat(40);
const sha256 = data => createHash('sha256').update(data).digest('hex');
const adapterRegistry = createLanguageAdapterRegistry([createCsharpAdapter()]);
const verifierRegistry = createLanguageVerifierRegistry([createCsharpVerifier()]);
let wrongConfirmed = 0;

after(() => disposeSharedWorker());

function context(sources) {
  const files = Object.keys(sources).sort((a, b) => a.localeCompare(b, 'en'));
  return createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: COMMIT, isClean: true },
    configuration: { sourceFiles: files },
    readSource: async file => Buffer.from(sources[file], 'utf8')
  });
}

async function analyze(sources) {
  const result = await runLanguageAdapter({
    registry: adapterRegistry, adapterId: 'trace.csharp-adapter', context: context(sources),
    verifierRegistry, verifierId: 'trace.csharp-semantic-verifier'
  });
  return {
    endpoints: result.candidates.filter(candidate => candidate.nodeKind === 'endpoint'),
    routes: result.candidates.filter(candidate => candidate.relationKind === 'routes_to')
  };
}

const accountsController = [
  'using Microsoft.AspNetCore.Mvc;',
  'namespace Bank.Api.Controllers {',
  '    [ApiController]',
  '    [Route("api/[controller]")]',
  '    public class AccountsController : ControllerBase {',
  '        [HttpGet("{id}")]',
  '        public IActionResult Get(int id) { return Ok(id); }',
  '    }',
  '}'
].join('\n');

test('A-D. ApiController + Route + HttpGet bind semantically to GET /api/accounts/{id}', async () => {
  const { endpoints, routes } = await analyze({ 'Controllers/AccountsController.cs': accountsController });
  assert.equal(endpoints.length, 1);
  // B: "api/accounts" exists only through the bound [Route] constructor argument.
  // C: "{id}" exists only through the bound [HttpGet] constructor argument.
  assert.equal(endpoints[0].name, 'GET /api/accounts/{id}');
  assert.equal(endpoints[0].metadata.httpMethod, 'GET');
  assert.equal(endpoints[0].metadata.route, '/api/accounts/{id}');
  assert.equal(endpoints[0].verificationState, 'CONFIRMED');
  assert.ok(endpoints[0].verificationReceipt, 'independent verifier re-proved the endpoint');
  assert.equal(routes.length, 1);
  assert.equal(routes[0].verificationState, 'CONFIRMED');
  assert.ok(routes[0].to.includes('Get'));
});

test('E. multiple HTTP methods resolve with their bound route arguments', async () => {
  const source = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace Bank.Api.Controllers {',
    '    [ApiController]',
    '    [Route("api/transfers")]',
    '    public class TransfersController : ControllerBase {',
    '        [HttpGet] public string List() => "";',
    '        [HttpPost("create")] public string Create() => "";',
    '        [HttpPut("{id}")] public string Update(int id) => "";',
    '        [HttpDelete("{id}")] public string Delete(int id) => "";',
    '        [HttpPatch("{id}/status")] public string Patch(int id) => "";',
    '    }',
    '}'
  ].join('\n');
  const { endpoints, routes } = await analyze({ 'Controllers/TransfersController.cs': source });
  assert.deepEqual(endpoints.map(endpoint => endpoint.name).sort(), [
    'DELETE /api/transfers/{id}', 'GET /api/transfers', 'PATCH /api/transfers/{id}/status',
    'POST /api/transfers/create', 'PUT /api/transfers/{id}'
  ]);
  assert.ok(endpoints.every(endpoint => endpoint.verificationState === 'CONFIRMED'));
  assert.equal(routes.length, 5);
});

test('F. genuine [Controller] marker resolves its route', async () => {
  const source = [
    'using Microsoft.AspNetCore.Mvc;',
    '[Controller]',
    '[Route("api/explicit")]',
    'public class ExplicitEndpoint {',
    '    [HttpGet("{id}")]',
    '    public string Read(int id) { return "ok"; }',
    '}'
  ].join('\n');
  const { endpoints, routes } = await analyze({ 'Controllers/ExplicitEndpoint.cs': source });
  assert.deepEqual(endpoints.map(endpoint => endpoint.name), ['GET /api/explicit/{id}']);
  assert.equal(endpoints[0].verificationState, 'CONFIRMED');
  assert.equal(routes.length, 1);
});

test('G. genuine [NonAction] stays excluded now that attributes bind', async () => {
  const source = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace Bank.Api.Controllers {',
    '    [Route("api/mixed")]',
    '    public class MixedController : ControllerBase {',
    '        [HttpGet("valid")] public string Valid() => "";',
    '        [HttpGet("excluded")] [NonAction] public string Excluded() => "";',
    '    }',
    '}'
  ].join('\n');
  const { endpoints, routes } = await analyze({ 'Controllers/MixedController.cs': source });
  assert.deepEqual(endpoints.map(endpoint => endpoint.name), ['GET /api/mixed/valid']);
  assert.equal(routes.length, 1);
  assert.ok(!routes[0].to.includes('Excluded'));
});

test('H. source-defined lookalike attributes gain no framework authority', async () => {
  // Wholly fake MVC surface, even in the genuine namespace, beside the real pack.
  const fakeSurface = [
    'namespace Microsoft.AspNetCore.Mvc {',
    '    public class ApiControllerAttribute : System.Attribute {}',
    '    public class RouteAttribute : System.Attribute { public RouteAttribute(string template) {} }',
    '    public class HttpGetAttribute : System.Attribute { public HttpGetAttribute(string template = null) {} }',
    '    public class ControllerBase {}',
    '}',
    'namespace Bank.Fake {',
    '    using Microsoft.AspNetCore.Mvc;',
    '    [ApiController]',
    '    [Route("api/[controller]")]',
    '    public class AccountsController : ControllerBase {',
    '        [HttpGet("{id}")] public string Get(int id) => "";',
    '    }',
    '}'
  ].join('\n');
  const fake = await analyze({ 'Controllers/FakeAccounts.cs': fakeSurface });
  assert.equal(fake.endpoints.length, 0);
  assert.equal(fake.routes.length, 0);
  wrongConfirmed += fake.endpoints.filter(endpoint => endpoint.verificationState === 'CONFIRMED').length;

  // A user-defined RouteAttribute on a genuine controller cannot contribute a prefix.
  const lookalikeRoute = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace Bank.Custom {',
    '    public class RouteAttribute : System.Attribute { public RouteAttribute(string template) {} }',
    '    [Bank.Custom.Route("api/forged")]',
    '    public class LedgerController : ControllerBase {',
    '        [HttpGet("entries")] public string Entries() => "";',
    '    }',
    '}'
  ].join('\n');
  const partial = await analyze({ 'Controllers/LedgerController.cs': lookalikeRoute });
  assert.deepEqual(partial.endpoints.map(endpoint => endpoint.name), ['GET /entries']);
  assert.ok(!partial.endpoints.some(endpoint => endpoint.name.includes('forged')));
  wrongConfirmed += partial.endpoints.filter(endpoint => endpoint.name.includes('forged')).length;
});

test('K/L. selected compile set is reference-pack only and the valid fixture has no CS0518/CS0616', async () => {
  const model = await getSharedWorker().send('reference_model', {
    files: [{ path: 'Controllers/AccountsController.cs', content: accountsController }]
  });
  assert.equal(model.status, 'COHERENT');
  assert.match(model.corlibAssembly, /^System\.Runtime\//u);
  assert.equal(model.corlibIsReferenceAssembly, true);
  assert.equal(model.aspNetCoreReferencePack, true);
  assert.ok(model.frameworkReferences.some(identity => identity.startsWith('Microsoft.AspNetCore.Mvc.Core/')));
  assert.ok(!model.frameworkReferences.some(identity => identity.startsWith('System.Private.CoreLib/')));
  const names = model.frameworkReferences.map(identity => identity.split('/')[0].toLowerCase());
  assert.equal(new Set(names).size, names.length, 'no duplicate assembly identity');
  assert.deepEqual(model.frameworkReferences, [...model.frameworkReferences].sort(), 'deterministic order');
  assert.deepEqual(model.sourceErrorDiagnostics, {});
  // Privacy: identities only, never machine-local paths.
  assert.equal(/[A-Za-z]:\\|\/Users\/|Program Files|\.nuget/iu.test(JSON.stringify(model)), false);

  // The diagnostics channel is live: a genuine source error is reported.
  const broken = await getSharedWorker().send('reference_model', {
    files: [{ path: 'Broken.cs', content: 'public class Broken { MissingType value; }' }]
  });
  assert.deepEqual(broken.sourceErrorDiagnostics, { CS0246: 1 });
});

function runEngine(env, request, executable = getEngineExecutablePath()) {
  const output = execFileSync(executable, [], {
    input: `${JSON.stringify(request)}\nexit\n`, encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, ...env }
  });
  return output.split(/\r?\n/u).map(line => line.trim()).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
}

function sharedRuntimeDir(name) {
  const listing = execFileSync('dotnet', ['--list-runtimes'], { encoding: 'utf8', windowsHide: true });
  const [, version, root] = new RegExp(`^${name.replace(/\./gu, '\\.')} (9\\.\\d+\\.\\d+) \\[([^\\]]+)\\]`, 'mu').exec(listing) || [];
  return version ? join(root, version) : null;
}

test('I. missing or runtime-mixed reference packs fail closed with an explicit reason', async (t) => {
  const toolchain = locateDotnetSdk();
  const empty = mkdtempSync(join(tmpdir(), 'trace-hotfix012-empty-'));
  const analyzeRequest = { id: 1, action: 'analyze', files: [{ path: 'Controllers/AccountsController.cs', content: accountsController }] };
  try {
    await t.test('no .NET reference pack', () => {
      const [response] = runEngine({ FACADE_DIR: empty, TRACE_ASPNETCORE_METADATA_DIR: '' }, analyzeRequest);
      assert.equal(response.status, 'error');
      assert.match(response.error, /ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: NETCORE_REFERENCE_PACK_MISSING/u);
      assert.equal(response.result, undefined);
    });
    await t.test('ASP.NET Core metadata directory without the MVC reference assembly', () => {
      const [response] = runEngine({ FACADE_DIR: toolchain.facadeDir, TRACE_ASPNETCORE_METADATA_DIR: empty }, analyzeRequest);
      assert.equal(response.status, 'error');
      assert.match(response.error, /ASPNETCORE_REFERENCE_PACK_MISSING/u);
    });
    await t.test('verification requests also fail closed', () => {
      const request = { id: 2, action: 'verify_node', files: analyzeRequest.files, claim: {
        candidateKey: 'endpoint:Controllers/AccountsController.cs:GET:/api/accounts/{id}', nodeKind: 'endpoint',
        name: 'GET /api/accounts/{id}', sourceAnchor: { file: 'Controllers/AccountsController.cs', line: 6, column: 9 },
        metadata: { httpMethod: 'GET', route: '/api/accounts/{id}' } } };
      const [response] = runEngine({ FACADE_DIR: empty }, request);
      assert.equal(response.status, 'error');
      assert.match(response.error, /ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: NETCORE_REFERENCE_PACK_MISSING/u);
    });
    const runtimeCoreLib = sharedRuntimeDir('Microsoft.NETCore.App');
    await t.test('the exact baseline defect (runtime System.Private.CoreLib beside the .NET reference pack) is refused', { skip: !runtimeCoreLib && 'no .NET 9 shared runtime' }, () => {
      const mixed = join(empty, 'corelib-mix');
      mkdirSync(mixed);
      for (const name of readdirSync(toolchain.facadeDir).filter(file => file.endsWith('.dll'))) copyFileSync(join(toolchain.facadeDir, name), join(mixed, name));
      copyFileSync(join(runtimeCoreLib, 'System.Private.CoreLib.dll'), join(mixed, 'System.Private.CoreLib.dll'));
      const [response] = runEngine({ FACADE_DIR: mixed, TRACE_ASPNETCORE_METADATA_DIR: toolchain.aspNetCoreReferenceDir }, analyzeRequest);
      assert.equal(response.status, 'error');
      assert.match(response.error, /ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: REFERENCE_DIAGNOSTICS_CS0518/u);
    });
    const runtimeAspNetCore = sharedRuntimeDir('Microsoft.AspNetCore.App');
    await t.test('managed ASP.NET Core implementation assemblies cannot stand in for the reference pack', { skip: !runtimeAspNetCore && 'no ASP.NET Core 9 shared runtime' }, () => {
      const implementation = join(empty, 'aspnetcore-implementation');
      mkdirSync(implementation);
      for (const name of readdirSync(runtimeAspNetCore).filter(file => /^Microsoft\..*\.dll$/u.test(file))) {
        copyFileSync(join(runtimeAspNetCore, name), join(implementation, name));
      }
      const [response] = runEngine({ FACADE_DIR: toolchain.facadeDir, TRACE_ASPNETCORE_METADATA_DIR: implementation }, analyzeRequest);
      assert.equal(response.status, 'error');
      assert.match(response.error, /ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: ASPNETCORE_REFERENCE_PACK_INCOHERENT/u);
    });
    const runtimeCore = sharedRuntimeDir('Microsoft.NETCore.App');
    await t.test('shared runtime (System.Private.CoreLib) is refused as the compile universe', { skip: !runtimeCore && 'no .NET 9 shared runtime' }, () => {
      const [response] = runEngine({ FACADE_DIR: runtimeCore, TRACE_ASPNETCORE_METADATA_DIR: '' }, analyzeRequest);
      assert.equal(response.status, 'error');
      assert.match(response.error, /ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: (RUNTIME_CORELIB_REFERENCED|CORLIB_NOT_REFERENCE_ASSEMBLY|REFERENCE_DIAGNOSTICS_)/u);
    });
    const runtimeAsp = sharedRuntimeDir('Microsoft.AspNetCore.App');
    await t.test('shared ASP.NET Core implementation assemblies are refused beside the reference pack', { skip: !runtimeAsp && 'no ASP.NET Core 9 shared runtime' }, () => {
      const [response] = runEngine({ FACADE_DIR: toolchain.facadeDir, TRACE_ASPNETCORE_METADATA_DIR: runtimeAsp }, analyzeRequest);
      assert.equal(response.status, 'error');
      assert.match(response.error, /ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: /u);
    });
    await t.test('the coherent pair analyzes the fixture', () => {
      const [response] = runEngine({ FACADE_DIR: toolchain.facadeDir, TRACE_ASPNETCORE_METADATA_DIR: toolchain.aspNetCoreReferenceDir }, analyzeRequest);
      assert.equal(response.status, 'ok');
      assert.ok(response.result.nodes.some(node => node.nodeKind === 'endpoint' && node.name === 'GET /api/accounts/{id}'));
    });
  } finally { rmSync(empty, { recursive: true, force: true }); }
});

test('I/K. pilot HTTP-consumer engine uses the same coherent universe and fails closed without it', async (t) => {
  const toolchain = locateDotnetSdk();
  const pilotEngine = getPilotEngineExecutablePath();
  const scratch = mkdtempSync(join(tmpdir(), 'trace-hotfix012-pilot-'));
  const request = { id: 1, action: 'analyze_pilot_evidence', files: [
    { path: 'Client.cs', content: 'using System.Net.Http; using System.Threading.Tasks; public class Client { readonly HttpClient h; public Client(HttpClient value){h=value;} public Task<HttpResponseMessage> Run(){return h.GetAsync("/api/accounts");}}' },
    { path: 'Account.cs', content: '[System.ComponentModel.DataAnnotations.Schema.Table("BankAccounts")] public class Account { public int Id { get; set; } }' },
    { path: 'Fake.cs', content: 'namespace Fake.Schema { public class TableAttribute : System.Attribute { public TableAttribute(string value){} } } [Fake.Schema.Table("Forged")] public class Forged {}' }
  ] };
  const run = ({ FACADE_DIR }) => runEngine({ FACADE_DIR, TRACE_FACADE_DIR: FACADE_DIR }, request, pilotEngine);
  try {
    await t.test('coherent .NET reference pack binds HttpClient and genuine [Table] only', () => {
      const [response] = run({ FACADE_DIR: toolchain.facadeDir });
      assert.equal(response.status, 'ok');
      const kinds = response.result.evidence.map(item => item.kind).sort();
      assert.deepEqual(kinds, ['EFCORE_TABLE_MAPPING', 'HTTP_CONSUMER']);
      assert.ok(!JSON.stringify(response.result).includes('Forged'));
    });
    await t.test('missing .NET reference pack', () => {
      const [response] = run({ FACADE_DIR: scratch });
      assert.equal(response.status, 'error');
      assert.match(response.error, /ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: NETCORE_REFERENCE_PACK_MISSING/u);
    });
    const runtimeCoreLib = sharedRuntimeDir('Microsoft.NETCore.App');
    await t.test('runtime System.Private.CoreLib beside the reference pack', { skip: !runtimeCoreLib && 'no .NET 9 shared runtime' }, () => {
      const mixed = join(scratch, 'corelib-mix');
      mkdirSync(mixed);
      for (const name of readdirSync(toolchain.facadeDir).filter(file => file.endsWith('.dll'))) copyFileSync(join(toolchain.facadeDir, name), join(mixed, name));
      copyFileSync(join(runtimeCoreLib, 'System.Private.CoreLib.dll'), join(mixed, 'System.Private.CoreLib.dll'));
      const [response] = run({ FACADE_DIR: mixed });
      assert.equal(response.status, 'error');
      assert.match(response.error, /ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: REFERENCE_DIAGNOSTICS_CS0518/u);
    });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('I. worker maps the engine reference-set failure to its own deterministic code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-hotfix012-child-'));
  const child = join(dir, 'child.js');
  writeFileSync(child, [
    'console.log("READY");',
    'require("readline").createInterface({ input: process.stdin }).on("line", line => {',
    '  if (line === "exit") process.exit(0);',
    '  const request = JSON.parse(line);',
    '  console.log(JSON.stringify({ id: request.id, status: "error",',
    '    error: "InvalidOperationException: ERR_CSHARP_REFERENCE_SET_UNAVAILABLE: NETCORE_REFERENCE_PACK_MISSING" }));',
    '});'
  ].join('\n'));
  const worker = new CsharpEngineWorker(process.execPath, { args: [child], startupTimeout: 5000, metadataDiscovery: 'none' });
  try {
    await assert.rejects(worker.analyze([]), error => error.code === CSHARP_ERROR_CODES.REFERENCE_SET_UNAVAILABLE &&
      error.state === 'TRACE_STOPPED');
  } finally {
    worker.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

function fakeDotnet({ netCore, aspNetCore }) {
  const dir = mkdtempSync(join(tmpdir(), 'trace-hotfix012-packs-'));
  const dotnet = join(dir, 'dotnet');
  const sdkDir = join(dotnet, 'sdk', '9.0.318');
  mkdirSync(join(sdkDir, 'Roslyn', 'bincore'), { recursive: true });
  for (const name of ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll']) writeFileSync(join(sdkDir, 'Roslyn', 'bincore', name), name);
  writeFileSync(join(sdkDir, 'Newtonsoft.Json.dll'), 'json');
  for (const [version, tfm] of netCore) {
    mkdirSync(join(dotnet, 'packs', 'Microsoft.NETCore.App.Ref', version, 'ref', tfm), { recursive: true });
  }
  for (const [version, tfm] of aspNetCore) {
    const ref = join(dotnet, 'packs', 'Microsoft.AspNetCore.App.Ref', version, 'ref', tfm);
    mkdirSync(ref, { recursive: true });
    writeFileSync(join(ref, 'Microsoft.AspNetCore.Mvc.Core.dll'), 'ref');
  }
  const run = (_command, args) => args[0] === '--list-sdks' ? `9.0.318 [${join(dotnet, 'sdk')}]\n`
    : `Microsoft.NETCore.App 9.0.1 [${join(dotnet, 'shared', 'Microsoft.NETCore.App')}]\n`;
  return { dir, dotnet, toolchain: () => locateDotnetSdk({ run }) };
}

test('J. reference-pack selection is semantic, deterministic and TFM-coherent', () => {
  assert.ok(comparePackVersions('9.0.10', '9.0.9') > 0, '9.0.10 is newer than 9.0.9 (not string order)');
  assert.ok(comparePackVersions('9.0.10', '9.0.10-rc.2') > 0, 'release outranks prerelease');
  assert.ok(comparePackVersions('9.0.10-rc.10', '9.0.10-rc.2') > 0, 'numeric prerelease identifiers');
  assert.equal(comparePackVersions('9.0.20', '9.0.20'), 0);

  const netCore = [['9.0.9', 'net9.0'], ['9.0.10', 'net9.0'], ['9.0.2', 'net9.0'], ['8.0.20', 'net8.0']];
  const layouts = [
    // Exact .NET ref-pack version wins when present.
    { aspNetCore: [['9.0.9', 'net9.0'], ['9.0.10', 'net9.0'], ['9.0.11', 'net9.0'], ['9.1.0', 'net9.0'], ['10.0.0', 'net10.0']], expected: '9.0.10' },
    // Otherwise the semantically highest same-MAJOR.MINOR pack with ref/<tfm>.
    { aspNetCore: [['9.0.3', 'net9.0'], ['9.0.12', 'net9.0'], ['9.0.13', 'net8.0'], ['9.1.5', 'net9.0']], expected: '9.0.12' },
    // No compatible ASP.NET Core pack: absent, never a different TFM or runtime.
    { aspNetCore: [['8.0.20', 'net8.0'], ['10.0.0', 'net10.0']], expected: null }
  ];
  for (const layout of layouts) {
    const fixture = fakeDotnet({ netCore, aspNetCore: layout.aspNetCore });
    try {
      const first = fixture.toolchain();
      assert.equal(first.referencePackVersion, '9.0.10', '9.0.10 beats 9.0.9 and 9.0.2 semantically');
      assert.equal(first.targetFramework, 'net9.0');
      assert.equal(first.aspNetCoreReferencePackVersion, layout.expected);
      assert.equal(first.aspNetCoreReferenceDir, layout.expected &&
        join(fixture.dotnet, 'packs', 'Microsoft.AspNetCore.App.Ref', layout.expected, 'ref', 'net9.0'));
      assert.deepEqual(fixture.toolchain(), first, 'repeated selection is identical');
    } finally { rmSync(fixture.dir, { recursive: true, force: true }); }
  }
  assert.equal(selectAspNetCoreReferencePack(join(tmpdir(), 'trace-hotfix012-missing-root'), '9.0.20', 'net9.0'), null);
  assert.equal(selectAspNetCoreReferencePack(tmpdir(), 'not-a-version', 'net9.0'), null);
});

test('J. the real toolchain pairs .NET and ASP.NET Core reference packs of one TFM', () => {
  const toolchain = locateDotnetSdk();
  const major = toolchain.targetFramework.replace(/^net|\.0$/gu, '');
  assert.ok(toolchain.referencePackVersion.startsWith(`${major}.`));
  assert.ok(toolchain.aspNetCoreReferencePackVersion.startsWith(`${major}.`));
  assert.match(toolchain.facadeDir, /Microsoft\.NETCore\.App\.Ref/u);
  assert.match(toolchain.aspNetCoreReferenceDir, /Microsoft\.AspNetCore\.App\.Ref/u);
  assert.equal(locateAspNetCoreMetadataDir(), toolchain.aspNetCoreReferenceDir);
});

test('HOTFIX-012 invariant: WRONG CONFIRMED = 0', () => {
  assert.equal(wrongConfirmed, 0);
});
