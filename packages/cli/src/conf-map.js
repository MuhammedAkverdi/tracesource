import { readdirSync, existsSync, mkdirSync, writeFileSync, lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { resolve, join, relative, isAbsolute, sep, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { decodeSource } from '../../csharp-dotnet-adapter/src/source-decoding.js';
import { createConfidenceMapper } from '../../multi-repo-workspace/src/confidence-map.js';
import { readProcedureBody } from '../../multi-repo-workspace/src/confidence-sql.js';
import {
  GraphAssembler,
  PromotionEngine,
  buildShadowDiffSummary,
  computeShadowDiff,
  legacyCaseToFacts,
  nativeUijsShadowPolicy,
  toConfMapV1
} from '../../evidence-graph/index.js';
import { discoverConfMapMetadata } from './conf-map-metadata.js';
import { confMapMessages, formatConfMapError, resolveConfMapErrorCode } from './conf-map-messages.js';
import { sourceFiles, readBoundedFile, requiredBoundedText, warningCollector } from './trace-map-io.js';
import {
  ensureEngineWorkerAliveSync,
  getEngineWorkerStats,
  shutdownEngineWorkerSync
} from '../../csharp-dotnet-adapter/src/confidence-engine-worker.js';

export const DEFAULT_SERVE_MAX_REQUEST_BYTES = 64 * 1024;
export const DEFAULT_SERVE_REQUEST_TIMEOUT_MS = 60000;
export const DEFAULT_SERVE_MAX_MEMORY_BYTES = 1536 * 1024 * 1024;
export const DEFAULT_SERVE_MAX_QUEUE_LENGTH = 1024;
export const MAX_FINGERPRINT_FILES = 100000;
const FINGERPRINT_HASH_BUDGET_BYTES = 32 * 1024 * 1024;

const hash = value => createHash('sha256').update(value).digest('hex');
const inside = (parent, child) => { const rel = relative(parent, child); return rel === '' || !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel); };
function fail(code) { throw new Error(code); }
function isSourceFile(full) {
  return /\.(?:cs|cshtml|asax|html?|js|ts|csproj|props|targets|config|pubxml|ya?ml|env)$/i.test(full) ||
    /(?:^|[\\/])(?:appsettings(?:\.[^/]+)?|launchSettings)\.json$/i.test(full) ||
    /(?:^|[\\/])(?:parameters|.+\.SetParameters)\.xml$/i.test(full);
}

// The allowlist projection is the only corpus data passed to the mapper or hashed.
// No annotations, labels or expected answers can affect output.
export function projectInteractions(corpus) {
  const rows = Array.isArray(corpus) ? corpus : corpus.interactions ?? corpus.cases;
  if (!Array.isArray(rows) || !rows.length) fail('CONF_MAP_INPUT_INVALID');
  const ids = new Set();
  return rows.map(row => {
    const { id, page, selector, interaction, source } = row;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(id) || ids.has(id.toLowerCase()) || /^(?:summary|con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)) fail('CONF_MAP_ID_INVALID');
    ids.add(id.toLowerCase());
    if (source !== undefined && (!source || typeof source.file !== 'string' || !/\.(?:cshtml|html?)$/i.test(source.file) || source.file.includes('\\') || source.file.startsWith('/') || source.file.includes(':') || source.file.split('/').some(p=>!p || p==='.' || p==='..') || !Number.isSafeInteger(source.line) || source.line<1)) fail('CONF_MAP_INPUT_INVALID');
    if (typeof page !== 'string' || !(source && page === '' || /^\/(?!\/)/.test(page)) || typeof selector !== 'string' || !selector || selector.length > 512 || typeof interaction !== 'string' || !interaction) fail('CONF_MAP_INPUT_INVALID');
    return { id, page, selector, interaction, ...(source ? {source:{file:source.file,line:source.line}} : {}) };
  });
}

export function traceConfMap({ twin, repo, cases, out, shadowOut, overwrite = false, referencePacks, 'reference-packs': referencePacksCli, onResult = () => {}, onIndexSnapshot = null, captureIndex = false, progress = () => {},
  mapperFactory = createConfidenceMapper, metadataReader = discoverConfMapMetadata, ...restOptions }) {
  const rawShadowOut = shadowOut !== undefined ? shadowOut
    : restOptions['shadow-out'] !== undefined ? restOptions['shadow-out']
    : restOptions['--shadow-out'];
  if (repo && twin) fail('CONF_MAP_ARGUMENTS_INVALID');
  if (!out || repo && !cases) fail('CONF_MAP_ARGUMENTS_REQUIRED');
  if (rawShadowOut !== undefined && rawShadowOut !== null && (typeof rawShadowOut !== 'string' || !rawShadowOut.trim())) fail('CONF_MAP_ARGUMENTS_INVALID');
  const root = realpathSync(resolve(repo || twin || 'tests/bank-twin-v3')), output = resolve(out);
  const shadowOutput = rawShadowOut !== undefined && rawShadowOut !== null ? resolve(rawShadowOut) : null;
  if (repo && inside(root, output)) fail('CONF_MAP_OUTPUT_OVERLAP');
  // An output directory may be inside the fixture, but never overwrite source or input.
  if (output === root || ['src', 'src-external'].some(name => inside(join(root, name), output))) fail('CONF_MAP_OUTPUT_OVERLAP');
  const input = cases ? resolve(cases) : join(root, 'corpus.json');
  if (inside(output, input)) fail('CONF_MAP_OUTPUT_OVERLAP');
  if (shadowOutput !== null) {
    if (shadowOutput === output || inside(output, shadowOutput) || inside(shadowOutput, output)) fail('CONF_MAP_OUTPUT_OVERLAP');
    if (repo && inside(root, shadowOutput)) fail('CONF_MAP_OUTPUT_OVERLAP');
    if (shadowOutput === root || ['src', 'src-external'].some(name => inside(join(root, name), shadowOutput))) fail('CONF_MAP_OUTPUT_OVERLAP');
    if (inside(shadowOutput, input)) fail('CONF_MAP_OUTPUT_OVERLAP');
  }
  const interactions = projectInteractions(JSON.parse(requiredBoundedText(input)));
  const sources = new Map(), sourceHashes = [], ioWarnings = warningCollector();
  progress('Kaynak taraması', 0, interactions.length);
  function walk(dir) {
    for (const full of sourceFiles(root, ioWarnings, dir)) {
      if (/\.(?:cs|cshtml|asax|html?|js|ts|csproj|props|targets|config|pubxml|ya?ml|env)$/i.test(full) || /(?:^|[\\/])(?:appsettings(?:\.[^/]+)?|launchSettings)\.json$/i.test(full) || /(?:^|[\\/])(?:parameters|.+\.SetParameters)\.xml$/i.test(full)) {
        const file = relative(root, full).replace(/\\/g, '/'), bytes = readBoundedFile(full, ioWarnings, file);
        if (bytes === null) continue;
        sources.set(file, decodeSource(bytes, file, null)); sourceHashes.push({ file, sha256: hash(bytes) });
      }
    }
  }
  if (repo) walk(root);
  else for (const name of ['src', 'src-external']) if (existsSync(join(root, name))) {
    if (lstatSync(join(root, name)).isSymbolicLink()) fail('CONF_MAP_SOURCE_ESCAPE');
    walk(join(root, name));
  }
  if (!sources.size) fail('CONF_MAP_SOURCES_EMPTY');
  progress('Metadata', 0, interactions.length);
  const packsRoot = referencePacks !== undefined ? referencePacks : referencePacksCli;
  const metadata = packsRoot !== undefined ? metadataReader(root, sources, { referencePacksRoot: packsRoot, requireReferencePacksManifest: Boolean(packsRoot) }) : metadataReader(root, sources);
  const projects = [...sources].filter(([file]) => file.endsWith('.csproj'));
  const assemblyName = (file, text) => /<AssemblyName>\s*([^<>]+?)\s*<\/AssemblyName>/.exec(text)?.[1] || posix.basename(file, '.csproj');
  const assemblies = new Set([...projects.map(([file, text]) => assemblyName(file, text)), ...metadata.assemblies.map(a => a.name)]);
  const sourceWarnings = [...ioWarnings.values(), ...metadata.warnings];
  for (const [file, raw] of projects) {
    const text = raw.replace(/<!--[\s\S]*?-->/g, '');
    for (const match of text.matchAll(/<Reference\s+Include="([^",]+)(?:,[^"]*)?"/g)) if (!assemblies.has(match[1])) {
      sourceWarnings.push({ code: 'CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE', file, reference: match[1] });
    }
    for (const match of text.matchAll(/<ProjectReference\s+Include="([^"]+)"/g)) {
      const target = posix.normalize(posix.join(posix.dirname(file), match[1].replace(/\\/g, '/')));
      if (!sources.has(target) && !assemblies.has(posix.basename(target, '.csproj'))) sourceWarnings.push({ code: 'CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE', file, reference: match[1] });
    }
  }
  // Validate the entire output surface before any writes; do not follow symlinks.
  let ancestor = output;
  while (true) {
    if (existsSync(ancestor) && (lstatSync(ancestor).isSymbolicLink() || !inside(realpathSync(ancestor), output))) fail('CONF_MAP_OUTPUT_ESCAPE');
    const parent = resolve(ancestor, '..'); if (parent === ancestor) break; ancestor = parent;
  }
  let previousFiles = [];
  if (existsSync(output)) {
    if (!lstatSync(output).isDirectory()) fail('CONF_MAP_OUTPUT_INVALID');
    previousFiles = readdirSync(output);
    if (previousFiles.length) {
      if (!overwrite) fail('CONF_MAP_OUTPUT_NOT_EMPTY');
      // Overwrite is explicit and limited to a complete, recognized mapper run.
      if (previousFiles.some(f => !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}\.json$/.test(f) || !lstatSync(join(output, f)).isFile() || lstatSync(join(output, f)).isSymbolicLink())) fail('CONF_MAP_OUTPUT_INVALID');
      let previous;
      try { previous = JSON.parse(requiredBoundedText(join(output, 'summary.json'))); } catch { fail('CONF_MAP_OUTPUT_INVALID'); }
      if (previous.schemaVersion !== 'trace.conf-map/1' || !Array.isArray(previous.cases) ||
          previousFiles.length !== previous.cases.length + 1 || previous.cases.some(c => !previousFiles.includes(c.id + '.json') || c.file !== c.id + '.json')) fail('CONF_MAP_OUTPUT_INVALID');
      for (const file of previousFiles.filter(f => f !== 'summary.json')) {
        let result; try { result = JSON.parse(requiredBoundedText(join(output, file))); } catch { fail('CONF_MAP_OUTPUT_INVALID'); }
        if (result.evidenceClass !== 'STATIC_ESTIMATE' || result.id + '.json' !== file || !Array.isArray(result.links)) fail('CONF_MAP_OUTPUT_INVALID');
      }
    }
  }
  if (shadowOutput !== null) {
    let shadowAncestor = shadowOutput;
    while (true) {
      if (existsSync(shadowAncestor) && (lstatSync(shadowAncestor).isSymbolicLink() || !inside(realpathSync(shadowAncestor), shadowOutput))) fail('CONF_MAP_OUTPUT_ESCAPE');
      const parent = resolve(shadowAncestor, '..'); if (parent === shadowAncestor) break; shadowAncestor = parent;
    }
    if (existsSync(shadowOutput)) {
      if (!lstatSync(shadowOutput).isDirectory()) fail('CONF_MAP_OUTPUT_INVALID');
      if (readdirSync(shadowOutput).length) fail('CONF_MAP_OUTPUT_NOT_EMPTY');
    }
  }
  let semanticProjects = [], preprocessorUncertainFiles = [], efModel = { status:'UNAVAILABLE', projects:[], mappings:[], methods:[] };
  let shadowDiAnalysis;
  let shadowHttpAnalysis = [];
  let shadowDataAnalysis = [];
  let shadowRenderAnalysis = [];
  let shadowUijsAnalysis = [];
  const shadowSqlSources = new Map(), shadowSqlHashes = [];
  if (shadowOutput !== null) {
    const warnings = warningCollector();
    const roots = repo ? [root] : ['src','src-external'].map(name=>join(root,name)).filter(existsSync);
    for (const dir of roots) for (const full of sourceFiles(root,warnings,dir)) if (/\.sql$/i.test(full)) {
      const file=relative(root,full).replace(/\\/g,'/'), bytes=readBoundedFile(full,warnings,file);
      if (bytes !== null) { shadowSqlSources.set(file,decodeSource(bytes,file,null)); shadowSqlHashes.push({file,sha256:hash(bytes)}); }
    }
  }
  progress('Kaynak modeli', 0, interactions.length);
  if (onIndexSnapshot) onIndexSnapshot([...sourceHashes,...(metadata.binaryFiles || [])].map(({file,sha256}) => ({file,sha256})));
  const mapper = mapperFactory(sources, { metadata, semantic: true, captureIndex, progress: stage => progress(stage, 0, interactions.length), onCatalog: catalog => {
    semanticProjects = catalog.semanticProjects || []; preprocessorUncertainFiles = catalog.preprocessorUncertainFiles || [];
    if (shadowOutput !== null) shadowDiAnalysis = catalog;
  }, onEfModel: model => { efModel = model; },
  ...(shadowOutput !== null ? { onUijsAnalysis: row => shadowUijsAnalysis.push(row), onRenderAnalysis: row => shadowRenderAnalysis.push(row), onHttpAnalysis: row => shadowHttpAnalysis.push(row), onDataAnalysis: row => shadowDataAnalysis.push({ ...row,
    sql: row.sql.map(s=>s.procedure ? {...s,body:readProcedureBody(shadowSqlSources,s.procedure,row.projectId)} : s) }) } : {}) });
  for (const file of preprocessorUncertainFiles) sourceWarnings.push({ code: 'CONF_MAP_PREPROCESSOR_SYMBOLS_UNRESOLVED', file });
  if (semanticProjects.some(p => p.referenceSource === 'TARGET_FRAMEWORK_REFERENCE_PACK')) sourceWarnings.push({ code:'TARGET_FRAMEWORK_REFERENCE_PACK' });
  if (efModel?.status === 'UNAVAILABLE') sourceWarnings.push({ code: 'CONF_MAP_EF_MODEL_UNAVAILABLE' });
  for (const project of semanticProjects) if (project.status !== 'AVAILABLE' || project.errors) sourceWarnings.push({ code: 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE', file: project.file, status: project.status, errors: project.errors, codes: project.codes || [] });
  mkdirSync(output, { recursive: true });
  for (const file of previousFiles) unlinkSync(join(output, file));
  if (shadowOutput !== null) mkdirSync(shadowOutput, { recursive: true });
  const incomplete = ioWarnings.values().length > 0;
  const blockedProjects = new Set(metadata.incompleteProjects || []);
  const projectOf = file => projects.map(([p])=>p).filter(p=>posix.dirname(p)==='.' || file?.startsWith(posix.dirname(p)+'/')).sort((a,b)=>b.length-a.length)[0];
  const sourceSha256 = hash(JSON.stringify(sourceHashes));
  const shadowSnapshot = shadowOutput !== null ? {
    snapshotHash: shadowSqlHashes.length ? hash(JSON.stringify([...sourceHashes,...shadowSqlHashes])) : sourceSha256,
    sourceFiles: [...sourceHashes,...shadowSqlHashes],
    projectIds: projects.map(([file, text]) => assemblyName(file, text))
  } : null;
  const shadowDiffs = [];
  const results = [];
  for (const [index, interaction] of interactions.entries()) {
    if (shadowOutput !== null) shadowHttpAnalysis = [];
    if (shadowOutput !== null) shadowDataAnalysis = [];
    if (shadowOutput !== null) shadowRenderAnalysis = [];
    if (shadowOutput !== null) shadowUijsAnalysis = [];
    let result;
    try {
      result = mapper(interaction);
      if (!result || result.id !== interaction.id || !Array.isArray(result.links) || !result.links.length || !Number.isFinite(result.chainConfidence) ||
          result.chainConfidence < 0 || result.chainConfidence > 1 || result.links.some(l=>!l || !Number.isFinite(l.confidence) ||
            l.confidence < 0 || l.confidence > 1 || !Array.isArray(l.reasons) || l.reasons.some(r=>typeof r !== 'string'))) throw new Error('TRACE_MAP_CANDIDATE_FAILED');
      if (incomplete || blockedProjects.has('*') || result.links.some(l=>blockedProjects.has(projectOf(l.file)))) {
        const reason = incomplete ? 'CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE' : 'CONF_MAP_METADATA_INVALID';
        result = { ...result, coreConfidence:0, dataConfidence:result.dataApplicable?0:result.dataConfidence, chainConfidence:0, reviewRequired:true,
          links:[...result.links,{kind:'UNRESOLVED',file:null,line:null,confidence:0,reasons:[reason]}] };
      }
    } catch {
      // Never serialize exception messages/stacks: they may contain customer data.
      result = { id:interaction.id,evidenceClass:'STATIC_ESTIMATE',coreConfidence:0,dataConfidence:0,dataApplicable:false,
        chainConfidence:0,reviewRequired:true,links:[{kind:'UNRESOLVED',file:null,line:null,confidence:0,reasons:['TRACE_MAP_CANDIDATE_FAILED']}] };
      sourceWarnings.push({code:'TRACE_MAP_CANDIDATE_FAILED'});
    }
    writeFileSync(join(output, result.id + '.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    if (shadowOutput !== null) {
      const facts = legacyCaseToFacts(shadowSnapshot, result, { nativeDi: true, diAnalysis: shadowDiAnalysis,
        nativeHttp: true, httpAnalysis: shadowHttpAnalysis, nativeData: true, dataAnalysis: shadowDataAnalysis,
        nativeRender: true, renderAnalysis: shadowRenderAnalysis, nativeUijs:true, uijsAnalysis:shadowUijsAnalysis });
      const policy = nativeUijsShadowPolicy(facts, result);
      const graph = GraphAssembler.ingest(facts, { snapshotHash: shadowSnapshot.snapshotHash });
      const rootNodeId = facts.find(f => f.type === 'NODE' && f.node.attributes?.legacyLinkIndex === 0).node.id;
      const promotion = PromotionEngine.evaluate(interaction.id, rootNodeId, graph, policy);
      const projected = toConfMapV1(promotion, graph);
      const diff = computeShadowDiff(shadowSnapshot, result, promotion, projected, { graph, policy });
      writeFileSync(join(shadowOutput, result.id + '.json'), JSON.stringify(diff, null, 2) + '\n', { flag: 'wx' });
      shadowDiffs.push(diff);
    }
    results.push(result);
    onResult(result);
    progress('Zincir analizi', index + 1, interactions.length);
  }
  const summary = {
    schemaVersion: 'trace.conf-map/1', total: results.length,
    highConfidence: results.filter(r => r.chainConfidence >= 0.9).length,
    coreHighConfidence: results.filter(r => r.coreConfidence >= 0.9).length,
    dataApplicable: results.filter(r => r.dataApplicable).length,
    dataHighConfidence: results.filter(r => r.dataApplicable && r.dataConfidence >= 0.9).length,
    reviewRequired: results.filter(r => r.reviewRequired).length,
    unresolved: results.filter(r => r.chainConfidence === 0).length,
    confirmed: null, wrongConfirmed: null, wrongEvaluation: 'NOT_EVALUATED',
    sourceWarnings:metadata.compiledComponentStats ? sourceWarnings.map(({code,status,errors,codes}) => ({code,...(status?{status}:{}),...(errors!==undefined?{errors}:{}),...(codes?{codes}:{})})) : sourceWarnings,
    semanticProjects:metadata.compiledComponentStats ? semanticProjects.map(({file,status,errors,codes}) => ({file,status,errors,...(codes?{codes}:{})})) : semanticProjects,
    efModel: { version: efModel.version, status: efModel.status || 'AVAILABLE', snapshot: efModel.snapshot,
      projects: efModel.projects, mappings: efModel.mappings.length, methods: efModel.methods.length,
      effects: efModel.methods.reduce((n, m) => n + m.effects.length, 0) },
    ...(metadata.compiledComponentStats ? {
      compiledComponentMetadata:metadata.compiledComponentStats
    } : metadata.binaryFiles.length ? { binaryFiles: metadata.binaryFiles, binarySha256: hash(JSON.stringify(metadata.binaryFiles)),
      metadataAssemblies:metadata.assemblies.map(({name,file,compiledViews,razorItems,embeddedResources}) => ({name,file,compiledViews,razorItems,embeddedResources})) } : {}),
    inputSha256: hash(JSON.stringify(interactions)), sourceSha256, sourceFiles: sourceHashes,
    cases: results.map(({ id, coreConfidence, dataConfidence, dataApplicable, chainConfidence, reviewRequired }) =>
      ({ id, file: id + '.json', coreConfidence, dataConfidence, dataApplicable, chainConfidence, reviewRequired }))
  };
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
  if (shadowOutput !== null) {
    const shadowSummary = buildShadowDiffSummary(shadowDiffs, { snapshotHash: shadowSnapshot.snapshotHash });
    writeFileSync(join(shadowOutput, 'summary.json'), JSON.stringify(shadowSummary, null, 2) + '\n', { flag: 'wx' });
    Object.defineProperty(summary, 'shadowSummary', { value: shadowSummary, enumerable: false });
  }
  return summary;
}

export function resolveServeMaxMemoryBytes(overrideBytes = null) {
  if (Number.isInteger(overrideBytes) && overrideBytes > 0) return overrideBytes;
  for (const key of ['TRACE_CONF_MAP_SERVE_MAX_MEMORY_BYTES', 'TRACE_ENGINE_WORKER_MAX_MEMORY_BYTES']) {
    if (process.env[key]) {
      const val = Number(process.env[key]);
      if (Number.isInteger(val) && val > 0) return val;
    }
  }
  for (const key of ['TRACE_CONF_MAP_SERVE_MAX_MEMORY_MB', 'TRACE_ENGINE_WORKER_MAX_MEMORY_MB']) {
    if (process.env[key]) {
      const mb = Number(process.env[key]);
      if (Number.isFinite(mb) && mb > 0) return Math.floor(mb * 1024 * 1024);
    }
  }
  return DEFAULT_SERVE_MAX_MEMORY_BYTES;
}

export function resolveServeRequestTimeoutMs(overrideMs = null) {
  if (Number.isFinite(overrideMs) && overrideMs > 0) return Math.floor(overrideMs);
  if (process.env.TRACE_CONF_MAP_SERVE_TIMEOUT_MS) {
    const val = Number(process.env.TRACE_CONF_MAP_SERVE_TIMEOUT_MS);
    if (Number.isFinite(val) && val > 0) return Math.floor(val);
  }
  return DEFAULT_SERVE_REQUEST_TIMEOUT_MS;
}

export function resolveServeMaxRequestBytes(overrideBytes = null) {
  if (Number.isInteger(overrideBytes) && overrideBytes > 0) return overrideBytes;
  if (process.env.TRACE_CONF_MAP_SERVE_MAX_REQUEST_BYTES) {
    const val = Number(process.env.TRACE_CONF_MAP_SERVE_MAX_REQUEST_BYTES);
    if (Number.isInteger(val) && val > 0) return val;
  }
  return DEFAULT_SERVE_MAX_REQUEST_BYTES;
}

function makeServeErrorResponse(rawCode) {
  const code = Object.hasOwn(confMapMessages, rawCode) ? rawCode : 'CONF_MAP_FAILED';
  return {
    ok: false,
    error: code,
    code,
    message: confMapMessages[code]
  };
}

export function computeConfMapSourceFingerprint(root, { isRepo = true, referencePacksRoot = null, checkDeadline = null } = {}) {
  if (!existsSync(root)) fail('CONF_MAP_PATH_NOT_FOUND');
  const rootStat = lstatSync(root);
  if (rootStat.isSymbolicLink()) fail('CONF_MAP_SOURCE_ESCAPE');
  if (!rootStat.isDirectory()) fail('CONF_MAP_PATH_NOT_FOUND');
  if (!isRepo) {
    for (const name of ['src', 'src-external']) {
      const sub = join(root, name);
      if (existsSync(sub) && lstatSync(sub).isSymbolicLink()) fail('CONF_MAP_SOURCE_ESCAPE');
    }
  }
  const ioWarnings = warningCollector();
  const entries = [];
  const csprojFiles = [];
  const seenRel = new Set();
  let fileCount = 0;
  let hashedBytes = 0;

  function recordEntry(full, relFile, isTextSource = false) {
    if (seenRel.has(relFile)) return;
    seenRel.add(relFile);
    if (++fileCount > MAX_FINGERPRINT_FILES) fail('CONF_MAP_METADATA_LIMIT');
    if ((fileCount & 63) === 0 && checkDeadline) checkDeadline();
    let st;
    try { st = lstatSync(full); } catch { return; }
    if (st.isSymbolicLink() || !inside(root, realpathSync(full))) {
      ioWarnings.add('CONF_MAP_SOURCE_LINK_SKIPPED', relFile);
      return;
    }
    if (!st.isFile()) return;
    if (st.size > 16 * 1024 * 1024) {
      ioWarnings.add('CONF_MAP_FILE_LIMIT', relFile);
      entries.push(`${relFile}|${st.size}|${st.mtimeMs}|${st.ctimeMs}|OVER_LIMIT`);
      return;
    }
    let contentDigest = '';
    if (isTextSource || hashedBytes + st.size <= FINGERPRINT_HASH_BUDGET_BYTES) {
      const bytes = readBoundedFile(full, ioWarnings, relFile);
      if (bytes !== null) {
        hashedBytes += bytes.length;
        contentDigest = hash(bytes);
        if (relFile.endsWith('.csproj')) {
          csprojFiles.push([relFile, decodeSource(bytes, relFile, null)]);
        }
      }
    }
    entries.push(`${relFile}|${st.size}|${st.mtimeMs}|${st.ctimeMs}|${contentDigest}`);
  }

  for (const full of sourceFiles(root, ioWarnings, root)) {
    const relFile = relative(root, full).replace(/\\/g, '/');
    const inSourceScope = isRepo || relFile.startsWith('src/') || relFile.startsWith('src-external/');
    const isSrc = inSourceScope && isSourceFile(full);
    const isBin = /\.(?:dll|pdb)$/i.test(full);
    if (isSrc || isBin) {
      recordEntry(full, relFile, isSrc);
    }
  }

  for (const [projFile, projText] of csprojFiles) {
    const asset = resolve(root, posix.dirname(projFile), 'obj/project.assets.json');
    if (existsSync(asset)) {
      if (lstatSync(asset).isSymbolicLink() || !inside(root, realpathSync(asset))) fail('CONF_MAP_SOURCE_ESCAPE');
      recordEntry(asset, relative(root, asset).replace(/\\/g, '/'), true);
    }
    const cleanText = projText.replace(/<!--[\s\S]*?-->/g, '');
    for (const match of cleanText.matchAll(/<Reference\b[^>]*>[\s\S]*?<HintPath>\s*([^<>]+?)\s*<\/HintPath>[\s\S]*?<\/Reference>/g)) {
      const relHint = posix.normalize(posix.join(posix.dirname(projFile), match[1].replace(/\\/g, '/')));
      const fullHint = resolve(root, relHint);
      if (!inside(root, fullHint)) continue;
      if (existsSync(fullHint)) recordEntry(fullHint, relHint, false);
      const pdbHint = fullHint.replace(/\.dll$/i, '.pdb');
      if (pdbHint !== fullHint && existsSync(pdbHint) && inside(root, pdbHint)) {
        recordEntry(pdbHint, relHint.replace(/\.dll$/i, '.pdb'), false);
      }
    }
  }

  if (referencePacksRoot) {
    const resolvedPacks = resolve(referencePacksRoot);
    if (existsSync(resolvedPacks)) {
      try {
        for (const full of sourceFiles(resolvedPacks, ioWarnings, resolvedPacks)) {
          const relPack = relative(resolvedPacks, full).replace(/\\/g, '/');
          const st = lstatSync(full);
          if (st.isFile() && !st.isSymbolicLink() && st.size <= 16 * 1024 * 1024) {
            const bytes = hashedBytes + st.size <= FINGERPRINT_HASH_BUDGET_BYTES
              ? readBoundedFile(full, ioWarnings, relPack)
              : null;
            if (bytes) hashedBytes += bytes.length;
            entries.push(`REFPACKS:${relPack}|${st.size}|${st.mtimeMs}|${bytes ? hash(bytes) : ''}`);
          }
        }
      } catch {}
    }
  }

  const fpHash = createHash('sha256');
  for (const e of entries.sort()) fpHash.update(e + '\n');
  const warnings = ioWarnings.values().map(w => `${w.code}:${w.file}`).sort();
  for (const w of warnings) fpHash.update('WARN:' + w + '\n');
  return fpHash.digest('hex');
}

export function createConfMapSession({
  twin,
  repo,
  referencePacks,
  'reference-packs': referencePacksCli,
  mapperFactory = createConfidenceMapper,
  metadataReader = discoverConfMapMetadata,
  maxRequestBytes: rawMaxRequestBytes,
  requestTimeoutMs: rawRequestTimeoutMs,
  maxMemoryBytes: rawMaxMemoryBytes,
  maxQueueLength = DEFAULT_SERVE_MAX_QUEUE_LENGTH,
  memoryUsageFn = null,
  testDelayMs = 0,
  ...restOptions
} = {}) {
  if (repo && twin) fail('CONF_MAP_ARGUMENTS_INVALID');
  if (!repo && !twin) fail('CONF_MAP_ARGUMENTS_REQUIRED');
  if (restOptions.out !== undefined || restOptions.cases !== undefined || restOptions.overwrite ||
      restOptions.shadowOut !== undefined || restOptions['shadow-out'] !== undefined || restOptions['--shadow-out'] !== undefined) {
    fail('CONF_MAP_ARGUMENTS_INVALID');
  }
  const targetPath = resolve(repo || twin);
  if (!existsSync(targetPath)) fail('CONF_MAP_PATH_NOT_FOUND');
  const targetStat = lstatSync(targetPath);
  if (targetStat.isSymbolicLink()) fail('CONF_MAP_SOURCE_ESCAPE');
  if (!targetStat.isDirectory()) fail('CONF_MAP_PATH_NOT_FOUND');
  const root = realpathSync(targetPath);
  const isRepo = Boolean(repo);
  if (!isRepo) {
    for (const name of ['src', 'src-external']) {
      const sub = join(root, name);
      if (existsSync(sub) && lstatSync(sub).isSymbolicLink()) fail('CONF_MAP_SOURCE_ESCAPE');
    }
  }
  const packsRoot = referencePacks !== undefined ? referencePacks : referencePacksCli;
  let maxRequestBytes = resolveServeMaxRequestBytes(rawMaxRequestBytes);
  let requestTimeoutMs = resolveServeRequestTimeoutMs(rawRequestTimeoutMs);
  let maxMemoryBytes = resolveServeMaxMemoryBytes(rawMaxMemoryBytes);
  let nextTestDelayMs = Number(testDelayMs) || 0;

  const readMemoryBytes = memoryUsageFn || (() => {
    const mu = process.memoryUsage();
    const ws = getEngineWorkerStats();
    return Math.max(mu.rss || 0, mu.heapUsed || 0, ws.lastMemoryBytes || 0);
  });

  let cachedState = null;
  let disposed = false;
  let activeRequests = 0;
  let maxConcurrentRequests = 0;
  const queue = [];
  let draining = false;

  const stats = {
    requests: 0,
    cacheHits: 0,
    scans: 0,
    restarts: 0,
    timeouts: 0,
    lastRestartReason: null
  };

  function buildSessionState(checkDeadline) {
    const sources = new Map();
    const sourceHashes = [];
    const ioWarnings = warningCollector();
    let count = 0;
    function walk(dir) {
      for (const full of sourceFiles(root, ioWarnings, dir)) {
        if ((++count & 63) === 0 && checkDeadline) checkDeadline();
        if (isSourceFile(full)) {
          const file = relative(root, full).replace(/\\/g, '/');
          const bytes = readBoundedFile(full, ioWarnings, file);
          if (bytes === null) continue;
          sources.set(file, decodeSource(bytes, file, null));
          sourceHashes.push({ file, sha256: hash(bytes) });
        }
      }
    }
    if (isRepo) walk(root);
    else {
      for (const name of ['src', 'src-external']) {
        const sub = join(root, name);
        if (existsSync(sub)) {
          if (lstatSync(sub).isSymbolicLink()) fail('CONF_MAP_SOURCE_ESCAPE');
          walk(sub);
        }
      }
    }
    if (!sources.size) fail('CONF_MAP_SOURCES_EMPTY');
    checkDeadline?.();
    const metadata = packsRoot !== undefined
      ? metadataReader(root, sources, { referencePacksRoot: packsRoot, requireReferencePacksManifest: Boolean(packsRoot) })
      : metadataReader(root, sources);
    checkDeadline?.();
    const projects = [...sources].filter(([file]) => file.endsWith('.csproj'));
    let semanticProjects = [];
    let preprocessorUncertainFiles = [];
    let efModel = { status: 'UNAVAILABLE', projects: [], mappings: [], methods: [] };
    const mapper = mapperFactory(sources, {
      metadata,
      semantic: true,
      onCatalog: catalog => {
        semanticProjects = catalog.semanticProjects || [];
        preprocessorUncertainFiles = catalog.preprocessorUncertainFiles || [];
      },
      onEfModel: model => {
        efModel = model;
      }
    });
    checkDeadline?.();
    const incomplete = ioWarnings.values().length > 0;
    const blockedProjects = new Set(metadata.incompleteProjects || []);
    const projectOf = file => projects.map(([p]) => p).filter(p => posix.dirname(p) === '.' || file?.startsWith(posix.dirname(p) + '/')).sort((a, b) => b.length - a.length)[0];
    const sourceSha256 = hash(JSON.stringify(sourceHashes));
    const afterFingerprint = computeConfMapSourceFingerprint(root, { isRepo, referencePacksRoot: packsRoot, checkDeadline });
    return {
      fingerprint: afterFingerprint,
      mapper,
      incomplete,
      blockedProjects,
      projectOf,
      sourceSha256,
      semanticProjects,
      preprocessorUncertainFiles,
      efModel
    };
  }

  function resetSession(reason) {
    cachedState = null;
    shutdownEngineWorkerSync();
    stats.restarts += 1;
    stats.lastRestartReason = reason;
  }

  function evaluateInteractionInternal(interaction, checkDeadline) {
    ensureEngineWorkerAliveSync(Math.min(15000, Math.max(1000, requestTimeoutMs)));
    checkDeadline();
    const currentFp = computeConfMapSourceFingerprint(root, { isRepo, referencePacksRoot: packsRoot, checkDeadline });
    checkDeadline();
    if (!cachedState || cachedState.fingerprint !== currentFp) {
      cachedState = null;
      stats.scans += 1;
      const built = buildSessionState(checkDeadline);
      // If files changed mid-scan, do not retain a potentially torn fingerprint
      if (built.fingerprint !== currentFp) {
        built.fingerprint = null;
      }
      cachedState = built;
    } else {
      stats.cacheHits += 1;
    }
    checkDeadline();
    let result;
    try {
      result = cachedState.mapper(interaction);
      checkDeadline();
      if (!result || result.id !== interaction.id || !Array.isArray(result.links) || !result.links.length || !Number.isFinite(result.chainConfidence) ||
          result.chainConfidence < 0 || result.chainConfidence > 1 || result.links.some(l => !l || !Number.isFinite(l.confidence) ||
            l.confidence < 0 || l.confidence > 1 || !Array.isArray(l.reasons) || l.reasons.some(r => typeof r !== 'string'))) {
        throw new Error('TRACE_MAP_CANDIDATE_FAILED');
      }
      if (cachedState.incomplete || cachedState.blockedProjects.has('*') || result.links.some(l => cachedState.blockedProjects.has(cachedState.projectOf(l.file)))) {
        const reason = cachedState.incomplete ? 'CONF_MAP_SOURCE_REFERENCE_UNAVAILABLE' : 'CONF_MAP_METADATA_INVALID';
        result = {
          ...result,
          coreConfidence: 0,
          dataConfidence: result.dataApplicable ? 0 : result.dataConfidence,
          chainConfidence: 0,
          reviewRequired: true,
          links: [...result.links, { kind: 'UNRESOLVED', file: null, line: null, confidence: 0, reasons: [reason] }]
        };
      }
    } catch (err) {
      if (err?.message === 'CONF_MAP_TIMEOUT') throw err;
      result = {
        id: interaction.id,
        evidenceClass: 'STATIC_ESTIMATE',
        coreConfidence: 0,
        dataConfidence: 0,
        dataApplicable: false,
        chainConfidence: 0,
        reviewRequired: true,
        links: [{ kind: 'UNRESOLVED', file: null, line: null, confidence: 0, reasons: ['TRACE_MAP_CANDIDATE_FAILED'] }]
      };
    }
    const currentMemory = readMemoryBytes();
    if (maxMemoryBytes > 0 && currentMemory >= maxMemoryBytes) {
      resetSession('MEMORY_LIMIT');
      ensureEngineWorkerAliveSync(Math.min(15000, Math.max(1000, requestTimeoutMs)));
    }
    return JSON.parse(JSON.stringify(result));
  }

  function parseAndProjectLine(rawLine) {
    if (typeof rawLine !== 'string') fail('CONF_MAP_INPUT_INVALID');
    if (Buffer.byteLength(rawLine, 'utf8') > maxRequestBytes) fail('CONF_MAP_INPUT_INVALID');
    const parsed = JSON.parse(rawLine);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail('CONF_MAP_INPUT_INVALID');
    const [interaction] = projectInteractions([parsed]);
    return interaction;
  }

  function evaluateLine(rawLine) {
    if (disposed) return { ok: false, response: makeServeErrorResponse('CONF_MAP_FAILED') };
    stats.requests += 1;
    let interaction;
    try {
      interaction = parseAndProjectLine(rawLine);
    } catch (err) {
      return { ok: false, response: makeServeErrorResponse(resolveConfMapErrorCode(err)) };
    }
    const effectiveTimeout = resolveServeRequestTimeoutMs(requestTimeoutMs);
    const delayMs = nextTestDelayMs || Number(process.env.TRACE_CONF_MAP_SERVE_TEST_DELAY_MS) || 0;
    nextTestDelayMs = 0;
    const startMs = performance.now();
    const deadlineMs = startMs + effectiveTimeout;
    const checkDeadline = () => {
      if (performance.now() > deadlineMs) {
        throw new Error('CONF_MAP_TIMEOUT');
      }
    };
    activeRequests += 1;
    if (activeRequests > maxConcurrentRequests) maxConcurrentRequests = activeRequests;
    try {
      if (delayMs > 0) {
        const waitUntil = performance.now() + delayMs;
        while (performance.now() < waitUntil) {
          checkDeadline();
        }
      }
      const response = evaluateInteractionInternal(interaction, checkDeadline);
      return { ok: true, response };
    } catch (err) {
      if (err?.message === 'CONF_MAP_TIMEOUT') {
        stats.timeouts += 1;
        resetSession('REQUEST_TIMEOUT');
        return { ok: false, response: makeServeErrorResponse('CONF_MAP_FAILED') };
      }
      return { ok: false, response: makeServeErrorResponse(resolveConfMapErrorCode(err)) };
    } finally {
      activeRequests -= 1;
    }
  }

  function enqueueLine(rawLine) {
    if (disposed) return Promise.resolve({ ok: false, response: makeServeErrorResponse('CONF_MAP_FAILED') });
    if (queue.length >= maxQueueLength) {
      return Promise.resolve({ ok: false, response: makeServeErrorResponse('CONF_MAP_FAILED') });
    }
    return new Promise(resolveItem => {
      queue.push({ rawLine, resolveItem });
      drainQueue();
    });
  }

  function drainQueue() {
    if (draining) return;
    draining = true;
    const step = () => {
      if (queue.length === 0 || disposed) {
        draining = false;
        return;
      }
      const { rawLine, resolveItem } = queue.shift();
      let outcome;
      try {
        outcome = evaluateLine(rawLine);
      } catch (err) {
        outcome = { ok: false, response: makeServeErrorResponse(resolveConfMapErrorCode(err)) };
      }
      resolveItem(outcome);
      if (queue.length > 0 && !disposed) {
        setImmediate(step);
      } else {
        draining = false;
      }
    };
    setImmediate(step);
  }

  function close() {
    disposed = true;
    cachedState = null;
    while (queue.length > 0) {
      const item = queue.shift();
      try { item.resolveItem({ ok: false, response: makeServeErrorResponse('CONF_MAP_FAILED') }); } catch {}
    }
    shutdownEngineWorkerSync();
  }

  return {
    get maxRequestBytes() { return maxRequestBytes; },
    set maxRequestBytes(v) { maxRequestBytes = resolveServeMaxRequestBytes(v); },
    get requestTimeoutMs() { return requestTimeoutMs; },
    set requestTimeoutMs(v) { requestTimeoutMs = resolveServeRequestTimeoutMs(v); },
    get maxMemoryBytes() { return maxMemoryBytes; },
    set maxMemoryBytes(v) { maxMemoryBytes = resolveServeMaxMemoryBytes(v); },
    setNextTestDelayMs(ms) { nextTestDelayMs = Number(ms) || 0; },
    evaluateLine,
    enqueueLine,
    getStats() {
      return {
        ...stats,
        activeRequests,
        maxConcurrentRequests,
        queuedRequests: queue.length,
        fingerprint: cachedState?.fingerprint || null,
        worker: getEngineWorkerStats()
      };
    },
    close
  };
}

export function serveConfMap(options = {}) {
  const { input = process.stdin, output = process.stdout, ...sessionOptions } = options;
  const session = createConfMapSession(sessionOptions);
  const maxBytes = session.maxRequestBytes;

  return new Promise((resolveServe) => {
    let pendingChunks = [];
    let pendingBytes = 0;
    let discardingOversize = false;
    let inputEnded = false;
    let finished = false;
    const streamQueue = [];
    let processingStream = false;

    function writeLine(obj) {
      try {
        output.write(JSON.stringify(obj) + '\n');
      } catch {}
    }

    function maybeFinish() {
      if (finished) return;
      if (inputEnded && !processingStream && streamQueue.length === 0) {
        finished = true;
        cleanupListeners();
        session.close();
        resolveServe(session.getStats());
      }
    }

    function processNextStreamItem() {
      if (processingStream || finished) return;
      if (streamQueue.length === 0) {
        maybeFinish();
        return;
      }
      processingStream = true;
      const item = streamQueue.shift();
      setImmediate(async () => {
        try {
          if (item.type === 'oversize') {
            writeLine(makeServeErrorResponse('CONF_MAP_INPUT_INVALID'));
          } else {
            const { response } = await session.enqueueLine(item.line);
            writeLine(response);
          }
        } catch (err) {
          writeLine(makeServeErrorResponse(resolveConfMapErrorCode(err)));
        } finally {
          processingStream = false;
          if (streamQueue.length > 0 && !finished) {
            processNextStreamItem();
          } else {
            maybeFinish();
          }
        }
      });
    }

    function pushRawLine(rawLine) {
      let cleaned = rawLine;
      if (cleaned.endsWith('\r')) cleaned = cleaned.slice(0, -1);
      if (cleaned.charCodeAt(0) === 0xFEFF) cleaned = cleaned.slice(1);
      if (!cleaned.trim()) return;
      if (Buffer.byteLength(cleaned, 'utf8') > maxBytes) {
        streamQueue.push({ type: 'oversize' });
      } else {
        streamQueue.push({ type: 'line', line: cleaned });
      }
    }

    function onData(chunk) {
      if (finished) return;
      let buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      while (buf.length > 0) {
        const nlIdx = buf.indexOf(10); // '\n'
        if (nlIdx === -1) {
          if (discardingOversize) {
            buf = Buffer.alloc(0);
          } else if (pendingBytes + buf.length > maxBytes) {
            discardingOversize = true;
            pendingChunks = [];
            pendingBytes = 0;
            buf = Buffer.alloc(0);
          } else {
            pendingChunks.push(buf);
            pendingBytes += buf.length;
            buf = Buffer.alloc(0);
          }
        } else {
          const part = buf.subarray(0, nlIdx);
          buf = buf.subarray(nlIdx + 1);
          if (discardingOversize) {
            discardingOversize = false;
            pendingChunks = [];
            pendingBytes = 0;
            streamQueue.push({ type: 'oversize' });
          } else if (pendingBytes + part.length > maxBytes) {
            pendingChunks = [];
            pendingBytes = 0;
            streamQueue.push({ type: 'oversize' });
          } else {
            if (part.length > 0) {
              pendingChunks.push(part);
              pendingBytes += part.length;
            }
            const lineStr = pendingChunks.length === 1
              ? pendingChunks[0].toString('utf8')
              : Buffer.concat(pendingChunks, pendingBytes).toString('utf8');
            pendingChunks = [];
            pendingBytes = 0;
            pushRawLine(lineStr);
          }
        }
      }
      processNextStreamItem();
    }

    function onEnd() {
      if (inputEnded || finished) return;
      inputEnded = true;
      if (discardingOversize) {
        discardingOversize = false;
        pendingChunks = [];
        pendingBytes = 0;
        streamQueue.push({ type: 'oversize' });
      } else if (pendingBytes > 0) {
        const lineStr = pendingChunks.length === 1
          ? pendingChunks[0].toString('utf8')
          : Buffer.concat(pendingChunks, pendingBytes).toString('utf8');
        pendingChunks = [];
        pendingBytes = 0;
        pushRawLine(lineStr);
      }
      processNextStreamItem();
      maybeFinish();
    }

    function cleanupListeners() {
      input.off?.('data', onData);
      input.off?.('end', onEnd);
      input.off?.('close', onEnd);
      input.off?.('error', onEnd);
    }

    input.on('data', onData);
    input.on('end', onEnd);
    input.on('close', onEnd);
    input.on('error', onEnd);
    if (typeof input.resume === 'function') input.resume();
    if (input.readableEnded || input.destroyed) {
      onEnd();
    }
  });
}

export function parseConfMapCliArgs(args = []) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--overwrite' && !options.overwrite) { options.overwrite = true; continue; }
    if (args[i] === '--serve' && !options.serve) { options.serve = true; continue; }
    if (!['--repo', '--twin', '--out', '--cases', '--reference-packs', '--shadow-out'].includes(args[i]) || !args[i + 1] || !args[i + 1].trim() || args[i + 1].startsWith('--')) fail('CONF_MAP_ARGUMENTS_INVALID');
    const key = args[i] === '--shadow-out' ? 'shadowOut' : args[i].slice(2);
    if (options[key]) fail('CONF_MAP_ARGUMENTS_INVALID');
    options[key] = args[i + 1];
    i++;
  }
  return options;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const options = parseConfMapCliArgs(process.argv.slice(2));
    if (options.serve) {
      const { serve, ...serveOptions } = options;
      await serveConfMap(serveOptions);
    } else {
      const start = performance.now();
      const summary = traceConfMap(options);
      for (const code of new Set(summary.sourceWarnings.map(w => w.code))) console.error(code + ': ' + (confMapMessages[code] || confMapMessages.CONF_MAP_FAILED));
      console.log(JSON.stringify({ total: summary.total, highConfidence: summary.highConfidence, coreHighConfidence: summary.coreHighConfidence,
        dataApplicable: summary.dataApplicable, dataHighConfidence: summary.dataHighConfidence,
        reviewRequired: summary.reviewRequired, unresolved: summary.unresolved, sourceWarnings: summary.sourceWarnings.length,
        confirmed: summary.confirmed, wrongConfirmed: summary.wrongConfirmed, wrongEvaluation: summary.wrongEvaluation, elapsedMs: Math.round(performance.now() - start) }));
    }
  } catch (error) {
    console.error(formatConfMapError(error));
    process.exitCode = 1;
  }
}
