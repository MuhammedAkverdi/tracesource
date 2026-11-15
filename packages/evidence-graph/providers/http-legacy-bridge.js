import { httpFacts, httpBindingKey, HTTP_PROVIDER_ID, HTTP_PROVIDER_VERSION } from './http-provider.js';
import { computeEdgeId, computeEvidenceId, computeContradictionId } from '../identity.js';
import { validateGraphFact } from '../schema.js';

/** Replace transport witnesses only. Legacy shape/reasons remain presentation data. */
export function replaceLegacyHttpFacts(snapshot, legacyFacts, analysis) {
  const native = httpFacts(snapshot, analysis), hash = snapshot.snapshotHash;
  const nativeNodes = native.filter(f=>f.type==='NODE').map(f=>f.node);
  const witnesses = native.filter(f=>f.type==='EVIDENCE').map(f=>f.evidence);
  const oldBySubject = new Map(legacyFacts.filter(f=>f.type==='EVIDENCE'&&f.evidence.kind==='LEGACY_MAPPER').map(f=>[f.evidence.subjectId,f.evidence]));
  const uiRequests = legacyFacts.filter(f=>f.type==='NODE'&&f.node.attributes.nativeUijs===true&&
    f.node.attributes.legacyLinkKind==='ENDPOINT').map(f=>f.node);
  const replacements = new Map(), removed = new Set(), extra = [...native];
  for (const fact of legacyFacts) {
    if (fact.type !== 'NODE') continue;
    const n = fact.node, a = n.attributes, kind = a.legacyLinkKind, old = oldBySubject.get(n.id);
    if (!kind) continue;
    const bindings = nativeNodes.filter(b=>b.attributes.httpBindingKey===httpBindingKey({kind,file:a.file,line:a.line,symbol:a.symbol}));
    const transportWrapper = kind === 'SERVICE' && (bindings.length ||
      old?.reasonCodes.some(code=>/^HTTPCLIENT_|^HTTP_MESSAGE_HANDLER_/.test(code)));
    if (!['ENDPOINT','WEB_ACTION','API_ACTION','REFIT','HTTP_CLIENT','EXTERNAL_SERVICE'].includes(kind) &&
        !transportWrapper) continue;
    if (!old) continue;
    // SERVICE remains owned by DI; its transport proof is a required input.
    if (kind !== 'SERVICE') removed.add(old.id);
    const attrs = {...a,nativeHttp:true,reasonCount:old.facts.reasonCount};
    for(let i=0;i<old.facts.reasonCount;i++) attrs[`reason_${i}`]=old.facts[`reason_${i}`];
    const sources = bindings.flatMap(b=>witnesses.filter(w=>w.subjectId===b.id));
    const codes = bindings.length === 1 ? native.filter(f=>f.type==='OBLIGATION'&&f.subjectId===bindings[0].id).map(f=>f.code) :
      [bindings.length ? 'HTTP_LINK_BINDING_AMBIGUOUS' : 'HTTP_LINK_ANALYSIS_MISSING'];
    const scope = sources[0]?.scope ?? {projectId:n.projectId,operationId:n.id,routeId:n.id};
    const cloned = [];
    const browserKeys = uiRequests.length ? (analysis ?? []).filter(row=>row.family==='BROWSER'&&
      row.bindings.some(b=>httpBindingKey(b)===httpBindingKey({kind,file:a.file,line:a.line,symbol:a.symbol})))
      .flatMap(row=>row.bindings.filter(b=>b.kind==='ENDPOINT').map(httpBindingKey)) : [];
    const uiSubjects = new Set(uiRequests.filter(r=>browserKeys.includes(httpBindingKey({kind:'ENDPOINT',
      file:r.attributes.file,line:r.attributes.line,symbol:r.attributes.symbol}))).map(r=>r.id));
    const uiFlow = legacyFacts.filter(f=>f.type==='EVIDENCE'&&uiSubjects.has(f.evidence.subjectId)&&
      f.evidence.providerId==='native.uijs').map(f=>f.evidence.id);
    if (bindings.length === 1) for(const source of sources) {
      const e = {...source,subjectId:n.id,location:n.location,dependencies:[source.id,...uiFlow]};
      e.id=computeEvidenceId(e);extra.push({type:'EVIDENCE',snapshotHash:hash,evidence:e});cloned.push(e.id);
    }
    if (!cloned.length) {
      const e={kind:'CONVENTION',providerId:HTTP_PROVIDER_ID,modelVersion:HTTP_PROVIDER_VERSION,ruleIds:['HTTP'],
        subjectId:n.id,location:n.location,snapshotHash:hash,scope,facts:{unresolved:true},dependencies:[],reasonCodes:codes};
      e.id=computeEvidenceId(e);extra.push({type:'EVIDENCE',snapshotHash:hash,evidence:e});cloned.push(e.id);
    }
    // A wrapper's transport witness cannot be an alternative to the DI proof.
    // It is passed as an explicit dependency to the DI bridge below.
    for(const code of codes) {
      extra.push({type:'OBLIGATION',snapshotHash:hash,subjectId:n.id,code,scope});
      const c={kind:'UNKNOWN_EFFECT',scope,witnessIds:[n.id],location:n.location,reasonCode:code,impact:'CAP_065'};
      c.id=computeContradictionId({snapshotHash:hash,...c});extra.push({type:'CONTRADICTION',snapshotHash:hash,contradiction:c});
    }
    replacements.set(n.id,{node:{...n,attributes:attrs},scope,witnesses:cloned,codes,kind});
  }
  const output=legacyFacts.flatMap(f=>{
    if(f.type==='EVIDENCE'&&removed.has(f.evidence.id))return [];
    if(f.type==='NODE'&&replacements.has(f.node.id))return [{...f,node:replacements.get(f.node.id).node}];
    if(f.type==='EDGE'&&replacements.has(f.edge.to)) {
      const r=replacements.get(f.edge.to);
      if(r.kind==='SERVICE')return [f];
      const edge={...f.edge,scope:r.scope,evidence:r.witnesses,status:r.codes.length?'AMBIGUOUS':'SUPPORTED'};
      edge.id=computeEdgeId({snapshotHash:hash,...edge});return [{...f,edge}];
    }
    if(f.type==='TERMINAL'&&replacements.has(f.nodeId)&&replacements.get(f.nodeId).kind!=='SERVICE')return [{...f,proofIds:replacements.get(f.nodeId).witnesses}];
    return [f];
  });
  output.push(...extra);output.forEach(validateGraphFact);return Object.freeze(output);
}
