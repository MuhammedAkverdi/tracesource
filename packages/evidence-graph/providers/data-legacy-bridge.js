import { dataFacts, dataBindingKey, DATA_PROVIDER_ID, DATA_PROVIDER_VERSION } from './data-provider.js';
import { computeEdgeId, computeEvidenceId, computeContradictionId } from '../identity.js';
import { validateGraphFact } from '../schema.js';

/** Replace DATA witnesses; legacy locations/reasons/branch shape remain presentation only. */
export function replaceLegacyDataFacts(snapshot, legacyFacts, analysis) {
  const native=dataFacts(snapshot,analysis), hash=snapshot.snapshotHash;
  const nodes=native.filter(f=>f.type==='NODE').map(f=>f.node);
  const witnesses=native.filter(f=>f.type==='EVIDENCE').map(f=>f.evidence);
  const oldBySubject=new Map(legacyFacts.filter(f=>f.type==='EVIDENCE'&&f.evidence.kind==='LEGACY_MAPPER').map(f=>[f.evidence.subjectId,f.evidence]));
  const replacements=new Map(), removed=new Set(), extra=[...native];
  for(const f of legacyFacts) {
    if(f.type!=='NODE')continue;
    const n=f.node,a=n.attributes,kind=a.legacyLinkKind,old=oldBySubject.get(n.id);
    if(!['DBSET','ENTITY_CONFIG','TABLE'].includes(kind)||!old)continue;
    removed.add(old.id);
    const bindings=nodes.filter(b=>b.attributes.dataBindingKey===dataBindingKey({kind,file:a.file,line:a.line,symbol:a.symbol}));
    const codes=bindings.length===1?native.filter(f=>f.type==='OBLIGATION'&&f.subjectId===bindings[0].id).map(f=>f.code):
      [bindings.length?'DATA_LINK_BINDING_AMBIGUOUS':'DATA_LINK_ANALYSIS_MISSING'];
    const sources=bindings.length===1?witnesses.filter(w=>w.subjectId===bindings[0].id):[];
    const scope=sources[0]?.scope ?? {projectId:n.projectId,operationId:n.id,methodId:n.id};
    const attrs={...a,...(bindings.length===1?bindings[0].attributes:{}),nativeData:true,reasonCount:old.facts.reasonCount};
    for(let i=0;i<old.facts.reasonCount;i++)attrs[`reason_${i}`]=old.facts[`reason_${i}`];
    const cloned=[];
    for(const source of sources) {
      const e={...source,subjectId:n.id,location:n.location,dependencies:[source.id]};
      e.id=computeEvidenceId(e);extra.push({type:'EVIDENCE',snapshotHash:hash,evidence:e});cloned.push(e.id);
    }
    if(!cloned.length) {
      const e={kind:'CONVENTION',providerId:DATA_PROVIDER_ID,modelVersion:DATA_PROVIDER_VERSION,ruleIds:['DATA'],
        subjectId:n.id,location:n.location,snapshotHash:hash,scope,facts:{unresolved:true},dependencies:[],reasonCodes:codes};
      e.id=computeEvidenceId(e);extra.push({type:'EVIDENCE',snapshotHash:hash,evidence:e});cloned.push(e.id);
    }
    for(const code of codes) {
      extra.push({type:'OBLIGATION',snapshotHash:hash,subjectId:n.id,code,scope});
      const c={kind:/CONFLICT/.test(code)?'HARD_CONFLICT':'MISSING_DEPENDENCY',scope,witnessIds:[n.id],location:n.location,
        reasonCode:code,impact:/CONFLICT/.test(code)?'CAP_045':'CAP_065'};
      c.id=computeContradictionId({snapshotHash:hash,...c});extra.push({type:'CONTRADICTION',snapshotHash:hash,contradiction:c});
    }
    if(kind==='TABLE' && bindings.length===1 && codes.includes('DATA_INTERCEPTOR_UNKNOWN_EFFECT')) {
      const target=nodes.find(n=>n.canonicalIdentity===`data::${bindings[0].attributes.operationId}::interceptor`);
      if(target) {
        const edge={kind:'MAY_AFFECT',from:n.id,to:target.id,scope,location:target.location,evidence:cloned,
          contradictions:[],obligations:[],reasonCodes:['DATA_INTERCEPTOR_UNKNOWN_EFFECT'],status:'AMBIGUOUS'};
        edge.id=computeEdgeId({snapshotHash:hash,...edge});extra.push({type:'EDGE',snapshotHash:hash,edge});
      }
    }
    replacements.set(n.id,{node:{...n,attributes:attrs},scope,witnesses:cloned,codes});
  }
  const output=legacyFacts.flatMap(f=>{
    if(f.type==='EVIDENCE'&&removed.has(f.evidence.id))return [];
    if(f.type==='NODE'&&replacements.has(f.node.id))return [{...f,node:replacements.get(f.node.id).node}];
    if(f.type==='EDGE'&&replacements.has(f.edge.to)) {
      const r=replacements.get(f.edge.to),edge={...f.edge,scope:r.scope,evidence:r.witnesses,status:r.codes.length?'AMBIGUOUS':'SUPPORTED'};
      edge.id=computeEdgeId({snapshotHash:hash,...edge});return [{...f,edge}];
    }
    if(f.type==='TERMINAL'&&replacements.has(f.nodeId)) {
      const r=replacements.get(f.nodeId);
      if(r.codes.includes('DATA_SP_BODY_MISSING') || f.kind==='STORED_PROCEDURE_BOUNDARY' && r.node.attributes.unverifiedProcedure!==false)return [];
      return [{...f,proofIds:r.witnesses}];
    }
    return [f];
  });
  output.push(...extra);output.forEach(validateGraphFact);return Object.freeze(output);
}
