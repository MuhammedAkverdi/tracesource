import { canonicalJson } from '../canonical-json.js';
import { computeNodeId, computeEdgeId, computeEvidenceId, computeContradictionId, sha256Hex } from '../identity.js';
import { validateGraphFact } from '../schema.js';

export const UIJS_PROVIDER_ID = 'native.uijs';
export const UIJS_PROVIDER_VERSION = 'trace-uijs-facts/1';
export const uijsBindingKey = r => canonicalJson([r.kind,r.file ?? null,r.line ?? null,r.symbol ?? null]);
const freeze=v=>{if(v&&typeof v==='object'&&!Object.isFrozen(v)){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};

/** Consume resolver output only: no JS, selector, URL or handler resolution and no scores. */
export function uijsFacts(snapshot, analysis = []) {
  const hash=snapshot.snapshotHash, facts=new Map(), rows=snapshot.sourceFiles ?? snapshot.files ?? [];
  const hashes=rows instanceof Map ? new Map([...rows].map(([f,v])=>[f,typeof v==='string'?v:v.sha256])) :
    new Map((Array.isArray(rows)?rows:Object.entries(rows)).map(r=>Array.isArray(r)?[r[0],typeof r[1]==='string'?r[1]:r[1].sha256]:[r.file,r.sha256]));
  const add=f=>{validateGraphFact(f);facts.set(canonicalJson(f),freeze(f));return f;};
  const loc=r=>hashes.has(r?.file)&&Number.isSafeInteger(r.line)&&r.line>0 ?
    {file:r.file,line:r.line,column:1,sourceSha256:hashes.get(r.file)}:null;
  const node=(kind,key,r,pid,attributes)=>{
    const n={kind,projectId:pid,canonicalIdentity:`uijs::${key}`,location:loc(r),attributes};
    n.id=computeNodeId({snapshotHash:hash,...n});add({type:'NODE',snapshotHash:hash,node:n});return n;
  };
  const evidence=(kind,n,scope,data,dependencies=[])=>{
    const e={kind,providerId:UIJS_PROVIDER_ID,modelVersion:UIJS_PROVIDER_VERSION,ruleIds:['UIJS'],
      subjectId:n.id,location:n.location,snapshotHash:hash,scope,facts:data,dependencies,reasonCodes:['UIJS_NATIVE_ANALYSIS']};
    e.id=computeEvidenceId(e);add({type:'EVIDENCE',snapshotHash:hash,evidence:e});return e;
  };
  const unknown=(n,scope,code)=>{
    add({type:'OBLIGATION',snapshotHash:hash,subjectId:n.id,scope,code});
    const c={kind:'UNKNOWN_EFFECT',scope,witnessIds:[n.id],location:n.location,reasonCode:code,impact:'CAP_065'};
    c.id=computeContradictionId({snapshotHash:hash,...c});add({type:'CONTRADICTION',snapshotHash:hash,contradiction:c});
  };
  for(const [serialized,r] of [...new Map(analysis.map(r=>[canonicalJson(r),r]))].sort(([a],[b])=>a<b?-1:a>b?1:0)) {
    const operationId=sha256Hex(serialized),pid=r.projectId||snapshot.projectIds?.[0]||'uijs.default';
    const scope={projectId:pid,operationId},codes=[];
    if(r.candidateCount!==1||!r.selected)codes.push('UIJS_SELECTOR_UNVERIFIED');
    if(r.selected?.dynamic&&!(r.candidateCount===1&&r.selected.templateSourceUnique===true))codes.push('UIJS_SELECTOR_DYNAMIC');
    for(const code of r.selectionReasons || [])if(/UNVERIFIED|AMBIGUOUS|CONFLICT|UNRESOLVED|UNAVAILABLE|CONDITIONAL|MUTAT|REASSIGN|LOOP_REPLICATED|SUPPRESSED/.test(code))codes.push(`UIJS_${code}`);
    if(!r.pageResolved||r.warnings?.length)codes.push('UIJS_PAGE_SCOPE_UNVERIFIED');
    if(r.handlers.length>1)codes.push('UIJS_MULTIPLE_HANDLERS');
    if(r.requests.length>1)codes.push('UIJS_MULTIPLE_REQUESTS');
    if(r.form?.emptyAction&&r.handlers.length)codes.push('UIJS_FORM_SOURCE_AMBIGUOUS');
    for(const code of r.unknown || [])codes.push(/DYNAMIC_DESTINATION|DYNAMIC_ROUTE/.test(code)?'UIJS_HTTP_DYNAMIC':`UIJS_${code}`);
    for(const h of r.handlers) {
      if(!h.sourceVerified||!h.active||!h.libraryVerified||!h.rootVerified||!h.inspected)codes.push('UIJS_HANDLER_UNVERIFIED');
      if(!loc(h.registration)||!loc(h.binding))codes.push('UIJS_SCRIPT_SOURCE_MISSING');
      for(const code of h.unknown)codes.push(/DYNAMIC_DESTINATION|DYNAMIC_ROUTE/.test(code)?'UIJS_HTTP_DYNAMIC':`UIJS_${code}`);
    }
    for(const q of r.requests) {
      // A resolver-bound Razor/route parameter is a template, not an unknown
      // URL. HTTP still must prove its selected route and constraints.
      if(!q.verb||!q.template||q.dynamic&&!q.parameterBinding&&!q.razorSegments)codes.push('UIJS_HTTP_DYNAMIC');
      if(q.external||q.ambiguousOrigin)codes.push('UIJS_HTTP_ORIGIN_UNVERIFIED');
    }
    if(!r.handlers.length&&!r.defaultRequest)codes.push('UIJS_EFFECT_UNRESOLVED');
    const uniqueCodes=[...new Set(codes)].sort(),bound=new Map();
    for(const b of r.bindings) {
      if(b.kind==='ENDPOINT'&&!r.selected)continue;
      const kind={UI:'UI_ELEMENT',HANDLER:'JS_HANDLER',FORM:'UI_ELEMENT',ACTION:'ACTION',ENDPOINT:'HTTP_REQUEST'}[b.kind];
      const n=node(kind,`${operationId}::${uijsBindingKey(b)}`,b,pid,{
        uijsBindingKey:uijsBindingKey(b),operationId,requestCount:r.requests.length,handlerCount:r.handlers.length,
        selectorCount:r.candidateCount,localOnly:r.requests.length===0&&r.handlers.length>0&&
          r.handlers.every(h=>h.inspected&&!h.unknown.length&&h.actions.length>0&&h.actions.every(a=>a.local||
            ['LOCAL_UI_EFFECT','DOM_LOCAL_PROPERTY_ASSIGNMENT','LOCAL_FORM_RESET'].includes(a.model)))});
      const local=[...uniqueCodes];
      if(!n.location)local.push('UIJS_SOURCE_PROVENANCE_MISSING');
      if(b.kind==='HANDLER'&&!r.handlers.some(h=>uijsBindingKey(h.binding)===uijsBindingKey(b)))local.push('UIJS_HANDLER_BINDING_MISSING');
      const action=r.handlers.flatMap(h=>h.actions).find(a=>uijsBindingKey(a)===uijsBindingKey(b));
      if(b.kind==='ACTION'&&!action&&!(r.defaultRequest&&b.file===r.selected?.file&&b.line===r.selected?.line))local.push('UIJS_ACTION_BINDING_MISSING');
      if(action?.conditional)local.push('UIJS_CONDITIONAL_EFFECT');
      const proof=evidence(local.length?'CONVENTION':'KNOWN_API_MODEL',n,scope,{
        relationship:b.kind,closed:local.length===0,localOnly:n.attributes.localOnly});
      const identity=evidence('SOURCE_TARGET_IDENTITY',n,scope,{unique:r.candidateCount===1},[proof.id]);
      const flow=evidence('SOURCE_FLOW',n,scope,{handlerCount:r.handlers.length,requestCount:r.requests.length,
        method:r.requests.length===1?r.requests[0].verb:null,urlTemplate:r.requests.length===1?r.requests[0].template:null},[proof.id]);
      [...new Set(local)].sort().forEach(code=>unknown(n,scope,code));
      bound.set(uijsBindingKey(b),{n,proof,identity,flow,codes:local});
    }
    const ui=[...bound.values()].find(x=>x.n.kind==='UI_ELEMENT');
    for(const target of bound.values()) {
      if(!ui||target===ui)continue;
      const kind=target.n.kind==='JS_HANDLER'?'BINDS_HANDLER':target.n.kind==='HTTP_REQUEST'?'HTTP_DISPATCH':
        target.n.attributes.localOnly&&target.n.kind==='ACTION'?'HAS_LOCAL_EFFECT':'CALLS';
      const e={kind,from:ui.n.id,to:target.n.id,scope,location:target.n.location,
        evidence:[target.proof.id,target.identity.id,target.flow.id],contradictions:[],obligations:[],
        reasonCodes:['UIJS_NATIVE_ANALYSIS'],status:target.codes.length?'AMBIGUOUS':'SUPPORTED'};
      e.id=computeEdgeId({snapshotHash:hash,...e});add({type:'EDGE',snapshotHash:hash,edge:e});
    }
  }
  return Object.freeze([...facts.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,f])=>f));
}
