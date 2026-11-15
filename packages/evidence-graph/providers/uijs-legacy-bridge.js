import { uijsFacts, uijsBindingKey, UIJS_PROVIDER_ID, UIJS_PROVIDER_VERSION } from './uijs-provider.js';
import { computeEdgeId, computeEvidenceId, computeContradictionId } from '../identity.js';
import { validateGraphFact } from '../schema.js';

/** Migrate UI/JS witnesses before render so render depends on native UI selection. */
export function replaceLegacyUijsFacts(snapshot, legacyFacts, analysis) {
  const native=uijsFacts(snapshot,analysis),hash=snapshot.snapshotHash;
  const nodes=native.filter(f=>f.type==='NODE').map(f=>f.node),witnesses=native.filter(f=>f.type==='EVIDENCE').map(f=>f.evidence);
  const replacements=new Map(),removed=new Set(),extra=[...native];
  for(const f of legacyFacts) {
    if(f.type!=='NODE')continue;
    const n=f.node,a=n.attributes,kind=a.legacyLinkKind;
    const bindings=nodes.filter(b=>b.attributes.uijsBindingKey===uijsBindingKey({kind,file:a.file,line:a.line,symbol:a.symbol}));
    if(!['UI','HANDLER','FORM','ACTION'].includes(kind)&&!(kind==='ENDPOINT'&&bindings.length))continue;
    const old=legacyFacts.find(f=>f.type==='EVIDENCE'&&f.evidence.subjectId===n.id&&f.evidence.kind==='LEGACY_MAPPER')?.evidence;
    if(!old)continue;
    // ENDPOINT stays owned by HTTP. Its native UI/JS flow becomes a required dependency there.
    if(kind!=='ENDPOINT')removed.add(old.id);
    const sources=bindings.length===1?witnesses.filter(w=>w.subjectId===bindings[0].id):[];
    const codes=bindings.length===1?native.filter(f=>f.type==='OBLIGATION'&&f.subjectId===bindings[0].id).map(f=>f.code):
      [bindings.length?'UIJS_LINK_BINDING_AMBIGUOUS':'UIJS_LINK_ANALYSIS_MISSING'];
    const scope=sources[0]?.scope??{projectId:n.projectId,operationId:n.id},cloned=[];
    const attrs={...a,nativeUijs:true,reasonCount:old.facts.reasonCount};
    for(let i=0;i<old.facts.reasonCount;i++)attrs[`reason_${i}`]=old.facts[`reason_${i}`];
    for(const source of sources) {
      const e={...source,subjectId:n.id,location:n.location,dependencies:[source.id]};
      e.id=computeEvidenceId(e);extra.push({type:'EVIDENCE',snapshotHash:hash,evidence:e});cloned.push(e.id);
    }
    if(!cloned.length) {
      const e={kind:'CONVENTION',providerId:UIJS_PROVIDER_ID,modelVersion:UIJS_PROVIDER_VERSION,ruleIds:['UIJS'],
        subjectId:n.id,location:n.location,snapshotHash:hash,scope,facts:{unresolved:true},dependencies:[],reasonCodes:codes};
      e.id=computeEvidenceId(e);extra.push({type:'EVIDENCE',snapshotHash:hash,evidence:e});cloned.push(e.id);
    }
    for(const code of codes) {
      extra.push({type:'OBLIGATION',snapshotHash:hash,subjectId:n.id,scope,code});
      const c={kind:'UNKNOWN_EFFECT',scope,witnessIds:[n.id],location:n.location,reasonCode:code,impact:'CAP_065'};
      c.id=computeContradictionId({snapshotHash:hash,...c});extra.push({type:'CONTRADICTION',snapshotHash:hash,contradiction:c});
    }
    replacements.set(n.id,{node:{...n,attributes:attrs},scope,witnesses:cloned,codes,kind});
  }
  const output=legacyFacts.flatMap(f=>{
    if(f.type==='EVIDENCE'&&removed.has(f.evidence.id))return [];
    if(f.type==='NODE'&&replacements.has(f.node.id))return [{...f,node:replacements.get(f.node.id).node}];
    if(f.type==='EDGE'&&replacements.has(f.edge.to)) {
      const r=replacements.get(f.edge.to);if(r.kind==='ENDPOINT')return [f];
      const edge={...f.edge,scope:r.scope,evidence:r.witnesses,status:r.codes.length?'AMBIGUOUS':'SUPPORTED'};
      edge.id=computeEdgeId({snapshotHash:hash,...edge});return [{...f,edge}];
    }
    if(f.type==='TERMINAL'&&replacements.has(f.nodeId)) {
      const r=replacements.get(f.nodeId);if(r.kind==='ENDPOINT')return [f];
      return [{...f,proofIds:r.witnesses}];
    }
    return [f];
  });
  output.push(...extra);output.forEach(validateGraphFact);return Object.freeze(output);
}
