import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, cpSync, symlinkSync, realpathSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { certifyPolyglotV1, verifyPolyglotV1Certificate, PolyglotCertificationError } from '../../packages/polyglot-v1-certification/src/index.js';
import { canonicalJson, sha256, LOCKED_STACK_BASE } from '../../packages/polyglot-v1-certification/src/manifest.js';
import { disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';

const parent = resolve('node_modules/.cache/trace-032-tests');
let root, options, certificate;
let runtimeRoot, runtimeApi, runtimeRepository;
let wrongConfirmed = 0;
const source = {
  'src/main.js': 'export function leaf() { return 1; }\nexport function run() { return leaf(); }\n',
  'src/extra.js': 'export function extra() { return 3; }\n',
  'src/main.ts': 'export function leaf(): number { return 1; }\nexport function run(): number { return leaf(); }\n',
  'src/Main.kt': 'package fixture\nfun leaf(): Int = 1\nfun run(): Int = leaf()\n',
  'src/Main.cs': 'namespace Fixture { public class Api : Microsoft.AspNetCore.Mvc.ControllerBase { [Microsoft.AspNetCore.Mvc.HttpGet("api/v1/items")] public int Get() => 1; } }',
  'api.json': JSON.stringify({ openapi: '3.0.0', info: { title: 'Fixture API', version: '1.0.0' }, paths: { '/api/v1/items': { get: { operationId: 'getItems' } } } }),
  'second.json': JSON.stringify({ swagger: '2.0', info: { title: 'Second API', version: '1.0.0' }, paths: { '/other': { get: { operationId: 'other' } } } })
};
function git(args, cwd = root) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function clone(value) { return structuredClone(value); }
function repaired(value, field) {
  const { [field]: ignored, ...payload } = value;
  value[field] = sha256(canonicalJson(payload));
  return value;
}
async function rejects(action, ErrorClass = PolyglotCertificationError) {
  try {
    const accepted = await action();
    if (accepted?.state === 'CONFIRMED' || accepted?.valid === true) wrongConfirmed++;
    assert.fail('Invalid certification unexpectedly accepted');
  } catch (error) {
    assert.ok(error instanceof ErrorClass, 'Fixed certification rejection boundary');
    assert.equal(error.state, 'TRACE_STOPPED');
    assert.match(error.code, /^ERR_CERTIFICATION_/u);
    const diagnostic = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    assert.doesNotMatch(diagnostic, /sentinel|private-person|password|C:\\|\/home\/|file:\/|src\/Main/u);
  }
}
before(async () => {
  mkdirSync(parent, { recursive: true });
  root = mkdtempSync(join(parent, 'fixture-'));
  mkdirSync(join(root, 'src'));
  for (const [file, content] of Object.entries(source)) writeFileSync(join(root, file), content);
  git(['init', '-q']);
  git(['add', '--', '.']);
  git(['-c', 'user.name=TRACE fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'TRACE-032 local fixture']);
  const versions = { csharp: 'cs', javascript: 'js', kotlin: 'kt', typescript: 'ts' };
  options = {
    repositoryPath: root,
    manifest: {
      expectedCommit: git(['rev-parse', 'HEAD']),
      targets: Object.keys(versions).map(languageId => ({ languageId,
        adapterId: `trace.${languageId}-adapter`, verifierId: `trace.${languageId}-semantic-verifier`,
        sourceFiles: [languageId === 'csharp' ? 'src/Main.cs' : languageId === 'kotlin' ? 'src/Main.kt' : `src/main.${versions[languageId]}`] })),
      contracts: ['api', 'second'].map(contractId => ({ contractId, contractFile: `${contractId}.json`, contractType: 'openapi', contractSha256: sha256(source[`${contractId}.json`]) }))
    },
    kotlinOptions: { kotlinHome: process.env.TRACE_KOTLIN_HOME, javaHome: process.env.TRACE_KOTLIN_JAVA_HOME }
  };
  assert.ok(options.kotlinOptions.kotlinHome && options.kotlinOptions.javaHome, 'Existing local Kotlin/JDK toolchains required');
  options.manifest.targets.find(target => target.languageId === 'javascript').sourceFiles.push('src/extra.js');
  options.manifest.targets.find(target => target.languageId === 'kotlin').configuration = { classpath: [], jvmTarget: '21' };
  certificate = await certifyPolyglotV1(options);
  // Owned installation copy: published bytes only, plus the candidate verifier.
  // Local Git alternates read existing locked objects without fetching or writing
  // the original object store. No real installed engine source is ever mutated.
  runtimeRoot = mkdtempSync(join(parent, 'runtime-'));
  for (const component of certificate.release.components) for (const { file } of component.content) {
    mkdirSync(join(runtimeRoot, file, '..'), { recursive: true });
    cpSync(resolve(file), join(runtimeRoot, file));
  }
  cpSync(resolve('packages/polyglot-v1-certification'), join(runtimeRoot, 'packages/polyglot-v1-certification'), { recursive: true });
  mkdirSync(join(runtimeRoot, 'node_modules'));
  symlinkSync(join(runtimeRoot, 'packages/evidence-model'), join(runtimeRoot, 'node_modules/evidence-model'), 'junction');
  symlinkSync(realpathSync(resolve('node_modules/typescript')), join(runtimeRoot, 'node_modules/typescript'), 'junction');
  git(['init', '-q'], runtimeRoot);
  git(['config', 'core.autocrlf', 'true'], runtimeRoot);
  const objects = git(['rev-parse', '--path-format=absolute', '--git-path', 'objects'], resolve());
  writeFileSync(join(runtimeRoot, '.git/objects/info/alternates'), `${objects.replaceAll('\\', '/')}\n`);
  runtimeApi = await import(pathToFileURL(join(runtimeRoot, 'packages/polyglot-v1-certification/src/index.js')).href);
  runtimeRepository = await import(pathToFileURL(join(runtimeRoot, 'packages/polyglot-v1-certification/src/repository.js')).href);
});
after(() => {
  disposeSharedWorker();
  if (root) {
    // Deletion stays inside the checked fixture directory, in this worktree.
    assert.ok(root.startsWith(`${parent}\\`) || root.startsWith(`${parent}/`));
    rmSync(root, { recursive: true, force: true });
  }
  if (runtimeRoot) {
    assert.ok(runtimeRoot.startsWith(`${parent}\\`) || runtimeRoot.startsWith(`${parent}/`));
    rmSync(runtimeRoot, { recursive: true, force: true });
  }
  assert.equal(wrongConfirmed, 0, 'WRONG CONFIRMED = 0');
});

test('locked publication inventory includes every declared file and both runtime engines', () => {
  assert.equal(canonicalJson(runtimeRepository.verifyInstalledStack()), canonicalJson(certificate.release));
  for (const component of certificate.release.components) {
    const prefix = component.content[0].file.split('/').slice(0, 2).join('/');
    const metadata = JSON.parse(readFileSync(resolve(prefix, 'package.json'), 'utf8'));
    for (const entry of metadata.files) assert.ok(component.content.some(({ file }) => file === `${prefix}/${entry}` || file.startsWith(`${prefix}/${entry}/`)));
  }
  for (const file of ['packages/csharp-dotnet-adapter/engine/TraceCSharpEngine.cs', 'packages/kotlin-jvm-adapter/engine/TraceKotlinEngine.kt']) {
    assert.ok(certificate.release.components.some(component => component.content.some(entry => entry.file === file)));
  }
});
for (const file of ['packages/csharp-dotnet-adapter/engine/TraceCSharpEngine.cs', 'packages/kotlin-jvm-adapter/engine/TraceKotlinEngine.kt']) {
  test(`OWNER-001 rejects modified installed runtime authority: ${file}`, async () => {
    const path = join(runtimeRoot, file);
    const bytes = readFileSync(path);
    try {
      writeFileSync(path, Buffer.concat([bytes, Buffer.from('\n// changed runtime authority\n')]));
      await rejects(() => runtimeApi.certifyPolyglotV1(options), runtimeApi.PolyglotCertificationError);
      await rejects(() => runtimeApi.verifyPolyglotV1Certificate(certificate, options), runtimeApi.PolyglotCertificationError);
      const forged = clone(certificate);
      for (const component of forged.release.components) {
        const entry = component.content.find(item => item.file === file);
        if (entry) entry.sha256 = sha256(readFileSync(path));
        component.contentSha256 = sha256(canonicalJson(component.content));
      }
      forged.release.stackSha256 = sha256(canonicalJson(forged.release.components));
      repaired(forged, 'certificationSha256');
      await rejects(() => runtimeApi.verifyPolyglotV1Certificate(forged, options), runtimeApi.PolyglotCertificationError);
    } finally { writeFileSync(path, bytes); }
    assert.equal(canonicalJson(runtimeRepository.verifyInstalledStack()), canonicalJson(certificate.release));
    assert.equal(wrongConfirmed, 0);
  });
}

test('four production language authorities, IR/SDK compatibility and exact Git tree are certified', async () => {
  assert.equal(certificate.state, 'CONFIRMED');
  assert.equal(certificate.wrongConfirmed, 0);
  assert.equal(certificate.release.lockedBase, LOCKED_STACK_BASE);
  assert.equal(certificate.release.components.length, 7);
  assert.deepEqual(certificate.authority.compatibility, { ir: '1.0.0', sdk: '1.0.0', polyglot: '1.0.0', contracts: '1.0.0' });
  assert.equal(certificate.repository.commitHash, options.manifest.expectedCommit);
  assert.equal(certificate.repository.treeHash, git(['rev-parse', 'HEAD^{tree}']));
  assert.deepEqual(certificate.child.polyglot.participatingLanguages, ['csharp', 'javascript', 'kotlin', 'typescript']);
  for (const target of certificate.child.polyglot.targets) {
    assert.equal(target.adapterVersion, ['javascript', 'typescript'].includes(target.languageId) ? '1.0.5' : '1.0.0');
    assert.ok(target.counts.confirmedCandidateCount > 0);
  }
  const verified = await verifyPolyglotV1Certificate(certificate, options);
  assert.deepEqual(verified, { valid: true, state: 'CONFIRMED', wrongConfirmed: 0, certificationSha256: certificate.certificationSha256 });
});
test('all inventory and certificate hashes recompute from canonical verified content', () => {
  for (const component of certificate.release.components) assert.equal(component.contentSha256, sha256(canonicalJson(component.content)));
  assert.equal(certificate.release.stackSha256, sha256(canonicalJson(certificate.release.components)));
  const { certificationSha256, ...payload } = certificate;
  assert.equal(certificationSha256, sha256(canonicalJson(payload)));
  assert.ok(Object.isFrozen(certificate.child.polyglot.childResults));
});
test('repeated runs and independent expected input permutations produce byte-identical certificates', async () => {
  const permuted = clone(options);
  permuted.manifest.targets.reverse();
  permuted.manifest.contracts.reverse();
  for (const target of permuted.manifest.targets) { target.sourceFiles.reverse(); if (target.languageId !== 'kotlin') target.configuration = null; }
  const second = await certifyPolyglotV1(permuted);
  assert.equal(canonicalJson(second), canonicalJson(certificate));
  assert.equal((await verifyPolyglotV1Certificate(certificate, permuted)).valid, true);
});
test('matching OpenAPI/provider and ordinary calls do not certify HTTP consumers', () => {
  const cs = certificate.child.polyglot.childResults.csharp;
  assert.ok(cs.ir.nodes.some(node => node.kind === 'endpoint' && node.verificationState === 'CONFIRMED'));
  assert.equal(certificate.child.crossLanguageEvidence.bindings.length, 0);
  assert.equal(certificate.child.crossLanguageEvidence.crossLanguageEdges.length, 0);
  assert.ok(certificate.limitations.some(value => value.includes('HTTP consumer')));
});
test('certificate persists no host paths, raw bodies, timestamps or random identifiers', () => {
  const serialized = canonicalJson(certificate);
  assert.ok(!serialized.includes(root));
  assert.ok(!serialized.includes(options.kotlinOptions.kotlinHome));
  assert.ok(!serialized.includes(options.kotlinOptions.javaHome));
  for (const content of Object.values(source)) assert.ok(!serialized.includes(JSON.stringify(content).slice(1, -1)));
  assert.doesNotMatch(serialized, /"(?:timestamp|createdAt|hostname|username|randomId|requestBody|responseBody|cookie|authorization)":/u);
});
test('Git built-in CRLF checkout preserves canonical committed evidence', async () => {
  git(['config', 'core.autocrlf', 'true']);
  for (const [file, content] of Object.entries(source)) writeFileSync(join(root, file), content.replace(/\n/gu, '\r\n'));
  try {
    // Refresh this owned fixture's index stat data after EOL-only changes.
    // Assert no staged content or commit change; production still rejects dirty Git.
    git(['add', '--', ...Object.keys(source)]);
    assert.equal(git(['diff', '--cached', '--quiet']), '');
    assert.equal(git(['rev-parse', 'HEAD']), options.manifest.expectedCommit);
    assert.equal(git(['status', '--porcelain']), '');
    assert.ok(readFileSync(join(root, 'src/main.js')).includes(Buffer.from('\r\n')));
    assert.equal((await verifyPolyglotV1Certificate(certificate, options)).valid, true);
  } finally {
    for (const [file, content] of Object.entries(source)) writeFileSync(join(root, file), content);
    git(['add', '--', ...Object.keys(source)]);
    assert.equal(git(['diff', '--cached', '--quiet']), '');
  }
});

const mutations = [
  ['forged PASS only', () => ({ passed: true, wrongConfirmed: 0 })],
  ['altered schema', value => { value.schemaVersion = '2.0.0'; return value; }],
  ['forged verdict', value => { value.state = 'UNKNOWN'; return value; }],
  ['wrong aggregate hash', value => { value.certificationSha256 = '0'.repeat(64); return value; }, false],
  ['omitted required authority', value => { value.release.components.pop(); return value; }],
  ['unsupported component version', value => { value.release.components[0].version = '9.0.0'; return value; }],
  ['repaired stack digest with changed inventory', value => { value.release.components[0].content[0].sha256 = '0'.repeat(64); repaired(value.release.components[0], 'contentSha256'); value.release.stackSha256 = sha256(canonicalJson(value.release.components)); return value; }],
  ['reordered authorities', value => { value.authority.adapters.reverse(); return value; }],
  ['conflicting verifier identity', value => { value.authority.verifiers[0].verifierId = 'trace.false-semantic-verifier'; return value; }],
  ['wrong repository tree', value => { value.repository.treeHash = '0'.repeat(40); return value; }],
  ['stale certificate Git', value => { value.repository.commitHash = '0'.repeat(40); return value; }],
  ['wrong source universe expectation', value => { value.manifest.targets[0].sourceFiles.push('src/extra.cs'); return value; }],
  ['omitted contract expectation', value => { value.manifest.contracts.pop(); return value; }],
  ['duplicate target expectation', value => { value.manifest.targets[1] = clone(value.manifest.targets[0]); return value; }],
  ['forged child PASS', value => { value.child = { passed: true }; return value; }],
  ['removed child', value => { delete value.child; return value; }],
  ['omitted required language child', value => { delete value.child.polyglot.childResults.kotlin; repaired(value.child.polyglot, 'aggregateSha256'); repaired(value.child, 'aggregateSha256'); return value; }],
  ['reordered contract summaries with repaired child hash', value => { value.child.contracts.reverse(); repaired(value.child, 'aggregateSha256'); return value; }],
  ['tampered child derived counts and repaired child hash', value => { value.child.crossLanguageEvidence.counts.contractCount++; repaired(value.child, 'aggregateSha256'); return value; }],
  ['forged unsupported consumer binding and repaired child hash', value => { value.child.crossLanguageEvidence.bindings.push({ consumerId: 'forged' }); repaired(value.child, 'aggregateSha256'); return value; }],
  ['forged child candidate with repaired nested hashes', value => {
    const child = value.child.polyglot.childResults.javascript;
    child.candidates[0].name = 'inventedCallable';
    repaired(child, 'resultSha256');
    value.child.polyglot.targets.find(target => target.languageId === 'javascript').resultSha256 = child.resultSha256;
    repaired(value.child.polyglot, 'aggregateSha256'); repaired(value.child, 'aggregateSha256'); return value;
  }],
  ['changed limitations', value => { value.limitations = ['Complete HTTP consumer support']; return value; }],
  ['forged wrongConfirmed count', value => { value.wrongConfirmed = -1; return value; }],
  ['privacy field', value => { value.password = 'sentinel-private-person'; return value; }],
  ['host path reflected in child', value => { value.child.contracts[0].title = 'C:\\private-person\\sentinel'; repaired(value.child, 'aggregateSha256'); return value; }],
  ['file URI reflected in child', value => { value.child.contracts[0].title = 'file:///home/private-person/sentinel'; repaired(value.child, 'aggregateSha256'); return value; }]
];
for (const [name, mutate, repair = true] of mutations) {
  test(`fail closed: ${name}`, async () => {
    const forged = mutate(clone(certificate));
    if (repair) repaired(forged, 'certificationSha256');
    await rejects(() => verifyPolyglotV1Certificate(forged, options));
  });
}

const invalidOptions = [
  ['caller-controlled registry', value => { value.adapterRegistry = { passed: true }; }],
  ['caller-controlled source reader', value => { value.readSource = () => 'sentinel'; }],
  ['caller-controlled PASS', value => { value.passed = true; }],
  ['missing authority options', value => { delete value.kotlinOptions; }],
  ['unsupported language', value => { value.manifest.targets[0].languageId = 'python'; }],
  ['conflicting adapter', value => { value.manifest.targets[0].adapterId = 'trace.kotlin-adapter'; }],
  ['duplicate language', value => { value.manifest.targets[1] = clone(value.manifest.targets[0]); }],
  ['missing required target', value => { value.manifest.targets.pop(); }],
  ['missing required Kotlin configuration', value => { delete value.manifest.targets.find(target => target.languageId === 'kotlin').configuration; }],
  ['missing contracts', value => { value.manifest.contracts = []; }],
  ['duplicate contract', value => { value.manifest.contracts[1] = clone(value.manifest.contracts[0]); }],
  ['duplicate source', value => { value.manifest.targets[0].sourceFiles.push(value.manifest.targets[0].sourceFiles[0]); }],
  ['source traversal', value => { value.manifest.targets[0].sourceFiles = ['../sentinel.cs']; }],
  ['host source path', value => { value.manifest.targets[0].sourceFiles = ['C:\\private-person\\sentinel.cs']; }],
  ['wrong contract hash', value => { value.manifest.contracts[0].contractSha256 = '0'.repeat(64); }],
  ['missing contract file', value => { value.manifest.contracts[0].contractFile = 'missing.json'; }],
  ['stale expected Git', value => { value.manifest.expectedCommit = '0'.repeat(40); }],
  ['malformed expected Git', value => { value.manifest.expectedCommit = 12; }],
  ['repository subtree', value => { value.repositoryPath = join(root, 'src'); }],
  ['secret input reflection', value => { value.manifest.targets[0].configuration = { password: 'sentinel-private-person' }; }],
  ['unsafe native toolchain reflection', value => { value.kotlinOptions.kotlinHome = '/home/private-person/sentinel'; }]
];
for (const [name, mutate] of invalidOptions) {
  test(`fail closed input: ${name}`, async () => {
    const invalid = clone(options); mutate(invalid);
    await rejects(() => certifyPolyglotV1(invalid));
  });
}
test('malformed JSON structures and non-data properties fail closed without evaluating getters', async () => {
  const accessor = clone(certificate);
  Object.defineProperty(accessor, 'child', { enumerable: true, get() { throw new Error('sentinel getter evaluated'); } });
  const cycle = {}; cycle.cycle = cycle;
  const sparse = []; sparse.length = 1;
  for (const invalid of [null, [], cycle, sparse, accessor, { value: NaN }, { value: undefined }, { value: -0 }, new Map(), { [Symbol('sentinel')]: true }]) {
    await rejects(() => verifyPolyglotV1Certificate(invalid, options));
  }
});
test('independent expected manifest is mandatory for verification', async () => {
  const invalid = clone(options); delete invalid.manifest;
  await rejects(() => verifyPolyglotV1Certificate(certificate, invalid));
});
test('dirty/untracked repository and caller concealment with skip-worktree fail closed', async () => {
  const file = join(root, 'untracked.txt');
  writeFileSync(file, 'sentinel');
  try { await rejects(() => certifyPolyglotV1(options)); }
  finally { rmSync(file); }
  git(['update-index', '--skip-worktree', '--', 'src/main.js']);
  writeFileSync(join(root, 'src/main.js'), 'export function forged() { return 2; }');
  try {
    assert.equal(git(['status', '--porcelain']), '');
    await rejects(() => certifyPolyglotV1(options));
    await rejects(() => verifyPolyglotV1Certificate(certificate, options));
  } finally {
    writeFileSync(join(root, 'src/main.js'), source['src/main.js']);
    git(['update-index', '--no-skip-worktree', '--', 'src/main.js']);
  }
});
test('custom Git content filters cannot contribute certification authority', async () => {
  const attributes = join(root, '.git/info/attributes');
  try {
    for (const attribute of ['filter=untrusted-certification-filter', 'ident']) {
      writeFileSync(attributes, `src/main.js ${attribute}\n`);
      assert.equal(git(['status', '--porcelain']), '');
      await rejects(() => certifyPolyglotV1(options));
    }
  } finally { rmSync(attributes); }
});
test('Git symlink source authority rejects instead of following host content', async () => {
  const file = join(root, 'src/main.js');
  const bytes = readFileSync(file);
  // Clean committed symlink authority, portable without Windows privileges.
  git(['config', 'core.symlinks', 'false']);
  const blob = git(['hash-object', '-w', '--', 'src/main.js']);
  git(['update-index', '--cacheinfo', `120000,${blob},src/main.js`]);
  git(['-c', 'user.name=TRACE fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Symlink negative authority']);
  const invalid = clone(options); invalid.manifest.expectedCommit = git(['rev-parse', 'HEAD']);
  assert.equal(git(['status', '--porcelain']), '');
  await rejects(() => certifyPolyglotV1(invalid));
  assert.ok(readFileSync(file).equals(bytes));
});
test('WRONG CONFIRMED = 0 in all passing certification negatives', () => assert.equal(wrongConfirmed, 0));
