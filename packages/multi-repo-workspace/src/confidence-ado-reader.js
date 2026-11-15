import { declarationText, scopedUsings } from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';
import {helperCall} from './confidence-legacy.js';

function methodBody(method,text) {
  const start=text.indexOf('{',method.column);
  if(start<0||text.slice(method.column,start).includes('=>')||method.localFunctions?.length)return null;
  let end=start+1,depth=1;
  for(;end<text.length&&depth;end++){if(text[end]==='{')depth++;if(text[end]==='}')depth--;}
  const body=text.slice(start,end);
  return depth||/=>|\bdelegate\b/.test(body)?null:{start,body};
}

// A reader argument is safe only through one source-bound, read-only parameter
// path. Recursively inspect the callee; unknown calls, aliases and cycles stop it.
function readerArguments(type,method,name,text,sources,catalog,stack=[]) {
  const scope=methodBody(method,text);if(!scope||stack.includes(method)||stack.length>=12)return null;
  const {start,body}=scope,allowed=[],enrich=[],safeCalls=[];
  const absolute=c=>text.split('\n').slice(0,c.line-1).join('\n').length+(c.line>1?1:0)+c.column;
  for(const call of method.calls){
    if(call.receiver&&call.receiver!=='this')continue;
    const callOffset=absolute(call),arguments_=helperCall((sources.get(type.file)||'').slice(callOffset,callOffset+call.spanLength),(call.receiver?call.receiver+'.':'')+call.name);
    if(!arguments_||arguments_.filter(a=>a===name).length!==1)continue;
    const targets=type.methods.filter(m=>m.name===call.name&&m.parameterCount===call.argumentCount&&!m.genericArity);
    if(targets.length!==1||call.semantic?.target?.file&&call.semantic.target.file!==type.file)continue;
    const target=targets[0],index=arguments_.indexOf(name),param=target.parameterNames[index],raw=target.parameterTypes[index];
    const imports=scopedUsings(sources.get(type.file)||'',target.column).directives.filter(d=>!d.static).map(d=>d.name);
    const identities=raw.includes('.')?[raw]:imports.map(ns=>ns+'.'+raw);
    if(identities.filter(n=>/^(?:System\.Data\.(?:IDataReader|IDataRecord|Common\.DbDataReader|SqlClient\.SqlDataReader)|Microsoft\.Data\.SqlClient\.SqlDataReader)$/.test(n)).length!==1||
      catalog.types.some(t=>!t.metadataOnly&&t.name===raw.split('.').at(-1)||t.aliases?.includes(raw.split('.').at(-1))))continue;
    const targetScope=methodBody(target,text);if(!targetScope||!new RegExp("\\b"+param+"\\b").test(targetScope.body))continue;
    const header=text.slice(target.column,targetScope.start);
    if(/\b(?:virtual|override|abstract|ref|out|in)\b/.test(header)||target.localVariables?.includes(param))continue;
    const nested=readerArguments(type,target,param,text,sources,catalog,[...stack,method]);if(!nested)continue;
    const disposals=[...targetScope.body.matchAll(new RegExp('\\busing\\s*\\(\\s*('+param+')\\s*\\)\\s*\\{','g'))].map(m=>m.index+m[0].indexOf(param));
    if([...targetScope.body.matchAll(new RegExp('\\b'+param+'\\b','g'))].some(u=>!nested.allowed.includes(u.index)&&!disposals.includes(u.index)&&
      (!/^\s*[.\[]/.test(targetScope.body.slice(u.index+param.length))||/\.\s*$/.test(targetScope.body.slice(0,u.index)))))continue;
    const offset=absolute(call)-start,span=body.slice(offset,offset+call.spanLength);
    const occurrences=[...span.matchAll(new RegExp('\\b'+name+'\\b','g'))];
    if(occurrences.length!==1)continue;
    allowed.push(offset+occurrences[0].index);enrich.push({method:target,name:param},...nested.enrich);safeCalls.push(call,...nested.safeCalls);
  }
  return {allowed,enrich,safeCalls};
}

function enrichReader(method,name,reader) {
  for(const use of method.calls.filter(c=>c.receiver===name&&!c.receiverType))use.receiverType=reader;
  // IDataRecord returns Object for both numeric and named (including variable)
  // indices. This models the return type, never the column value or DB schema.
  const indexer=new RegExp('^'+name+'\\s*\\[\\s*[^\\[\\]]+\\s*\\]$');
  for(const use of method.calls.filter(c=>!c.receiverType&&indexer.test(c.receiver||'')&&!/\[\s*(?:true|false|null)\s*\]$/.test(c.receiver||'')))use.receiverType='System.Object';
}

// Enrich only a direct, non-escaping local ExecuteReader result. The cached
// Roslyn catalog supplies declarations and calls; masked text checks binding
// and writes without interpreting customer code or requiring a new engine.
export function inferAdoReaderTypes(catalog, sources) {
  const commands = {
    'System.Data.SqlClient.SqlCommand':'System.Data.SqlClient.SqlDataReader',
    'Microsoft.Data.SqlClient.SqlCommand':'Microsoft.Data.SqlClient.SqlDataReader',
    'System.Data.Common.DbCommand':'System.Data.Common.DbDataReader',
    'System.Data.IDbCommand':'System.Data.IDataReader'
  };
  for (const type of catalog.types) {
    if (type.syntaxErrors || type.metadataOnly) continue;
    const text = declarationText(sources.get(type.file) || '');
    for (const method of type.methods) {
      const start = text.indexOf('{', method.column);
      if (start < 0 || text.slice(method.column,start).includes('=>') || method.localFunctions?.length) continue;
      let end=start+1, depth=1;
      for (; end<text.length && depth; end++) { if(text[end]==='{')depth++;if(text[end]==='}')depth--; }
      if(depth)continue;
      const body=text.slice(start,end);
      // Nested callable scopes can shadow or capture a local.
      if (/=>|\bdelegate\b/.test(body)) continue;
      for (const binding of body.matchAll(/\bvar\s+([A-Za-z_]\w*)\s*=\s*(await\s+)?([A-Za-z_]\w*)\s*\.\s*(ExecuteReader(?:Async)?)\s*\(\s*((?:(?:System\.Data\.)?CommandBehavior\.\w+\s*(?:\|\s*(?:System\.Data\.)?CommandBehavior\.\w+\s*)*)?)\)(?=\s*[;)])/g)) {
        const [,name,awaited,command,execution]=binding;
        if((execution==='ExecuteReaderAsync')!==!!awaited)continue;
        if(method.localVariables?.filter(n=>n===name).length!==1 || method.parameterNames?.includes(name))continue;
        // Every other use must remain a member/index read. This rejects writes,
        // ref/out, escapes and a second declaration instead of guessing flow.
        // DataTable.Load(IDataReader) is a modeled materializer, not a reader
        // escape, only on a direct, non-reassigned platform DataTable local.
        const materializers=[];
        const dataImport=scopedUsings(sources.get(type.file)||'',start).directives.some(d=>!d.static&&d.name==='System.Data');
        if(!catalog.types.some(t=>!t.metadataOnly&&['DataTable','System'].includes(t.name)||t.aliases?.some(a=>['DataTable','System'].includes(a)))){
          for(const table of body.matchAll(/\b(?:var|(?:System\.Data\.)?DataTable)\s+([A-Za-z_]\w*)\s*=\s*new\s+(System\.Data\.DataTable|DataTable)\s*\(\s*\)/g)){
            const local=table[1],declared=table.index+table[0].indexOf(local);
            if(table[2]==='DataTable'&&!dataImport||method.parameterNames?.includes(local)||method.localVariables?.filter(n=>n===local).length!==1)continue;
            if([...body.matchAll(new RegExp('\\b'+local+'\\b','g'))].some(u=>u.index!==declared&&!/^\s*\./.test(body.slice(u.index+local.length))))continue;
            for(const call of body.matchAll(new RegExp('\\b'+local+'\\s*\\.\\s*Load\\s*\\(\\s*('+name+')\\s*\\)','g')))
              materializers.push(call.index+call[0].lastIndexOf(name));
          }
        }
        // Disposal does not transfer ownership to application code.
        const disposals=[...body.matchAll(new RegExp('\\busing\\s*\\(\\s*('+name+')\\s*\\)\\s*\\{','g'))].map(m=>m.index+m[0].indexOf(name));
        const flow=readerArguments(type,method,name,text,sources,catalog);
        const uses=[...body.matchAll(new RegExp('\\b'+name+'\\b','g'))];
        if(uses.some(u=>!materializers.includes(u.index)&&u.index!==binding.index+binding[0].indexOf(name) &&
          !disposals.includes(u.index) && !flow?.allowed.includes(u.index) &&
          (u.index<binding.index || !/^\s*[.\[]/.test(body.slice(u.index+name.length)) || /\.\s*$/.test(body.slice(0,u.index))))){
          // An unproven reader argument is an explicit continuation stop even
          // when no eager syntax return hint supplied its argument type.
          for(const use of method.calls){
            const offset=text.split('\n').slice(0,use.line-1).join('\n').length+(use.line>1?1:0)+use.column;
            const args=helperCall((sources.get(type.file)||'').slice(offset,offset+use.spanLength),(use.receiver?use.receiver+'.':'')+use.name);
            if(args?.some(a=>a.replace(/^(?:ref|out|in)\s+/,'')===name))use.adoReaderArgumentUnsafe=true;
          }
          continue;
        }
        const absolute=start+binding.index+binding[0].lastIndexOf(command);
        const behavior=binding[5].trim();
        if(behavior && (behavior.split('|').some(v=>! /^(?:System\.Data\.)?CommandBehavior\.(?:Default|SingleResult|SchemaOnly|KeyInfo|SingleRow|SequentialAccess|CloseConnection)$/.test(v.trim())) ||
          catalog.types.some(t=>!t.metadataOnly&&t.name==='CommandBehavior'||t.aliases?.includes('CommandBehavior')) ||
          [...(method.localVariables||[]),...(method.parameterNames||[]),...Object.keys(type.fields||{})].includes('CommandBehavior') ||
          /(?:^|\|)\s*CommandBehavior\./.test(behavior)&&!scopedUsings(sources.get(type.file)||'',absolute).directives.some(d=>!d.static&&d.name==='System.Data')))continue;
        const candidates=method.calls.filter(c=>c.name===execution&&c.receiver===command&&c.argumentCount===(behavior?1:0)&&
          text.split('\n').slice(0,c.line-1).join('\n').length+(c.line>1?1:0)+c.column===absolute);
        if(candidates.length!==1 || candidates[0].semantic?.target?.file)continue;
        const call=candidates[0], raw=(call.receiverType||'').replace(/^global::/,'');
        const imports=scopedUsings(sources.get(type.file)||'',absolute).directives.map(d=>d.name);
        const identities=raw.includes('.')?[raw]:imports.map(ns=>ns+'.'+raw).filter(n=>commands[n]);
        if(identities.length!==1 || !commands[identities[0]])continue;
        const identity=identities[0], simple=identity.split('.').at(-1), reader=commands[identity];
        if(catalog.types.some(t=>!t.metadataOnly&&[simple,reader.split('.').at(-1),'System','Microsoft'].includes(t.name)) ||
          catalog.types.some(t=>t.aliases?.some(a=>[simple,reader.split('.').at(-1),'System','Microsoft'].includes(a))))continue;
        enrichReader(method,name,reader);
        for(const safeCall of flow?.safeCalls||[])safeCall.adoReaderArgumentSafe=true;
        for(const materializer of method.calls.filter(c=>c.name==='Load'&&c.argumentCount===1)){
          const offset=text.split('\n').slice(0,materializer.line-1).join('\n').length+(materializer.line>1?1:0)+materializer.column;
          if(materializers.some(p=>start+p>=offset&&start+p<offset+materializer.spanLength))materializer.adoReaderArgumentSafe=true;
        }
        for(const next of flow?.enrich||[])enrichReader(next.method,next.name,reader);
      }
    }
  }
}
