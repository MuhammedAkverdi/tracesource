import { composeRuntimeWitness, composeBackgroundWitness, runtimeWitnessFailure, exportRuntimeWitnessCounts } from '../../packages/evidence-model/src/runtime-witness.js';
const fail = (suffix, gate = '06_SCHEMA') => runtimeWitnessFailure(suffix, `S1_G_${gate}`, true);
const common = ['protocol', 'sessionId', 'processInstanceId', 'sequence', 'kind', 'requestId', 'phase', 'traceId', 'spanId', 'parentSpanId'];
const fields = Object.freeze({ REQUEST: [], ACTION: ['actionMvid', 'actionToken', 'verb', 'routeId'],
  PAGE: ['pageMvid', 'pageToken', 'pageInstanceId'],
  HTTP_OUT: ['outgoingId', 'refitMvid', 'refitToken', 'verb'] });
const guid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const verbs = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
function inspectJson(raw) {
  // Parse keys before JSON.parse, which silently loses duplicate properties.
  let i = 0, maxDepth = 0, duplicate = false;
  const ws = () => { while (/\s/u.test(raw[i] ?? '') && i < raw.length) i++; };
  const string = () => {
    const start = i++; if (raw[start] !== '"') throw Error();
    while (i < raw.length) {
      const c = raw[i++]; if (c === '\\') i++;
      else if (c === '"') return JSON.parse(raw.slice(start, i));
    } throw Error();
  };
  const value = depth => {
    ws(); const c = raw[i];
    if (c === '{' || c === '[') {
      maxDepth = Math.max(maxDepth, depth); i++; ws(); const end = c === '{' ? '}' : ']';
      if (raw[i] === end) { i++; return; }
      const keys = new Set();
      for (;;) {
        if (c === '{') { ws(); const key = string(); if (keys.has(key)) duplicate = true; keys.add(key); ws(); if (raw[i++] !== ':') throw Error(); }
        value(depth + 1); ws(); const sep = raw[i++]; if (sep === end) break; if (sep !== ',') throw Error();
      }
    } else if (c === '"') string();
    else { const match = /^(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u.exec(raw.slice(i)); if (!match) throw Error(); i += match[0].length; }
  };
  value(1); ws(); if (i !== raw.length) throw Error(); return { maxDepth, duplicate };
}
export function parseWitnessEvent(raw, registry) {
  if (typeof raw !== 'string') return fail('INVALID_TYPE');
  if (Buffer.byteLength(raw, 'utf8') > 4096) return fail('EVENT_SIZE', '07_CAPACITY');
  let event, inspection;
  try { inspection = inspectJson(raw); event = JSON.parse(raw); } catch { return fail('MALFORMED_JSON'); }
  if (inspection.maxDepth > 4) return fail('EVENT_DEPTH', '07_CAPACITY');
  if (inspection.duplicate) return fail('DUPLICATE_KEY');
  if (!event || Array.isArray(event) || typeof event !== 'object') return fail('INVALID_TYPE');
  if (event.protocol !== 1) return fail('UNSUPPORTED_SCHEMA');
  if (!Object.hasOwn(fields, event.kind)) return fail('INVALID_TYPE');
  const allowed = [...common, ...fields[event.kind]];
  if (Object.keys(event).some(k => !allowed.includes(k))) return fail('FORBIDDEN_FIELD');
  const required = allowed.filter(k => k !== 'refitMvid' && k !== 'refitToken');
  if (required.some(k => event[k] === undefined || event[k] === null) ||
      (Object.hasOwn(event, 'refitMvid') !== Object.hasOwn(event, 'refitToken')) ||
      !guid.test(event.sessionId) || !guid.test(event.processInstanceId) ||
      !Number.isSafeInteger(event.sequence) || event.sequence <= 0 ||
      !Number.isSafeInteger(event.requestId) || event.requestId <= 0 ||
      !['START', 'STOP'].includes(event.phase)) return fail('INVALID_TYPE');
  for (const key of ['traceId', 'spanId', 'parentSpanId']) {
    const length = key === 'traceId' ? 32 : 16;
    if (typeof event[key] !== 'string' || !new RegExp(`^[a-f0-9]{${length}}$`, 'u').test(event[key]) ||
        (key !== 'parentSpanId' && /^0+$/u.test(event[key])))
      return runtimeWitnessFailure('W3C_REQUIRED', 'S1_G_09_PARENT');
  }
  for (const key of allowed.filter(k => k.endsWith('Token') || k.endsWith('Id') && !common.includes(k))) {
    if (key === 'refitToken' && !Object.hasOwn(event, key)) continue;
    if (!Number.isSafeInteger(event[key]) || event[key] <= 0 || event[key] > 0x7fffffff) return fail('INVALID_TYPE');
  }
  if (event.verb && !verbs.has(event.verb)) return fail('INVALID_TYPE');
  for (const prefix of ['action', 'page', 'refit']) {
    if (!allowed.includes(`${prefix}Mvid`)) continue;
    if (prefix === 'refit' && !Object.hasOwn(event, 'refitMvid')) continue;
    if (!guid.test(event[`${prefix}Mvid`])) return fail('INVALID_TYPE');
    if (!registry.metadata.has(`${event[`${prefix}Mvid`]}:${event[`${prefix}Token`]}`)) return fail('UNREGISTERED_IDENTITY');
  }
  if (event.routeId && !registry.routes.has(event.routeId)) return fail('UNREGISTERED_IDENTITY');
  if (event.sessionId !== registry.sessionId || !registry.processes.has(event.processInstanceId)) return fail('UNREGISTERED_IDENTITY');
  return { state: 'OBSERVED', event: Object.freeze(event), confirmedClaims: 0 };
}
export class RuntimeWitnessIndex {
  #processes = new Map(); #pending = 0; #clock = 0; #rejected = 0;
  constructor(registry) { this.registry = registry; }
  register(id, role) {
    if (!this.registry.processes.has(id) || !['WEB', 'API'].includes(role) || this.#processes.has(id)) return fail('UNREGISTERED_IDENTITY');
    this.#processes.set(id, { role, sequence: 0, epoch: 'ACTIVE', queue: [], requests: new Map(),
      outgoing: new Map(), pages: new Map(), completed: [], lastRequestId: 0, lastOutgoingId: 0,
      seenRequests: new Set(), seenOutgoing: new Set() }); return { state: 'OBSERVED', confirmedClaims: 0 };
  }
  stop(id, suffix, gate = '08_LIFETIME') {
    const p = this.#processes.get(id); if (p) { p.epoch = 'STOPPED'; this.#pending -= p.queue.length;
      p.queue.length = 0; p.requests.clear(); p.outgoing.clear(); p.pages.clear(); p.completed.length = 0; }
    this.#rejected++; return fail(suffix, gate);
  }
  ingest(id, raw, { elapsedMs = 0, connected = true, collectorError = false } = {}) {
    const p = this.#processes.get(id);
    if (!p) return fail('HANDSHAKE_REQUIRED', '03_SESSION');
    if (p.epoch !== 'ACTIVE') return fail('PROCESS_EPOCH', '04_PROCESS');
    if (!connected) return this.stop(id, 'CHANNEL_LOST');
    if (collectorError) return this.stop(id, 'COLLECTOR_ERROR');
    if (elapsedMs > 100) return this.stop(id, 'SINK_TIMEOUT', '07_CAPACITY');
    if (p.queue.length >= 256 || this.#pending >= 4096) return this.stop(id, 'SINK_FULL', '07_CAPACITY');
    const parsed = parseWitnessEvent(raw, this.registry);
    if (parsed.state !== 'OBSERVED') { this.stop(id, 'COLLECTOR_ERROR'); return parsed; }
    const e = parsed.event;
    if (e.processInstanceId !== id) return this.stop(id, 'UNREGISTERED_IDENTITY', '06_SCHEMA');
    if (e.sequence !== p.sequence + 1) return this.stop(id, 'SEQUENCE');
    p.sequence = e.sequence; p.queue.push(e); this.#pending++;
    return { state: 'OBSERVED', confirmedClaims: 0 };
  }
  drain(id) {
    const p = this.#processes.get(id); if (!p || p.epoch !== 'ACTIVE') return [];
    const events = p.queue.splice(0); this.#pending -= events.length;
    const result = [];
    for (const event of events) {
      const output = this.#apply(p, event); result.push(output);
      if (output.state === 'TRACE_STOPPED') break;
    } return result;
  }
  #apply(p, e) {
    const now = ++this.#clock;
    if (e.kind === 'REQUEST' && e.phase === 'START') {
      if (!this.#newId(p, 'Request', e.requestId) || p.requests.has(e.requestId) || p.requests.size >= 256)
        return this.stop(e.processInstanceId, 'SEQUENCE');
      p.requests.set(e.requestId, { ...e, role: p.role, started: true, stopped: false, startedAt: now, pages: [] });
    } else {
      const request = p.requests.get(e.requestId);
      if (!request && e.kind === 'HTTP_OUT') {
        if (e.phase === 'START') {
          if (!this.#newId(p, 'Outgoing', e.outgoingId) || p.outgoing.has(e.outgoingId)) return this.stop(e.processInstanceId, 'SEQUENCE');
          this.#evict(p); if (p.outgoing.size >= 256) return this.stop(e.processInstanceId, 'SINK_FULL', '07_CAPACITY');
          p.outgoing.set(e.outgoingId, { ...e, role: p.role, background: true, started: true, startedAt: now });
        } else {
          const out = p.outgoing.get(e.outgoingId);
          if (!out || out.stopped || out.requestId !== e.requestId || out.traceId !== e.traceId || out.spanId !== e.spanId || out.parentSpanId !== e.parentSpanId)
            return this.stop(e.processInstanceId, 'SEQUENCE');
          Object.assign(out, { stopped: true, stoppedAt: now });
        }
        return { state: 'OBSERVED', confirmedClaims: 0 };
      }
      if (!request || request.stopped || request.traceId !== e.traceId) return this.stop(e.processInstanceId, 'SEQUENCE');
      if (e.kind !== 'HTTP_OUT' && (request.spanId !== e.spanId || request.parentSpanId !== e.parentSpanId))
        return this.stop(e.processInstanceId, 'SEQUENCE');
      if (e.kind === 'ACTION') {
        if (e.phase === 'START') {
          if (request.actionStarted) return this.stop(e.processInstanceId, 'SEQUENCE');
          Object.assign(request, { actionStarted: true, actionStartedAt: now, actionMvid: e.actionMvid, actionToken: e.actionToken });
        } else {
          if (!request.actionStarted || request.actionStopped || request.actionMvid !== e.actionMvid || request.actionToken !== e.actionToken)
            return this.stop(e.processInstanceId, 'SEQUENCE');
          Object.assign(request, { actionStopped: true, actionStoppedAt: now });
        }
      } else if (e.kind === 'HTTP_OUT') {
        if (!request.actionStarted || request.actionStopped) return runtimeWitnessFailure('BACKGROUND_ROOT', 'S1_G_09_PARENT');
        if (e.phase === 'START') {
          if (!this.#newId(p, 'Outgoing', e.outgoingId) || p.outgoing.has(e.outgoingId)) return this.stop(e.processInstanceId, 'SEQUENCE');
          this.#evict(p); if (p.outgoing.size >= 256) return this.stop(e.processInstanceId, 'SINK_FULL', '07_CAPACITY');
          p.outgoing.set(e.outgoingId, { ...e, ownerSpanId: request.spanId, role: p.role, started: true,
            startedAt: now, actionStarted: true, actionStopped: true });
        } else {
          const outgoing = p.outgoing.get(e.outgoingId);
          if (!outgoing || outgoing.stopped || outgoing.traceId !== e.traceId || outgoing.spanId !== e.spanId ||
              outgoing.parentSpanId !== e.parentSpanId || outgoing.refitMvid !== e.refitMvid || outgoing.refitToken !== e.refitToken)
            return this.stop(e.processInstanceId, 'SEQUENCE');
          Object.assign(outgoing, { stopped: true, stoppedAt: now });
        }
      } else if (e.kind === 'PAGE') {
        const page = p.pages.get(e.pageInstanceId);
        if (e.phase === 'START') {
          if (page || p.pages.size >= 256) return this.stop(e.processInstanceId, 'SEQUENCE');
          p.pages.set(e.pageInstanceId, e);
        } else {
          if (!page || page.requestId !== e.requestId || page.pageMvid !== e.pageMvid || page.pageToken !== e.pageToken)
            return this.stop(e.processInstanceId, 'SEQUENCE');
          if (request.pages.length >= 64) return this.stop(e.processInstanceId, 'SINK_FULL', '07_CAPACITY');
          request.pages.push({ pageMvid: e.pageMvid, pageToken: e.pageToken, pageInstanceId: e.pageInstanceId });
          p.pages.delete(e.pageInstanceId);
        }
      } else if (e.kind === 'REQUEST') {
        if (!request.actionStopped || [...p.pages.values()].some(v => v.requestId === e.requestId) ||
            [...p.outgoing.values()].some(v => v.requestId === e.requestId && !v.stopped))
          { p.requests.delete(e.requestId); return runtimeWitnessFailure('INCOMPLETE_CHAIN', 'S1_G_08_LIFETIME'); }
        Object.assign(request, { stopped: true, stoppedAt: now }); p.completed.push(request); p.requests.delete(e.requestId);
        // Bounded in-memory history; eviction means unavailable, never partial composition.
        if (p.completed.length > 256) p.completed.shift();
        if (p.outgoing.size > 256) return this.stop(e.processInstanceId, 'SINK_FULL', '07_CAPACITY');
      }
    }
    return { state: 'OBSERVED', confirmedClaims: 0 };
  }
  #evict(p) {
    if (p.outgoing.size < 256) return;
    const oldest = [...p.outgoing.entries()].find(([, r]) => r.stopped);
    if (oldest) p.outgoing.delete(oldest[0]);
  }
  #newId(p, kind, id) {
    const last = `last${kind}Id`, seen = kind === 'Request' ? p.seenRequests : p.seenOutgoing;
    if (seen.has(id) || id <= p[last] - 4096 || id > p[last] + 4096) return false;
    p[last] = Math.max(p[last], id); seen.add(id);
    for (const previous of seen) if (previous <= p[last] - 4096) seen.delete(previous);
    return true;
  }
  observations() {
    const processes = [...this.#processes.values()].filter(p => p.epoch === 'ACTIVE');
    const web = processes.filter(p => p.role === 'WEB').flatMap(p => p.completed);
    const api = processes.filter(p => p.role === 'API').flatMap(p => p.completed);
    const outgoing = processes.flatMap(p => [...p.outgoing.values()]).filter(r => r.stopped);
    return outgoing.map(out => {
      const roots = web.filter(r => r.processInstanceId === out.processInstanceId && r.requestId === out.requestId);
      const peers = api.filter(r => r.traceId === out.traceId && r.parentSpanId === out.spanId);
      if (out.background && peers.length === 1) return composeBackgroundWitness({ outgoing: out, api: peers[0] });
      if (roots.length !== 1 || peers.length !== 1) return runtimeWitnessFailure(peers.length > 1 ? 'SPAN_AMBIGUOUS' : 'INCOMPLETE_CHAIN',
        peers.length > 1 ? 'S1_G_09_PARENT' : 'S1_G_08_LIFETIME');
      const rootAmbiguous = web.filter(r => r.traceId === roots[0].traceId && r.parentSpanId === roots[0].parentSpanId).length > 1;
      return composeRuntimeWitness({ web: { ...roots[0], rootAmbiguous }, outgoing: out, api: peers[0] });
    });
  }
  renders() {
    return [...this.#processes.values()].filter(p => p.epoch === 'ACTIVE' && p.role === 'WEB').flatMap(p => p.completed)
      .filter(r => r.actionStopped && r.pages.length > 0).map(r => Object.freeze({ state: 'OBSERVED', confirmedClaims: 0,
        processInstanceId: r.processInstanceId, requestId: r.requestId, traceId: r.traceId, parentSpanId: r.parentSpanId,
        actionMvid: r.actionMvid, actionToken: r.actionToken, pages: r.pages.map(page => Object.freeze({ ...page })) }));
  }
  counts() {
    const observations = this.observations();
    return exportRuntimeWitnessCounts({ observed: observations.filter(r => r.state === 'OBSERVED').length,
      unverified: observations.filter(r => r.state === 'UNVERIFIED').length,
      stopped: [...this.#processes.values()].filter(p => p.epoch !== 'ACTIVE').length,
      rejected: this.#rejected, confirmedClaims: 0 });
  }
}
