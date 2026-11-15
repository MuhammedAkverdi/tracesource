import { renderFacts, renderBindingKey, RENDER_PROVIDER_ID, RENDER_PROVIDER_VERSION } from './render-provider.js';
import { computeEdgeId, computeEvidenceId, computeContradictionId } from '../identity.js';
import { validateGraphFact } from '../schema.js';

/** Keep legacy presentation; render and existing transport proofs are required together. */
export function replaceLegacyRenderFacts(snapshot, legacyFacts, analysis) {
  const native=renderFacts(snapshot,analysis),hash=snapshot.snapshotHash;
  const nodes=native.filter(f=>f.type==='NODE').map(f=>f.node),witnesses=native.filter(f=>f.type==='EVIDENCE').map(f=>f.evidence);
  const replacements=new Map(),removed=new Set(),extra=[...native];
  for(const f of legacyFacts) {
    if(f.type!=='NODE')continue;
    const n=f.node,a=n.attributes,kind=a.legacyLinkKind;
    if(!kind)continue;
    const bindings=nodes.filter(b=>b.attributes.renderBindingKey===renderBindingKey({kind,file:a.file,line:a.line,symbol:a.symbol}));
    if(!['UI','VIEW_COMPONENT','TAG_HELPER'].includes(kind)&&!(['WEB_ACTION','API_ACTION'].includes(kind)&&bindings.length))continue;
    const previous=legacyFacts.filter(f=>f.type==='EVIDENCE'&&f.evidence.subjectId===n.id).map(f=>f.evidence);
    const old=previous.find(e=>e.kind==='LEGACY_MAPPER');
    // UI/JS selector binding is a separate, unmigrated family. Keep that
    // witness as a required ceiling; it cannot replace the native render proof.
    if(old&&kind!=='UI')removed.add(old.id);
    const sources=bindings.length===1?witnesses.filter(w=>w.subjectId===bindings[0].id):[];
    const codes=bindings.length===1?native.filter(f=>f.type==='OBLIGATION'&&f.subjectId===bindings[0].id).map(f=>f.code):
      [bindings.length?'RENDER_LINK_BINDING_AMBIGUOUS':'RENDER_LINK_ANALYSIS_MISSING'];
    const scope=sources[0]?.scope ?? {projectId:n.projectId,viewId:n.id,renderBranchId:n.id,operationId:n.id};
    const isActionMode=bindings.length===1&&bindings[0].attributes.renderMode==='ACTION';
    const attrs={...a,nativeRender:true,renderMode:bindings[0]?.attributes?.renderMode ?? null,unverifiedRenderChild:isActionMode&&codes.length>0};
    if(old){attrs.reasonCount=old.facts.reasonCount;for(let i=0;i<old.facts.reasonCount;i++)attrs[`reason_${i}`]=old.facts[`reason_${i}`];}
    const required=previous.filter(e=>kind==='UI'||e.kind!=='LEGACY_MAPPER').map(e=>e.id),cloned=[];
    for(const source of sources) {
      const e={...source,subjectId:n.id,location:n.location,dependencies:[source.id,...required]};
      e.id=computeEvidenceId(e);extra.push({type:'EVIDENCE',snapshotHash:hash,evidence:e});cloned.push(e.id);
    }
    if(!cloned.length) {
      const e={kind:'CONVENTION',providerId:RENDER_PROVIDER_ID,modelVersion:RENDER_PROVIDER_VERSION,ruleIds:['R40a','R40b','R41'],
        subjectId:n.id,location:n.location,snapshotHash:hash,scope,facts:{unresolved:true},dependencies:required,reasonCodes:codes};
      e.id=computeEvidenceId(e);extra.push({type:'EVIDENCE',snapshotHash:hash,evidence:e});cloned.push(e.id);
    }
    for(const code of codes) {
      extra.push({type:'OBLIGATION',snapshotHash:hash,subjectId:n.id,code,scope});
      const c={kind:'UNKNOWN_EFFECT',scope,witnessIds:[n.id],location:n.location,reasonCode:code,impact:'CAP_065'};
      c.id=computeContradictionId({snapshotHash:hash,...c});extra.push({type:'CONTRADICTION',snapshotHash:hash,contradiction:c});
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
      if(r.node.attributes.renderMode==='ACTION'&&['WEB_ACTION','API_ACTION','VIEW_COMPONENT','TAG_HELPER'].includes(r.node.attributes.legacyLinkKind))return [];
      return [{...f,proofIds:r.witnesses}];
    }
    return [f];
  });
  output.push(...extra);output.forEach(validateGraphFact);return Object.freeze(output);
}
