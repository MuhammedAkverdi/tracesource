import { posix } from 'node:path';
import { projectRoot } from './confidence-conventions.js';
import { resolveSourceType } from './confidence-source-types.js';
import { razorPageIdentity } from './confidence-page-routes.js';
import { razorPagePolicies } from './confidence-page-policy.js';

// An inherited @namespace gains the path from its _ViewImports directory to
// the page directory. A page-local directive is already the complete namespace.
// Never resolve a short @model from a repository-wide name pool.
export function razorPageModelContext(file,sources){
  const project=projectRoot(sources,file);
  if(project===undefined)return null;
  const folders=[];
  for(let folder=posix.dirname(file);;folder=posix.dirname(folder)){
    folders.unshift(folder);
    if(folder===project||folder==='.')break;
  }
  const imports=folders.map(folder=>posix.join(folder,'_ViewImports.cshtml'))
    .filter(path=>sources.has(path)&&projectRoot(sources,path)===project);
  const context={namespace:'',usings:[],aliases:[]};
  for(const path of [...imports,file]){
    const text=(sources.get(path)||'').replace(/@\*[\s\S]*?\*@/g,m=>m.replace(/[^\r\n]/g,' '));
    let headerEnd=0;
    for(const line of text.split(/(?<=\n)/)){
      if(!/^\s*(?:$|@(?:using\s+[\w.]|model\s|inherits\s|inject\s|namespace\s|page(?:\s|$)|attribute\s|implements\s|addTagHelper\b|removeTagHelper\b|tagHelperPrefix\b))/.test(line))break;
      headerEnd+=line.length;
    }
    if([...text.matchAll(/^[ \t]*@(?:namespace\b|using[ \t]+[\w.])/gm)].some(m=>m.index>=headerEnd))return null;
    const namespaces=[...text.matchAll(/^[ \t]*@namespace\b([^\r\n]*)/gm)];
    if(namespaces.length>1)return null;
    if(namespaces.length){
      const namespace=/^[ \t]+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)[ \t]*$/.exec(namespaces[0][1]);
      if(!namespace)return null;
      const relative=path===file?'':posix.relative(posix.dirname(path),posix.dirname(file));
      if(relative&&relative.split('/').some(part=>!/^[_A-Za-z]\w*$/.test(part)))return null;
      context.namespace=namespace[1]+(relative?'.'+relative.replaceAll('/','.'): '');
    }
    context.usings.push(...[...text.matchAll(/^[ \t]*@using[ \t]+([\w.]+)[ \t]*;?[ \t]*$/gm)].map(m=>m[1]));
    context.aliases.push(...[...text.matchAll(/^[ \t]*@using[ \t]+(\w+)[ \t]*=/gm)].map(m=>m[1]));
  }
  return context;
}

// Razor Page identity is its source path and @page directive, never its model name alone.
export function razorPageActions(catalog,sources,issues=new Map()){
  const actions=[], policies=razorPagePolicies(sources), routePages=new Map();
  const routeKey=(project,route)=>`${project}:${route.replace(/\{[^}:]+(?::([^}]+))?\}/g,(_,c)=>`{${(c||'').toLowerCase()}}`).toLowerCase()}`;
  for(const [file,text]of sources){
    if(!file.endsWith('.cshtml'))continue;
    const project=projectRoot(sources,file);
    const identity=razorPageIdentity(file,text,project??'.');
    if(identity.reason==='RAZOR_PAGE_DIRECTIVE_MISSING')continue;
    const reasons=[...(policies.get(project)||[])];
    if(identity.reason&&!identity.routes){issues.set(file,[...reasons,identity.reason]);continue;}
    if(project===undefined){issues.set(file,['RAZOR_PAGE_ROOT_UNVERIFIED']);continue;}
    for(const route of identity.routes){
      const key=routeKey(project,route);
      if(!routePages.has(key))routePages.set(key,new Set());
      routePages.get(key).add(file);
    }
    const visible=text.replace(/@\*[\s\S]*?\*@/g,m=>m.replace(/[^\r\n]/g,' '));
    const models=[...visible.matchAll(/^[ \t]*@model[ \t]+((?:global::)?[\w.]+)[ \t]*$/gm)];
    if(models.length!==1){issues.set(file,[...reasons,'RAZOR_PAGE_MODEL_UNRESOLVED']);continue;}
    const context=razorPageModelContext(file,sources);
    const type=context&&resolveSourceType(models[0][1],context,catalog.types.filter(t=>!t.metadataOnly&&projectRoot(sources,t.file)===project));
    if(!type||!(type.bases||[]).some(b=>['PageModel','Microsoft.AspNetCore.Mvc.RazorPages.PageModel'].includes(b))||catalog.types.some(t=>t.name==='PageModel')){issues.set(file,[...reasons,'RAZOR_PAGE_MODEL_UNRESOLVED']);continue;}
    const registrations=(catalog.conventionalRoutes||[]).filter(r=>r.kind==='MapRazorPages'&&projectRoot(sources,r.file)===project);
    if(registrations.length!==1||catalog.types.some(t=>t.methods.some(m=>m.name==='MapRazorPages')))continue;
    const registration=registrations[0];
    if(registration.semantic?.status==='RESOLVED'&&!registration.semantic.framework)continue;
    const {pagePath,pageArea,routes}=identity;
    if(reasons.length)issues.set(file,reasons);
    let hasDefaultGet=false;
    for(const method of type.methods){
      const handler=/^On(Get|Post|Put|Delete|Patch|Head|Options)(\w*?)(?:Async)?$/.exec(method.name);
      if(!handler||!method.publicAction||method.genericArity>0||method.attributes.some(a=>a.name==='NonHandler'))continue;
      if(handler[1].toUpperCase()==='GET'&&handler[2]==='')hasDefaultGet=true;
      for(const route of routes)actions.push({type,owner:type,method,verb:handler[1].toUpperCase(),route,
        razorPage:true,pageFile:file,pagePath,pageArea,handler:handler[2],registration,
        routeReasons:[...reasons],uncertain:registration.uncertain||reasons.length>0,fallback:registration.semantic?.status!=='RESOLVED'});
    }
    if(!hasDefaultGet){
      const implicitGet={name:'OnGet',signature:'OnGet()',line:type.declarationLine||type.line,column:0,parameterCount:0,genericArity:0,publicAction:true,attributes:[],calls:[],accesses:[],semantic:{status:registration.semantic?.status==='RESOLVED'?'RESOLVED':'UNAVAILABLE',sourceIdentity:true}};
      for(const route of routes)actions.push({type,owner:type,method:implicitGet,verb:'GET',route,
        razorPage:true,pageFile:file,pagePath,pageArea,handler:'',implicitRazorGet:true,registration,
        routeReasons:[...reasons],uncertain:registration.uncertain||reasons.length>0,fallback:registration.semantic?.status!=='RESOLVED'});
    }
  }
  for(const action of actions){
    const project=projectRoot(sources,action.pageFile);
    if(routePages.get(routeKey(project,action.route))?.size>1){
      if(!action.routeReasons.includes('PAGE_ROUTE_AMBIGUOUS'))action.routeReasons.push('PAGE_ROUTE_AMBIGUOUS');
      action.uncertain=true;
    }
  }
  return actions;
}

export function pageElementEndpoint(e,ui,actions,verb,reason,attribute,sources,ambient={}){
  const supplied=attribute(e,'asp-page');
  if(attribute(e,e.tagLower==='form'?'action':'href')!==undefined)return {verb,route:null,reason:'RAZOR_PAGE_URL_SOURCE_CONFLICT'};
  const current=actions.filter(a=>a.razorPage&&a.pageFile===ui.view.file);
  if(supplied===undefined&&attribute(e,'asp-page-handler')===undefined&&(attribute(e,'asp-action')!==undefined||attribute(e,'asp-controller')!==undefined||!(e.tagLower==='form'&&current.length)))return null;
  if(['asp-route-handler','asp-route-page','asp-route-area'].some(name=>attribute(e,name)!==undefined))return {verb,route:null,reason:'RAZOR_PAGE_HANDLER_QUERY_UNVERIFIED'};
  const handler=attribute(e,'asp-page-handler')||'';
  if(handler.includes('@'))return {verb,route:null,reason:'RAZOR_PAGE_HANDLER_DYNAMIC'};
  if(supplied?.includes('@'))return {verb,route:null,reason:'RAZOR_PAGE_TARGET_DYNAMIC'};
  let pagePath=supplied;
  if(pagePath===undefined||pagePath==='')pagePath=current[0]?.pagePath;
  else if(!pagePath.startsWith('/'))pagePath=current[0]?posix.resolve(posix.dirname(current[0].pagePath),pagePath):null;
  const area=attribute(e,'asp-area')??current[0]?.pageArea??ambient.area??'';
  let targets=actions.filter(a=>a.razorPage&&a.pagePath===pagePath&&a.pageArea===area&&a.verb===verb&&a.handler.toLowerCase()===handler.toLowerCase()&&projectRoot(sources,a.type.file)===(ambient.project??projectRoot(sources,ui.view.file)));
  const routeAmbiguous=targets.some(t=>t.routeReasons?.includes('PAGE_ROUTE_AMBIGUOUS'));
  if(targets.length>1&&targets.every(t=>t.type===targets[0].type&&t.method===targets[0].method)){
    const suitable=targets.filter(t=>[...t.route.matchAll(/\{([^}:]+)(?::[^}]+)?\}/g)].every(m=>attribute(e,'asp-route-'+m[1])!==undefined));
    if(suitable.length)targets=[suitable.sort((a,b)=>b.route.length-a.route.length)[0]];
  }
  if(targets.length!==1)return {verb,route:null,reason:'RAZOR_PAGE_HANDLER_AMBIGUOUS',handlerAmbiguous:targets.length>1};
  const target=routeAmbiguous?{...targets[0],uncertain:true,routeReasons:[...new Set([...(targets[0].routeReasons||[]),'PAGE_ROUTE_AMBIGUOUS'])]}:targets[0];
  const parameters=[...target.route.matchAll(/\{([^}:?]+)(?::[^}?]+)?\??\}/g)].map(m=>m[1]);
  const bindings=Object.fromEntries(parameters.map(p=>[p,attribute(e,'asp-route-'+p)]));
  const bound=parameters.every(p=>bindings[p]!==undefined);
  return {verb,route:target.route,target,reason:reason+'_RAZOR_PAGE',parameterBinding:bound,routeBindings:bindings,dynamic:parameters.length>0&&(!bound||Object.values(bindings).some(v=>v.includes('@')))};
}
