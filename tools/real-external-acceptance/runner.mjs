import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, readdirSync, lstatSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve, relative, isAbsolute, sep, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRepository, verifyInstalledStack } from '../../packages/polyglot-v1-certification/src/repository.js';
import { canonicalJson, sha256, safeRelativePath, scanForSecrets, assertNoHostPaths, assertNoSourceBody } from '../../packages/cross-language-contracts/src/manifest.js';
import { bridgeJavaIndexToIR } from '../../packages/evidence-model/src/index.js';
import { createLanguageAnalysisContext, createLanguageAdapterRegistry, createLanguageVerifierRegistry, runLanguageAdapter, verifyLanguageAdapterResult } from '../../packages/language-adapter-sdk/src/index.js';
import { createTypeScriptAdapter, createTypeScriptVerifier } from '../../packages/javascript-typescript-adapter/src/index.js';

const traceRoot = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const javaPrefix = 'services/java-indexer/src/main/java/dev/trace/indexer/';
const javaRuntime = ['CallsiteRecord.java', 'IndexRecord.java', 'JavaIndexer.java', 'Main.java'].map(f => javaPrefix + f);
export function stop(reason) {
  const error = new Error(reason);
  error.code = reason; error.state = 'TRACE_STOPPED'; error.stack = `TRACE_STOPPED: ${reason}`;
  throw error;
}
function inside(root, path) {
  const rel = relative(root, path);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}
function git(root, args) {
  return execFileSync('git', ['--no-replace-objects', '-c', `safe.directory=${root.replaceAll('\\', '/')}`, '-C', root, ...args],
    { windowsHide: true, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
}
export function inspect(root, expectedHead, expectedOrigin, expectedBranch) {
  if (!/^[a-f0-9]{40}$/u.test(expectedHead || '')) stop('EXPECTED_HEAD_INVALID');
  if (inside(traceRoot, root) || inside(root, traceRoot)) stop('REPOSITORY_NOT_EXTERNAL');
  if (realpathSync(git(root, ['rev-parse', '--show-toplevel']).toString().trim()) !== root) stop('REPOSITORY_ROOT_INVALID');
  const head = git(root, ['rev-parse', 'HEAD']).toString().trim();
  if (head !== expectedHead) stop('EXTERNAL_HEAD_MISMATCH');
  if (git(root, ['status', '--porcelain=v1', '--untracked-files=all']).length) stop('EXTERNAL_TREE_DIRTY');
  const origin = git(root, ['remote', 'get-url', 'origin']).toString().trim();
  const branch = git(root, ['branch', '--show-current']).toString().trim();
  if (!expectedOrigin || origin !== expectedOrigin || !expectedBranch || branch !== expectedBranch) stop('EXTERNAL_IDENTITY_MISMATCH');
  const historyCount = Number(git(root, ['rev-list', '--count', head]).toString().trim());
  if (!Number.isSafeInteger(historyCount) || historyCount < 2) stop('REAL_HISTORY_REQUIRED');
  return { commitHash: head, treeHash: git(root, ['rev-parse', 'HEAD^{tree}']).toString().trim(), origin, branch, historyCount };
}
export async function validateAnchor(anchor, repository, allowed) {
  if (!anchor || !allowed.has(safeRelativePath(anchor.file)) || anchor.commitHash !== repository.identity.commitHash) stop('SOURCE_AUTHORITY_INVALID');
  if (sha256(await repository.readSource(anchor.file)) !== anchor.sourceSha256) stop('SOURCE_DIGEST_MISMATCH');
}
function native(command, args, cwd) {
  try { return execFileSync(command, args, { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch { stop('LOCAL_JAVA_EXECUTION_REJECTED'); }
}
function physicalJavaUniverse(root, prefix) {
  const path = resolve(root, prefix);
  if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) stop('JAVA_SOURCE_UNIVERSE_INVALID');
  const files = [];
  for (const item of readdirSync(path, { withFileTypes: true })) {
    const file = `${prefix}/${item.name}`;
    if (realpathSync(resolve(root, file)) !== resolve(root, file)) stop('JAVA_SOURCE_UNIVERSE_INVALID');
    if (item.isDirectory()) files.push(...physicalJavaUniverse(root, file));
    else if (!item.isFile()) stop('JAVA_SOURCE_UNIVERSE_INVALID');
    else if (file.endsWith('.java')) files.push(file);
  }
  return files.sort();
}
// CLI-process scope only. Git ownership trust and optional-lock suppression are
// ephemeral; no global Git config or external index is changed.
export async function accept(options) {
  const root = realpathSync(options.repositoryRoot);
  const output = realpathSync(options.outputDirectory);
  if (inside(root, output) || inside(output, root)) stop('OUTPUT_NOT_EXTERNAL');
  const saved = { ...process.env };
  const count = Number(process.env.GIT_CONFIG_COUNT || 0);
  process.env.GIT_CONFIG_COUNT = String(count + 1);
  process.env[`GIT_CONFIG_KEY_${count}`] = 'safe.directory';
  process.env[`GIT_CONFIG_VALUE_${count}`] = root.replaceAll('\\', '/');
  process.env.GIT_OPTIONAL_LOCKS = '0';
  try {
    const identity = inspect(root, options.expectedHead, options.expectedOrigin, options.expectedBranch);
    const release = verifyInstalledStack();
    const backend = safeRelativePath(options.javaBackendRoot);
    if (backend === '.') stop('JAVA_ROOT_INVALID');
    const javaFiles = git(root, ['ls-tree', '-rz', '--name-only', identity.commitHash, '--', `${backend}/src/main/java/`])
      .toString('utf8').split('\0').filter(f => f.endsWith('.java')).sort();
    if (canonicalJson(physicalJavaUniverse(root, `${backend}/src/main/java`)) !== canonicalJson(javaFiles)) stop('JAVA_SOURCE_UNIVERSE_INVALID');
    const tsFiles = options.typescriptFiles.map(safeRelativePath).sort();
    if (!javaFiles.length || !tsFiles.length || new Set(tsFiles).size !== tsFiles.length || tsFiles.some(f => !/\.tsx?$/u.test(f))) stop('TWO_SOURCE_LINES_REQUIRED');
    const files = [...javaFiles, ...tsFiles];
    const repository = openRepository(root, identity.commitHash, { targets: [{ sourceFiles: files }], contracts: [] });
    const sources = [];
    for (const file of files) {
      const bytes = await repository.readSource(file);
      // Java's locked indexer hashes physical bytes. This bounded harness
      // requires literal committed Java bytes instead of remapping its hashes.
      if (javaFiles.includes(file) && !readFileSync(resolve(root, file)).equals(bytes)) stop('JAVA_COMMITTED_BYTES_REQUIRED');
      const entry = git(root, ['ls-tree', identity.commitHash, '--', file]).toString();
      const blob = /^100(?:644|755) blob ([a-f0-9]{40})\t/u.exec(entry);
      if (!blob) stop('TRACKED_ORDINARY_BLOB_REQUIRED');
      sources.push({ file, gitBlob: blob[1], sourceSha256: sha256(bytes) });
    }
    const work = mkdtempSync(join(output, 'execution-'));
    const classes = join(work, 'classes'); mkdirSync(classes);
    const traceHead = git(traceRoot, ['rev-parse', 'HEAD']).toString().trim();
    const readJavaAuthority = () => javaRuntime.map(file => {
      const attributes = git(traceRoot, ['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', file]).toString('utf8').split('\0');
      if ([attributes[2], attributes[5], attributes[8]].some(value => !['unspecified', 'unset'].includes(value))) stop('JAVA_RUNTIME_TRANSFORMATION_REJECTED');
      const committed = git(traceRoot, ['show', `${traceHead}:${file}`]);
      const physical = readFileSync(resolve(traceRoot, file));
      if (!physical.equals(committed) && !physical.equals(git(traceRoot, ['cat-file', '--filters', `${traceHead}:${file}`]))) stop('JAVA_RUNTIME_AUTHORITY_CHANGED');
      return { file, sha256: sha256(committed) };
    });
    const javaAuthority = readJavaAuthority();
    native(options.javac || 'javac', ['-encoding', 'UTF-8', '-proc:none', '-d', classes, ...javaRuntime.map(f => resolve(traceRoot, f))], work);
    function index(name) {
      const path = join(work, name);
      native(options.java || 'java', ['-cp', classes, 'dev.trace.indexer.Main', root, resolve(root, backend), path], work);
      return JSON.parse(readFileSync(path, 'utf8'));
    }
    const javaIndex = index('java-first.json');
    if (canonicalJson(javaIndex) !== canonicalJson(index('java-second.json'))) stop('JAVA_NONDETERMINISTIC');
    if (javaIndex.git.commitHash !== identity.commitHash || javaIndex.git.isClean !== true || !javaIndex.records.length) stop('JAVA_EVIDENCE_REQUIRED');
    const allowed = new Set(files);
    for (const record of javaIndex.records) {
      await validateAnchor({ file: record.relativeFile, commitHash: javaIndex.git.commitHash, sourceSha256: record.fileSha256 }, repository, allowed);
    }
    const javaIR = bridgeJavaIndexToIR({ javaIndex, repositoryRoot: '.' });
    for (const node of javaIR.nodes.filter(n => n.verificationState === 'CONFIRMED')) await validateAnchor(node.sourceAnchor, repository, allowed);
    // The bridge is an existing authority, not a new Java SDK verifier. This
    // acceptance slice accepts source nodes/containment; Java call/persistence closure
    // requires a separately bounded relationship validation design.
    const javaNodes = new Map(javaIR.nodes.map(n => [n.id, n]));
    for (const edge of javaIR.edges.filter(e => e.verificationState === 'CONFIRMED')) {
      const from = javaNodes.get(edge.from), to = javaNodes.get(edge.to);
      if (edge.kind !== 'declares' || from?.kind !== 'type' || to?.kind !== 'callable' ||
          !javaIndex.records.some(r => r.className === from.canonicalSymbol && r.canonicalIdentity === to.canonicalSymbol && r.methodId === edge.evidence?.methodId)) stop('JAVA_RELATIONSHIP_CLOSURE_UNSUPPORTED');
      await validateAnchor(from.sourceAnchor, repository, allowed);
      await validateAnchor(to.sourceAnchor, repository, allowed);
    }
    const context = createLanguageAnalysisContext({ repositoryRootIdentity: '.', git: { commitHash: identity.commitHash, isClean: true }, configuration: { sourceFiles: tsFiles }, readSource: repository.readSource });
    const registry = createLanguageAdapterRegistry([createTypeScriptAdapter()]);
    const verifierRegistry = createLanguageVerifierRegistry([createTypeScriptVerifier()]);
    const environment = { registry, verifierRegistry, context };
    const runTS = () => runLanguageAdapter({ ...environment, adapterId: 'trace.typescript-adapter', verifierId: 'trace.typescript-semantic-verifier' });
    const typescript = await runTS();
    if (canonicalJson(typescript) !== canonicalJson(await runTS())) stop('TYPESCRIPT_NONDETERMINISTIC');
    await verifyLanguageAdapterResult(typescript, environment);
    const receipts = new Set(typescript.candidates.filter(c => c.verificationState === 'CONFIRMED' && c.verificationReceipt).map(c => c.candidateKey));
    for (const candidate of typescript.candidates.filter(c => c.verificationState === 'CONFIRMED')) {
      if (!receipts.has(candidate.candidateKey)) stop('VERIFICATION_RECEIPT_REQUIRED');
      if (candidate.sourceAnchor) await validateAnchor(candidate.sourceAnchor, repository, allowed);
      for (const evidence of candidate.evidence || []) if (evidence.sourceAnchor) await validateAnchor(evidence.sourceAnchor, repository, allowed);
    }
    for (const item of [...typescript.ir.nodes, ...typescript.ir.edges].filter(i => i.verificationState === 'CONFIRMED')) {
      if (!receipts.has(item.metadata?.candidateKey)) stop('IR_RECEIPT_REQUIRED');
      if (item.sourceAnchor) await validateAnchor(item.sourceAnchor, repository, allowed);
    }
    if (!typescript.ir.nodes.some(n => n.kind === 'callable' && n.verificationState === 'CONFIRMED')) stop('TYPESCRIPT_CALLABLE_REQUIRED');
    await repository.recheck();
    if (canonicalJson(physicalJavaUniverse(root, `${backend}/src/main/java`)) !== canonicalJson(javaFiles) ||
        canonicalJson(readJavaAuthority()) !== canonicalJson(javaAuthority) ||
        canonicalJson(inspect(root, options.expectedHead, options.expectedOrigin, options.expectedBranch)) !== canonicalJson(identity) || canonicalJson(verifyInstalledStack()) !== canonicalJson(release)) stop('FINAL_AUTHORITY_CHANGED');
    const payload = {
      version: 1, scope: 'TRACE-032.1-REAL-EXTERNAL-SOURCE-SUBSET', repository: identity,
      expectedUniverse: { javaBackendRoot: backend, javaFiles, typescriptFiles: tsFiles }, sources,
      authority: { release, javaRuntime: javaAuthority }, javaIndex, javaIR, typescript,
      counts: { javaRecords: javaIndex.records.length, javaNodes: javaIR.nodes.length, javaEdges: javaIR.edges.length,
        typescriptCandidates: typescript.candidates.length, typescriptNodes: typescript.ir.nodes.length, typescriptEdges: typescript.ir.edges.length },
      boundaries: [{ state: 'TRACE_STOPPED', reason: 'Gradle project/build graph not analyzed; explicit source subset only.' },
        { state: 'TRACE_STOPPED', reason: 'Cross-language/HTTP consumption and Java call/persistence relationship closure unsupported by this acceptance slice.' },
        { state: 'UNVERIFIED', reason: 'TypeScript callback, dynamic and ambient-package calls have no confirmed target in this declared subset.' }],
      externalCleanBefore: true, externalCleanAfter: true, wrongConfirmed: 0
    };
    scanForSecrets(payload); assertNoHostPaths(payload); assertNoSourceBody(payload, repository.bodies);
    return { ...payload, reportSha256: sha256(canonicalJson(payload)) };
  } catch (error) {
    if (error?.state === 'TRACE_STOPPED' && error.code) throw error;
    stop('REAL_EXTERNAL_ACCEPTANCE_REJECTED');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}
export function compareReport(actual, expected) {
  if (canonicalJson(actual) !== canonicalJson(expected)) stop('REPORT_RECONSTRUCTION_MISMATCH');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 3) stop('ARGUMENTS_REQUIRED');
    const [repositoryRoot, manifestFile, outputDirectory] = args;
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const report = await accept({ ...manifest, repositoryRoot, outputDirectory });
    const reportFile = join(realpathSync(outputDirectory), 'report.json');
    writeFileSync(reportFile, canonicalJson(report) + '\n', { flag: 'wx' });
    console.log(canonicalJson({ state: 'ACCEPTANCE_EVIDENCE_PRODUCED', counts: report.counts, wrongConfirmed: report.wrongConfirmed, reportSha256: report.reportSha256 }));
  } catch (error) {
    console.error(canonicalJson({ state: 'TRACE_STOPPED', reason: error?.code || 'REAL_EXTERNAL_ACCEPTANCE_REJECTED' })); process.exitCode = 1;
  }
}
