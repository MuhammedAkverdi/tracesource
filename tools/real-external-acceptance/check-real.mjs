// Explicit real-system checks. Runtime inputs are mandatory; no fixture or
// default repository can silently stand in for the acceptance source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, mkdtempSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accept, compareReport, inspect, validateAnchor } from './runner.mjs';
import { openRepository } from '../../packages/polyglot-v1-certification/src/repository.js';
import { canonicalJson, sha256 } from '../../packages/cross-language-contracts/src/manifest.js';
import { createLanguageAnalysisContext } from '../../packages/language-adapter-sdk/src/index.js';
import { createTypeScriptVerifier } from '../../packages/javascript-typescript-adapter/src/index.js';
import { loadTypeScript } from '../../packages/javascript-typescript-adapter/src/compiler.js';

for (const key of ['TRACE_REAL_EXTERNAL_ROOT', 'TRACE_REAL_EXTERNAL_MANIFEST', 'TRACE_REAL_EXTERNAL_REPORT', 'TRACE_REAL_EXTERNAL_OUTPUT']) {
  if (!process.env[key]) throw new Error('Explicit real acceptance runtime inputs required.');
}
const root = realpathSync(process.env.TRACE_REAL_EXTERNAL_ROOT);
const output = realpathSync(process.env.TRACE_REAL_EXTERNAL_OUTPUT);
const manifest = JSON.parse(readFileSync(process.env.TRACE_REAL_EXTERNAL_MANIFEST, 'utf8'));
const report = JSON.parse(readFileSync(process.env.TRACE_REAL_EXTERNAL_REPORT, 'utf8'));
const options = { ...manifest, repositoryRoot: root, outputDirectory: output };
process.env.GIT_OPTIONAL_LOCKS = '0';
const count = Number(process.env.GIT_CONFIG_COUNT || 0);
process.env.GIT_CONFIG_COUNT = String(count + 1);
process.env[`GIT_CONFIG_KEY_${count}`] = 'safe.directory';
process.env[`GIT_CONFIG_VALUE_${count}`] = root.replaceAll('\\', '/');
function git(args, env = process.env) {
  return execFileSync('git', ['--no-replace-objects', '-C', root, ...args], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
}
const files = report.sources.map(s => s.file);
const repository = () => openRepository(root, manifest.expectedHead, { targets: [{ sourceFiles: files }], contracts: [] });

test('original real source report reconstructs independently and deterministically', async () => {
  const reconstructed = await accept(options);
  compareReport(report, reconstructed);
  writeFileSync(join(output, 'reconstructed-report.json'), canonicalJson(reconstructed) + '\n');
  assert.equal(report.wrongConfirmed, 0);
  assert.ok(report.counts.javaRecords > 0 && report.typescript.ir.nodes.some(n => n.kind === 'callable'));
  assert.ok(report.repository.historyCount > 1);
});
test('all real source hashes and Git object identities reconstruct from exact HEAD', () => {
  for (const source of report.sources) {
    assert.equal(sha256(git(['show', `${manifest.expectedHead}:${source.file}`])), source.sourceSha256);
    assert.equal(git(['rev-parse', `${manifest.expectedHead}:${source.file}`]).toString().trim(), source.gitBlob);
  }
});
test('every confirmed real IR item has exact source/receipt or compiler declaration authority', async () => {
  const authority = repository(), allowed = new Set(files);
  for (const node of [...report.javaIR.nodes, ...report.typescript.ir.nodes].filter(n => n.verificationState === 'CONFIRMED')) await validateAnchor(node.sourceAnchor, authority, allowed);
  const javaNodes = new Map(report.javaIR.nodes.map(n => [n.id, n]));
  for (const edge of report.javaIR.edges.filter(e => e.verificationState === 'CONFIRMED')) {
    assert.equal(edge.kind, 'declares');
    assert.ok(report.javaIndex.records.some(r => r.className === javaNodes.get(edge.from).canonicalSymbol && r.canonicalIdentity === javaNodes.get(edge.to).canonicalSymbol && r.methodId === edge.evidence.methodId));
  }
  const receipts = new Set(report.typescript.candidates.filter(c => c.verificationReceipt && c.verificationState === 'CONFIRMED').map(c => c.candidateKey));
  for (const item of [...report.typescript.ir.nodes, ...report.typescript.ir.edges].filter(i => i.verificationState === 'CONFIRMED')) assert.ok(receipts.has(item.metadata.candidateKey));
});
test('wrong expected external HEAD fails closed on original repository', async () => {
  await assert.rejects(accept({ ...options, expectedHead: '0'.repeat(40) }), /EXTERNAL_HEAD_MISMATCH/u);
});
test('dirty real Git view rejected using an owned alternate index; external index/source untouched', async () => {
  const work = mkdtempSync(join(output, 'dirty-index-'));
  const index = join(work, 'index');
  const actualIndex = git(['rev-parse', '--git-path', 'index']).toString().trim();
  const original = readFileSync(join(root, actualIndex));
  copyFileSync(join(root, actualIndex), index);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  git(['update-index', '--force-remove', '--', files[0]], env);
  assert.ok(git(['status', '--porcelain=v1'], env).length);
  const previous = process.env.GIT_INDEX_FILE;
  process.env.GIT_INDEX_FILE = index;
  try { await assert.rejects(accept(options), /EXTERNAL_TREE_DIRTY/u); }
  finally { if (previous === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = previous; }
  assert.deepEqual(readFileSync(join(root, actualIndex)), original);
  assert.equal(git(['status', '--porcelain=v1', '--untracked-files=all']).length, 0);
});
test('real source digest mismatch and stale commit anchors reject', async () => {
  const authority = repository(), source = report.sources[0], allowed = new Set(files);
  await assert.rejects(validateAnchor({ file: source.file, commitHash: manifest.expectedHead, sourceSha256: '0'.repeat(64) }, authority, allowed), /SOURCE_DIGEST_MISMATCH/u);
  await assert.rejects(validateAnchor({ file: source.file, commitHash: '0'.repeat(40), sourceSha256: source.sourceSha256 }, authority, allowed), /SOURCE_AUTHORITY_INVALID/u);
});
test('real repository path escape and untracked ordinary file cannot establish authority', async () => {
  const outside = '../outside.ts';
  await assert.rejects(validateAnchor({ file: outside, commitHash: manifest.expectedHead }, repository(), new Set([outside])));
  // .git/HEAD exists, is ordinary, and is not a tracked source blob. No file is
  // created in Conductor, and no credential-bearing Git config is read.
  const untracked = openRepository(root, manifest.expectedHead, { targets: [{ sourceFiles: ['.git/HEAD'] }], contracts: [] });
  await assert.rejects(untracked.readSource('.git/HEAD'), e => e.state === 'TRACE_STOPPED');
});
test('real callback cannot be promoted to a confirmed call to an unrelated real function', async () => {
  const file = manifest.typescriptFiles[0], bytes = git(['show', `${manifest.expectedHead}:${file}`]);
  const ts = loadTypeScript(), ast = ts.createSourceFile(file, bytes.toString('utf8'), ts.ScriptTarget.Latest, true);
  let callback;
  const walk = node => { if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'aplFun') callback = node; ts.forEachChild(node, walk); };
  walk(ast); assert.ok(callback, 'real array helper callback required by this bounded negative');
  const from = report.typescript.candidates.find(c => c.name === 'adjust');
  const to = report.typescript.candidates.find(c => c.name === 'remove');
  assert.ok(from && to);
  const position = ast.getLineAndCharacterOfPosition(callback.getStart(ast));
  const claim = { candidateKey: 'real-callback-negative', candidateType: 'RELATION', languageId: 'typescript', relationKind: 'calls', from: from.candidateKey, to: to.candidateKey,
    endpoints: { from, to }, verificationState: 'CONFIRMED', evidence: [{ type: 'EXACT_RELATION', proof: 'EXACT_CALL', verificationState: 'CONFIRMED', sourceAnchor: { file, line: position.line + 1, column: position.character, commitHash: manifest.expectedHead, sourceSha256: sha256(bytes) } }] };
  const authority = repository();
  const context = createLanguageAnalysisContext({ repositoryRootIdentity: '.', git: { commitHash: manifest.expectedHead, isClean: true }, configuration: { sourceFiles: manifest.typescriptFiles }, readSource: authority.readSource });
  assert.equal((await createTypeScriptVerifier().verifyClaim({ claim }, context)).verified, false);
  assert.equal(report.typescript.candidates.some(c => c.relationKind === 'calls' && c.from === from.candidateKey && c.to === to.candidateKey && c.verificationState === 'CONFIRMED'), false);
});
test('portable real report has no absolute host paths and output-inside-source rejects', async () => {
  const portable = canonicalJson(report);
  assert.equal(/(?:^|["\s])[A-Za-z]:[\\/]|C:\\\\Users|execution-/u.test(portable), false);
  await assert.rejects(accept({ ...options, outputDirectory: root }), /OUTPUT_NOT_EXTERNAL/u);
});
test('final original external identity and clean tree remain exact', () => {
  assert.deepEqual(inspect(root, manifest.expectedHead, manifest.expectedOrigin, manifest.expectedBranch), report.repository);
  assert.equal(git(['status', '--porcelain=v1', '--untracked-files=all']).length, 0);
});
