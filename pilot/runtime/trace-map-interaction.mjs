// Local STATIC_ESTIMATE retrieval. This channel never issues CONFIRMED claims.
import { readFileSync, writeFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { sourceFingerprint } from './trace-map-source.mjs';

export const TRACE_MAP_PATH = '/trace-map/interaction';
export const TRACE_MAP_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const events = new Set(['click', 'change', 'submit', 'dblclick']);
export function normalizePage(page) {
  return page.split(/[?#]/u)[0].replace(/\/+$/u, '').toLowerCase() || '/';
}
export function parseTraceMapQuery(url) {
  if (typeof url !== 'string' || url.length > 4096 || url.includes('#') || !url.startsWith(TRACE_MAP_PATH + '?') || /%(?![a-f\d]{2})/iu.test(url)) return null;
  const p = new URL(url, 'http://127.0.0.1').searchParams;
  if ([...p.keys()].sort().join(',') !== 'event,page,selector') return null;
  const page = p.get('page'), selector = p.get('selector'), event = p.get('event');
  // Paths, no host/credentials; selectors contain structure, never arbitrary attribute values.
  if (!page || page.length > 1024 || !/^\/(?!\/)[a-z\d_./%~?=&+-]*$/iu.test(page) ||
      /(?:^|\/)\.\.(?:\/|$)/u.test(page) || !selector || selector.length > 512 ||
      !/^(?:[a-z][\w-]*|(?:[a-z][\w-]*)?(?:#[a-z_][\w-]*|\.[a-z_][\w-]*|\[data-[a-z][\w-]*\])(?:\.[a-z_][\w-]*)*)$/iu.test(selector) || !events.has(event)) return null;
  return { page: normalizePage(page), selector, interaction: event };
}
function readJson(file, limit = 32 * 1024 * 1024) {
  if (statSync(file).size > limit) throw new Error('TRACE_MAP_TOO_LARGE');
  return JSON.parse(readFileSync(file, 'utf8'));
}
const code = value => typeof value === 'string' && /^[A-Z][A-Za-z0-9_]{0,140}$/u.test(value);
const text = (value, max = 512) => typeof value === 'string' && value.length <= max && !/[\x00-\x1f]/u.test(value) ? value : null;
const localFile = value => text(value) && !isAbsolute(value) && !value.includes('..') && !value.includes(':') ? value : null;
const kinds = new Set(['UI', 'TAG_HELPER', 'FORM', 'HANDLER', 'ACTION', 'ENDPOINT', 'WEB_ACTION', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE', 'UNRESOLVED']);
const routeInfo = l => ['ENDPOINT', 'WEB_ACTION'].includes(l?.kind) &&
  /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/u.test(l.method) && typeof l.route === 'string' &&
  /^\/(?!\/)[a-z\d_./{}:*-]*$/iu.test(l.route) && l.route.length <= 1024
  ? { method: l.method, route: l.route } : {};

// Enrich only exact static link identities. Route observations never enter this process.
function enrich(record, out) {
  if (!/^[a-zA-Z0-9_-]{1,120}$/u.test(record?.id || '')) return record;
  try {
    const detail = readJson(join(out, 'motor', record.id + '.json'));
    // The summary omits symbols. Several DLL components can therefore share
    // kind/file/null-line. Recover their ordered symbols only when the entire
    // detail chain reproduces the summary, including its case id and scores.
    const identity = l => JSON.stringify([l.kind, l.file, l.line, l.confidence, l.reasons]);
    const ordered = detail.id === record.id && detail.chainConfidence === record.chainConfidence &&
      Array.isArray(detail.links) && detail.links.length === record.links.length &&
      record.links.every((l, i) => identity(l) === identity(detail.links[i]) &&
        (l.symbol == null || l.symbol === detail.links[i].symbol));
    return { ...record, links: record.links.map((l, i) => {
      const matches = detail.links.filter(d => d.kind === l.kind && d.file === l.file && d.line === l.line);
      const summaryMatches = record.links.filter(d => d.kind === l.kind && d.file === l.file && d.line === l.line);
      const match = matches.length === 1 && summaryMatches.length === 1 ? matches[0] :
        ordered && l.kind === 'UNRESOLVED' ? detail.links[i] : null;
      return match ? { ...l, symbol: match.symbol, ...routeInfo(match) } : l;
    }) };
  } catch { return record; }
}

export function routeContinuations(records, out) {
  const actions = new Map();
  for (const record of records) {
    const links = projection(enrich(record, out)).links;
    for (let i = 0; i < links.length; i++) {
      const action = links[i];
      if (action.kind !== 'WEB_ACTION') continue;
      const key = JSON.stringify([action.method, action.route, action.file, action.line]);
      const tail = links.slice(i);
      // Keep conflicting tails as separate candidates: they must block this route's join.
      const variants = actions.get(key) || [];
      if (!variants.some(v => JSON.stringify(v) === JSON.stringify(tail))) variants.push(tail);
      actions.set(key, variants);
    }
  }
  const tails = [...actions.values()].flat();
  return tails.length <= 1000 ? tails : [];
}
function projection(record, reason = null) {
  if (Array.isArray(record?.links) && record.links.length > 200) return projection(null, 'TRACE_MAP_TOO_LARGE');
  const links = (Array.isArray(record?.links) ? record.links : []).map(l => {
    const valid = l && kinds.has(l.kind) && Number.isFinite(l.confidence) && l.confidence >= 0 && l.confidence <= 1 &&
      (l.file === null || localFile(l.file)) && (l.line === null || Number.isInteger(l.line) && l.line > 0) &&
      Array.isArray(l.reasons) && l.reasons.length > 0 && l.reasons.every(code);
    if (!valid) return { kind: 'UNRESOLVED', file: null, line: null, symbol: null, confidence: 0, reasons: ['TRACE_MAP_LINK_INVALID'] };
    return {
      kind: l.kind, file: localFile(l.file),
      line: l.line, symbol: text(l.symbol),
      confidence: Math.min(l.confidence, reason ? .65 : 1),
      ...routeInfo(l),
      reasons: [...l.reasons.slice(0, 30), ...(reason ? [reason] : [])]
    };
  });
  if (!links.length) links.push({ kind: 'UNRESOLVED', file: null, line: null, symbol: null, confidence: 0, reasons: [reason || 'TRACE_MAP_CANDIDATE_NOT_FOUND'] });
  const chainConfidence = Math.min(...links.map(l => l.confidence), Number.isFinite(record?.chainConfidence) ? Math.max(0, record.chainConfidence) : 0);
  return { links, chainConfidence, reviewRequired: chainConfidence < .90, evidenceClass: 'STATIC_ESTIMATE' };
}
export const unavailableChain = reason => projection(null, reason);
function inside(root, file) { const r = relative(resolve(root), resolve(file)); return r === '' || (!isAbsolute(r) && r !== '..' && !r.startsWith('..' + (process.platform === 'win32' ? '\\' : '/'))); }

export function readTraceMapScan({ pointerPath = process.env.TRACE_MAP_CURRENT || (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'TRACE', 'trace-map', 'current.json')), expectedRoots = [] } = {}) {
    let pointer, records;
    try {
      pointer = readJson(pointerPath, 16384);
      if (pointer.schemaVersion !== 'trace.map.current/1' || !isAbsolute(pointer.repo) || !isAbsolute(pointer.out) || !isAbsolute(pointer.engineDir) || inside(pointer.repo, pointer.out) ||
          expectedRoots.length && !expectedRoots.every(root => inside(pointer.repo, root))) throw new Error();
      const map = readJson(join(pointer.out, 'zincirler.json'));
      if (map.schemaVersion !== 'trace.map/1' || map.evidenceClass !== 'STATIC_ESTIMATE') throw new Error();
      records = map.cases;
      if (!Array.isArray(records) || records.length > 100000) throw new Error();
      // Every interaction rechecks the scanned source bytes. Stale estimates stay review-only.
      if (pointer.sourceHash && sourceFingerprint(pointer.repo) !== pointer.sourceHash) return { reason: 'TRACE_MAP_SOURCE_CHANGED' };
      const summary = pointer.sourceHash ? null : readJson(join(pointer.out, 'motor', 'summary.json'));
      if (summary && !Array.isArray(summary.sourceFiles)) throw new Error();
      for (const source of summary?.sourceFiles || []) {
        const file = resolve(pointer.repo, source.file);
        if (!inside(pointer.repo, file) || createHash('sha256').update(readFileSync(file)).digest('hex') !== source.sha256) return { reason: 'TRACE_MAP_SOURCE_CHANGED' };
      }
    } catch { return { reason: 'TRACE_MAP_NOT_READY' }; }
    return { pointer, records };
}

export function createTraceMapLookup({ pointerPath = process.env.TRACE_MAP_CURRENT || (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'TRACE', 'trace-map', 'current.json')), expectedRoots = [], runCase = runSingleCase } = {}) {
  const cache = new Map();
  let running = false;
  return async query => {
    const { pointer, records, reason } = readTraceMapScan({ pointerPath, expectedRoots });
    if (reason) return unavailableChain(reason);
    const key = JSON.stringify([pointer.out, query]);
    if (cache.has(key)) return cache.get(key);
    try { records.push(...readJson(join(pointer.out, 'browser-cases.json')).cases); } catch { /* No on-demand cases yet. */ }
    const continuations = routeContinuations(records, pointer.out);
    const sameSelector = records.filter(r => r.selector === query.selector && r.interaction === query.interaction);
    const exact = sameSelector.filter(r => typeof r.page === 'string' && normalizePage(r.page) === query.page);
    const candidates = exact.length ? exact : sameSelector;
    if (candidates.length) {
      const reason = !exact.length ? 'SAYFA_ESLESMEDI' : exact.length > 1 ? 'TRACE_MAP_MULTIPLE_CANDIDATES' : null;
      const views = candidates.slice(0, 10).map(r => {
        return projection(enrich(r, pointer.out), reason);
      });
      const result = { ...views[0], candidates: views, candidateCount: candidates.length, continuations,
        searchOutcome: !exact.length ? 'SAYFA_ESLESMEDI' : exact.length > 1 ? 'COKLU_ADAY' : 'INDEX_ESLESMESI' };
      if (reason) { result.links = views.flatMap(v => v.links); result.chainConfidence = Math.min(...views.map(v => v.chainConfidence)); result.reviewRequired = true; }
      return result;
    }
    if (running) return unavailableChain('TRACE_MAP_BUSY');
    running = true;
    let result;
    try {
      const record = await runCase(pointer, query);
      if (pointer.sourceHash && sourceFingerprint(pointer.repo) !== pointer.sourceHash) return unavailableChain('TRACE_MAP_SOURCE_CHANGED');
      result = { ...projection(record), continuations, searchOutcome: 'TEK_VAKA' };
      let extra = [];
      try { extra = readJson(join(pointer.out, 'browser-cases.json')).cases; } catch { /* First case. */ }
      extra.push({ ...query, ...projection(record) });
      const tmp = join(pointer.out, 'browser-cases-' + randomUUID() + '.tmp');
      writeFileSync(tmp, JSON.stringify({ cases: extra.slice(-1000) }), { flag: 'wx' });
      renameSync(tmp, join(pointer.out, 'browser-cases.json'));
    } catch (error) { result = unavailableChain(error?.killed ? 'TRACE_MAP_TIMEOUT' : 'TRACE_MAP_CASE_UNAVAILABLE'); }
    finally { running = false; }
    if (cache.size >= 1000) cache.delete(cache.keys().next().value);
    cache.set(key, result);
    return result;
  };
}

export function traceMapCaseTimeout(env = process.env) {
  const value = env.TRACE_MAP_CASE_TIMEOUT_MS;
  const timeout = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(timeout) && timeout >= 10000 && timeout <= 600000 ? timeout : 90000;
}

function logCaseElapsed(...streams) {
  for (const line of streams.flatMap(stream => String(stream || '').split(/\r?\n/u))) {
    try {
      const elapsedMs = JSON.parse(line)?.elapsedMs;
      if (Number.isSafeInteger(elapsedMs) && elapsedMs >= 0) {
        console.error('TRACE_MAP_CASE_ELAPSED_MS=' + elapsedMs);
        return;
      }
    } catch { /* Never forward raw engine diagnostics, paths or selectors. */ }
  }
}

export async function runSingleCase(pointer, query, { execute = execFile } = {}) {
  const work = join(pointer.out, 'interaction-' + randomUUID());
  mkdirSync(work);
  const input = join(work, 'case.json'), output = join(work, 'result');
  writeFileSync(input, JSON.stringify([{ id: 'browser-interaction', ...query }]));
  const node = join(pointer.engineDir, 'runtime', 'node', 'node.exe');
  await new Promise((ok, fail) => execute(node, [join(pointer.engineDir, 'scripts', 'conf-map.mjs'), '--repo', pointer.repo, '--cases', input, '--out', output], {
    timeout: traceMapCaseTimeout(), windowsHide: true, maxBuffer: 32768,
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', DOTNET_ROOT: join(pointer.engineDir, 'runtime', 'dotnet'), DOTNET_ROOT_X64: join(pointer.engineDir, 'runtime', 'dotnet'), DOTNET_MULTILEVEL_LOOKUP: '0', DOTNET_CLI_TELEMETRY_OPTOUT: '1' }
  }, (error, stdout, stderr) => {
    logCaseElapsed(stdout, stderr);
    error ? fail(error) : ok();
  }));
  return readJson(join(output, 'browser-interaction.json'));
}

export async function handleTraceMapRequest(request, response, { token, lookup }) {
  if (request.url?.split('?')[0] !== TRACE_MAP_PATH) return false;
  const send = (status, value) => response.writeHead(status, TRACE_MAP_HEADERS).end(JSON.stringify(value));
  if (request.headers['x-trace-token'] !== token) { send(401, { reason: 'AUTH_REQUIRED' }); return true; }
  if (request.method !== 'GET') { send(405, { reason: 'TRACE_MAP_METHOD_INVALID' }); return true; }
  const query = parseTraceMapQuery(request.url);
  if (!query || request.headers['transfer-encoding'] !== undefined || request.headers['content-length'] && request.headers['content-length'] !== '0') {
    send(400, { reason: 'TRACE_MAP_QUERY_INVALID' }); return true;
  }
  try {
    const result = await lookup(query);
    if (Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024) send(200, unavailableChain('TRACE_MAP_TOO_LARGE'));
    else send(200, result);
  } catch { send(200, unavailableChain('TRACE_MAP_UNAVAILABLE')); }
  return true;
}
