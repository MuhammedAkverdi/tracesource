// Acceptance consumer, not a new TRACE runtime. All TRACE operations below
// call existing public exports from independently assembled release artifacts.
import { readFileSync, writeFileSync, realpathSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { resolve, relative, isAbsolute, join, sep, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { registerHooks, createRequire } from 'node:module';

const hash = b => createHash('sha256').update(b).digest('hex');
const canonical = v => v === null || typeof v !== 'object' ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
const stop = reason => { const e = new Error(reason); e.reason = reason; throw e; };
const root = realpathSync(process.cwd());
const local = path => { const rel = relative(root, path); return rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`); };
function safe(file) { if (typeof file !== 'string' || /[:\\]/u.test(file) || file.startsWith('/') || file.split('/').some(p => !p || p === '.' || p === '..')) stop('RELATIVE_PATH_REQUIRED'); return file; }
function walk(path) {
  if (realpathSync(path) !== resolve(path) || !lstatSync(path).isDirectory()) stop('PACKAGED_PATH_INVALID');
  return readdirSync(path, { withFileTypes: true }).flatMap(e => {
    const p = join(path, e.name);
    if (realpathSync(p) !== p || e.isSymbolicLink()) stop('PACKAGED_PATH_INVALID');
    if (e.isDirectory()) return walk(p);
    if (!e.isFile()) stop('PACKAGED_PATH_INVALID');
    return [p];
  });
}
function discover(name) {
  const executable = process.platform === 'win32' ? `${name}.exe` : name;
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    const path = join(directory, executable);
    if (existsSync(path) && lstatSync(path).isFile()) return path;
  }
  stop(`RUNTIME_${name.toUpperCase()}_UNAVAILABLE`);
}
function run(exe, args, cwd = root) {
  try { return execFileSync(exe, args, { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }); }
  catch { stop('LOCAL_TOOL_EXECUTION_REJECTED'); }
}
try {
  if (process.argv.length !== 5 || realpathSync(fileURLToPath(import.meta.url)) !== join(root, 'operator-consumer.mjs')) stop('OPERATOR_CWD_REQUIRED');
  for (const key of Object.keys(process.env)) {
    if (/^TRACE_/iu.test(key) || ['NODE_PATH', 'NODE_OPTIONS', 'JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', 'CLASSPATH'].includes(key) && process.env[key] || key === 'NODE_ENV' && process.env[key] === 'test') stop('AUTHORITY_ENVIRONMENT_FORBIDDEN');
  }
  if (!process.permission || !process.permission.has('fs.read', root)) stop('OPERATOR_PERMISSION_BOUNDARY_REQUIRED');
  const [externalInput, expectedInput, evidenceOutput] = process.argv.slice(2);
  const external = realpathSync(externalInput);
  const output = realpathSync(evidenceOutput);
  if (!local(output) || !process.permission.has('fs.write', output) || local(external) || external === root || process.permission.has('fs.write', external)) stop('EXTERNAL_READ_ONLY_BOUNDARY_REQUIRED');
  const expected = JSON.parse(readFileSync(expectedInput, 'utf8'));
  const trusted = JSON.parse(readFileSync(join(root, 'trusted-release.json'), 'utf8'));
  if (!/^[a-f0-9]{40}$/u.test(trusted.traceSourceCommit) || !/^[a-f0-9]{40}$/u.test(expected.expectedHead)) stop('EXACT_IDENTITY_REQUIRED');
  // A2-003: Cross-check TRACE source identity against independently fixed
  // launch authority. A post-assembly forgery of trusted-release.json alone
  // cannot redefine the certified source commit.
  if (typeof expected.expectedTraceSourceCommit !== 'string' || !/^[a-f0-9]{40}$/u.test(expected.expectedTraceSourceCommit)) stop('EXACT_IDENTITY_REQUIRED');
  if (trusted.traceSourceCommit !== expected.expectedTraceSourceCommit) stop('SOURCE_AUTHORITY_MISMATCH');
  const installed = new Map();
  for (const artifact of trusted.artifacts) {
    const path = join(root, 'artifacts', safe(artifact.artifactFilename));
    if (!existsSync(path)) stop('PACKAGED_ARTIFACT_MISSING');
    if (hash(readFileSync(path)) !== artifact.sha256) stop('PACKAGED_ARTIFACT_HASH_MISMATCH');
    for (const f of artifact.installedFiles || []) {
      const file = safe(f.file);
      if (installed.has(file) || !existsSync(join(root, file))) stop('PACKAGED_CONTENT_MISSING');
      if (hash(readFileSync(join(root, file))) !== f.sha256) stop('PACKAGED_CONTENT_HASH_MISMATCH');
      installed.set(file, f.sha256);
    }
  }
  const actual = walk(join(root, 'node_modules')).map(p => relative(root, p).split(sep).join('/')).sort();
  if (canonical(actual) !== canonical([...installed.keys()].sort())) stop('PACKAGED_CONTENT_UNIVERSE_MISMATCH');
  const origins = new Set();
  const check = url => {
    if (url.startsWith('node:')) return;
    if (!url.startsWith('file:')) stop('MODULE_ORIGIN_FORBIDDEN');
    let path;
    try { path = realpathSync(fileURLToPath(url)); } catch { stop('MODULE_ORIGIN_FORBIDDEN'); }
    const file = relative(root, path).split(sep).join('/');
    if (!local(path) || !installed.has(file) || hash(readFileSync(path)) !== installed.get(file)) stop('MODULE_ORIGIN_FORBIDDEN');
    origins.add(file);
  };
  registerHooks({ resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context); check(result.url); return result;
  }, load(url, context, nextLoad) { check(url); return nextLoad(url, context); } });
  if (expected.prohibitedModule) {
    try { await import(expected.prohibitedModule); } catch { stop('MODULE_ORIGIN_FORBIDDEN'); }
    stop('MODULE_ORIGIN_FORBIDDEN');
  }
  const instrumenter = await import('@trace/frontend-instrumenter');
  const evidence = await import('evidence-model');
  const ts = createRequire(import.meta.url)('typescript');
  const gitExe = discover('git'), javaExe = discover('java');
  const git = args => run(gitExe, ['--no-replace-objects', '-c', `safe.directory=${external.replaceAll('\\', '/')}`, '-C', external, ...args]);
  const identity = () => {
    const commitHash = git(['rev-parse', 'HEAD']).toString().trim();
    if (commitHash !== expected.expectedHead) stop('EXTERNAL_HEAD_MISMATCH');
    if (git(['status', '--porcelain=v1', '--untracked-files=all']).length) stop('EXTERNAL_TREE_DIRTY');
    const origin = git(['remote', 'get-url', 'origin']).toString().trim();
    const branch = git(['branch', '--show-current']).toString().trim();
    if (origin !== expected.expectedOrigin || branch !== expected.expectedBranch) stop('EXTERNAL_IDENTITY_MISMATCH');
    return { commitHash, origin, branch, treeHash: git(['rev-parse', 'HEAD^{tree}']).toString().trim(), historyCount: Number(git(['rev-list', '--count', 'HEAD']).toString()) };
  };
  const initial = identity();
  if (!(initial.historyCount > 1)) stop('REAL_GIT_HISTORY_REQUIRED');
  const sources = new Map();
  const source = file => {
    safe(file);
    const physical = resolve(external, file);
    const rel = relative(external, realpathSync(physical));
    if (rel !== file.split('/').join(sep) || !lstatSync(physical).isFile()) stop('SOURCE_PATH_INVALID');
    const entry = /^100(?:644|755) blob ([a-f0-9]{40})\t/u.exec(git(['ls-tree', initial.commitHash, '--', file]).toString());
    if (!entry) stop('TRACKED_SOURCE_REQUIRED');
    const attr = git(['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', file]).toString().split('\0');
    if ([attr[2], attr[5], attr[8]].some(v => !['unspecified', 'unset'].includes(v))) stop('SOURCE_TRANSFORMATION_FORBIDDEN');
    const committed = git(['show', `${initial.commitHash}:${file}`]);
    const current = readFileSync(physical);
    if (!current.equals(committed) && (!file.endsWith('.tsx') || !current.equals(git(['cat-file', '--filters', `${initial.commitHash}:${file}`])))) stop('SOURCE_COMMITTED_BYTES_REQUIRED');
    sources.set(file, { file, gitBlob: entry[1], sourceSha256: hash(committed), commitHash: initial.commitHash });
    return committed;
  };
  const backend = safe(expected.javaBackendRoot);
  const javaFiles = git(['ls-tree', '-rz', '--name-only', initial.commitHash, '--', `${backend}/src/main/java/`]).toString().split('\0').filter(f => f.endsWith('.java')).sort();
  const physicalJava = walk(resolve(external, backend, 'src/main/java')).filter(p => p.endsWith('.java')).map(p => relative(external, p).split(sep).join('/')).sort();
  if (!javaFiles.length || canonical(javaFiles) !== canonical(physicalJava)) stop('JAVA_SOURCE_UNIVERSE_INVALID');
  javaFiles.forEach(source);
  const javaArtifact = trusted.artifacts.find(a => a.identity === 'dev.trace:java-indexer:1.0.0');
  if (!javaArtifact) stop('PACKAGED_JAVA_INDEXER_MISSING');
  const jar = join(root, 'artifacts', javaArtifact.artifactFilename);
  const log = join(output, 'java-class-origins.log');
  // Ephemeral Git settings for the existing released indexer's own subprocess.
  process.env.GIT_CONFIG_COUNT = '1'; process.env.GIT_CONFIG_KEY_0 = 'safe.directory'; process.env.GIT_CONFIG_VALUE_0 = external.replaceAll('\\', '/');
  process.env.GIT_OPTIONAL_LOCKS = '0';
  const index = name => {
    const path = join(output, name);
    run(javaExe, [`-Xlog:class+load=info:file=${relative(root, log).split(sep).join('/')}`, '-jar', jar, external, resolve(external, backend), path]);
    return JSON.parse(readFileSync(path, 'utf8'));
  };
  const javaIndex = index('java-first.json');
  if (canonical(javaIndex) !== canonical(index('java-second.json')) || javaIndex.git.commitHash !== initial.commitHash || javaIndex.git.isClean !== true || !javaIndex.records.length) stop('JAVA_RECONSTRUCTION_REJECTED');
  for (const r of javaIndex.records) if (!sources.has(r.relativeFile) || r.fileSha256 !== sources.get(r.relativeFile).sourceSha256) stop('JAVA_SOURCE_ANCHOR_REJECTED');
  const javaIR = evidence.bridgeJavaIndexToIR({ javaIndex, repositoryRoot: '.' });
  const javaNodes = new Map(javaIR.nodes.map(n => [n.id, n]));
  for (const n of javaIR.nodes.filter(n => n.verificationState === 'CONFIRMED')) if (!n.sourceAnchor || n.sourceAnchor.commitHash !== initial.commitHash || sources.get(n.sourceAnchor.file)?.sourceSha256 !== n.sourceAnchor.sourceSha256) stop('JAVA_IR_ANCHOR_REJECTED');
  for (const e of javaIR.edges.filter(e => e.verificationState === 'CONFIRMED')) if (e.kind !== 'declares' || !javaIndex.records.some(r => r.className === javaNodes.get(e.from)?.canonicalSymbol && r.canonicalIdentity === javaNodes.get(e.to)?.canonicalSymbol && r.methodId === e.evidence?.methodId)) stop('JAVA_RELATIONSHIP_UNSUPPORTED');
  const classOrigins = readFileSync(log, 'utf8').split(/\r?\n/u).filter(l => /dev\.trace\.indexer\./u.test(l));
  const ordinaryClassOrigins = classOrigins.filter(l => !l.includes('$$Lambda/'));
  const ordinaryClasses = new Set(ordinaryClassOrigins.map(l => /\] (dev\.trace\.indexer\.\S+) source:/u.exec(l)?.[1]));
  if (!ordinaryClassOrigins.length || ordinaryClassOrigins.some(l => {
    const origin = /source: (file:\S+)\s*$/u.exec(l)?.[1];
    try {
      const loaded = lstatSync(fileURLToPath(origin)), packaged = lstatSync(jar);
      return !origin || loaded.dev !== packaged.dev || loaded.ino !== packaged.ino || hash(readFileSync(fileURLToPath(origin))) !== javaArtifact.sha256;
    } catch { return true; }
  }) || classOrigins.filter(l => l.includes('$$Lambda/')).some(l => !ordinaryClasses.has(/source: (\S+)\s*$/u.exec(l)?.[1]))) stop('JAVA_CLASS_ORIGIN_REJECTED');
  const file = safe(expected.typescriptFile), bytes = source(file);
  if (!file.endsWith('.tsx')) stop('TYPESCRIPT_SOURCE_REQUIRED');
  const ast = ts.createSourceFile(file, bytes.toString('utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (ast.parseDiagnostics.length) stop('TYPESCRIPT_PARSE_REJECTED');
  const jsx = new Map();
  const visit = n => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const p = ast.getLineAndCharacterOfPosition(n.getStart(ast));
      jsx.set(`${p.line + 1}:${p.character}:${n.tagName.getText(ast)}`, n);
    }
    ts.forEachChild(n, visit);
  }; visit(ast);
  const analyze = () => instrumenter.instrumentSource(bytes.toString('utf8'), file);
  const first = analyze(), second = analyze();
  if (canonical(first.mappings) !== canonical(second.mappings) || canonical(first.edges) !== canonical(second.edges) || !first.mappings.length || instrumenter.detectCollisions(first.mappings).length) stop('TYPESCRIPT_RECONSTRUCTION_REJECTED');
  const typescriptEvidence = first.mappings.map(m => {
    if (!jsx.has(`${m.line}:${m.column}:${m.tag}`) || !instrumenter.isDomElement(m.tag) || m.traceId !== instrumenter.generateTraceId(file, m.line, m.column, m.tag)) stop('TYPESCRIPT_MAPPING_REJECTED');
    return { kind: 'UI_SOURCE', languageId: 'typescript', state: 'CONFIRMED', ...m, sourceAnchor: { file, line: m.line, column: m.column, commitHash: initial.commitHash, sourceSha256: hash(bytes) } };
  });
  for (const file of sources.keys()) source(file);
  if (canonical(identity()) !== canonical(initial)) stop('FINAL_EXTERNAL_IDENTITY_CHANGED');
  for (const [file, digest] of installed) if (hash(readFileSync(join(root, file))) !== digest) stop('FINAL_PACKAGED_CONTENT_CHANGED');
  const result = {
    version: 1, scope: 'TRACE-032.2-RELEASED-PUBLIC-API-SOURCE-SUBSET', traceSourceCommit: trusted.traceSourceCommit,
    entrypoints: ['@trace/frontend-instrumenter', 'evidence-model', 'dev.trace.indexer.Main (-jar)'],
    artifacts: trusted.artifacts.map(({ installedFiles, ...artifact }) => artifact), external: initial,
    sourceAuthority: [...sources.values()].sort((a,b) => a.file.localeCompare(b.file)), javaIndex, javaIR, typescriptEvidence,
    moduleOrigins: [...origins].sort().map(file => ({ file, category: 'PACKAGED_ARTIFACT', sha256: installed.get(file) })),
    javaClassOrigin: { category: 'RELEASED_JAR', artifactSha256: javaArtifact.sha256, loadedTraceClassCount: ordinaryClassOrigins.length, generatedLambdaOrigins: 'VERIFIED_RELEASED_PARENT_CLASS' },
    isolation: { cwd: 'ISOLATED_OPERATOR', nodeFilesystemPermissionBoundary: true, externalWritesAllowed: false, developerModulesAllowed: false, resolverRewrites: false },
    runtimes: { node: process.version, typescript: ts.version, git: run(gitExe, ['--version']).toString().trim() },
    boundaries: [{ state: 'TRACE_STOPPED', reason: 'Explicit source subset; no Gradle build graph, Java call/persistence or cross-language/HTTP closure.' }, { state: 'UNVERIFIED', reason: 'TSX source mapping only; application runtime, callbacks and imported React/MUI semantics not confirmed.', omittedStaticEdgeCount: first.edges.length }],
    externalCleanBefore: true, externalCleanAfter: true, wrongConfirmed: 0
  };
  // No source/code text, absolute host roots or native diagnostic bodies export.
  const portable = canonical(result);
  if (portable.includes(root) || portable.includes(external) || /(?:^|["\s])[a-z]:[\\/]|\\\\Users\\\\|authorization|cookie|password|requestBody|responseBody/iu.test(portable)) stop('PORTABLE_PRIVACY_REJECTED');
  writeFileSync(join(output, 'report.json'), canonical({ ...result, reportSha256: hash(portable) }) + '\n', { flag: 'wx' });
  console.log(canonical({ state: 'OPERATOR_EVIDENCE_PRODUCED', javaRecords: javaIndex.records.length, typescriptItems: typescriptEvidence.length, wrongConfirmed: 0, reportSha256: hash(portable) }));
} catch (e) {
  console.error(JSON.stringify({ state: 'TRACE_STOPPED', reason: e.reason || 'OPERATOR_ACCEPTANCE_REJECTED' })); process.exitCode = 1;
}
