import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  LanguageAdapterError,
  createLanguageAdapterRegistry,
  createLanguageAnalysisContext,
  createLanguageVerifierRegistry,
  runLanguageAdapter,
  runLanguageAdapterContract,
  validateLanguageAdapterDescriptor,
  validateLanguageVerifierDescriptor,
  verifyLanguageAdapterResult
} from '../../packages/language-adapter-sdk/src/index.js';
import {
  CSHARP_ADAPTER_DESCRIPTOR,
  CSHARP_VERIFIER_DESCRIPTOR,
  createCsharpAdapter,
  createCsharpVerifier,
  CSHARP_ERROR_CODES,
  disposeSharedWorker
} from '../../packages/csharp-dotnet-adapter/src/index.js';

const COMMIT = 'c'.repeat(40);

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b, 'en'));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function createContext(sources, overrides = {}) {
  const fileKeys = Object.keys(sources).sort((a, b) => a.localeCompare(b, 'en'));
  return createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: COMMIT, isClean: true },
    configuration: { sourceFiles: fileKeys },
    readSource: async (file) => {
      const b = sources[file];
      if (b === undefined) throw new Error('File not found in test context: ' + file);
      return typeof b === 'string' ? Buffer.from(b, 'utf8') : Buffer.from(b);
    },
    ...overrides
  });
}

test('TRACE-028 Descriptors and Registries Contract', async (t) => {
  await t.test('1. C# adapter and verifier descriptors conform to SDK specification', () => {
    const ad = validateLanguageAdapterDescriptor(CSHARP_ADAPTER_DESCRIPTOR);
    assert.equal(ad.adapterId, 'trace.csharp-adapter');
    assert.equal(ad.languageId, 'csharp');
    assert.deepEqual(ad.sourceExtensions, ['.cs']);

    const vd = validateLanguageVerifierDescriptor(CSHARP_VERIFIER_DESCRIPTOR);
    assert.equal(vd.verifierId, 'trace.csharp-semantic-verifier');
    assert.equal(vd.languageId, 'csharp');
    assert.ok(vd.nodeKinds.includes('module'));
    assert.ok(vd.nodeKinds.includes('type'));
    assert.ok(vd.nodeKinds.includes('callable'));
    assert.ok(vd.nodeKinds.includes('member'));
    assert.ok(vd.nodeKinds.includes('endpoint'));
    assert.ok(vd.relationKinds.includes('contains'));
    assert.ok(vd.relationKinds.includes('routes_to'));
    assert.ok(vd.relationKinds.includes('calls'));
  });

  await t.test('2. Registries can register C# adapter and verifier with single-language authority', () => {
    const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
    const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);
    assert.equal(adapterReg.list().length, 1);
    assert.equal(verifierReg.list().length, 1);
    assert.equal(adapterReg.findByLanguage('csharp').descriptor.adapterId, 'trace.csharp-adapter');
    assert.equal(verifierReg.findByLanguage('csharp').descriptor.verifierId, 'trace.csharp-semantic-verifier');
  });
});

test('TRACE-028 C# Language Integration', async (t) => {
  const serviceCs = [
    'namespace Bank.Services {',
    '    public class AccountService {',
    '        public string GetAccount(int id) {',
    '            return "ACC_" + id;',
    '        }',
    '        public string GetAccount(string code) {',
    '            return "ACC_STR_" + code;',
    '        }',
    '    }',
    '}'
  ].join('\n');

  const controllerCs = [
    'using Microsoft.AspNetCore.Mvc;',
    'using Bank.Services;',
    '',
    'namespace Bank.Controllers {',
    '    [ApiController]',
    '    [Route("api/[controller]")]',
    '    public class AccountsController : ControllerBase {',
    '        private readonly AccountService _service;',
    '',
    '        public AccountsController(AccountService service) {',
    '            _service = service;',
    '        }',
    '',
    '        [HttpGet("{id}")]',
    '        public string GetById(int id) {',
    '            return _service.GetAccount(id);',
    '        }',
    '    }',
    '}'
  ].join('\n');

  const sources = {
    'Services/AccountService.cs': serviceCs,
    'Controllers/AccountsController.cs': controllerCs
  };

  const context = createContext(sources);
  const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);

  await t.test('1. C# adapter extracts modules, types, callables, members, and endpoints', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    assert.ok(result.candidates.some(c => c.nodeKind === 'module' && c.name === 'Services/AccountService.cs'));
    assert.ok(result.candidates.some(c => c.nodeKind === 'module' && c.name === 'Controllers/AccountsController.cs'));
    assert.ok(result.candidates.some(c => c.nodeKind === 'type' && c.name === 'AccountService'));
    assert.ok(result.candidates.some(c => c.nodeKind === 'type' && c.name === 'AccountsController'));
    assert.ok(result.candidates.some(c => c.nodeKind === 'member' && c.name === '_service'));
    assert.ok(result.candidates.some(c => c.nodeKind === 'callable' && c.name === 'GetAccount'));
    assert.ok(result.candidates.some(c => c.nodeKind === 'callable' && c.name === 'GetById'));
    assert.ok(result.candidates.some(c => c.nodeKind === 'endpoint' && c.metadata?.route === '/api/accounts/{id}'));

    const routeRel = result.candidates.find(c => c.relationKind === 'routes_to');
    assert.ok(routeRel, 'Must establish routes_to relation');
    assert.ok(routeRel.verificationReceipt, 'Must have verification receipt for routes_to');

    const callRel = result.candidates.find(c => c.relationKind === 'calls');
    assert.ok(callRel, 'Must establish calls relation');
    assert.ok(callRel.verificationReceipt, 'Must have verification receipt for calls');
  });

  await t.test('2. Deep result verification succeeds on C# adapter result', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    const verified = await verifyLanguageAdapterResult(result, {
      registry: adapterReg,
      context,
      verifierRegistry: verifierReg
    });
    assert.equal(verified.valid, true);
    assert.equal(verified.candidateCount, result.candidates.length);
  });

  await t.test('3. Contract harness passes with byte-identical determinism and WRONG CONFIRMED = 0', async () => {
    const contract = await runLanguageAdapterContract({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(contract.pass, true);
    assert.equal(contract.deterministic, true);
    assert.equal(contract.wrongConfirmed, 0);
  });
});

test('TRACE-028 ASP.NET Core & DI Resolution', async (t) => {
  const code = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace App.Controllers {',
    '    [ApiController]',
    '    [Route("api/orders")]',
    '    public class OrdersController : ControllerBase {',
    '        [HttpGet]',
    '        public string List() { return "all"; }',
    '        [HttpPost("create")]',
    '        public string Create() { return "created"; }',
    '        [HttpPut("{id}")]',
    '        public string Update(int id) { return "updated"; }',
    '        [HttpDelete("{id}")]',
    '        public string Delete(int id) { return "deleted"; }',
    '    }',
    '}'
  ].join('\n');

  const sources = { 'Controllers/OrdersController.cs': code };
  const context = createContext(sources);
  const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);

  await t.test('1. Extracts multiple HTTP methods and route compositions', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    assert.equal(endpoints.length, 4);
    assert.ok(endpoints.some(e => e.metadata.httpMethod === 'GET' && e.metadata.route === '/api/orders'));
    assert.ok(endpoints.some(e => e.metadata.httpMethod === 'POST' && e.metadata.route === '/api/orders/create'));
    assert.ok(endpoints.some(e => e.metadata.httpMethod === 'PUT' && e.metadata.route === '/api/orders/{id}'));
    assert.ok(endpoints.some(e => e.metadata.httpMethod === 'DELETE' && e.metadata.route === '/api/orders/{id}'));
  });

  await t.test('2. Interface call does not fabricate concrete class edge', async () => {
    const ifaceCode = [
      'namespace App.Services {',
      '    public interface IPaymentGateway {',
      '        void Charge(int amount);',
      '    }',
      '    public class StripeGateway : IPaymentGateway {',
      '        public void Charge(int amount) {}',
      '    }',
      '    public class PaypalGateway : IPaymentGateway {',
      '        public void Charge(int amount) {}',
      '    }',
      '    public class CheckoutService {',
      '        private readonly IPaymentGateway _gw;',
      '        public CheckoutService(IPaymentGateway gw) { _gw = gw; }',
      '        public void Checkout(int amt) { _gw.Charge(amt); }',
      '    }',
      '}'
    ].join('\n');

    const ifaceCtx = createContext({ 'Services/Payment.cs': ifaceCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ifaceCtx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    const calls = result.candidates.filter(c => c.relationKind === 'calls');
    // Must NOT link to StripeGateway or PaypalGateway concrete implementations
    for (const call of calls) {
      assert.doesNotMatch(call.to, /StripeGateway/u, 'Cannot invent concrete StripeGateway implementation');
      assert.doesNotMatch(call.to, /PaypalGateway/u, 'Cannot invent concrete PaypalGateway implementation');
    }
  });
});

test('TRACE-028 Unicode Paths, Turkish Characters, Spaces & Determinism', async (t) => {
  const serviceCode = [
    'namespace Banka.Hizmetler {',
    '    public class FaturaServisi {',
    '        public void Onayla(int faturaNo) {}',
    '    }',
    '}'
  ].join('\n');

  const controllerCode = [
    'using Banka.Hizmetler;',
    'namespace Banka.Kontrolcüler {',
    '    public class FaturaKontrolcüsü {',
    '        private readonly FaturaServisi _servis;',
    '        public FaturaKontrolcüsü(FaturaServisi servis) { _servis = servis; }',
    '        public void IslemYap(int no) { _servis.Onayla(no); }',
    '    }',
    '}'
  ].join('\n');

  const sources = {
    'Hizmetler/Ödeme ve Fatura/FaturaServisi.cs': serviceCode,
    'Kontrolcüler/Türkçe Dizin/FaturaKontrolcüsü.cs': controllerCode
  };

  const context = createContext(sources);
  const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);

  await t.test('1. Turkish paths and spaces are safely slugified in candidate keys while preserving exact source anchors', async () => {
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    for (const c of result.candidates) {
      assert.match(c.candidateKey, /^[a-zA-Z0-9][a-zA-Z0-9._:/#-]{0,255}$/u, `Invalid candidate key: ${c.candidateKey}`);
      if (c.sourceAnchor) {
        assert.ok(sources[c.sourceAnchor.file] !== undefined, `Preserved file path must exist: ${c.sourceAnchor.file}`);
      }
    }
  });

  await t.test('2. Deterministic repeated execution yields byte-identical resultSha256', async () => {
    const resA = await runLanguageAdapter({ registry: adapterReg, adapterId: 'trace.csharp-adapter', context, verifierRegistry: verifierReg, verifierId: 'trace.csharp-semantic-verifier' });
    const resB = await runLanguageAdapter({ registry: adapterReg, adapterId: 'trace.csharp-adapter', context, verifierRegistry: verifierReg, verifierId: 'trace.csharp-semantic-verifier' });
    assert.equal(resA.resultSha256, resB.resultSha256);
  });

  await t.test('3. Privacy: Result envelope contains zero credentials or secrets', async () => {
    const res = await runLanguageAdapter({ registry: adapterReg, adapterId: 'trace.csharp-adapter', context, verifierRegistry: verifierReg, verifierId: 'trace.csharp-semantic-verifier' });
    const serialized = JSON.stringify(res).toLowerCase();
    assert.doesNotMatch(serialized, /password|secret|bearer|private_key|api_key/u);
  });
});

test('TRACE-028 Negative Software Correctness Tests (WRONG CONFIRMED = 0)', async (t) => {
  const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);
  let unsupportedSemanticConfirmedCount = 0;

  await t.test('1. Harmless source: Nonexistent symbol with valid file SHA is rejected by verifier', async () => {
    const harmlessSource = 'public class Harmless { public int Value = 1; }\n';
    const ctx = createContext({ 'src/Harmless.cs': harmlessSource });
    const verifier = verifierReg.get('trace.csharp-semantic-verifier');

    const fakeClaim = {
      candidateKey: 'callable:src/Harmless.cs:Harmless.Nonexistent',
      candidateType: 'NODE',
      languageId: 'csharp',
      nodeKind: 'callable',
      name: 'Nonexistent',
      canonicalSymbol: 'Harmless.Nonexistent',
      sourceAnchor: {
        file: 'src/Harmless.cs',
        line: 1,
        column: 0,
        sourceSha256: sha256(Buffer.from(harmlessSource, 'utf8')),
        commitHash: COMMIT
      }
    };

    const decision = await verifier.verifyClaim({ claim: fakeClaim }, ctx);
    assert.equal(decision.verified, false);
    assert.equal(decision.evidence, null);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('2. Wrong source coordinates are rejected by verifier', async () => {
    const source = 'public class MyService { public void Action() {} }\n';
    const ctx = createContext({ 'src/MyService.cs': source });
    const verifier = verifierReg.get('trace.csharp-semantic-verifier');

    const wrongCoordClaim = {
      candidateKey: 'callable:src/MyService.cs:MyService.Action',
      candidateType: 'NODE',
      languageId: 'csharp',
      nodeKind: 'callable',
      name: 'Action',
      canonicalSymbol: 'MyService.Action',
      sourceAnchor: {
        file: 'src/MyService.cs',
        line: 99,
        column: 99,
        sourceSha256: sha256(Buffer.from(source, 'utf8')),
        commitHash: COMMIT
      }
    };

    const decision = await verifier.verifyClaim({ claim: wrongCoordClaim }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('3. Nonexistent call relation is rejected by verifier', async () => {
    const source = 'public class Svc { public void Caller() {} public void Callee() {} }\n';
    const ctx = createContext({ 'src/Svc.cs': source });
    const verifier = verifierReg.get('trace.csharp-semantic-verifier');

    const fakeCallClaim = {
      candidateKey: 'calls:Svc.Caller:Svc.Callee',
      candidateType: 'RELATION',
      languageId: 'csharp',
      relationKind: 'calls',
      from: 'caller',
      to: 'callee',
      endpoints: {
        from: {
          nodeKind: 'callable',
          sourceAnchor: { file: 'src/Svc.cs', line: 1, column: 31, sourceSha256: sha256(Buffer.from(source, 'utf8')), commitHash: COMMIT }
        },
        to: {
          nodeKind: 'callable',
          name: 'Callee',
          canonicalSymbol: 'Svc.Callee',
          sourceAnchor: { file: 'src/Svc.cs', line: 1, column: 55, sourceSha256: sha256(Buffer.from(source, 'utf8')), commitHash: COMMIT }
        }
      }
    };

    const decision = await verifier.verifyClaim({ claim: fakeCallClaim }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('4. Locally declared RouteAttribute is rejected as ASP.NET Core endpoint', async () => {
    const fakeRouteSource = [
      'namespace FakeMvc {',
      '    public class RouteAttribute : System.Attribute {',
      '        public RouteAttribute(string template) {}',
      '    }',
      '    public class HttpGetAttribute : System.Attribute {',
      '        public HttpGetAttribute(string template) {}',
      '    }',
      '}',
      'namespace UserApp {',
      '    using FakeMvc;',
      '    [Route("api/fake")]',
      '    public class FakeController {',
      '        [HttpGet("data")]',
      '        public string GetData() { return "fake"; }',
      '    }',
      '}'
    ].join('\n');

    const ctx = createContext({ 'Controllers/FakeController.cs': fakeRouteSource });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    assert.equal(endpoints.length, 0, 'Must NOT create endpoint from locally declared RouteAttribute');
  });

  await t.test('5. Dynamic dispatch fails closed and does not produce CONFIRMED call edge', async () => {
    const dynamicSource = [
      'public class DynamicCaller {',
      '    public void InvokeDynamic(dynamic target) {',
      '        target.Execute();',
      '    }',
      '}'
    ].join('\n');

    const ctx = createContext({ 'Services/DynamicCaller.cs': dynamicSource });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    const calls = result.candidates.filter(c => c.relationKind === 'calls');
    assert.equal(calls.length, 0, 'Dynamic invocation must fail closed');
  });

  await t.test('6. Reflection MethodInfo.Invoke fails closed and does not produce CONFIRMED call edge', async () => {
    const reflSource = [
      'using System.Reflection;',
      'public class ReflectionCaller {',
      '    public void InvokeReflection(MethodInfo mi, object target) {',
      '        mi.Invoke(target, null);',
      '    }',
      '}'
    ].join('\n');

    const ctx = createContext({ 'Services/ReflectionCaller.cs': reflSource });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    const calls = result.candidates.filter(c => c.relationKind === 'calls');
    assert.equal(calls.length, 0, 'Reflection MethodInfo.Invoke must fail closed');
  });

  await t.test('7. Verifier language mismatch fails closed', async () => {
    const ctx = createContext({ 'src/A.cs': 'public class A {}' });
    await assert.rejects(async () => {
      await runLanguageAdapter({
        registry: adapterReg,
        adapterId: 'trace.csharp-adapter',
        context: ctx,
        verifierRegistry: verifierReg,
        verifierId: 'nonexistent.csharp-verifier'
      });
    }, (err) => {
      assert.ok(err.code === 'ERR_ADAPTER_VERIFIER_UNKNOWN' || err.code === 'ERR_ADAPTER_VERIFIER_MISMATCH');
      return true;
    });
  });

  await t.test('8. Result candidate tampering with repaired outer hash fails deep verification', async () => {
    const src = 'public class ValidClass { public void ValidMethod() {} }\n';
    const ctx = createContext({ 'src/ValidClass.cs': src });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    const tamperedCandidates = result.candidates.map(c => {
      if (c.candidateKey.includes('ValidMethod')) {
        return { ...c, name: 'ForgedMethod', canonicalSymbol: 'ValidClass.ForgedMethod' };
      }
      return c;
    });

    const tamperedPayload = { ...result, candidates: tamperedCandidates };
    const hashPayload = { ...tamperedPayload };
    delete hashPayload.resultSha256;
    const newHash = sha256(JSON.stringify(hashPayload));
    const tamperedResult = { ...tamperedPayload, resultSha256: newHash };

    await assert.rejects(async () => {
      await verifyLanguageAdapterResult(tamperedResult, {
        registry: adapterReg,
        context: ctx,
        verifierRegistry: verifierReg
      });
    });
  });

  await t.test('9. Verified unsupportedSemanticConfirmedCount remains strictly 0', () => {
    assert.equal(unsupportedSemanticConfirmedCount, 0, 'WRONG CONFIRMED must strictly be 0');
  });
});

test('TRACE-028 Adversarial Correction Matrix (Cases A through R)', async (t) => {
  const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);
  const verifier = verifierReg.get('trace.csharp-semantic-verifier');
  let unsupportedSemanticConfirmedCount = 0;

  // A. Same-file wrong class containment
  await t.test('A. Same-file wrong class containment is rejected', async () => {
    const code = [
      'public class Alpha {',
      '    public void AlphaMethod() {}',
      '}',
      'public class Beta {',
      '    public void BetaMethod() {}',
      '}'
    ].join('\n');
    const ctx = createContext({ 'src/TwoClasses.cs': code });

    const fakeContainsClaim = {
      candidateKey: 'contains:Alpha:BetaMethod',
      candidateType: 'RELATION',
      languageId: 'csharp',
      relationKind: 'contains',
      from: 'type:Alpha',
      to: 'callable:BetaMethod',
      endpoints: {
        from: {
          nodeKind: 'type',
          sourceAnchor: { file: 'src/TwoClasses.cs', line: 1, column: 13, sourceSha256: sha256(Buffer.from(code, 'utf8')), commitHash: COMMIT }
        },
        to: {
          nodeKind: 'callable',
          sourceAnchor: { file: 'src/TwoClasses.cs', line: 5, column: 16, sourceSha256: sha256(Buffer.from(code, 'utf8')), commitHash: COMMIT }
        }
      }
    };

    const res = await verifier.verifyClaim({ claim: fakeContainsClaim }, ctx);
    assert.equal(res.verified, false, 'Alpha cannot contain BetaMethod');
    if (res.verified) unsupportedSemanticConfirmedCount++;
  });

  // B. Overload confusion
  await t.test('B. Overload confusion is rejected', async () => {
    const code = [
      'public class Svc {',
      '    public void Process(int id) {}',
      '    public void Process(string code) {}',
      '    public void Run() {',
      '        Process(42);',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'src/Svc.cs': code });

    // Try to verify that Run() calls Process(string) instead of Process(int)
    const fakeOverloadClaim = {
      candidateKey: 'calls:Run:ProcessString',
      candidateType: 'RELATION',
      languageId: 'csharp',
      relationKind: 'calls',
      from: 'callable:Run',
      to: 'callable:ProcessString',
      endpoints: {
        from: {
          nodeKind: 'callable',
          sourceAnchor: { file: 'src/Svc.cs', line: 4, column: 16, sourceSha256: sha256(Buffer.from(code, 'utf8')), commitHash: COMMIT }
        },
        to: {
          nodeKind: 'callable',
          name: 'Process',
          canonicalSymbol: 'Svc.Process(string)', // wrong overload claimed
          sourceAnchor: { file: 'src/Svc.cs', line: 3, column: 16, sourceSha256: sha256(Buffer.from(code, 'utf8')), commitHash: COMMIT }
        }
      }
    };

    const res = await verifier.verifyClaim({ claim: fakeOverloadClaim }, ctx);
    assert.equal(res.verified, false, 'Overload confusion must fail verification');
    if (res.verified) unsupportedSemanticConfirmedCount++;
  });

  // C. Source changed after candidate extraction
  await t.test('C. Source changed after candidate extraction fails source SHA check', async () => {
    const originalCode = 'public class Original { public void Run() {} }\n';
    const modifiedCode = 'public class Original { public void Run() { /* changed */ } }\n';
    const ctx = createContext({ 'src/Original.cs': modifiedCode }); // context has modified bytes

    const claimWithOriginalSha = {
      candidateKey: 'callable:src/Original.cs:Original.Run',
      candidateType: 'NODE',
      languageId: 'csharp',
      nodeKind: 'callable',
      name: 'Run',
      canonicalSymbol: 'Original.Run',
      sourceAnchor: {
        file: 'src/Original.cs',
        line: 1,
        column: 36,
        sourceSha256: sha256(Buffer.from(originalCode, 'utf8')), // stale SHA
        commitHash: COMMIT
      }
    };

    const res = await verifier.verifyClaim({ claim: claimWithOriginalSha }, ctx);
    assert.equal(res.verified, false, 'Mismatched SHA-256 must be rejected');
    if (res.verified) unsupportedSemanticConfirmedCount++;
  });

  // D. Absolute path in configuration rejected
  await t.test('D. Absolute path in configuration is rejected', async () => {
    const absPath = process.platform === 'win32' ? 'C:/abs/path.cs' : '/abs/path.cs';
    const ctx = createContext({ [absPath]: 'public class Abs {}' });
    await assert.rejects(async () => {
      await runLanguageAdapter({
        registry: adapterReg,
        adapterId: 'trace.csharp-adapter',
        context: ctx,
        verifierRegistry: verifierReg,
        verifierId: 'trace.csharp-semantic-verifier'
      });
    }, (err) => {
      assert.ok(err.code === 'ERR_CSHARP_CONFIG_UNSUPPORTED' || err.code === 'ERR_ADAPTER_PATH_INVALID');
      return true;
    });
  });

  // E. Path traversal in configuration rejected
  await t.test('E. Path traversal in configuration is rejected', async () => {
    const ctx = createContext({ '../outside.cs': 'public class Out {}' });
    await assert.rejects(async () => {
      await runLanguageAdapter({
        registry: adapterReg,
        adapterId: 'trace.csharp-adapter',
        context: ctx,
        verifierRegistry: verifierReg,
        verifierId: 'trace.csharp-semantic-verifier'
      });
    }, (err) => {
      assert.ok(err.code === 'ERR_CSHARP_CONFIG_UNSUPPORTED' || err.code === 'ERR_ADAPTER_PATH_INVALID');
      return true;
    });
  });

  await t.test('F. Strict invariant check: WRONG CONFIRMED = 0', () => {
    assert.equal(unsupportedSemanticConfirmedCount, 0, 'WRONG CONFIRMED must strictly remain 0');
  });
});

test('TRACE-028A Correction v2 Framework Metadata Provenance Matrix', async (t) => {
  const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);
  let unsupportedSemanticConfirmedCount = 0;

  const fakeTypes = [
    'RouteAttribute',
    'HttpGetAttribute',
    'HttpPostAttribute',
    'ApiControllerAttribute',
    'ControllerBase'
  ];

  for (const fakeType of fakeTypes) {
    await t.test(`source-defined Microsoft.AspNetCore.Mvc.${fakeType} is not framework provenance`, async () => {
      const constructor = fakeType === 'RouteAttribute' || fakeType.startsWith('Http')
        ? `public ${fakeType}(string value = null) {}` : '';
      const base = fakeType === 'ControllerBase' ? '' : ' : System.Attribute';
      const code = [
        'namespace Microsoft.AspNetCore.Mvc {',
        `  public class ${fakeType}${base} { ${constructor} }`,
        '}',
        'namespace Customer {',
        '  using Microsoft.AspNetCore.Mvc;',
        fakeType === 'ControllerBase' ? '  public class FakeController : ControllerBase { public void Get() {} }'
          : fakeType === 'ApiControllerAttribute' ? '  [ApiController] public class FakeController { public void Get() {} }'
            : fakeType === 'RouteAttribute' ? '  [Route("api/fake")] public class FakeController { public void Get() {} }'
              : `  public class FakeController { [${fakeType.replace(/Attribute$/u, '')}("fake")] public void Get() {} }`,
        '}'
      ].join('\n');
      const result = await runLanguageAdapter({
        registry: adapterReg,
        adapterId: 'trace.csharp-adapter',
        context: createContext({ [`Fake/${fakeType}.cs`]: code }),
        verifierRegistry: verifierReg,
        verifierId: 'trace.csharp-semantic-verifier'
      });
      const unsupported = result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint' || candidate.relationKind === 'routes_to');
      assert.equal(unsupported.length, 0);
      unsupportedSemanticConfirmedCount += unsupported.filter((candidate) => candidate.verificationState === 'CONFIRMED').length;
    });
  }

  await t.test('combined convincing source-defined MVC surface produces zero endpoint authority', async () => {
    const code = [
      'namespace Microsoft.AspNetCore.Mvc {',
      '  public class ControllerBase {}',
      '  public class ApiControllerAttribute : System.Attribute {}',
      '  public class RouteAttribute : System.Attribute { public RouteAttribute(string value) {} }',
      '  public class HttpGetAttribute : System.Attribute { public HttpGetAttribute(string value = null) {} }',
      '  public class HttpPostAttribute : System.Attribute { public HttpPostAttribute(string value = null) {} }',
      '}',
      'namespace Customer {',
      '  using Microsoft.AspNetCore.Mvc;',
      '  [ApiController, Route("api/fake")] public class FakeController : ControllerBase {',
      '    [HttpGet("read")] public string Read() { return "fake"; }',
      '    [HttpPost("write")] public string Write() { return "fake"; }',
      '  }',
      '}'
    ].join('\n');
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: createContext({ 'Fake/ConvincingMvc.cs': code }),
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const unsupported = result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint' || candidate.relationKind === 'routes_to');
    assert.equal(unsupported.length, 0);
    unsupportedSemanticConfirmedCount += unsupported.filter((candidate) => candidate.verificationState === 'CONFIRMED').length;
  });

  await t.test('framework provenance matrix keeps WRONG CONFIRMED at zero', () => {
    assert.equal(unsupportedSemanticConfirmedCount, 0);
  });
});

test('TRACE-028A Correction v2 Exact Calls Source Anchor Matrix', async (t) => {
  const code = [
    'public class CallMatrix {',
    '  public void Target(int value) {}',
    '  public void Target(string value) {}',
    '  public void Other() {}',
    '  public void Caller() {',
    '    Target(1);',
    '    int unrelated = 0;',
    '    Other();',
    '    Target(2);',
    '    Target(3); Target(4);',
    '  }',
    '}'
  ].join('\n');
  const sources = { 'src/CallMatrix.cs': code };
  const context = createContext(sources);
  const adapter = createCsharpAdapter();
  const verifier = createCsharpVerifier();
  const adapterReg = createLanguageAdapterRegistry([adapter]);
  const verifierReg = createLanguageVerifierRegistry([verifier]);
  const result = await runLanguageAdapter({ registry: adapterReg, adapterId: 'trace.csharp-adapter', context, verifierRegistry: verifierReg, verifierId: 'trace.csharp-semantic-verifier' });
  const nodes = new Map(result.candidates.filter((candidate) => candidate.candidateType === 'NODE').map((candidate) => [candidate.candidateKey, candidate]));
  const calls = result.candidates.filter((candidate) => candidate.relationKind === 'calls');
  const callAt = (line, column = null) => calls.find((candidate) => candidate.evidence[0].sourceAnchor.line === line
    && (column === null || candidate.evidence[0].sourceAnchor.column === column));
  const endpointIdentity = (node) => ({
    candidateKey: node.candidateKey,
    languageId: node.languageId,
    nodeKind: node.nodeKind,
    name: node.name,
    canonicalSymbol: node.canonicalSymbol,
    sourceAnchor: node.sourceAnchor
  });
  const claimFor = (relation) => ({
    candidateKey: relation.candidateKey,
    candidateType: relation.candidateType,
    languageId: relation.languageId,
    relationKind: relation.relationKind,
    from: relation.from,
    to: relation.to,
    assertedVerificationState: relation.assertedVerificationState,
    evidence: structuredClone(relation.evidence),
    metadata: relation.metadata,
    endpoints: {
      from: endpointIdentity(nodes.get(relation.from)),
      to: endpointIdentity(nodes.get(relation.to))
    }
  });
  const verify = (claim) => verifier.verifyClaim({ claim }, context);
  const first = callAt(6);
  const other = callAt(8);
  const second = callAt(9);
  const sameLineCalls = calls.filter((candidate) => candidate.evidence[0].sourceAnchor.line === 10)
    .sort((a, b) => a.evidence[0].sourceAnchor.column - b.evidence[0].sourceAnchor.column);

  await t.test('A. correct caller, target, and invocation anchor passes', async () => {
    assert.equal((await verify(claimFor(first))).verified, true);
  });
  await t.test('B. caller declaration anchor rejects', async () => {
    const claim = claimFor(first);
    claim.evidence[0].sourceAnchor = structuredClone(claim.endpoints.from.sourceAnchor);
    assert.equal((await verify(claim)).verified, false);
  });
  await t.test('C/H. unrelated statement rejects although target exists elsewhere', async () => {
    const claim = claimFor(first);
    Object.assign(claim.evidence[0].sourceAnchor, { line: 7, column: 4 });
    assert.equal((await verify(claim)).verified, false);
  });
  await t.test('D. neighbouring invocation of another target rejects', async () => {
    const claim = claimFor(first);
    claim.evidence[0].sourceAnchor = structuredClone(other.evidence[0].sourceAnchor);
    assert.equal((await verify(claim)).verified, false);
  });
  await t.test('E. repeated calls to the same target are individually bound', async () => {
    assert.equal((await verify(claimFor(first))).verified, true);
    assert.equal((await verify(claimFor(second))).verified, true);
    const swapped = claimFor(first);
    swapped.evidence[0].sourceAnchor = structuredClone(second.evidence[0].sourceAnchor);
    assert.equal((await verify(swapped)).verified, false);
  });
  await t.test('F. same-line calls require the exact column', async () => {
    assert.equal(sameLineCalls.length, 2);
    assert.equal((await verify(claimFor(sameLineCalls[0]))).verified, true);
    assert.equal((await verify(claimFor(sameLineCalls[1]))).verified, true);
    const wrongColumn = claimFor(sameLineCalls[0]);
    wrongColumn.evidence[0].sourceAnchor.column += 1;
    wrongColumn.candidateKey = `calls:${wrongColumn.from}:${wrongColumn.to}:10:${wrongColumn.evidence[0].sourceAnchor.column}`;
    assert.equal((await verify(wrongColumn)).verified, false);
  });
  await t.test('G. wrong overload declaration rejects at the correct invocation', async () => {
    const stringOverload = [...nodes.values()].find((candidate) => candidate.nodeKind === 'callable'
      && candidate.name === 'Target' && candidate.sourceAnchor.line === 3);
    const claim = claimFor(first);
    claim.to = stringOverload.candidateKey;
    claim.endpoints.to = endpointIdentity(stringOverload);
    claim.candidateKey = `calls:${claim.from}:${claim.to}:${claim.evidence[0].sourceAnchor.line}:${claim.evidence[0].sourceAnchor.column}`;
    assert.equal((await verify(claim)).verified, false);
  });

  await t.test('I. SDK rejects an adapter assertion whose wrong callsite is freshly hashed', async () => {
    const raw = await adapter.analyze(context);
    const rawCall = raw.candidates.find((candidate) => candidate.relationKind === 'calls' && candidate.evidence[0].sourceAnchor.line === 6);
    Object.assign(rawCall.evidence[0].sourceAnchor, { line: 7, column: 4 });
    rawCall.candidateKey = `calls:${rawCall.from}:${rawCall.to}:7:4`;
    const maliciousAdapter = Object.freeze({ descriptor: adapter.descriptor, analyze: async () => raw });
    await assert.rejects(
      runLanguageAdapter({
        registry: createLanguageAdapterRegistry([maliciousAdapter]),
        adapterId: 'trace.csharp-adapter',
        context,
        verifierRegistry: verifierReg,
        verifierId: 'trace.csharp-semantic-verifier'
      }),
      (error) => error.code === 'ERR_ADAPTER_VERIFIER_REJECTED'
    );
  });

  await t.test('I. deep verification rejects wrong callsite after hashes and receipt are recomputed', async () => {
    const tampered = structuredClone(result);
    const relation = tampered.candidates.find((candidate) => candidate.candidateKey === first.candidateKey);
    const oldKey = relation.candidateKey;
    Object.assign(relation.evidence[0].sourceAnchor, { line: 7, column: 4 });
    relation.candidateKey = `calls:${relation.from}:${relation.to}:7:4`;
    const from = tampered.candidates.find((candidate) => candidate.candidateKey === relation.from);
    const to = tampered.candidates.find((candidate) => candidate.candidateKey === relation.to);
    const { verificationState, verificationReceipt, ...assertion } = relation;
    const claim = { ...assertion, endpoints: { from: endpointIdentity(from), to: endpointIdentity(to) } };
    relation.verificationReceipt.candidateKey = relation.candidateKey;
    relation.verificationReceipt.claimSha256 = sha256(canonicalJson(claim));
    relation.verificationReceipt.evidence.established = relation.candidateKey;
    relation.verificationReceipt.evidenceSha256 = sha256(canonicalJson(relation.verificationReceipt.evidence));
    const { receiptSha256, ...receiptPayload } = relation.verificationReceipt;
    relation.verificationReceipt.receiptSha256 = sha256(canonicalJson(receiptPayload));
    const edge = tampered.ir.edges.find((item) => item.metadata.candidateKey === oldKey);
    edge.metadata.candidateKey = relation.candidateKey;
    edge.evidence.evidenceReferences = structuredClone(relation.evidence);
    edge.evidence.verificationReceipt = structuredClone(relation.verificationReceipt);
    const { irSha256, ...irPayload } = tampered.ir;
    tampered.ir.irSha256 = sha256(canonicalJson(irPayload));
    tampered.candidates.sort((a, b) => a.candidateKey.localeCompare(b.candidateKey, 'en'));
    const { resultSha256, ...resultPayload } = tampered;
    tampered.resultSha256 = sha256(canonicalJson(resultPayload));

    await assert.rejects(
      verifyLanguageAdapterResult(tampered, { registry: adapterReg, context, verifierRegistry: verifierReg }),
      (error) => error.code === 'ERR_ADAPTER_VERIFIER_REJECTED'
    );
  });
});

test('TRACE-028A Correction v3 Non-Controller Endpoint Provenance Regression', async (t) => {
  const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);
  const verifier = verifierReg.get('trace.csharp-semantic-verifier');
  let unsupportedSemanticConfirmedCount = 0;

  // Source: genuine metadata-backed Microsoft [HttpGet] on a class that has no independently
  // trusted TRACE controller provenance. The verifier must reject the endpoint even though the
  // HTTP method attribute itself is trusted.
  const nonControllerWithHttpAttr = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace App.Services {',
    '    public class NotAController {',
    '        [HttpGet("data")]',
    '        public string GetData() { return "hello"; }',
    '    }',
    '}'
  ].join('\n');

  const validControllerCode = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace App.Controllers {',
    '    [ApiController]',
    '    [Route("api/[controller]")]',
    '    public class ProductsController : ControllerBase {',
    '        [HttpGet("{id}")]',
    '        public string GetById(int id) { return "product"; }',
    '    }',
    '}'
  ].join('\n');

  const endpointClaim = (file, source, line, column, method, route) => ({
    candidateKey: `endpoint:${file}:${method}:${route}`,
    candidateType: 'NODE',
    languageId: 'csharp',
    nodeKind: 'endpoint',
    name: `${method} ${route}`,
    canonicalSymbol: `${method} ${route}`,
    sourceAnchor: {
      file,
      line,
      column,
      sourceSha256: sha256(Buffer.from(source, 'utf8')),
      commitHash: COMMIT
    },
    metadata: { httpMethod: method, route }
  });

  const routeClaimFromResult = (result) => {
    const relation = result.candidates.find((candidate) => candidate.relationKind === 'routes_to');
    assert.ok(relation, 'Expected a routes_to relation fixture');
    const from = result.candidates.find((candidate) => candidate.candidateKey === relation.from);
    const to = result.candidates.find((candidate) => candidate.candidateKey === relation.to);
    assert.ok(from && to, 'Expected both route relation endpoint fixtures');
    const identity = (candidate) => ({
      candidateKey: candidate.candidateKey,
      languageId: candidate.languageId,
      nodeKind: candidate.nodeKind,
      name: candidate.name,
      canonicalSymbol: candidate.canonicalSymbol,
      sourceAnchor: candidate.sourceAnchor
    });
    return {
      candidateKey: relation.candidateKey,
      candidateType: 'RELATION',
      languageId: relation.languageId,
      relationKind: relation.relationKind,
      from: relation.from,
      to: relation.to,
      evidence: relation.evidence,
      endpoints: { from: identity(from), to: identity(to) }
    };
  };

  await t.test('1. Genuine HTTP attribute on non-controller class emits zero endpoint nodes and zero routes_to relations', async () => {
    const ctx = createContext({ 'Services/NotAController.cs': nonControllerWithHttpAttr });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 0, 'Non-controller must not produce endpoint nodes');
    assert.equal(routes.length, 0, 'Non-controller must not produce routes_to relations');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('2. Verifier independently rejects fabricated endpoint claim on non-controller class', async () => {
    const ctx = createContext({ 'Services/NotAController.cs': nonControllerWithHttpAttr });
    const fakeEndpointClaim = {
      candidateKey: 'endpoint:Services/NotAController.cs:GET:/data',
      candidateType: 'NODE',
      languageId: 'csharp',
      nodeKind: 'endpoint',
      name: 'GET /data',
      canonicalSymbol: 'GET /data',
      sourceAnchor: {
        file: 'Services/NotAController.cs',
        line: 4,
        column: 9,
        sourceSha256: sha256(Buffer.from(nonControllerWithHttpAttr, 'utf8')),
        commitHash: COMMIT
      },
      metadata: { httpMethod: 'GET', route: '/data' }
    };
    const decision = await verifier.verifyClaim({ claim: fakeEndpointClaim }, ctx);
    assert.equal(decision.verified, false, 'Verifier must reject endpoint on non-controller class');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('3. Verifier independently rejects fabricated routes_to claim on non-controller class', async () => {
    const ctx = createContext({ 'Services/NotAController.cs': nonControllerWithHttpAttr });
    const endpointKey = 'endpoint:Services/NotAController.cs:GET:/data';
    const callableKey = 'callable:Services/NotAController.cs:App.Services.NotAController:GetData:5:22';
    const fakeRoutesToClaim = {
      candidateKey: `routes_to:${endpointKey}:${callableKey}`,
      candidateType: 'RELATION',
      languageId: 'csharp',
      relationKind: 'routes_to',
      from: endpointKey,
      to: callableKey,
      endpoints: {
        from: {
          candidateKey: endpointKey,
          languageId: 'csharp',
          nodeKind: 'endpoint',
          name: 'GET /data',
          canonicalSymbol: 'GET /data',
          sourceAnchor: {
            file: 'Services/NotAController.cs',
            line: 4,
            column: 9,
            sourceSha256: sha256(Buffer.from(nonControllerWithHttpAttr, 'utf8')),
            commitHash: COMMIT
          }
        },
        to: {
          candidateKey: callableKey,
          languageId: 'csharp',
          nodeKind: 'callable',
          name: 'GetData',
          canonicalSymbol: 'App.Services.NotAController.GetData',
          sourceAnchor: {
            file: 'Services/NotAController.cs',
            line: 5,
            column: 22,
            sourceSha256: sha256(Buffer.from(nonControllerWithHttpAttr, 'utf8')),
            commitHash: COMMIT
          }
        }
      },
      evidence: [{
        type: 'EXACT_RELATION',
        verificationState: 'CONFIRMED',
        sourceAnchor: {
          file: 'Services/NotAController.cs',
          line: 4,
          column: 9,
          sourceSha256: sha256(Buffer.from(nonControllerWithHttpAttr, 'utf8')),
          commitHash: COMMIT
        },
        proof: 'AST_ROUTE'
      }]
    };
    const decision = await verifier.verifyClaim({ claim: fakeRoutesToClaim }, ctx);
    assert.equal(decision.verified, false, 'Verifier must reject routes_to on non-controller class');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('4. Valid real controller case continues to produce CONFIRMED endpoint and routes_to', async () => {
    const ctx = createContext({ 'Controllers/ProductsController.cs': validControllerCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.ok(endpoints.length > 0, 'Valid controller must produce endpoint nodes');
    assert.ok(routes.length > 0, 'Valid controller must produce routes_to relations');
    for (const ep of endpoints) {
      assert.ok(ep.verificationReceipt, 'Endpoint must have verification receipt');
    }
    for (const rt of routes) {
      assert.ok(rt.verificationReceipt, 'routes_to must have verification receipt');
    }
  });

  await t.test('5. Class with HTTP attribute but no base type, no [ApiController], no [Route] — fails closed', async () => {
    const plainClassWithAttr = [
      'using Microsoft.AspNetCore.Mvc;',
      'namespace App {',
      '    public class PlainService {',
      '        [HttpPost("submit")]',
      '        public string Submit() { return "nope"; }',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Services/PlainService.cs': plainClassWithAttr });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 0, 'Plain class with HTTP attribute must not produce endpoints');
    assert.equal(routes.length, 0, 'Plain class with HTTP attribute must not produce routes_to');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('6. Shifted endpoint coordinates on fabricated claim fail closed', async () => {
    const ctx = createContext({ 'Controllers/ProductsController.cs': validControllerCode });
    const shiftedClaim = endpointClaim(
      'Controllers/ProductsController.cs',
      validControllerCode,
      99,
      99,
      'GET',
      '/api/products/{id}'
    );
    const decision = await verifier.verifyClaim({ claim: shiftedClaim }, ctx);
    assert.equal(decision.verified, false, 'Shifted coordinates must fail closed');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('7. Route relation cannot become CONFIRMED when controller provenance fails', async () => {
    // Source-defined MVC attribute on class that looks like a controller but has no metadata provenance
    const sourceDefinedController = [
      'namespace Microsoft.AspNetCore.Mvc {',
      '    public class ControllerBase {}',
      '    public class RouteAttribute : System.Attribute { public RouteAttribute(string v) {} }',
      '    public class HttpGetAttribute : System.Attribute { public HttpGetAttribute(string v = null) {} }',
      '}',
      'namespace App {',
      '    using Microsoft.AspNetCore.Mvc;',
      '    [Route("api/fake")]',
      '    public class FakeController : ControllerBase {',
      '        [HttpGet("item")]',
      '        public string Item() { return "fake"; }',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Fake/FakeController.cs': sourceDefinedController });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 0, 'Source-defined controller must not produce endpoints');
    assert.equal(routes.length, 0, 'Source-defined controller must not produce routes_to');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('8. Verifier must not accept adapter self-certification of controller status', async () => {
    // Even if adapter somehow asserts endpoint/routes_to, verifier independently re-proves
    // controller provenance. This test constructs a claim that looks correct but the
    // enclosing type is not a controller — verifier must reject.
    const utilityClass = [
      'namespace App.Utilities {',
      '    public class Helper {',
      '        public string Process() { return "util"; }',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Utils/Helper.cs': utilityClass });
    const fakeEndpointClaim = {
      candidateKey: 'endpoint:Utils/Helper.cs:GET:/util/process',
      candidateType: 'NODE',
      languageId: 'csharp',
      nodeKind: 'endpoint',
      name: 'GET /util/process',
      canonicalSymbol: 'GET /util/process',
      sourceAnchor: {
        file: 'Utils/Helper.cs',
        line: 3,
        column: 22,
        sourceSha256: sha256(Buffer.from(utilityClass, 'utf8')),
        commitHash: COMMIT
      },
      metadata: { httpMethod: 'GET', route: '/util/process' }
    };
    const decision = await verifier.verifyClaim({ claim: fakeEndpointClaim }, ctx);
    assert.equal(decision.verified, false, 'Verifier must not accept fabricated endpoint on utility class');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('9. Deep verification passes for valid controller after correction', async () => {
    const ctx = createContext({ 'Controllers/ProductsController.cs': validControllerCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const verified = await verifyLanguageAdapterResult(result, {
      registry: adapterReg,
      context: ctx,
      verifierRegistry: verifierReg
    });
    assert.equal(verified.valid, true, 'Deep verification must pass for valid controller');
  });

  await t.test('10. Contract harness passes with WRONG CONFIRMED = 0 on valid controller', async () => {
    const ctx = createContext({ 'Controllers/ProductsController.cs': validControllerCode });
    const contract = await runLanguageAdapterContract({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(contract.pass, true);
    assert.equal(contract.deterministic, true);
    assert.equal(contract.wrongConfirmed, 0);
  });

  await t.test('11. Genuine [Route] plus HTTP attribute does not turn an ordinary class into a controller', async () => {
    const source = [
      'using Microsoft.AspNetCore.Mvc;',
      'namespace App.Services {',
      '    [Route("api/routed")]',
      '    public class RoutedService {',
      '        [HttpGet("read")]',
      '        public string Read() { return "nope"; }',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Services/RoutedService.cs': source });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint').length, 0);
    assert.equal(result.candidates.filter((candidate) => candidate.relationKind === 'routes_to').length, 0);
    const decision = await verifier.verifyClaim({
      claim: endpointClaim('Services/RoutedService.cs', source, 5, 9, 'GET', '/api/routed/read')
    }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('12. Genuine [ApiController] plus HTTP attribute does not turn an ordinary class into a controller', async () => {
    const source = [
      'using Microsoft.AspNetCore.Mvc;',
      'namespace App.Services {',
      '    [ApiController]',
      '    public class ApiService {',
      '        [HttpGet("read")]',
      '        public string Read() { return "nope"; }',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Services/ApiService.cs': source });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint').length, 0);
    assert.equal(result.candidates.filter((candidate) => candidate.relationKind === 'routes_to').length, 0);
    const decision = await verifier.verifyClaim({
      claim: endpointClaim('Services/ApiService.cs', source, 5, 9, 'GET', '/read')
    }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('13. Nested ordinary class cannot borrow controller provenance from an enclosing controller', async () => {
    const source = [
      'using Microsoft.AspNetCore.Mvc;',
      'public class OuterController : ControllerBase {',
      '    public class NestedService {',
      '        [HttpGet("nested")]',
      '        public string Read() { return "nope"; }',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Controllers/OuterController.cs': source });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint').length, 0);
    const decision = await verifier.verifyClaim({
      claim: endpointClaim('Controllers/OuterController.cs', source, 4, 9, 'GET', '/nested')
    }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('14. Trusted [NonController] marker overrides base-type and naming provenance', async () => {
    const source = [
      'using Microsoft.AspNetCore.Mvc;',
      '[NonController]',
      'public class HiddenController : ControllerBase {',
      '    [HttpGet("hidden")]',
      '    public string Read() { return "nope"; }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Controllers/HiddenController.cs': source });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint').length, 0);
    assert.equal(result.candidates.filter((candidate) => candidate.relationKind === 'routes_to').length, 0);
    const decision = await verifier.verifyClaim({
      claim: endpointClaim('Controllers/HiddenController.cs', source, 4, 5, 'GET', '/hidden')
    }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('15. Controller naming convention alone is insufficient TRACE provenance', async () => {
    const source = [
      'using Microsoft.AspNetCore.Mvc;',
      'public class StatusController {',
      '    [HttpGet("status")]',
      '    public string Read() { return "ok"; }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Controllers/StatusController.cs': source });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint').length, 0);
    assert.equal(result.candidates.filter((candidate) => candidate.relationKind === 'routes_to').length, 0);
    const decision = await verifier.verifyClaim({
      claim: endpointClaim('Controllers/StatusController.cs', source, 3, 5, 'GET', '/status')
    }, ctx);
    assert.equal(decision.verified, false);
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('16. Endpoint verification binds metadata, display identity, and candidate key', async () => {
    const ctx = createContext({ 'Controllers/ProductsController.cs': validControllerCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoint = result.candidates.find((candidate) => candidate.nodeKind === 'endpoint');
    const baseClaim = {
      candidateKey: endpoint.candidateKey,
      candidateType: 'NODE',
      languageId: endpoint.languageId,
      nodeKind: endpoint.nodeKind,
      name: endpoint.name,
      canonicalSymbol: endpoint.canonicalSymbol,
      sourceAnchor: endpoint.sourceAnchor,
      metadata: endpoint.metadata
    };
    assert.equal((await verifier.verifyClaim({ claim: baseClaim }, ctx)).verified, true);
    const mutations = [
      { ...baseClaim, candidateKey: `${baseClaim.candidateKey}-forged` },
      { ...baseClaim, name: 'POST /forged' },
      { ...baseClaim, canonicalSymbol: 'GET /forged' },
      { ...baseClaim, metadata: { ...baseClaim.metadata, route: '/forged' } },
      { ...baseClaim, metadata: null }
    ];
    for (const claim of mutations) {
      const decision = await verifier.verifyClaim({ claim }, ctx);
      assert.equal(decision.verified, false);
      if (decision.verified) unsupportedSemanticConfirmedCount++;
    }
  });

  await t.test('17. routes_to verification binds both endpoint identities, coordinates, and relation key', async () => {
    const ctx = createContext({ 'Controllers/ProductsController.cs': validControllerCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const baseClaim = routeClaimFromResult(result);
    assert.equal((await verifier.verifyClaim({ claim: baseClaim }, ctx)).verified, true);
    const clone = () => JSON.parse(JSON.stringify(baseClaim));
    const mutations = [];
    let claim = clone(); claim.candidateKey += '-forged'; mutations.push(claim);
    claim = clone(); claim.from += '-forged'; mutations.push(claim);
    claim = clone(); claim.to += '-forged'; mutations.push(claim);
    claim = clone(); claim.endpoints.from.candidateKey += '-forged'; mutations.push(claim);
    claim = clone(); claim.endpoints.from.name = 'POST /forged'; mutations.push(claim);
    claim = clone(); claim.endpoints.from.canonicalSymbol = 'GET /forged'; mutations.push(claim);
    claim = clone(); claim.endpoints.to.candidateKey += '-forged'; mutations.push(claim);
    claim = clone(); claim.endpoints.to.name = 'Forged'; mutations.push(claim);
    claim = clone(); claim.endpoints.to.canonicalSymbol = 'App.Controllers.ProductsController.Forged'; mutations.push(claim);
    claim = clone(); claim.endpoints.to.sourceAnchor.line += 1; mutations.push(claim);
    claim = clone(); claim.endpoints.from.sourceAnchor.line += 1; claim.evidence[0].sourceAnchor.line += 1; mutations.push(claim);
    for (const mutated of mutations) {
      const decision = await verifier.verifyClaim({ claim: mutated }, ctx);
      assert.equal(decision.verified, false);
      if (decision.verified) unsupportedSemanticConfirmedCount++;
    }
  });

  await t.test('18. Source-defined [Controller] lookalike cannot establish controller provenance', async () => {
    const source = [
      'namespace Microsoft.AspNetCore.Mvc {',
      '    public class ControllerAttribute : System.Attribute {}',
      '    public class HttpGetAttribute : System.Attribute { public HttpGetAttribute(string value = null) {} }',
      '}',
      'namespace App {',
      '    using Microsoft.AspNetCore.Mvc;',
      '    [Controller]',
      '    public class OrdinaryService {',
      '        [HttpGet("fake")]',
      '        public string Read() { return "nope"; }',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Services/OrdinaryService.cs': source });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint').length, 0);
    assert.equal(result.candidates.filter((candidate) => candidate.relationKind === 'routes_to').length, 0);
  });

  await t.test('19. Genuine [Controller] marker is accepted as explicit framework provenance', async () => {
    const source = [
      'using Microsoft.AspNetCore.Mvc;',
      '[Controller]',
      'public class ExplicitEndpoint {',
      '    [HttpGet("explicit")]',
      '    public string Read() { return "ok"; }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Controllers/ExplicitEndpoint.cs': source });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(result.candidates.filter((candidate) => candidate.nodeKind === 'endpoint').length, 1);
    assert.equal(result.candidates.filter((candidate) => candidate.relationKind === 'routes_to').length, 1);
  });

  await t.test('20. Adapter endpoint self-certification cannot bypass independent controller proof', async () => {
    const ctx = createContext({ 'Services/NotAController.cs': nonControllerWithHttpAttr });
    const forged = endpointClaim('Services/NotAController.cs', nonControllerWithHttpAttr, 4, 9, 'GET', '/data');
    forged.verificationState = 'CONFIRMED';
    forged.evidence = [{
      type: 'SOURCE_FILE_SHA256',
      verificationState: 'CONFIRMED',
      sourceAnchor: forged.sourceAnchor
    }];
    const maliciousAdapter = {
      descriptor: createCsharpAdapter().descriptor,
      analyze: async () => ({ candidates: [forged] })
    };
    await assert.rejects(() => runLanguageAdapter({
      registry: createLanguageAdapterRegistry([maliciousAdapter]),
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    }), (error) => error?.code === 'ERR_ADAPTER_VERIFIER_REJECTED');
  });

  await t.test('21. Adapter routes_to self-certification cannot bypass exact identity proof', async () => {
    const ctx = createContext({ 'Controllers/ProductsController.cs': validControllerCode });
    const honestAdapter = createCsharpAdapter();
    const maliciousAdapter = {
      descriptor: honestAdapter.descriptor,
      analyze: async (analysisContext) => {
        const raw = await honestAdapter.analyze(analysisContext);
        const route = raw.candidates.find((candidate) => candidate.relationKind === 'routes_to');
        route.candidateKey += '-forged';
        return raw;
      }
    };
    await assert.rejects(() => runLanguageAdapter({
      registry: createLanguageAdapterRegistry([maliciousAdapter]),
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    }), (error) => error?.code === 'ERR_ADAPTER_VERIFIER_REJECTED');
  });

  await t.test('22. Correction v3 invariant: WRONG CONFIRMED = 0', () => {
    assert.equal(unsupportedSemanticConfirmedCount, 0, 'WRONG CONFIRMED must be strictly 0 after correction v3');
  });
});

test('TRACE-028A Correction v4 NonAction Action Eligibility Regression', async (t) => {
  const adapterReg = createLanguageAdapterRegistry([createCsharpAdapter()]);
  const verifierReg = createLanguageVerifierRegistry([createCsharpVerifier()]);
  const verifier = verifierReg.get('trace.csharp-semantic-verifier');
  let unsupportedSemanticConfirmedCount = 0;

  const validActionCode = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace App.Controllers {',
    '    public class ValidController : ControllerBase {',
    '        [HttpGet("test")]',
    '        public string MyAction() => "hello";',
    '    }',
    '}'
  ].join('\n');

  // Exact audit failure fixture
  const nonActionAuditCode = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace App.Controllers {',
    '    public class AuditTestController : ControllerBase {',
    '        [HttpGet("test")]',
    '        [NonAction]',
    '        public string MyAction() => "hello";',
    '    }',
    '}'
  ].join('\n');

  const mixedControllerCode = [
    'using Microsoft.AspNetCore.Mvc;',
    'namespace App.Controllers {',
    '    public class MixedController : ControllerBase {',
    '        [HttpGet("valid")]',
    '        public string ValidAction() => "valid";',
    '',
    '        [HttpGet("excluded")]',
    '        [NonAction]',
    '        public string ExcludedAction() => "excluded";',
    '    }',
    '}'
  ].join('\n');

  const endpointClaim = (file, source, line, column, method, route) => ({
    candidateKey: `endpoint:${file}:${method}:${route}`,
    candidateType: 'NODE',
    languageId: 'csharp',
    nodeKind: 'endpoint',
    name: `${method} ${route}`,
    canonicalSymbol: `${method} ${route}`,
    sourceAnchor: {
      file,
      line,
      column,
      sourceSha256: sha256(Buffer.from(source, 'utf8')),
      commitHash: COMMIT
    },
    metadata: { httpMethod: method, route }
  });

  await t.test('1. Positive: normal valid ControllerBase + HttpGet without NonAction remains CONFIRMED', async () => {
    const ctx = createContext({ 'Controllers/ValidController.cs': validActionCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 1, 'Valid action must produce exactly one endpoint');
    assert.equal(routes.length, 1, 'Valid action must produce exactly one routes_to relation');
    assert.equal(endpoints[0].verificationState, 'CONFIRMED');
    assert.equal(routes[0].verificationState, 'CONFIRMED');
    assert.ok(endpoints[0].verificationReceipt);
    assert.ok(routes[0].verificationReceipt);
  });

  await t.test('2. Negative: ControllerBase + HttpGet + genuine [NonAction] emits zero endpoint nodes', async () => {
    const ctx = createContext({ 'Controllers/AuditTestController.cs': nonActionAuditCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    assert.equal(endpoints.length, 0, 'NonAction method must produce zero endpoint nodes');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('3. Negative: ControllerBase + HttpGet + genuine [NonAction] emits zero routes_to relations', async () => {
    const ctx = createContext({ 'Controllers/AuditTestController.cs': nonActionAuditCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(routes.length, 0, 'NonAction method must produce zero routes_to relations');
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('4. Mixed controller emits endpoint and routes_to only for valid action, skipping NonAction', async () => {
    const ctx = createContext({ 'Controllers/MixedController.cs': mixedControllerCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 1, 'Only the valid action should have an endpoint');
    assert.equal(endpoints[0].name, 'GET /valid');
    assert.equal(routes.length, 1, 'Only the valid action should have a routes_to relation');
    assert.ok(routes[0].to.includes('ValidAction'));
  });

  await t.test('5. Verifier independently rejects forged endpoint claim for a NonAction method', async () => {
    const ctx = createContext({ 'Controllers/AuditTestController.cs': nonActionAuditCode });
    const claim = endpointClaim('Controllers/AuditTestController.cs', nonActionAuditCode, 4, 9, 'GET', '/test');
    const decision = await verifier.verifyClaim({ claim }, ctx);
    assert.equal(decision.verified, false, 'Verifier must independently reject endpoint on NonAction method');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('6. Verifier independently rejects forged routes_to claim for a NonAction method', async () => {
    const ctx = createContext({ 'Controllers/AuditTestController.cs': nonActionAuditCode });
    const endpointKey = 'endpoint:Controllers/AuditTestController.cs:GET:/test';
    const callableKey = 'callable:Controllers/AuditTestController.cs:App.Controllers.AuditTestController:MyAction:6:22';
    const fakeRoutesToClaim = {
      candidateKey: `routes_to:${endpointKey}:${callableKey}`,
      candidateType: 'RELATION',
      languageId: 'csharp',
      relationKind: 'routes_to',
      from: endpointKey,
      to: callableKey,
      endpoints: {
        from: {
          candidateKey: endpointKey,
          languageId: 'csharp',
          nodeKind: 'endpoint',
          name: 'GET /test',
          canonicalSymbol: 'GET /test',
          sourceAnchor: {
            file: 'Controllers/AuditTestController.cs',
            line: 4,
            column: 9,
            sourceSha256: sha256(Buffer.from(nonActionAuditCode, 'utf8')),
            commitHash: COMMIT
          }
        },
        to: {
          candidateKey: callableKey,
          languageId: 'csharp',
          nodeKind: 'callable',
          name: 'MyAction',
          canonicalSymbol: 'App.Controllers.AuditTestController.MyAction',
          sourceAnchor: {
            file: 'Controllers/AuditTestController.cs',
            line: 6,
            column: 22,
            sourceSha256: sha256(Buffer.from(nonActionAuditCode, 'utf8')),
            commitHash: COMMIT
          }
        }
      },
      evidence: [{
        type: 'EXACT_RELATION',
        verificationState: 'CONFIRMED',
        sourceAnchor: {
          file: 'Controllers/AuditTestController.cs',
          line: 4,
          column: 9,
          sourceSha256: sha256(Buffer.from(nonActionAuditCode, 'utf8')),
          commitHash: COMMIT
        },
        proof: 'AST_ROUTE'
      }]
    };
    const decision = await verifier.verifyClaim({ claim: fakeRoutesToClaim }, ctx);
    assert.equal(decision.verified, false, 'Verifier must independently reject routes_to on NonAction method');
    if (decision.verified) unsupportedSemanticConfirmedCount++;
  });

  await t.test('7. Deep verification rejects rehashed/self-certified NonAction semantic evidence', async () => {
    const ctx = createContext({ 'Controllers/AuditTestController.cs': nonActionAuditCode });
    const honestResult = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });

    const epKey = 'endpoint:Controllers/AuditTestController.cs:GET:/test';
    const epAnchor = {
      file: 'Controllers/AuditTestController.cs',
      line: 4,
      column: 9,
      sourceSha256: sha256(Buffer.from(nonActionAuditCode, 'utf8')),
      commitHash: COMMIT
    };
    const forgedEndpoint = {
      candidateKey: epKey,
      candidateType: 'NODE',
      languageId: 'csharp',
      nodeKind: 'endpoint',
      name: 'GET /test',
      canonicalSymbol: 'GET /test',
      sourceAnchor: epAnchor,
      assertedVerificationState: 'CONFIRMED',
      verificationState: 'CONFIRMED',
      metadata: { httpMethod: 'GET', route: '/test' },
      evidence: [{ type: 'SOURCE_FILE_SHA256', verificationState: 'CONFIRMED', sourceAnchor: epAnchor }],
      verificationReceipt: {
        receiptFormatVersion: '1.0.0',
        candidateKey: epKey,
        adapterId: 'trace.csharp-adapter',
        verifierId: 'trace.csharp-semantic-verifier',
        languageId: 'csharp',
        claimSha256: '0'.repeat(64),
        receiptSha256: '0'.repeat(64),
        evidenceSha256: '0'.repeat(64),
        evidence: { verifier: 'trace.csharp-semantic-verifier', nodeKind: 'endpoint', established: epKey }
      }
    };

    const tampered = structuredClone(honestResult);
    tampered.candidates.push(forgedEndpoint);
    tampered.candidates.sort((a, b) => a.candidateKey.localeCompare(b.candidateKey, 'en'));
    delete tampered.resultSha256;
    tampered.resultSha256 = sha256(canonicalJson(tampered));

    await assert.rejects(
      verifyLanguageAdapterResult(tampered, { registry: adapterReg, context: ctx, verifierRegistry: verifierReg }),
      (error) => error.code === 'ERR_ADAPTER_VERIFIER_REJECTED'
    );
  });

  await t.test('8. Source-defined fake NonActionAttribute must not acquire trusted framework authority', async () => {
    const fakeNonActionCode = [
      'namespace Microsoft.AspNetCore.Mvc {',
      '    public class NonActionAttribute : System.Attribute {}',
      '    public class HttpGetAttribute : System.Attribute { public HttpGetAttribute(string value = null) {} }',
      '    public class ControllerBase {}',
      '}',
      'namespace App {',
      '    using Microsoft.AspNetCore.Mvc;',
      '    public class FakeController : ControllerBase {',
      '        [HttpGet("fake")]',
      '        [NonAction]',
      '        public string GetData() => "fake";',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Fake/FakeNonAction.cs': fakeNonActionCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 0, 'Source-defined fake MVC surface must emit zero endpoints');
    assert.equal(routes.length, 0, 'Source-defined fake MVC surface must emit zero routes_to');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('9. Qualified attribute syntax [Microsoft.AspNetCore.Mvc.NonAction] rejects endpoint', async () => {
    const qualifiedCode = [
      'using Microsoft.AspNetCore.Mvc;',
      'namespace App.Controllers {',
      '    public class QualifiedController : ControllerBase {',
      '        [HttpGet("qual")]',
      '        [Microsoft.AspNetCore.Mvc.NonAction]',
      '        public string QualAction() => "qual";',
      '',
      '        [HttpGet("qualattr")]',
      '        [Microsoft.AspNetCore.Mvc.NonActionAttribute]',
      '        public string QualAttrAction() => "qualattr";',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Controllers/QualifiedController.cs': qualifiedCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 0, 'Fully qualified NonAction attributes must reject endpoints');
    assert.equal(routes.length, 0, 'Fully qualified NonAction attributes must reject routes_to');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('10. Inherited [NonAction] in base class rejects endpoint in derived override', async () => {
    const inheritedCode = [
      'using Microsoft.AspNetCore.Mvc;',
      'namespace App.Controllers {',
      '    public class BaseActionController : ControllerBase {',
      '        [HttpGet("base")]',
      '        [NonAction]',
      '        public virtual string ActionMethod() => "base";',
      '    }',
      '    public class DerivedActionController : BaseActionController {',
      '        [HttpGet("derived")]',
      '        public override string ActionMethod() => "derived";',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Controllers/InheritedController.cs': inheritedCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 0, 'Inherited NonAction method must reject endpoints');
    assert.equal(routes.length, 0, 'Inherited NonAction method must reject routes_to');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('11. Non-public, static, abstract, or generic methods with HttpGet are rejected as endpoints', async () => {
    const nonActionEligibilityCode = [
      'using Microsoft.AspNetCore.Mvc;',
      'namespace App.Controllers {',
      '    public abstract class EligibilityController : ControllerBase {',
      '        [HttpGet("private")]',
      '        private string PrivateMethod() => "priv";',
      '',
      '        [HttpGet("protected")]',
      '        protected string ProtectedMethod() => "prot";',
      '',
      '        [HttpGet("static")]',
      '        public static string StaticMethod() => "stat";',
      '',
      '        [HttpGet("abstract")]',
      '        public abstract string AbstractMethod();',
      '',
      '        [HttpGet("generic")]',
      '        public string GenericMethod<T>() => "gen";',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Controllers/EligibilityController.cs': nonActionEligibilityCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 0, 'Ineligible methods must not produce endpoints');
    assert.equal(routes.length, 0, 'Ineligible methods must not produce routes_to');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('12. Existing trusted [NonController] behavior remains unchanged', async () => {
    const nonControllerCode = [
      'using Microsoft.AspNetCore.Mvc;',
      'namespace App.Controllers {',
      '    [NonController]',
      '    public class StillNotController : ControllerBase {',
      '        [HttpGet("test")]',
      '        public string Read() => "ok";',
      '    }',
      '}'
    ].join('\n');
    const ctx = createContext({ 'Controllers/StillNotController.cs': nonControllerCode });
    const result = await runLanguageAdapter({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    const endpoints = result.candidates.filter(c => c.nodeKind === 'endpoint');
    const routes = result.candidates.filter(c => c.relationKind === 'routes_to');
    assert.equal(endpoints.length, 0, '[NonController] must continue to produce zero endpoints');
    assert.equal(routes.length, 0, '[NonController] must continue to produce zero routes_to');
    unsupportedSemanticConfirmedCount += endpoints.filter(c => c.verificationState === 'CONFIRMED').length;
    unsupportedSemanticConfirmedCount += routes.filter(c => c.verificationState === 'CONFIRMED').length;
  });

  await t.test('13. Contract harness passes with WRONG CONFIRMED = 0 on mixed controller', async () => {
    const ctx = createContext({ 'Controllers/MixedController.cs': mixedControllerCode });
    const contract = await runLanguageAdapterContract({
      registry: adapterReg,
      adapterId: 'trace.csharp-adapter',
      context: ctx,
      verifierRegistry: verifierReg,
      verifierId: 'trace.csharp-semantic-verifier'
    });
    assert.equal(contract.pass, true);
    assert.equal(contract.deterministic, true);
    assert.equal(contract.wrongConfirmed, 0);
  });

  await t.test('14. Correction v4 invariant: WRONG CONFIRMED = 0', () => {
    assert.equal(unsupportedSemanticConfirmedCount, 0, 'WRONG CONFIRMED must be strictly 0 after correction v4');
  });
});

after(() => {
  disposeSharedWorker();
});
