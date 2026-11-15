import { declarationText, scopedUsings } from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';
import { projectRoot } from './confidence-conventions.js';
import { balancedEnd } from './confidence-legacy.js';

// ApiControllerActionSelector matches required URI-bound simple parameter names
// against route values plus query keys, then keeps the most specific candidates.
function requiredUriParameters(type,method,sources,catalog) {
  const localSources=[...sources].filter(([file])=>file.endsWith('.cs')&&projectRoot(sources,file)===projectRoot(sources,type.file));
  const shadowed=name=>type.aliases?.includes(name)||localSources.some(([,source])=>
    new RegExp('\\b(?:class|struct|interface|enum|record)\\s+'+name+'\\b').test(declarationText(source)));
  const text=declarationText(sources.get(type.file)||'');
  const header=text.slice(method.column).split(/\{|=>/)[0];
  const match=[...header.matchAll(new RegExp('\\b'+method.name+'\\s*\\(','g'))].at(-1);
  if(!match)return null;
  const open=method.column+match.index+match[0].lastIndexOf('('),end=balancedEnd(text,open);
  if(end<0)return null;
  const parts=[];let from=open+1,depth=0;
  for(let i=from;i<end-1;i++){
    if('([<'.includes(text[i]))depth++;
    if(')]>'.includes(text[i]))depth--;
    if(text[i]===','&&depth===0){parts.push(text.slice(from,i));from=i+1;}
  }
  if(text.slice(from,end-1).trim())parts.push(text.slice(from,end-1));
  if(parts.length!==method.parameterCount)return null;
  const required=[];
  for(let i=0;i<parts.length;i++){
    const part=parts[i],name=method.parameterNames[i],plain=part.replace(/\[[^\]]*\]/g,'');
    const attrs=[...part.matchAll(/\[([^\]]*)\]/g)];
    if(attrs.some(a=>!/^\s*(?:(?:System\.Web\.Http\.)?From(?:Uri|Body)(?:Attribute)?|(?:System\.Runtime\.InteropServices\.)?Optional(?:Attribute)?)\s*(?:\(\s*\))?\s*$/.test(a[1])))return null;
    if(['FromUri','FromBody','Optional'].some(name=>new RegExp('\\b'+name+'(?:Attribute)?\\b').test(part)&&(shadowed(name)||shadowed(name+'Attribute'))))return null;
    if(/\b(?:ref|out|in|params)\b/.test(plain))return null;
    if(/\bFromBody(?:Attribute)?\b/.test(part)||/=/.test(plain)||/\bOptional(?:Attribute)?\b/.test(part))continue;
    const parameterType=(method.parameterTypes[i]||'').replace(/^global::/,'').replace(/\?$/,'');
    if(!/^(?:bool|byte|sbyte|short|ushort|int|uint|long|ulong|float|double|decimal|char|string|(?:System\.)?(?:Boolean|Byte|SByte|Int16|UInt16|Int32|UInt32|Int64|UInt64|Single|Double|Decimal|Char|String|DateTime|DateTimeOffset|TimeSpan|Guid|Uri))$/.test(parameterType)){
      // A declared plain class, without attributes/bases or a custom converter
      // path, is complex and body-bound by default. It is not a required simple
      // URI parameter in ApiControllerActionSelector (even under FromUri).
      const scope=scopedUsings(sources.get(type.file)||'',method.column),namespace=type.qualifiedName.slice(0,-type.name.length).replace(/\.$/,'');
      const visible=catalog?.types.filter(t=>t.qualifiedName===parameterType||t.name===parameterType&&
        [namespace,...scope.directives.filter(d=>!d.static).map(d=>d.name)].includes(t.qualifiedName.slice(0,-t.name.length).replace(/\.$/,'')))||[];
      if(type.aliases?.includes(parameterType)||visible.length!==1||visible[0].metadataOnly||visible[0].syntaxErrors||visible[0].kind!=='ClassDeclaration'||
        visible[0].attributes.length||(visible[0].bases||[]).some(b=>!['object','System.Object'].includes(b))||
        [...sources].some(([file,source])=>file.endsWith('.cs')&&/\b(?:TypeConverter|TypeConverterAttribute|TypeDescriptor|ParameterBindingRules)\b/.test(declarationText(source))))return null;
      continue;
    }
    if(/^[A-Z]/.test(parameterType)&&shadowed(parameterType.split('.').at(-1)))return null;
    required.push(name.toLowerCase());
  }
  return required;
}

export function selectWebApiActions(actions,request) {
  if(!actions.some(a=>a.legacyApi))return actions;
  const raw=request.rawRoute||request.route||'',query=raw.split('#')[0].split('?').slice(1).join('?');
  // A dynamic query value may introduce another key and change overload
  // selection. A path placeholder likewise cannot establish a concrete request.
  if(request.dynamic||/[{}]/.test(query))return actions.filter(a=>!a.legacyApi);
  const keys=new Set(request.uriParameterNames||[]);
  try {for(const key of new URLSearchParams(query).keys())keys.add(key.toLowerCase());}catch{return actions.filter(a=>!a.legacyApi);}
  const matches=actions.filter(a=>{
    if(!a.legacyApi)return true;
    if(a.requiredUri===null)return false;
    const available=new Set(keys),template=a.route.split('/'),path=(request.route||'').split(/[?#]/)[0].split('/');
    template.forEach((segment,i)=>{const m=/^\{(\w+)(?::[^}]+)?\??\}$/.exec(segment);if(m&&path[i]&&!path[i].startsWith('{'))available.add(m[1].toLowerCase());});
    return a.requiredUri.every(name=>available.has(name));
  });
  // An unsupported signature may compete with a known one; never select around it.
  if(actions.some(a=>a.legacyApi&&a.requiredUri===null))return matches.filter(a=>!a.legacyApi);
  return matches.filter(a=>!a.legacyApi||!matches.some(b=>b.legacyApi&&b.type===a.type&&b.requiredUri.length>a.requiredUri.length));
}

export function bindWebApiParameters(action,sources,catalog) {
  action.requiredUri=requiredUriParameters(action.owner||action.type,action.method,sources,catalog);
}

function verbConstant(expression,type,method,sources) {
  const literal=/^"(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)"$/i.exec(expression);
  if(literal)return literal[1].toUpperCase();
  const reference=/^(?:(?:global::)?([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\.)?([A-Za-z_]\w*)$/.exec(expression);
  if(!reference)return null;
  const [,qualifier,field]=reference,imports=scopedUsings(sources.get(type.file)||'',method.column).directives.filter(d=>!d.static).map(d=>d.name);
  const prefix=qualifier?.split('.')[0];
  if(prefix&&[...(type.aliases||[]),...(method.localVariables||[]),...(method.parameterNames||[]),...Object.keys(type.fields||{})].includes(prefix))return null;
  const candidates=[];
  for(const [file,source]of sources){
    if(!file.endsWith('.cs')||projectRoot(sources,file)!==projectRoot(sources,type.file))continue;
    const masked=declarationText(source);
    for(const declaration of masked.matchAll(/\b(?:class|struct)\s+(\w+)\s*[^;{]*\{/g)){
      const namespace=scopedUsings(source,declaration.index).namespace,qualified=[namespace,declaration[1]].filter(Boolean).join('.');
      if(qualifier?!(qualified===qualifier||declaration[1]===qualifier&&(!namespace||imports.includes(namespace)||type.qualifiedName.startsWith(namespace+'.'))):qualified!==type.qualifiedName)continue;
      const open=declaration.index+declaration[0].lastIndexOf('{'),end=balancedEnd(masked,open);if(end<0)continue;
      const body=masked.slice(open+1,end-1);
      for(const binding of body.matchAll(new RegExp('\\bconst\\s+(?:string|System\\.String)\\s+'+field+'\\s*=([^;]*);','g'))){
        const before=body.slice(0,binding.index);let depth=0;for(const c of before){if(c==='{')depth++;if(c==='}')depth--;}
        if(depth)continue;
        const offset=open+1+binding.index,raw=source.slice(offset,offset+binding[0].length);
        const value=/=\s*"(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)"\s*;$/i.exec(raw)?.[1];
        candidates.push(value?.toUpperCase()||null);
      }
    }
  }
  return candidates.length===1?candidates[0]:null;
}

export function webApiBase(type, types, sources) {
  if(types.some(t=>!t.metadataOnly&&['ApiController','System'].includes(t.name)) ||
    types.some(t=>t.aliases?.some(a=>['ApiController','System'].includes(a))))return false;
  return (type.bases||[]).some(base=>base==='System.Web.Http.ApiController'||base==='ApiController'&&
    scopedUsings(sources.get(type.file)||'',type.column).directives.some(d=>!d.static&&d.name==='System.Web.Http'));
}

function bodyText(type,method,sources) {
  const text=declarationText(sources.get(type.file)||'');
  const start=text.indexOf('{',method.column);
  if(start<0||text.slice(method.column,start).includes('=>'))return '';
  let end=start+1,depth=1;
  for(;end<text.length&&depth;end++){if(text[end]==='{')depth++;if(text[end]==='}')depth--;}
  return depth?'':text.slice(start,end);
}

// Bounded Web API 2 composition model. Conditional startup, shadow framework
// names and arbitrary configuration calls cannot certify a route registration.
export function webApiRegistrations(catalog,sources,controller) {
  const types=catalog.types, project=projectRoot(sources,controller.file);
  const local=types.filter(t=>projectRoot(sources,t.file)===project);
  const frameworkNames=['GlobalConfiguration','HttpApplication','HttpConfiguration','RouteParameter','System',
    ...['Get','Post','Put','Delete','Patch','Head','Options'].flatMap(v=>['Http'+v,'Http'+v+'Attribute']),
    'Route','RoutePrefix','RouteAttribute','RoutePrefixAttribute','AcceptVerbs','AcceptVerbsAttribute'];
  if(project===undefined||types.some(t=>!t.metadataOnly&&frameworkNames.includes(t.name))||
    local.some(t=>t.aliases?.some(a=>frameworkNames.includes(a)))||
    types.some(t=>t.methods.some(m=>['MapHttpRoute','MapHttpAttributeRoutes','Configure'].includes(m.name))))return [];
  const result=[];
  for(const startup of local.filter(t=>(t.bases||[]).some(b=>['System.Web.HttpApplication','HttpApplication'].includes(b)))){
    for(const start of startup.methods.filter(m=>m.name==='Application_Start')){
      const body=bodyText(startup,start,sources);
      if(!body||/\b(?:if|for|foreach|while|switch|try|return|throw|delegate)\b|=>/.test(body))continue;
      const scope=scopedUsings(sources.get(startup.file)||'',start.column);
      if(!scope.directives.some(d=>d.name==='System.Web.Http'))continue;
      if(startup.bases.includes('HttpApplication')&&!scope.directives.some(d=>d.name==='System.Web'))continue;
      for(const config of local)for(const method of config.methods.filter(m=>m.isStatic&&m.parameterCount===1&&['HttpConfiguration','System.Web.Http.HttpConfiguration'].includes(m.parameterTypes[0]))){
        if(config.syntaxErrors||local.filter(t=>t.name===config.name).length!==1)continue;
        if(startup.aliases?.includes(config.name))continue;
        const configNamespace=config.qualifiedName.slice(0,-config.name.length).replace(/\.$/,''), startupNamespace=startup.qualifiedName.slice(0,-startup.name.length).replace(/\.$/,'');
        if(configNamespace!==startupNamespace&&!scope.directives.some(d=>d.name===configNamespace))continue;
        if([...(start.localVariables||[]),...(start.parameterNames||[]),...Object.keys(startup.fields||{})].some(n=>['GlobalConfiguration',config.name].includes(n)))continue;
        const pattern=new RegExp('(?:^|[;{}])\\s*GlobalConfiguration\\s*\\.\\s*Configure\\s*\\(\\s*'+config.name+'\\s*\\.\\s*'+method.name+'\\s*\\)\\s*;','g');
        if([...body.matchAll(pattern)].length!==1)continue;
        const cb=bodyText(config,method,sources),param=method.parameterNames[0];
        if(!cb||/\b(?:if|for|foreach|while|switch|try|return|throw|delegate)\b|=>/.test(cb)||
          !scopedUsings(sources.get(config.file)||'',method.column).directives.some(d=>d.name==='System.Web.Http')||
          method.calls.some(c=>!(c.name==='MapHttpAttributeRoutes'&&c.receiver===param&&c.argumentCount===0||c.name==='MapHttpRoute'&&c.receiver===param+'.Routes'))||
          [...cb.matchAll(new RegExp('\\b'+param+'\\b','g'))].some(m=>!/^\s*\.\s*(?:MapHttpAttributeRoutes\s*\(|Routes\s*\.\s*MapHttpRoute\s*\()/.test(cb.slice(m.index+param.length)))||
          new RegExp('\\b'+param+'\\s*(?:=|\\.\\s*\\w+\\s*=)').test(cb))continue;
        result.push({type:config,method,attributes:method.calls.some(c=>c.name==='MapHttpAttributeRoutes'),routes:method.calls.filter(c=>c.name==='MapHttpRoute')});
      }
    }
  }
  return result;
}

export function webApiVerbs(type,method,sources) {
  const explicit=method.attributes.filter(a=>/^Http(Get|Post|Put|Delete|Patch|Head|Options)$/.test(a.name));
  if(explicit.some(a=>a.hasArguments))return [];
  const accepts=method.attributes.filter(a=>a.name==='AcceptVerbs');
  const verbs=explicit.map(a=>a.name.slice(4).toUpperCase());
  if(accepts.length){
    const source=sources.get(type.file)||'',masked=declarationText(source);
    const tail=masked.slice(method.column),header=tail.split(/\{|=>/)[0];
    const calls=[...header.matchAll(/\b(?:System\.Web\.Http\.)?AcceptVerbs(?:Attribute)?\s*\(([^()]*)\)/g)];
    if(calls.length!==accepts.length)return [];
    for(const call of calls){
      const open=method.column+call.index+call[0].indexOf('(')+1;
      const args=source.slice(open,open+call[1].length);
      const resolved=args.split(',').map(arg=>verbConstant(arg.trim(),type,method,sources));
      if(!resolved.length||resolved.some(v=>!v))return [];
      verbs.push(...resolved);
    }
  }
  if(explicit.length||accepts.length)return [...new Set(verbs)];
  const prefix=/^(Get|Post|Put|Delete|Patch|Head|Options)/i.exec(method.name)?.[1];
  return prefix?[prefix.toUpperCase()]:[];
}

export function conventionalWebApiActions(catalog,sources) {
  const actions=[];
  const controllers=catalog.types.filter(t=>!t.isAbstract&&/Controller$/.test(t.name)&&webApiBase(t,catalog.types,sources));
  for(const type of controllers){
    // Runtime selects a controller by its simple, case-insensitive name before
    // action/verb selection. A verb cannot resolve a namespace collision.
    if(controllers.some(other=>other!==type&&other.name.toLowerCase()===type.name.toLowerCase()&&projectRoot(sources,other.file)===projectRoot(sources,type.file)))continue;
    const registrations=webApiRegistrations(catalog,sources,type);
    if(registrations.length!==1)continue;
    const reg=registrations[0];
    if(reg.routes.length!==1)continue;
    const route=reg.routes[0];
    // Only the default Web API controller/id template and optional id default.
    const source=sources.get(reg.type.file)||'',lines=source.split('\n');
    const offset=lines.slice(0,route.line-1).join('\n').length+(route.line>1?1:0)+route.column;
    const call=declarationText(source.slice(offset,offset+route.spanLength));
    if(route.argumentCount!==3||route.arguments?.[1]!=='api/{controller}/{id}'||
      !/defaults\s*:\s*new\s*\{\s*id\s*=\s*RouteParameter\s*\.\s*Optional\s*\}/.test(call))continue;
    for(const method of type.methods){
      if(!method.publicAction||method.genericArity||method.attributes.some(a=>['Route','NonAction'].includes(a.name)))continue;
      for(const verb of webApiVerbs(type,method,sources))for(const suffix of ['','/{id}']){
        const action={type,owner:type,method,verb,route:'/api/'+type.name.replace(/Controller$/,'')+suffix,legacyApi:true,conventional:true};
        bindWebApiParameters(action,sources,catalog);actions.push(action);
      }
    }
  }
  return actions;
}
