import { canonicalJson } from '../canonical-json.js';
import { computeNodeId, computeEdgeId, computeEvidenceId, computeContradictionId, sha256Hex } from '../identity.js';
import { validateGraphFact } from '../schema.js';

export const RENDER_PROVIDER_ID = 'native.render';
export const RENDER_PROVIDER_VERSION = 'trace-render-facts/1';
export const renderBindingKey = r => canonicalJson([r.kind,r.file ?? null,r.line ?? null,r.symbol ?? null]);
const freeze=v=>{if(v&&typeof v==='object'&&!Object.isFrozen(v)){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};

/** Projects resolver output only. No parsing, route/view selection or scoring occurs here. */
export function renderFacts(snapshot, analysis = []) {
  const hash=snapshot.snapshotHash, facts=new Map(), rows=snapshot.sourceFiles ?? snapshot.files ?? [];
  const hashes=rows instanceof Map ? new Map([...rows].map(([f,v])=>[f,typeof v==='string'?v:v.sha256])) :
    new Map((Array.isArray(rows)?rows:Object.entries(rows)).map(r=>Array.isArray(r)?[r[0],typeof r[1]==='string'?r[1]:r[1].sha256]:[r.file,r.sha256]));
  const add=f=>{validateGraphFact(f);facts.set(canonicalJson(f),freeze(f));return f;};
  const loc=r=>hashes.has(r?.file)&&Number.isSafeInteger(r.line)&&r.line>0 ?
    {file:r.file,line:r.line,column:1,sourceSha256:hashes.get(r.file)}:null;
  const node=(kind,key,r,pid,attributes)=>{
    const n={kind,projectId:pid,canonicalIdentity:`render::${key}`,location:loc(r),attributes};
    n.id=computeNodeId({snapshotHash:hash,...n});add({type:'NODE',snapshotHash:hash,node:n});return n;
  };
  const evidence=(kind,n,scope,data,dependencies=[])=>{
    const e={kind,providerId:RENDER_PROVIDER_ID,modelVersion:RENDER_PROVIDER_VERSION,ruleIds:['R40a','R40b','R41'],
      subjectId:n.id,location:n.location,snapshotHash:hash,scope,facts:data,dependencies,reasonCodes:['RENDER_NATIVE_ANALYSIS']};
    e.id=computeEvidenceId(e);add({type:'EVIDENCE',snapshotHash:hash,evidence:e});return e;
  };
  const unknown=(n,scope,code)=>{
    add({type:'OBLIGATION',snapshotHash:hash,subjectId:n.id,scope,code});
    const c={kind:/AMBIGUOUS/.test(code)?'UNCOVERED_BRANCH':'UNKNOWN_EFFECT',scope,witnessIds:[n.id],location:n.location,reasonCode:code,impact:'CAP_065'};
    c.id=computeContradictionId({snapshotHash:hash,...c});add({type:'CONTRADICTION',snapshotHash:hash,contradiction:c});
  };
  const edge=(kind,from,to,scope,proof)=>{
    const dependencies=proof.map(p=>p.id);
    const binding=evidence(proof.some(p=>p.kind==='CONVENTION')?'CONVENTION':'RAZOR_RENDER_PROOF',to,scope,{relationship:kind},dependencies);
    const identity=evidence('SOURCE_TARGET_IDENTITY',to,scope,{relationship:kind},dependencies);
    const e={kind,from:from.id,to:to.id,scope,location:to.location,evidence:[binding.id,identity.id],
      contradictions:[],obligations:[],reasonCodes:['RENDER_NATIVE_ANALYSIS'],status:proof.some(p=>p.kind==='CONVENTION')?'AMBIGUOUS':'SUPPORTED'};
    e.id=computeEdgeId({snapshotHash:hash,...e});add({type:'EDGE',snapshotHash:hash,edge:e});return e;
  };
  for(const [serialized,r] of [...new Map(analysis.map(r=>[canonicalJson(r),r]))].sort(([a],[b])=>a<b?-1:a>b?1:0)) {
    const operationId=sha256Hex(serialized),pid=r.projectId||snapshot.projectIds?.[0]||'render.default';
    const branch={projectId:pid,operationId,viewId:canonicalJson(r.roots),renderBranchId:operationId};
    const isSideBranchAction=r.mode==='ACTION'&&r.ownDownstream===true&&!r.directComponentCall&&
      !(r.action?.calls||[]).some(c=>c.unreachable);
    const codes=isSideBranchAction?[]:[...new Set((r.warnings||[]).map(w=>`RENDER_${w}`))];
    if(!isSideBranchAction) {
      if(r.roots.length!==1)codes.push(r.roots.length?'RENDER_VIEW_AMBIGUOUS':'RENDER_VIEW_UNRESOLVED');
      if(r.uncertain)codes.push('RENDER_CONTINUATION_UNVERIFIED');
      if(r.compositionUncertain!==false)codes.push('RENDER_COMPOSITION_EFFECT_UNVERIFIED');
      // The resolver exports composition, not a proof that all source effects
      // are pure. A returned view cannot acquire a terminal from its last link.
      if(r.mode==='ACTION')codes.push('RENDER_ACTION_TERMINAL_PROOF_UNAVAILABLE');
      if(r.uninspectedViews?.length)codes.push('RENDER_LAYOUT_EFFECT_CONTINUATION_UNVERIFIED');
      if(r.views.some(v=>v.metadataCount>0))codes.push('RENDER_COMPONENT_BODY_UNAVAILABLE');
    } else {
      const actionSideCodes=[...new Set((r.warnings||[]).map(w=>`RENDER_${w}`))];
      if(r.roots.length!==1)actionSideCodes.push(r.roots.length?'RENDER_VIEW_AMBIGUOUS':'RENDER_VIEW_UNRESOLVED');
      if(r.uncertain)actionSideCodes.push('RENDER_CONTINUATION_UNVERIFIED');
      if(r.compositionUncertain!==false||r.sideBranchCompositionUncertain)actionSideCodes.push('RENDER_COMPOSITION_EFFECT_UNVERIFIED');
      actionSideCodes.push('RENDER_ACTION_TERMINAL_PROOF_UNAVAILABLE');
      if(r.uninspectedViews?.length)actionSideCodes.push('RENDER_LAYOUT_EFFECT_CONTINUATION_UNVERIFIED');
      if(r.views.some(v=>v.metadataCount>0))actionSideCodes.push('RENDER_COMPONENT_BODY_UNAVAILABLE');
      const sideId=sha256Hex(`${operationId}::sideBranch::actionRender`);
      const sideScope={projectId:pid,operationId:sideId,viewId:sideId,renderBranchId:sideId};
      const sideNode=node('VIEW',`${operationId}::sideBranch::actionRender`,{file:r.roots[0]||r.action?.file,line:r.action?.line||1},pid,
        {file:r.roots[0]||r.action?.file||null,symbol:r.action?.symbol||null,sideBranch:true,sideBranchRoot:true,
          sideBranchId:sideId,parentOperationId:operationId,renderMode:'ACTION'});
      evidence(actionSideCodes.length?'CONVENTION':'RAZOR_RENDER_PROOF',sideNode,sideScope,{sideBranch:true,closed:actionSideCodes.length===0});
      [...new Set(actionSideCodes)].sort().forEach(code=>unknown(sideNode,sideScope,code));
    }
    const views=new Map(),proofs=new Map();
    const startProofs=[];
    for(const file of [...new Set(r.layoutDecisions.flatMap(d=>d.starts))].sort()) {
      const n=node('VIEW',`${operationId}::viewStart::${file}`,{file,line:1},pid,{file,viewStart:true});
      startProofs.push(evidence(n.location?'SOURCE_FLOW':'CONVENTION',n,branch,{viewStart:true}));
      if(!n.location&&!isSideBranchAction)codes.push('RENDER_SOURCE_PROVENANCE_MISSING');
    }
    for(const v of r.views) {
      const decision=r.layoutDecisions.find(d=>d.file===v.file);
      const kind=r.layoutEdges.some(e=>e.child===v.file)?'LAYOUT':r.roots.includes(v.file)?'VIEW':'PARTIAL';
      const n=node(kind,`${operationId}::${v.file}`,v,pid,{file:v.file,viewId:v.file,renderBranchId:operationId,
        layout:decision?.name ?? null,layoutDecision:decision?.type ?? null,viewStarts:canonicalJson(decision?.starts||[])});
      const scope={...branch,viewId:v.file};
      const p=evidence(n.location?'RAZOR_RENDER_PROOF':'CONVENTION',n,scope,{selected:r.roots.includes(v.file),depth:v.depth,
        layoutDecision:decision?.type ?? null,viewStarts:canonicalJson(decision?.starts||[])});
      const identity=evidence('SOURCE_TARGET_IDENTITY',n,scope,{file:v.file});
      views.set(v.file,n);proofs.set(v.file,[p,identity]);
      if(!n.location&&!isSideBranchAction)codes.push('RENDER_SOURCE_PROVENANCE_MISSING');
    }
    const dependencies=[];
    for(const e of [...r.layoutEdges.map(e=>({...e,kind:'USES_LAYOUT'})),...r.renderEdges.filter(e=>!e.component).map(e=>({...e,kind:'INCLUDES_PARTIAL'}))]) {
      if(views.has(e.parent)&&views.has(e.child))dependencies.push(edge(e.kind,views.get(e.parent),views.get(e.child),
        {...branch,viewId:e.parent},[...proofs.get(e.parent),...proofs.get(e.child)]).id);
    }
    const components=[];
    // Composition already selected these source methods, including source RCLs.
    // Keep each invocation separate and require the resolver's selection read.
    const resolvedComponents=r.components.filter(c=>!(r.compositionComponents||[]).some(x=>
      x.selectionVerified&&x.file===c.file&&x.line===c.line));
    for(const c of r.compositionComponents||[])if(c.selectionVerified&&
      !resolvedComponents.some(x=>x.file===c.file&&x.line===c.line&&x.renderViewFile===c.renderViewFile&&
        x.renderName===c.renderName&&x.renderOffset===c.renderOffset))
      resolvedComponents.push(c);
    for(const [i,c] of resolvedComponents.entries()) {
      const isMainPath=!isSideBranchAction&&c.mainPath!==false;
      const sideId=isMainPath?null:sha256Hex(`${operationId}::sideBranch::component::${i}`);
      const compScope=isMainPath?branch:{projectId:pid,operationId:sideId,viewId:sideId,renderBranchId:sideId};
      const compCodes=[];
      if(!c.sourceBound)compCodes.push('RENDER_COMPONENT_SOURCE_UNVERIFIED');
      if(c.viewUncertain)compCodes.push('RENDER_COMPOSITION_EFFECT_UNVERIFIED');
      if(isMainPath)codes.push(...compCodes);
      const n=node('VIEW_COMPONENT',`${operationId}::component::${i}`,c,pid,{file:c.file,symbol:c.symbol,
        hasSourceBody:!c.metadataOnly,sourceBound:c.sourceBound,pageModel:c.pageModel,
        ...(isMainPath?{mainPath:true,mainPathReason:c.mainPathReason??null}:{
          sideBranch:true,sideBranchRoot:true,sideBranchId:sideId,parentOperationId:operationId,
          renderMode:r.mode,renderViewFile:c.renderViewFile??null})});
      const p=evidence(c.sourceBound&&n.location?'RAZOR_RENDER_PROOF':'CONVENTION',n,compScope,{sourceBound:c.sourceBound,sideBranch:!isMainPath});
      const identity=evidence('SOURCE_TARGET_IDENTITY',n,compScope,{file:c.file});
      components.push({n,p,c,isMainPath,compScope});
      for(const [j,call] of (c.calls||[]).filter(call=>!call.unreachable&&!call.frameworkViewResult).entries()) {
        const effect=node('UNRESOLVED_EFFECT',`${operationId}::component::${i}::call::${j}`,{file:c.file,line:call.line},pid,
          {callName:call.name,componentId:n.id,hasSourceBody:false,sideBranch:!isMainPath});
        const callScope=isMainPath?{...branch,viewId:n.id,methodId:n.id}:compScope;
        const effectProof=evidence('CONVENTION',effect,callScope,{callName:call.name});
        unknown(effect,callScope,'RENDER_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED');
        if(isMainPath)codes.push('RENDER_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED');
        else compCodes.push('RENDER_COMPONENT_EFFECT_CONTINUATION_UNVERIFIED');
        const mayAffectEdge=edge('MAY_AFFECT',n,effect,callScope,[effectProof]);
        if(isMainPath)dependencies.push(mayAffectEdge.id);
      }
      if(!isMainPath)[...new Set(compCodes)].sort().forEach(code=>unknown(n,compScope,code));
      else if(isMainPath&&r.directComponentCall)dependencies.push(p.id,identity.id);
      // Bind by the resolver's reference name; never attach one component's
      // effects to every invocation on the page.
      const name=(c.renderName||c.symbol.split('.')[0].replace(/ViewComponent$/,'')).toLowerCase();
      for(const v of r.views)if((!c.renderViewFile||c.renderViewFile===v.file)&&v.references.some(ref=>ref.component&&!ref.dynamic&&
        (c.renderOffset===undefined||c.renderOffset===ref.offset)&&ref.name?.toLowerCase()===name)) {
        const invScope=isMainPath?{...branch,viewId:v.file}:compScope;
        const invEdge=edge('INVOKES_COMPONENT',views.get(v.file),n,invScope,[p,identity]);
        if(isMainPath)dependencies.push(invEdge.id);
      }
    }
    // Unresolved invocations can have no template edge at all. Preserve those
    // sites as reviewable branches rather than dropping the missing source.
    const componentEdges=[...r.renderEdges.filter(e=>e.component)];
    for(const ref of r.unresolvedComponentRefs||[])if(!componentEdges.some(e=>e.parent===ref.renderViewFile&&e.offset===ref.renderOffset))
      componentEdges.push({parent:ref.renderViewFile,child:null,offset:ref.renderOffset,mainPath:ref.mainPath});
    for(const [i,e] of componentEdges.entries()) {
      const reference=r.views.find(v=>v.file===e.parent)?.references.find(ref=>ref.component&&ref.offset===e.offset);
      const matches=components.filter(x=>(!x.c.renderViewFile||x.c.renderViewFile===e.parent)&&
        (x.c.renderOffset===undefined||x.c.renderOffset===e.offset)&&
        (x.c.renderName||x.c.symbol.split('.')[0].replace(/ViewComponent$/,'')).toLowerCase()===reference?.name?.toLowerCase());
      let invocation=matches.length===1?matches[0]:null;
      const edgeMainPath=!isSideBranchAction&&(invocation?invocation.isMainPath:e.mainPath!==false);
      const sideId=edgeMainPath?null:(invocation?.n.attributes?.sideBranchId||sha256Hex(`${operationId}::sideBranch::unresolved::${i}`));
      const scope=edgeMainPath?{...branch,viewId:e.parent}:{projectId:pid,operationId:sideId,viewId:sideId,renderBranchId:sideId};
      if(!invocation) {
        const n=node('VIEW_COMPONENT',`${operationId}::unresolvedInvocation::${i}`,{file:e.parent,line:1},pid,
          {name:reference?.name ?? null,sourceBound:false,hasSourceBody:false,
            ...(edgeMainPath?{mainPath:true}:{sideBranch:true,sideBranchRoot:true,sideBranchId:sideId,
              parentOperationId:operationId,renderMode:r.mode,renderViewFile:e.parent})});
        const p=evidence('CONVENTION',n,scope,{unresolvedInvocation:true});
        unknown(n,scope,'RENDER_COMPONENT_SELECTION_UNVERIFIED');
        if(edgeMainPath)codes.push('RENDER_COMPONENT_SELECTION_UNVERIFIED');
        invocation={n,p,isMainPath:edgeMainPath};
        const invEdge=edge('INVOKES_COMPONENT',views.get(e.parent),n,scope,[p]);
        if(edgeMainPath)dependencies.push(invEdge.id);
      }
      if(views.has(e.child)) {
        const rendersEdge=edge('RENDERS',invocation.n,views.get(e.child),scope,[invocation.p,...proofs.get(e.child)]);
        if(edgeMainPath)dependencies.push(rendersEdge.id);
      }
    }
    for(const b of r.bindings) {
      const isUi=b.kind==='UI'&&r.mode==='UI';
      const isAction=['WEB_ACTION','API_ACTION'].includes(b.kind)&&r.action?.file===b.file&&r.action?.line===b.line;
      const component=components.find(x=>x.c.file===b.file&&x.c.line===b.line&&x.c.symbol===b.symbol);
      const helper=(r.helpers||[]).find(h=>h.file===b.file&&h.line===b.line&&h.symbol===b.symbol);
      const isRenderKind=(b.kind==='TAG_HELPER'&&r.mode==='UI')||(b.kind==='VIEW_COMPONENT'&&(component?component.isMainPath:r.mode==='UI'));
      if(!isUi&&!isAction&&!isRenderKind)continue;
      const local=[...codes];
      if(isUi&&(!r.selected?.unique||r.selected.file!==b.file||r.selected.line!==b.line))local.push('RENDER_UI_SELECTION_UNVERIFIED');
      if(isRenderKind&&!component&&!(helper?.sourceBound))local.push(b.kind==='TAG_HELPER'?'RENDER_TAG_HELPER_PROOF_UNAVAILABLE':'RENDER_COMPONENT_SELECTION_UNVERIFIED');
      if(component&&!component.c.sourceBound)local.push('RENDER_COMPONENT_SOURCE_UNVERIFIED');
      const n=node(isUi?'UI_ELEMENT':isAction?'ACTION':b.kind,`${operationId}::binding::${renderBindingKey(b)}`,b,pid,
        {renderBindingKey:renderBindingKey(b),renderMode:r.mode,file:b.file,symbol:b.symbol,
          pageModel:isAction&&r.action.pageModel===true,handler:isAction?r.action.handler:null,
          returnsView:isAction,unverifiedRenderChild:local.length>0});
      const scope={...branch,viewId:isUi?(b.file||branch.viewId):branch.viewId};
      if(!n.location)local.push('RENDER_SOURCE_PROVENANCE_MISSING');
      [...new Set(local)].sort().forEach(code=>unknown(n,scope,code));
      const deps=[...dependencies,...startProofs,...[...proofs.values()].flat()].map(p=>typeof p==='string'?p:p.id);
      if(component)deps.push(component.p.id);
      evidence(local.length?'CONVENTION':'RAZOR_RENDER_PROOF',n,scope,{closed:local.length===0},deps);
      if(!local.length)evidence('SOURCE_TARGET_IDENTITY',n,scope,{unique:true},deps);
      if(isAction)for(const root of r.roots)if(views.has(root))edge('RENDERS',n,views.get(root),scope,proofs.get(root));
      if(isAction||isUi)for(const file of r.candidateViews||[]) {
        const candidate=node('VIEW',`${operationId}::candidate::${file}`,{file,line:1},pid,{file,candidate:true,selected:false});
        const p=evidence('CONVENTION',candidate,scope,{unresolvedSelection:true});
        unknown(candidate,scope,'RENDER_DYNAMIC_VIEW_CANDIDATE_UNVERIFIED');
        edge('BLOCKS_PROOF',n,candidate,scope,[p]);
      }
    }
  }
  return Object.freeze([...facts.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,f])=>f));
}
