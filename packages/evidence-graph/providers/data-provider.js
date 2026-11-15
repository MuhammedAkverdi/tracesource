import { canonicalJson } from '../canonical-json.js';
import { computeNodeId, computeEdgeId, computeEvidenceId, computeContradictionId, sha256Hex } from '../identity.js';
import { validateGraphFact } from '../schema.js';

export const DATA_PROVIDER_ID = 'native.data';
export const DATA_PROVIDER_VERSION = 'trace-data-facts/1';
export const dataBindingKey = r => canonicalJson([r.kind,r.file ?? null,r.line ?? null,r.symbol ?? null]);
const freeze = v => { if(v && typeof v === 'object' && !Object.isFrozen(v)) { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
function parseTableSymbol(symbol, explicitSchema = null) {
  if (typeof symbol !== 'string') return { schema: null, table: null };
  const trimmed = symbol.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'null:null' || trimmed.startsWith('null:')) return { schema: null, table: null };
  const parts = trimmed.split('.').map(p => p.trim()).filter(Boolean);
  const table = parts.at(-1) || null;
  if (!table) return { schema: null, table: null };
  const schema = (typeof explicitSchema === 'string' && explicitSchema.trim()) || (parts.length >= 2 ? parts.at(-2) : 'dbo');
  return { schema, table };
}

/** Thin projection of the existing EF/SQL resolver. Never parses customer code or produces scores. */
export function dataFacts(snapshot, analysis = []) {
  const hash = snapshot.snapshotHash, facts = new Map();
  const rows = snapshot.sourceFiles ?? snapshot.files ?? [];
  const hashes = rows instanceof Map ? new Map([...rows].map(([f,v])=>[f,typeof v==='string'?v:v.sha256])) :
    new Map((Array.isArray(rows)?rows:Object.entries(rows)).map(r=>Array.isArray(r)?[r[0],typeof r[1]==='string'?r[1]:r[1].sha256]:[r.file,r.sha256]));
  const add = f => { validateGraphFact(f); facts.set(canonicalJson(f),freeze(f)); return f; };
  const loc = r => hashes.has(r?.file) && Number.isSafeInteger(r.line) && r.line > 0 ?
    {file:r.file,line:r.line,column:1,sourceSha256:hashes.get(r.file)} : null;
  const node = (kind, identity, r, pid, attributes) => {
    const n = {kind,projectId:pid,canonicalIdentity:`data::${identity}`,location:loc(r),attributes};
    n.id=computeNodeId({snapshotHash:hash,...n});add({type:'NODE',snapshotHash:hash,node:n});return n;
  };
  const evidence = (kind,n,scope,data,dependencies=[],location=n.location) => {
    const e={kind,providerId:DATA_PROVIDER_ID,modelVersion:DATA_PROVIDER_VERSION,ruleIds:['R20','R25','R34','R36'],
      subjectId:n.id,location,snapshotHash:hash,scope,facts:data,dependencies,reasonCodes:['DATA_NATIVE_ANALYSIS']};
    e.id=computeEvidenceId(e);add({type:'EVIDENCE',snapshotHash:hash,evidence:e});return e;
  };
  const unknown = (n,scope,code,kind='MISSING_DEPENDENCY') => {
    add({type:'OBLIGATION',snapshotHash:hash,subjectId:n.id,scope,code});
    const c={kind,scope,witnessIds:[n.id],location:n.location,reasonCode:code,impact:kind==='HARD_CONFLICT'?'CAP_045':'CAP_065'};
    c.id=computeContradictionId({snapshotHash:hash,...c});add({type:'CONTRADICTION',snapshotHash:hash,contradiction:c});
  };
  const edge = (kind,from,to,scope,ev,codes) => {
    const e={kind,from:from.id,to:to.id,scope,location:to.location,evidence:ev.map(w=>w.id),contradictions:[],obligations:[],
      reasonCodes:['DATA_NATIVE_ANALYSIS'],status:codes.length?'AMBIGUOUS':'SUPPORTED'};
    e.id=computeEdgeId({snapshotHash:hash,...e});add({type:'EDGE',snapshotHash:hash,edge:e});return e;
  };
  for(const [serialized,r] of [...new Map(analysis.map(r=>[canonicalJson(r),r])).entries()].sort(([a],[b])=>a<b?-1:a>b?1:0)) {
    if (!(r.bindings?.length || r.contexts?.length || r.sql?.length || (r.calls ?? []).some(c=>c.name==='Set' || /^SaveChanges/.test(c.name)))) continue;
    const operationId=sha256Hex(serialized), pid=r.projectId || snapshot.projectIds?.[0] || 'data.default';
    const method=node('METHOD',`${operationId}::method`,r,pid,{methodId:r.methodId,operationId,methods:canonicalJson(r.calls ?? [])});
    const scope={projectId:pid,methodId:r.methodId,operationId};
    const codes=[];
    const hasEf=(r.contexts?.length ?? 0)>0 || (r.bindings ?? []).some(b=>['DBSET','ENTITY_CONFIG'].includes(b.kind)) ||
      (r.calls ?? []).some(c=>c.name==='Set' || /^SaveChanges/.test(c.name));
    if(!method.location) codes.push('DATA_SOURCE_PROVENANCE_MISSING');
    if(hasEf && !r.efResolved) codes.push('DATA_EF_EFFECTS_UNVERIFIED');
    if(hasEf && !r.semanticResolved && !r.modeled) codes.push('DATA_TYPE_SEMANTICS_UNVERIFIED');
    if(hasEf && !(r.contexts?.length)) codes.push('DATA_CONTEXT_UNRESOLVED');
    if((r.contexts ?? []).some(c=>!c.entity || c.entity==='T')) codes.push('DATA_GENERIC_ENTITY_UNRESOLVED');
    for(const reason of r.reasons ?? []) if(/CONFLICT|AMBIGUOUS|UNRESOLVED|UNVERIFIED|UNAVAILABLE|UNEVALUATED|DYNAMIC|CONDITIONAL/.test(reason))
      codes.push(`DATA_${reason}`);
    if(r.interceptorReasons?.length) codes.push('DATA_INTERCEPTOR_UNKNOWN_EFFECT');
    if((r.sql ?? []).some(s=>!s.bindingResolved)) codes.push('DATA_SQL_BINDING_UNVERIFIED');
    if((r.sql ?? []).some(s=>s.dynamic && !s.grammarAccepted)) codes.push('DATA_DYNAMIC_SQL_UNVERIFIED');
    if((r.sql ?? []).some(s=>!s.procedure && !s.grammarAccepted)) codes.push('DATA_SQL_GRAMMAR_UNVERIFIED');
    if((r.sql ?? []).some(s=>s.procedure && (!s.body?.verified || !loc(s.body)))) codes.push('DATA_SP_BODY_MISSING');
    const uniqueCodes=[...new Set(codes)].sort();
    uniqueCodes.forEach(code=>unknown(method,scope,code,/CONFLICT/.test(code)?'HARD_CONFLICT':'MISSING_DEPENDENCY'));
    const source=evidence('SOURCE_FLOW',method,scope,{methodId:r.methodId,semanticResolved:r.semanticResolved===true,
      readWrite:canonicalJson((r.bindings ?? []).map(b=>b.op).filter(Boolean))});
    const identity=evidence(r.modeled?'KNOWN_API_MODEL':'SOURCE_TARGET_IDENTITY',method,scope,{methodId:r.methodId});
    const effectEdges=[];
    const contextRows=[...(r.contexts ?? [])];
    for(const e of r.efMethod?.effects ?? []) if(e.context && e.entity && !contextRows.some(c=>c.name===e.context && c.entity===e.entity)) {
      const context=contextRows.find(c=>c.name===e.context);
      contextRows.push({name:e.context,entity:e.entity,file:context?.file ?? null,line:context?.line ?? null,
        registered:context?.registered===true,effectOnly:true});
    }
    for(const [i,c] of contextRows.entries()) {
      const context=node('EF_CONTEXT',`${operationId}::context::${i}`,c,pid,{context:c.name,registered:c.registered===true});
      const cs={...scope,dbContextId:c.name};
      const set=c.effectOnly?null:node('DBSET',`${operationId}::set::${i}`,r,pid,{entity:c.entity,property:c.property,setCall:c.setCall===true});
      const entity=node('ENTITY',`${operationId}::entity::${i}`,r,pid,{entity:c.entity,dbContextId:c.name});
      const model=evidence(r.efResolved?'EF_MODEL_EFFECT':'CONVENTION',context,cs,{context:c.name,entity:c.entity,registered:c.registered===true});
      if(set) {
        effectEdges.push(edge('QUERIES_DBSET',method,set,cs,[model,identity],uniqueCodes).id);
        effectEdges.push(edge('MAPS_ENTITY',set,entity,cs,[model,identity],uniqueCodes).id);
      } else effectEdges.push(edge('MAPS_ENTITY',method,entity,cs,[model,identity],uniqueCodes).id);
      const mappings=r.modeled?[]:(r.mappings ?? []).filter(m=>m.context===c.name && m.entity===c.entity);
      if(r.modeled && (r.contexts ?? []).length===1) {
        const parsedModeled=parseTableSymbol(r.modeled.mapping.table);
        mappings.push({context:c.name,entity:c.entity,table:parsedModeled.table,schema:parsedModeled.schema,
          status:r.efResolved?'RESOLVED':'UNVERIFIED',evidence:[r.modeled.mapping]});
      }
      const configBindings=(r.bindings ?? []).filter(b=>b.kind==='ENTITY_CONFIG');
      for(const [j,b] of configBindings.entries()) {
        const config=node('ENTITY_CONFIG',`${operationId}::config::${i}::${j}`,b,pid,{entity:contextRows.length===1?c.entity:null,applied:r.efResolved===true});
        // With several effected entities, an unassociated configuration link
        // is retained without inventing an all-to-all configuration relation.
        if(contextRows.length===1)effectEdges.push(edge('MAPS_ENTITY',config,entity,cs,[model,identity],uniqueCodes).id);
      }
      for(const [j,m] of mappings.entries()) {
        const parsedMap=parseTableSymbol(m.table,m.schema);
        const table=node('TABLE',`${operationId}::mapping::${i}::${j}`,m.evidence?.at(-1) ?? r,pid,
          {table:parsedMap.table,schema:parsedMap.schema,dbContextId:c.name,physicalTable:Boolean(parsedMap.table)});
        const me=evidence(r.efResolved && m.status==='RESOLVED'?'EF_MODEL_EFFECT':'CONVENTION',table,cs,
          {table:parsedMap.table,schema:parsedMap.schema,dbContextId:c.name,entity:c.entity});
        effectEdges.push(edge('MAPS_TABLE',entity,table,cs,[me,identity],uniqueCodes).id);
        add({type:'TERMINAL',snapshotHash:hash,nodeId:table.id,kind:'TABLE',proofIds:[me.id,identity.id]});
      }
    }
    for(const [i,s] of (r.sql ?? []).entries()) {
      const ss={...scope,connectionId:`${r.methodId}::${s.api}::${s.line}`};
      const bodyVerified=s.body?.verified===true && !!loc(s.body);
      const parsedSql=s.procedure?{schema:null,table:null}:parseTableSymbol(s.symbol);
      const n=node(s.procedure?'STORED_PROCEDURE':'TABLE',`${operationId}::sql::${i}`,s,pid,
        s.procedure?{procedure:s.procedure,unverifiedProcedure:!bodyVerified}:{table:parsedSql.table,schema:parsedSql.schema,
          connectionId:ss.connectionId,dynamicSql:s.dynamic===true,physicalTable:s.grammarAccepted===true&&Boolean(parsedSql.table)});
      const grammar=evidence(s.grammarAccepted || s.procedure && bodyVerified?'STATIC_SQL_GRAMMAR':'CONVENTION',n,ss,
        {api:s.api,op:s.op ?? null,grammarAccepted:s.grammarAccepted===true,bindingResolved:s.bindingResolved===true,bodyVerified},[],bodyVerified?loc(s.body):n.location);
      effectEdges.push(edge(s.procedure?'CALLS_PROCEDURE':'EXECUTES_SQL',method,n,ss,[grammar,source],uniqueCodes).id);
      if(!s.procedure || bodyVerified) add({type:'TERMINAL',snapshotHash:hash,nodeId:n.id,
        kind:s.procedure?'STORED_PROCEDURE_BOUNDARY':'TABLE',proofIds:[grammar.id,source.id]});
      if(s.procedure && bodyVerified && s.body.effect?.table) {
        const parsedSp=parseTableSymbol(s.body.effect.table);
        const table=node('TABLE',`${operationId}::sp-body::${i}`,s.body,pid,{table:parsedSp.table,schema:parsedSp.schema,
          connectionId:ss.connectionId,physicalTable:true,op:s.body.effect.op});
        const body=evidence('STATIC_SQL_GRAMMAR',table,ss,{table:s.body.effect.table,op:s.body.effect.op});
        effectEdges.push(edge('EXECUTES_SQL',n,table,ss,[body,source],uniqueCodes).id);
        add({type:'TERMINAL',snapshotHash:hash,nodeId:table.id,kind:'TABLE',proofIds:[body.id,source.id]});
      }
    }
    if(r.interceptorReasons?.length) {
      const effect=node('UNRESOLVED_EFFECT',`${operationId}::interceptor`,r,pid,{effect:'SaveChanges/interceptor',reasons:canonicalJson(r.interceptorReasons)});
      unknown(effect,scope,'DATA_INTERCEPTOR_UNKNOWN_EFFECT','UNKNOWN_EFFECT');
      const unresolved=evidence('CONVENTION',effect,scope,{unknownEffect:true});
      effectEdges.push(edge('MAY_AFFECT',method,effect,scope,[unresolved,source],uniqueCodes).id);
    }
    for(const b of r.bindings ?? []) {
      const sqlBinding=(r.sql ?? []).find(s=>dataBindingKey(s)===dataBindingKey(b));
      const effect=(r.efMethod?.effects ?? []).find(e=>e.table && (b.symbol===e.table || b.symbol===`${e.schema}.${e.table}`));
      const parsedBind=b.kind==='TABLE'&&!sIsProcedure(b)?parseTableSymbol(b.symbol,effect?.schema):{schema:null,table:null};
      const contextNames=[...new Set((r.contexts ?? []).map(c=>c.name))];
      const hasDynamicSql=sqlBinding?.dynamic===true||uniqueCodes.includes('DATA_DYNAMIC_SQL_UNVERIFIED');
      const tableAttrs=b.kind==='TABLE'?{table:parsedBind.table,schema:parsedBind.schema,
        physicalTable:!sIsProcedure(b)&&Boolean(parsedBind.table)&&!hasDynamicSql,isStoredProcedure:sIsProcedure(b),dynamicSql:hasDynamicSql,
        ...(sqlBinding?{connectionId:`${r.methodId}::${sqlBinding.api}::${sqlBinding.line}`}:{dbContextId:contextNames.length===1?contextNames[0]:null}),
        unverifiedProcedure:sIsProcedure(b)&&!sqlBinding?.body?.verified}:{};
      const bound=node(b.kind==='DBSET'?'DBSET':b.kind==='ENTITY_CONFIG'?'ENTITY_CONFIG':sIsProcedure(b)?'STORED_PROCEDURE':'TABLE',
        `${operationId}::binding::${dataBindingKey(b)}`,b,pid,{dataBindingKey:dataBindingKey(b),operationId,...tableAttrs});
      const nativeKind=sqlBinding ? sqlBinding.grammarAccepted || sqlBinding.procedure && sqlBinding.body?.verified?'STATIC_SQL_GRAMMAR':'CONVENTION' :
        r.efResolved?'EF_MODEL_EFFECT':'CONVENTION';
      const ev=evidence(nativeKind,bound,scope,{resolved:uniqueCodes.length===0,op:b.op ?? null},effectEdges);
      evidence(sqlBinding?'SOURCE_FLOW':r.modeled?'KNOWN_API_MODEL':'SOURCE_TARGET_IDENTITY',bound,scope,
        {methodId:r.methodId,binding:dataBindingKey(b)},[ev.id]);
      uniqueCodes.forEach(code=>unknown(bound,scope,code,/CONFLICT/.test(code)?'HARD_CONFLICT':'MISSING_DEPENDENCY'));
    }
  }
  return Object.freeze([...facts.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,f])=>f));
}
function sIsProcedure(b) { return b.targetKind==='STORED_PROCEDURE'; }
