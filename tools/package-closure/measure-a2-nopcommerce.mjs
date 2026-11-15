// A2 read-only acceptance probe. A rejected closure is measured as stopped,
// never as a zero-error compilation or a successful loss of call coverage.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { buildPackageClosure, createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { traceImplementationSha256 } from '../../pilot/runtime/analysis-cache.mjs';

const root = resolve(process.argv[2]), source = resolve(process.argv[3]), output = resolve(process.argv[4]);
const git = (args, cwd = process.cwd()) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
for (const customer of [root, source]) {
  const rel = relative(customer, output);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)) throw Error('OUTPUT_IN_CUSTOMER_REPOSITORY');
}
if (git(['status', '--porcelain=v1'])) throw Error('EXACT_CLEAN_CANDIDATE_REQUIRED');
const paths = git(['ls-files', '-z'], root).split('\0').filter(path => /\.(?:cs|csproj)$/iu.test(path) && !path.split('/').some(part => ['bin', 'obj'].includes(part))).sort();
const bytes = new Map(paths.map(path => [path, readFileSync(join(root, path))]));
for (const [path, data] of bytes) if (!data.equals(readFileSync(join(source, path)))) throw Error('SOURCE_COPY_MISMATCH');
const projects = new Map([...bytes].filter(([path]) => path.endsWith('.csproj')));
const inputs = new Map([...bytes].map(([path, data]) => [path, hash(data)]));
for (const path of git(['ls-files', '-z'], root).split('\0').filter(path => /\.(?:props|targets)$/iu.test(path) || path === 'global.json')) {
  inputs.set(path, hash(readFileSync(join(root, path))));
}
for (const path of projects.keys()) {
  const asset = join(dirname(path), 'obj/project.assets.json');
  if (existsSync(join(root, asset))) inputs.set(asset, hash(readFileSync(join(root, asset))));
}
const sourceSetSha256 = hash(JSON.stringify([...bytes].map(([path, data]) => [path, hash(data)])));
const receipt = { schemaVersion: 'trace.csharp.pkg-a2-nopcommerce/1', candidate: git(['rev-parse', 'HEAD']), cleanTree: true,
  implementation: traceImplementationSha256(), sourceSetSha256, sourceCopiesEqual: true,
  sourceFiles: paths.filter(path => path.endsWith('.cs')).length, projects: projects.size,
  after: { state: 'UNKNOWN', semanticErrors: null, invocationCount: null, unresolvedInvocationCount: null,
    emittedRelationCandidates: null, confirmedRelations: null, wrongConfirmed: null },
  internetMB: 0, customerWrites: 0, restore: 0, build: 0 };
const context = () => ({ repositoryRootIdentity: root, git: { commitHash: git(['rev-parse', 'HEAD'], root), isClean: false },
  configuration: { sourceFiles: paths.filter(path => path.endsWith('.cs')), projectFiles: [...projects.keys()] },
  readSource: async path => Buffer.from(bytes.get(path)) });
try {
  let closure;
  try { closure = buildPackageClosure(root, projects); }
  catch (error) {
    if (error.code !== 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED' || error.state !== 'TRACE_STOPPED') throw error;
    const reason = /proven: ([A-Z0-9_]+)\./u.exec(error.message)?.[1];
    if (!reason) throw Error('NONPORTABLE_STOP_REASON');
    receipt.after = { ...receipt.after, state: 'TRACE_STOPPED', code: error.code, reason };
  }
  if (closure) throw Error('CLOSURE_CHANGED_REQUIRES_FULL_MEASUREMENT');
  // Exercise the production entry point separately from the direct resolver.
  try { await createCsharpAdapter().analyze(context()); throw Error('ANALYZER_DID_NOT_STOP'); }
  catch (error) { if (error.code !== receipt.after.code || error.state !== 'TRACE_STOPPED') throw error; receipt.analyzerStopped = true; }
  // Independently reconstruct closure in the verifier. A minimal anchor probe
  // tests this early barrier; it is not represented as an AST_CALL oracle sample.
  const first = paths.find(path => path.endsWith('.cs'));
  const proof = await createCsharpVerifier().verifyClaim({ claim: { languageId: 'csharp', candidateType: 'NODE', nodeKind: 'module',
    candidateKey: `module:${first}`, name: first, sourceAnchor: { file: first, line: 1, column: 0,
      sourceSha256: hash(bytes.get(first)) } } }, context());
  if (proof.verified) throw Error('VERIFIER_CONFIRMED_UNPROVEN_CLOSURE');
  receipt.verifierRejected = true;
  Object.assign(receipt.after, { emittedRelationCandidates: 0, confirmedRelations: 0, wrongConfirmed: 0 });
  for (const [path, sha256] of inputs) if (hash(readFileSync(join(root, path))) !== sha256) throw Error('RUNTIME_INPUT_DRIFT');
  for (const [path, data] of bytes) if (!data.equals(readFileSync(join(source, path)))) throw Error('SOURCE_INPUT_DRIFT');
  receipt.readOnlyInputsUnchanged = true; receipt.inputCount = inputs.size;
  receipt.inputSetSha256 = hash(JSON.stringify([...inputs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
  writeFileSync(output, JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ sourceFiles: receipt.sourceFiles, projects: receipt.projects, ...receipt.after }));
} finally { disposeSharedWorker(); }
