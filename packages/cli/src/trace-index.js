import { realpathSync, statSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, relative, isAbsolute, sep, join } from 'node:path';
import { indexBranches, indexContext } from '../../multi-repo-workspace/src/confidence-index-provenance.js';
import { readBoundedFile, warningCollector } from './trace-map-io.js';

const fail = code => { throw new Error(code); };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const readSource = file => readBoundedFile(file, warningCollector());
const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};
const sourcePath = file => {
  if (typeof file !== 'string' || !file || file.includes('\\') || file.includes(':') ||
      file.startsWith('/') || file.split('/').some(p => !p || p === '.' || p === '..')) return null;
  return file;
};
const validLine = n => Number.isSafeInteger(n) && n > 0;
const validScore = n => Number.isFinite(n) && n >= 0 && n <= 1;
const contextFromSet = link => link.kind === 'DBSET' && typeof link.symbol === 'string'
  ? /^(.+)\.[^.\s:]+\s*:\s*/.exec(link.symbol)?.[1] ?? null : null;
const usage = link => {
  const ops = new Set([link.op, ...(link.reasons || []).filter(r => /^(?:EF|SQL)_(?:READ|INSERT|UPDATE|DELETE|WRITE)$/.test(r)).map(r => r.split('_').at(-1))]);
  if (['INSERT','UPDATE','DELETE','WRITE'].some(op => ops.has(op))) return 'YAZAR';
  return ops.has('READ') ? 'OKUR' : 'UNKNOWN';
};

// Only emission-time paths are accepted. A serialized legacy list without
// provenance becomes isolated rings: its order cannot establish branch edges.
export function buildTraceIndex({ repo, cases, sourceHashes = null }) {
  const root = realpathSync(resolve(repo)), nodes = new Map(), files = new Map(), branches = [], edges = [];
  const snapshot = sourceHashes && new Map(sourceHashes.map(row => [row.file, row.sha256]));
  const ids = new Set();
  for (const raw of cases) {
    if (!raw || typeof raw.id !== 'string' || ids.has(raw.id) || !Array.isArray(raw.links)) fail('TRACE_INDEX_INPUT_INVALID');
    ids.add(raw.id);
    for (const link of raw.links) if (!link || typeof link.kind !== 'string' || !validScore(link.confidence) ||
      !Array.isArray(link.reasons) || link.reasons.some(r => typeof r !== 'string')) fail('TRACE_INDEX_INPUT_INVALID');
    const paths = raw.indexBranches ?? indexBranches(raw.links);
    if (!Array.isArray(paths) || paths.some(path => !Array.isArray(path) || !path.length || new Set(path).size !== path.length ||
      path.some(i => !Number.isInteger(i) || i < 0 || i >= raw.links.length))) fail('TRACE_INDEX_INPUT_INVALID');
    if (new Set(paths.flat()).size !== raw.links.length) fail('TRACE_INDEX_INPUT_INVALID');
    for (const [ordinal, path] of paths.entries()) {
      const branchId = raw.id + ':' + ordinal;
      let context = null;
      const links = path.map(sourceIndex => {
        const source = raw.links[sourceIndex], file = sourcePath(source.file);
        const metadataOnly = typeof source.file === 'string' && source.file.startsWith('NUGET: ');
        if (source.file != null && !file && !metadataOnly) fail('TRACE_INDEX_SOURCE_INVALID');
        context = (source.kind === 'DBSET' ? indexContext(source) : null) ?? contextFromSet(source) ?? context;
        const tableContext = source.kind === 'TABLE' ? source.context || indexContext(source) || context : null;
        if (tableContext !== null && typeof tableContext !== 'string') fail('TRACE_INDEX_INPUT_INVALID');
        const symbol = typeof source.symbol === 'string' ? source.symbol : null;
        // Unknown table context is occurrence-local, never merged across paths.
        const contextKey = source.kind === 'TABLE' ? tableContext || 'BAGLAM_BILINMIYOR:' + raw.id + ':' + sourceIndex : null;
        const navigable = file !== null;
        const nodeId = navigable ? digest(JSON.stringify([file, source.kind, symbol, contextKey])) : null;
        const link = { nodeId, sourceIndex, kind: source.kind, file, symbol,
          ...(validLine(source.line) ? {line: source.line} : {}),
          ...(validLine(source.endLine) && source.endLine >= source.line ? {endLine: source.endLine} : {}),
          confidence: source.confidence, reasons: [...source.reasons],
          ...(source.kind === 'TABLE' ? {context: tableContext, contextStatus: tableContext ? 'KNOWN' : 'BAGLAM_BILINMIYOR', usage: usage(source)} : {}),
          ...(!navigable ? {status: 'UNRESOLVED', ...(metadataOnly ? {sourceStatus: 'SOURCE_NOT_NAVIGABLE'} : {})} : {}) };
        if (navigable) {
          if (!files.has(file)) {
            let sha256 = snapshot?.get(file) ?? null;
            if (!snapshot) {
              try { const full = realpathSync(resolve(root, file)), bytes = inside(root, full) && readSource(full); if (bytes) sha256 = digest(bytes); }
              catch { /* Missing source stays unavailable. */ }
            }
            files.set(file, {file, sha256});
          }
          if (!nodes.has(nodeId)) nodes.set(nodeId, {id: nodeId, kind: source.kind, file, symbol,
            ...(source.kind === 'TABLE' ? {context: tableContext, contextStatus: link.contextStatus} : {}), occurrences: []});
          nodes.get(nodeId).occurrences.push({branchId, position: path.indexOf(sourceIndex)});
        }
        return link;
      });
      branches.push({caseId: raw.id, branchId, links});
      for (let i = 1; i < links.length; i++) if (links[i - 1].nodeId && links[i].nodeId)
        edges.push({caseId: raw.id, branchId, from: links[i - 1].nodeId, to: links[i].nodeId, position: i});
    }
  }
  return {schemaVersion: 'trace.index/1', evidenceClass: 'STATIC_ESTIMATE', repoRoot: root, createdAt: new Date().toISOString(),
    files: [...files.values()], nodes: [...nodes.values()], branches, edges};
}

export function validateTraceIndex(index) {
  if (!index || index.schemaVersion !== 'trace.index/1' || index.evidenceClass !== 'STATIC_ESTIMATE' ||
      typeof index.repoRoot !== 'string' || !isAbsolute(index.repoRoot) ||
      !['files','nodes','branches','edges'].every(k => Array.isArray(index[k]))) fail('TRACE_INDEX_INVALID');
  const files = new Map(), nodes = new Map(), branches = new Map();
  for (const row of index.files) {
    if (!row || !sourcePath(row.file) || files.has(row.file) || row.sha256 !== null && !/^[a-f0-9]{64}$/.test(row.sha256)) fail('TRACE_INDEX_INVALID');
    files.set(row.file, row);
  }
  for (const node of index.nodes) {
    if (!node || !/^[a-f0-9]{64}$/.test(node.id) || nodes.has(node.id) || !files.has(node.file) ||
      typeof node.kind !== 'string' || node.symbol !== null && typeof node.symbol !== 'string' || !Array.isArray(node.occurrences) || !node.occurrences.length ||
      node.kind === 'TABLE' && (node.context !== null && typeof node.context !== 'string' || node.contextStatus !== (node.context ? 'KNOWN' : 'BAGLAM_BILINMIYOR'))) fail('TRACE_INDEX_INVALID');
    nodes.set(node.id, node);
  }
  const expectedOccurrences = new Map(index.nodes.map(node => [node.id, []])), expectedEdges = [];
  for (const branch of index.branches) {
    if (!branch || typeof branch.caseId !== 'string' || typeof branch.branchId !== 'string' || branches.has(branch.branchId) || !Array.isArray(branch.links) || !branch.links.length) fail('TRACE_INDEX_INVALID');
    branches.set(branch.branchId, branch);
    for (const [position, link] of branch.links.entries()) {
      if (!link || typeof link.kind !== 'string' || !validScore(link.confidence) || !Number.isInteger(link.sourceIndex) || link.sourceIndex < 0 ||
        !Array.isArray(link.reasons) || link.reasons.some(r => typeof r !== 'string') ||
        link.line !== undefined && !validLine(link.line) || link.endLine !== undefined && (!validLine(link.endLine) || link.endLine < link.line)) fail('TRACE_INDEX_INVALID');
      if (link.nodeId === null) { if (link.file !== null || link.status !== 'UNRESOLVED') fail('TRACE_INDEX_INVALID'); }
      else {
        const node = nodes.get(link.nodeId);
        if (!node || link.file !== node.file || link.kind !== node.kind || link.symbol !== node.symbol ||
            link.kind === 'TABLE' && (link.context !== node.context || !['YAZAR','OKUR','UNKNOWN'].includes(link.usage))) fail('TRACE_INDEX_INVALID');
        const contextKey = link.kind === 'TABLE' ? link.context || 'BAGLAM_BILINMIYOR:' + branch.caseId + ':' + link.sourceIndex : null;
        if (link.nodeId !== digest(JSON.stringify([link.file,link.kind,link.symbol,contextKey]))) fail('TRACE_INDEX_INVALID');
        expectedOccurrences.get(node.id).push({branchId: branch.branchId, position});
      }
      if (position && branch.links[position - 1].nodeId && link.nodeId)
        expectedEdges.push({caseId: branch.caseId, branchId: branch.branchId, from: branch.links[position - 1].nodeId, to: link.nodeId, position});
    }
  }
  for (const node of index.nodes) if (JSON.stringify(node.occurrences) !== JSON.stringify(expectedOccurrences.get(node.id))) fail('TRACE_INDEX_INVALID');
  if (JSON.stringify(index.edges) !== JSON.stringify(expectedEdges)) fail('TRACE_INDEX_INVALID');
  return index;
}

export function loadTraceIndex(path) {
  try {
    const bytes = readBoundedFile(join(path, 'trace-index.json'), warningCollector(), 'trace-index.json', 256 * 1024 * 1024);
    if (!bytes) fail('TRACE_INDEX_INVALID');
    return validateTraceIndex(JSON.parse(bytes.toString('utf8')));
  }
  catch { fail('TRACE_INDEX_INVALID'); }
}

// One content read per relevant file per query, including all returned path rings.
export function checkIndexFreshness(index, files = index.files.map(row => row.file)) {
  const expected = new Map(index.files.map(row => [row.file, row.sha256])), result = Object.create(null);
  for (const file of new Set(files)) {
    if (!sourcePath(file) || !expected.has(file)) fail('TRACE_INDEX_INVALID');
    try {
      const source = resolve(index.repoRoot, file), full = realpathSync(source);
      if (lstatSync(source).isSymbolicLink()) { result[file] = 'INDEX_STALE'; continue; }
      if (!inside(index.repoRoot, full) || !statSync(full).isFile()) { result[file] = 'INDEX_STALE'; continue; }
      const bytes = readSource(full);
      result[file] = expected.get(file) && bytes && digest(bytes) === expected.get(file) ? 'FRESH' : 'INDEX_STALE';
    } catch (error) { result[file] = error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'FILE_MISSING' : 'INDEX_STALE'; }
  }
  return result;
}

export function queryTraceIndex(index, {symbol, file, line, table, context} = {}) {
  validateTraceIndex(index);
  if ([symbol !== undefined, file !== undefined, table !== undefined].filter(Boolean).length !== 1 ||
      symbol !== undefined && (typeof symbol !== 'string' || !symbol.trim()) ||
      table !== undefined && (typeof table !== 'string' || !table.trim()) ||
      file !== undefined && (typeof file !== 'string' || !validLine(line)) ||
      file === undefined && line !== undefined || context !== undefined && (table === undefined || typeof context !== 'string' || !context.trim())) fail('TRACE_INDEX_ARGUMENTS_INVALID');
  const branches = new Map(index.branches.map(branch => [branch.branchId, branch]));
  let matches;
  if (symbol !== undefined) {
    matches = index.nodes.filter(node => node.symbol === symbol);
    if (!matches.length) matches = index.nodes.filter(node => node.symbol?.includes(symbol));
  } else if (table !== undefined) matches = index.nodes.filter(node => node.kind === 'TABLE' && node.symbol === table &&
    (context === undefined || node.context === context));
  else {
    const input = isAbsolute(file) ? relative(index.repoRoot, resolve(file)).split(sep).join('/') : file.replace(/\\/g, '/');
    if (!sourcePath(input)) fail('TRACE_INDEX_ARGUMENTS_INVALID');
    matches = index.nodes.filter(node => node.file === input);
    const freshness = checkIndexFreshness(index, matches.map(node => node.file));
    // Changed lines cannot choose an old symbol; return every stale candidate.
    if (freshness[input] === 'FRESH') {
      const spans = matches.flatMap(node => node.occurrences.map(o => branches.get(o.branchId).links[o.position])
        .filter(link => validLine(link.line) && link.line <= line && (link.endLine ?? link.line) >= line)
        .map(link => ({node, width: (link.endLine ?? link.line) - link.line})));
      const narrowest = Math.min(...spans.map(span => span.width));
      matches = [...new Set(spans.filter(span => span.width === narrowest).map(span => span.node))];
    }
  }
  const relevantBranches = new Set(matches.flatMap(node => node.occurrences.map(o => o.branchId)));
  const freshness = checkIndexFreshness(index, [...relevantBranches].flatMap(id => branches.get(id).links.map(link => link.file).filter(Boolean)));
  const projectLink = link => {
    const result = {...link, reasons: [...link.reasons], status: link.file ? freshness[link.file] : 'UNRESOLVED'};
    if (result.status !== 'FRESH') { delete result.line; delete result.endLine; }
    return result;
  };
  return {schemaVersion: 'trace.index.query/1', status: matches.length > 1 ? 'AMBIGUOUS' : matches.length ? 'MATCH' : 'NOT_INDEXED',
    matches: matches.map(node => {
      const paths = node.occurrences.map(o => {
        const branch = branches.get(o.branchId), links = branch.links.map(projectLink);
        return {caseId: branch.caseId, branchId: branch.branchId, position: o.position, links,
          upstream: links.slice(0, o.position + 1), downstream: links.slice(o.position)};
      });
      return {id: node.id, kind: node.kind, file: node.file, symbol: node.symbol,
        ...(node.kind === 'TABLE' ? {context: node.context, contextStatus: node.contextStatus} : {}),
        status: freshness[node.file], paths};
    })};
}
