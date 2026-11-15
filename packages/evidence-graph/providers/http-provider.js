import { canonicalJson } from '../canonical-json.js';
import { computeNodeId, computeEdgeId, computeEvidenceId, computeContradictionId, sha256Hex } from '../identity.js';
import { validateGraphFact } from '../schema.js';

export const HTTP_PROVIDER_ID = 'native.http';
export const HTTP_PROVIDER_VERSION = 'trace-http-facts/1';
export const httpBindingKey = row => canonicalJson([row.kind, row.file ?? null, row.line ?? null, row.symbol ?? null]);

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
}

/** Projects the resolver's read-only intermediate result. Never parses or selects routes. */
export function httpFacts(snapshot, analysis = []) {
  const hash = snapshot.snapshotHash, facts = new Map();
  const rows = snapshot.files ?? snapshot.sourceFiles ?? [];
  const hashes = rows instanceof Map ? new Map([...rows].map(([f,v]) => [f, typeof v === 'string' ? v : v.sha256])) :
    new Map((Array.isArray(rows) ? rows : Object.entries(rows)).map(r => Array.isArray(r) ? [r[0], typeof r[1] === 'string' ? r[1] : r[1].sha256] : [r.file,r.sha256]));
  const add = f => { validateGraphFact(f); facts.set(canonicalJson(f), freeze(f)); return f; };
  const location = row => hashes.has(row?.file) && Number.isSafeInteger(row.line) && row.line > 0 ?
    { file: row.file, line: row.line, column: 1, sourceSha256: hashes.get(row.file) } : null;
  const node = (kind, identity, row, projectId, attributes) => {
    const n = { kind, projectId, canonicalIdentity: `http::${identity}`, location: location(row), attributes };
    n.id = computeNodeId({ snapshotHash: hash, ...n }); add({type:'NODE',snapshotHash:hash,node:n}); return n;
  };
  const evidence = (kind, subject, scope, data, dependencies = []) => {
    const e = { kind, providerId: HTTP_PROVIDER_ID, modelVersion: HTTP_PROVIDER_VERSION, ruleIds:['HTTP'],
      subjectId:subject.id, location:subject.location, snapshotHash:hash, scope, facts:data,
      dependencies, reasonCodes:['HTTP_NATIVE_ANALYSIS'] };
    e.id = computeEvidenceId(e); add({type:'EVIDENCE',snapshotHash:hash,evidence:e}); return e;
  };
  const unknown = (subject, scope, code) => {
    add({type:'OBLIGATION',snapshotHash:hash,subjectId:subject.id,code,scope});
    const c = {kind:'UNKNOWN_EFFECT',scope,witnessIds:[subject.id],location:subject.location,reasonCode:code,impact:'CAP_065'};
    c.id = computeContradictionId({snapshotHash:hash,...c}); add({type:'CONTRADICTION',snapshotHash:hash,contradiction:c});
  };
  const edge = (kind, from, to, scope, witnesses, codes) => {
    const e = {kind,from:from.id,to:to.id,scope,location:to.location,evidence:witnesses.map(w=>w.id),
      contradictions:[],obligations:[],reasonCodes:['HTTP_NATIVE_ANALYSIS'],status:codes.length?'AMBIGUOUS':'SUPPORTED'};
    e.id = computeEdgeId({snapshotHash:hash,...e}); add({type:'EDGE',snapshotHash:hash,edge:e}); return e;
  };
  // Canonical sorting and deduplication make callback delivery order immaterial.
  const records = [...new Map(analysis.map(r=>[canonicalJson(r),r])).entries()].sort(([a],[b])=>a<b?-1:a>b?1:0);
  for (const [serialized, row] of records) {
    const operation = sha256Hex(serialized), pid = row.projectId || snapshot.projectIds?.[0] || 'http.default';
    const request = row.request ?? {}, selected = row.selected ?? [], candidates = row.candidates ?? [];
    const req = node('HTTP_REQUEST',`${operation}::request`,row,pid,{
      operationId:operation, verb:request.verb ?? null, template:request.template ?? null, origin:request.origin ?? null,
      family:row.family, clientKey:row.clientKey ?? null, candidateCount:candidates.length, selectedCount:selected.length
    });
    const scope = {projectId:pid,operationId:operation,routeId:req.id,requestVerb:request.verb || 'UNKNOWN'};
    const codes = [];
    if (!req.location) codes.push('HTTP_SOURCE_PROVENANCE_MISSING');
    if (!request.template || !request.verb) codes.push('HTTP_REQUEST_UNRESOLVED');
    if (selected.length !== 1) codes.push(selected.length ? 'HTTP_ROUTE_AMBIGUOUS' : 'HTTP_ROUTE_ZERO_CANDIDATES');
    if (!row.constraintsVerified) codes.push('HTTP_ROUTE_CONSTRAINT_UNVERIFIED');
    if (request.dynamic && !row.constraintsVerified) codes.push('HTTP_DYNAMIC_PATH_UNVERIFIED');
    if (request.activationUncertain) codes.push('HTTP_CLIENT_ACTIVATION_UNVERIFIED');
    if (request.typedRegistrationUncertain) codes.push('HTTP_CLIENT_REGISTRATION_UNVERIFIED');
    if (row.semanticUnverified) codes.push('HTTP_SOURCE_BINDING_UNVERIFIED');
    if (request.basePathMismatch) codes.push('HTTP_BASE_PATH_MISMATCH');
    if (row.corsRequired && ((!row.corsAllowed && row.corsResponseReadable !== true) || row.corsBlocked || row.corsResponseReason)) codes.push('HTTP_CORS_UNVERIFIED');
    if (row.handlerReasons?.length) codes.push('HTTP_HANDLER_UNKNOWN_EFFECT');
    if (['REFIT','HTTP_CLIENT'].includes(row.family)) {
      if ((row.origins ?? []).some(o=>o.status==='MISMATCH')) codes.push('HTTP_ORIGIN_MISMATCH');
      if (!request.origin || !(row.origins ?? []).length || (row.origins ?? []).some(o=>o.status==='UNVERIFIED')) codes.push('HTTP_ORIGIN_UNVERIFIED');
    }
    for (const a of selected) {
      if (!location(a)) codes.push('HTTP_ROUTE_SOURCE_MISSING');
      if (!location(a.registrationSource ?? a)) codes.push('HTTP_ROUTE_REGISTRATION_SOURCE_MISSING');
      if (a.uncertain || a.orderUnverified) codes.push('HTTP_ROUTE_REGISTRATION_UNVERIFIED');
      if (a.syntaxOnly) codes.push('HTTP_ROUTE_SEMANTICS_UNVERIFIED');
      if (a.interposition?.length) codes.push('HTTP_PIPELINE_UNKNOWN_EFFECT');
    }
    const uniqueCodes = [...new Set(codes)].sort();
    uniqueCodes.forEach(code=>unknown(req,scope,code));
    const flow = evidence('SOURCE_FLOW',req,scope,{
      verb:request.verb ?? null, template:request.template ?? null, origin:request.origin ?? null,
      literalBaseAddress:request.sourceBaseAddress === true, clientKey:row.clientKey ?? null,
      constraintsVerified:row.constraintsVerified === true, dynamic:request.dynamic === true,
      corsRequired:row.corsRequired === true, corsAllowed:row.corsAllowed === true,
      handlerUnknownEffect:!!row.handlerReasons?.length
    });
    if (uniqueCodes.includes('HTTP_ORIGIN_MISMATCH')) {
      const external = node('EXTERNAL_SERVICE',`${operation}::external`,row,pid,{origin:request.origin,locationReason:'CONFIGURED_EXTERNAL_ORIGIN'});
      const boundary = evidence('CONVENTION',external,scope,{origin:request.origin,workspaceOriginMismatch:true});
      edge('EXTERNAL_BOUNDARY',req,external,scope,[boundary,flow],uniqueCodes);
    }
    const routeEdges = [];
    for (const [i,a] of candidates.entries()) {
      const selectedHere = selected.some(s=>canonicalJson(s)===canonicalJson(a));
      const route = node('ROUTE',`${operation}::route::${i}`,a.registrationSource ?? a,pid,{
        verb:a.verb,template:a.template,registrationKind:a.registrationKind,order:a.order,
        registrationOrder:a.registrationOrder,version:canonicalJson(a.version),selected:selectedHere,
        constraints:canonicalJson({inline:[...a.template.matchAll(/\{[^}]*:[^}]+\}/g)].map(m=>m[0]),registration:a.constraints ?? {}})
      });
      const target = node('ACTION',`${operation}::action::${i}`,a,pid,{symbol:a.symbol,targetProjectId:a.projectId});
      const registration = evidence('ROUTE_REGISTRATION',route,scope,{
        verb:a.verb,template:a.template,order:a.order,registrationOrder:a.registrationOrder,
        registrationKind:a.registrationKind,version:canonicalJson(a.version),selected:selectedHere,
        constraints:canonicalJson(a.constraints ?? {}),
        originMatched:row.family==='BROWSER'||row.family==='ENTRY'||(row.origins??[]).some(o=>canonicalJson(o.target)===canonicalJson(a)&&o.status==='MATCH')
      });
      // Retain losing registrations as candidates, never as a second selected
      // dispatch. Negative records retain ambiguous matches for inspection.
      const match = selectedHere || selected.length !== 1 ? edge('MATCHES_ROUTE',req,route,scope,[registration,flow],uniqueCodes) : null;
      const dispatch = edge('ROUTE_TO_ACTION',route,target,scope,[registration,flow],uniqueCodes);
      if (selectedHere) routeEdges.push(match.id,dispatch.id);
    }
    let bindingSource = req;
    if (row.family === 'REFIT' && row.refit) {
      const method = node('REFIT_METHOD',`${operation}::refit`,row.refit,pid,{symbol:row.refit.symbol,verb:request.verb,template:request.template});
      const registration = evidence('ROUTE_REGISTRATION',method,scope,{verb:request.verb,template:request.template,registrationKind:'REFIT_ATTRIBUTE'});
      edge('REFIT_DISPATCH',method,req,scope,[registration,flow],uniqueCodes); bindingSource = method;
    }
    if (['REFIT','HTTP_CLIENT'].includes(row.family)) {
      const client = node('HTTP_CLIENT',`${operation}::client`,row,pid,{clientKey:row.clientKey ?? null,origin:request.origin ?? null});
      const metadata = evidence('METADATA',client,scope,{clientKey:row.clientKey ?? null,handlerReasons:canonicalJson(row.handlerReasons ?? []),handlerChain:canonicalJson(row.handlerChain ?? [])});
      const registration = evidence(uniqueCodes.length?'CONVENTION':'ROUTE_REGISTRATION',client,scope,{
        clientKey:row.clientKey ?? null,origin:request.origin ?? null,verb:request.verb ?? null,template:request.template ?? null
      },routeEdges);
      edge('USES_CLIENT',bindingSource,client,scope,[metadata,registration,flow],uniqueCodes);
    }
    for (const binding of row.bindings ?? []) {
      const kind = binding.kind === 'ENDPOINT' ? 'HTTP_REQUEST' : binding.kind === 'REFIT' ? 'REFIT_METHOD' : binding.kind === 'HTTP_CLIENT' ? 'HTTP_CLIENT' : binding.kind === 'EXTERNAL_SERVICE' ? 'EXTERNAL_SERVICE' : 'ACTION';
      const bound = node(kind,`${operation}::binding::${httpBindingKey(binding)}`,binding,pid,{httpBindingKey:httpBindingKey(binding),operationId:operation});
      const e = evidence('SOURCE_FLOW',bound,scope,{verb:request.verb ?? null,template:request.template ?? null},routeEdges);
      const r = evidence(uniqueCodes.length?'CONVENTION':'ROUTE_REGISTRATION',bound,scope,
        {selectedCount:selected.length,origin:request.origin ?? null},[flow.id,...routeEdges]);
      edge(binding.kind==='REFIT'?'REFIT_DISPATCH':binding.kind==='HTTP_CLIENT'?'USES_CLIENT':'HTTP_DISPATCH',bindingSource,bound,scope,[r,e],uniqueCodes);
      uniqueCodes.forEach(code=>unknown(bound,scope,code));
    }
  }
  return Object.freeze([...facts.values()].sort((a,b)=>canonicalJson(a)<canonicalJson(b)?-1:1));
}
