// Bounded Razor helper syntax. Unsupported overloads and expressions stay unresolved.
import {projectRoot,createProjectRootLookup} from './confidence-conventions.js';
import {posix} from 'node:path';
import {bindGeneratedRoute} from './confidence-route-generation.js';
export function helperContext(file,text,sources){
 const rootOf=createProjectRootLookup(sources),project=rootOf(file);
 return [...sources].filter(([f])=>posix.basename(f)==='_ViewImports.cshtml'&&rootOf(f)===project&&(posix.dirname(f)==='.'||file.startsWith(posix.dirname(f)+'/'))).map(([,t])=>t).concat(text).join('\n');
}
export function balancedEnd(text,start){
 const pairs={'(':')','{':'}','[':']'},stack=[pairs[text[start]]];
 if(!stack[0])return -1;
 for(let i=start+1;i<text.length;i++){
  const c=text[i];
  if(c==='"'||c==="'"){
   const quote=c;let closed=false;
   for(i++;i<text.length;i++){if(text[i]==='\\'){i++;continue;}if(text[i]===quote){closed=true;break;}}
   if(!closed)return -1;continue;
  }
  if(text.startsWith('//',i)||text.startsWith('/*',i)||text.startsWith('@*',i))return -1;
  if(pairs[c])stack.push(pairs[c]);
  else if(')}]'.includes(c)){if(stack.pop()!==c)return -1;if(!stack.length)return i+1;}
 }
 return -1;
}
function argumentsOf(text){
 const result=[];let start=0;
 for(let i=0;i<text.length;i++){
  if('({['.includes(text[i])){const end=balancedEnd(text,i);if(end<0)return null;i=end-1;}
  else if(text[i]==='"'){const m=/^"[^"\\\r\n]*"/.exec(text.slice(i));if(!m)return null;i+=m[0].length-1;}
  else if(text[i]===','){result.push(text.slice(start,i).trim());start=i+1;}
 }
 result.push(text.slice(start).trim());return result;
}
const literal=text=>/^"[^"\\\r\n]*"$/.test(text||'')?text.slice(1,-1):null;
export function routeObject(text){
 const match=/^new\s*\{([\s\S]*)\}$/.exec(text||'');if(!match)return null;
 const fields=argumentsOf(match[1]);if(!fields)return null;const result={};
 for(const field of fields){if(!field.trim())continue;const m=/^(@?[A-Za-z_]\w*)\s*=\s*(.+)$/.exec(field);if(!m)return null;
  const key=m[1].replace(/^@/,'');if(Object.hasOwn(result,key))return null;
  const rhs=m[2].trim();
  const value=literal(rhs)??(/^(?:-?\d+|true|false)$/.test(rhs)?rhs:/^(?:Model|[a-zA-Z_]\w*)\.[a-zA-Z_]\w*(?:\.\w+)*$/.test(rhs)?'@'+rhs:null);
  if(value===null)return null;result[key]=value;
 }return result;
}
const object=routeObject;
export function helperCall(text,name){
 const start=text.indexOf('(');if(start<0||text.slice(0,start).trim()!==name||balancedEnd(text,start)!==text.length)return null;
 return argumentsOf(text.slice(start+1,-1));
}
export function helperUnshadowed(text,types,name){
 const methods=name==='Scripts'?['Render']:name==='Url'?['Action']:name==='Html'?['BeginForm','Action','RenderAction','Raw']:['BeginForm'];
 return !types.some(t=>t.name===name||t.properties?.some(p=>p.name===name)||t.methods?.some(m=>methods.includes(m.name)))&&!new RegExp('(?:@(?:inherits|functions|code)\\b|@inject\\s+[^\\r\\n;]*\\b'+name+'\\b|\\b(?:var|dynamic|object)\\s+'+name+'\\b|\\b'+name+'\\s*=)').test(text);
}
export function legacyMvcProject(sources,file){
 const root=projectRoot(sources,file);
 const projects=[...sources].filter(([f])=>f.endsWith('.csproj')&&posix.dirname(f)===root);
 if(projects.length!==1)return false;
 const xml=projects[0][1].replace(/<!--[\s\S]*?-->/g,'');
 return !/Microsoft\.NET\.Sdk\.Web|<TargetFrameworks\b|\bCondition\s*=/.test(xml)&&
  (/<TargetFramework>\s*net4\d{1,2}\s*<\/TargetFramework>/.test(xml)||/<TargetFrameworkVersion>\s*v4\.\d(?:\.\d)?\s*<\/TargetFrameworkVersion>/.test(xml))&&
  /<(?:Reference|PackageReference)\b[^>]*\bInclude\s*=\s*["'](?:System\.Web\.Mvc(?:,[^"']*)?|Microsoft\.AspNet\.Mvc)["']/.test(xml);
}
export function actionLinks(text,excluded,types,context=text){
 const result=[];
 if(!helperUnshadowed(context,types,'Html')||types.some(t=>t.methods?.some(m=>m.name==='ActionLink')))return result;
 for(const m of text.matchAll(/@Html\.ActionLink\s*\(/g)){
  if(excluded.some(([a,b])=>m.index>=a&&m.index<b))continue;
  const end=balancedEnd(text,text.indexOf('(',m.index));if(end<0)continue;
  const args=helperCall(text.slice(m.index+1,end),'Html.ActionLink');
  if(!args||args.length!==5||literal(args[0])===null||args[3]!=='null')continue;
  const action=literal(args[1]),controller=literal(args[2]),attrs=object(args[4]);
  if(!action||!controller||!attrs||Object.values(attrs).some(v=>v.includes('@'))||Object.keys(attrs).some(k=>!['id','class','title'].includes(k)))continue;
  result.push({offset:m.index,tagEnd:end,line:text.slice(0,m.index).split('\n').length,tagLower:'a',tag:'a',legacyActionLink:true,selfClosing:true,
   attributes:Object.entries({...attrs,'asp-controller':controller,'asp-action':action}).map(([name,value])=>({name,value}))});
 }
 return result;
}
export function legacyForms(text,excluded,types,context=text,{mvc5=false,coreMvc=false}={}){
 const result=[];
 for(const m of text.matchAll(/@using\s*\(\s*(Html|Ajax)\.BeginForm\s*\(/g)){
  if(!mvc5&&(m[1]==='Ajax'||!coreMvc))continue;
  if(excluded.some(([a,b])=>m.index>=a&&m.index<b)||!helperUnshadowed(context,types,m[1]))continue;
  const open=text.indexOf('(',m.index),close=balancedEnd(text,open);if(close<0)continue;
  const args=helperCall(text.slice(open+1,close-1).trim(),m[1]+'.BeginForm');if(!args||args.length!==4)continue;
  const action=literal(args[0]),controller=literal(args[1]),attrs=object(args[3]);
  let verb=m[1]==='Html'?/^FormMethod\.(Get|Post)$/.exec(args[2])?.[1].toUpperCase():null;
  if(m[1]==='Ajax')verb=/^new\s+AjaxOptions\s*\{\s*HttpMethod\s*=\s*"(GET|POST)"(?:\s*,\s*UpdateTargetId\s*=\s*"[\w-]+")?\s*\}$/.exec(args[2])?.[1];
  if(!action||!controller||!attrs||!verb||Object.values(attrs).some(v=>v.includes('@'))||Object.keys(attrs).some(k=>!['id','class'].includes(k)))continue;
  const brace=close+(/^\s*/.exec(text.slice(close))[0].length);if(text[brace]!=='{')continue;
  const end=balancedEnd(text,brace);if(end<0||result.some(r=>m.index<r.end))continue;
  result.push({offset:m.index,end,line:text.slice(0,m.index).split('\n').length,tagLower:'form',tag:'form',legacyForm:true,ajax:m[1]==='Ajax',
   attributes:Object.entries({...attrs,method:verb.toLowerCase(),'asp-controller':controller,'asp-action':action}).map(([name,value])=>({name,value}))});
 }
 return result;
}
function normalizeUrlActionInput(raw){
 if(!raw)return null;
 const m=/^@(?:\(\s*)?(?:Html\.Raw\s*\(\s*)?(Url\.Action\s*\()/.exec(raw);
 if(!m)return null;
 const callStart=raw.indexOf('Url.Action');
 const open=raw.indexOf('(',callStart);
 let end=balancedEnd(raw,open);
 if(end<0)return null;
 const callText='@'+raw.slice(callStart,end);
 if(/Html\.Raw\s*\(/.test(m[0])){
  const closeRaw=/^\s*\)/.exec(raw.slice(end));if(!closeRaw)return null;
  end+=closeRaw[0].length;
 }
 if(/^@\(/.test(m[0])){
  const closeParen=/^\s*\)/.exec(raw.slice(end));if(!closeParen)return null;
  end+=closeParen[0].length;
 }
 const rest=raw.slice(end);
 if(rest&&!rest.startsWith('?'))return null;
 return {callText,querySuffix:rest};
}
export function urlActionEndpoint(raw,verb,ui,actions,sources,ambient){
 const normalized=normalizeUrlActionInput(raw);
 if(!normalized)return /^@(?:\(\s*)?(?:Html\.Raw\s*\(\s*)?Url\.Action\b/.test(raw||'')?{verb,route:null,reason:'URL_ACTION_UNVERIFIED'}:null;
 const args=helperCall(normalized.callText.slice(1),'Url.Action');
 if(/Html\.Raw\s*\(/.test(raw)&&!helperUnshadowed(helperContext(ui.view.file,ui.view.text,sources),ui.routeContext?.types||actions.map(a=>a.type),'Html'))return {verb,route:null,reason:'URL_ACTION_UNVERIFIED'};
 if(!args||![1,2,3].includes(args.length)||!helperUnshadowed(helperContext(ui.view.file,ui.view.text,sources),ui.routeContext?.types||actions.map(a=>a.type),'Url'))return {verb,route:null,reason:'URL_ACTION_UNVERIFIED'};
 const stripLabel=(arg,label)=>new RegExp('^'+label+'\\s*:\\s*([\\s\\S]+)$').exec(arg||'')?.[1]?.trim()??arg;
 let action=literal(stripLabel(args[0],'action')),controller=ambient.controller,values={};
 if(args.length===2){
  const second=args[1];
  const asObj=/^values\s*:/.test(second)?object(stripLabel(second,'values')):!/^controller\s*:/.test(second)?object(second):null;
  if(asObj)values=asObj;
  else controller=literal(stripLabel(second,'controller'));
 }else if(args.length===3){
  const ctrlArg=stripLabel(args[1],'controller'),valArg=stripLabel(args[2],'values');
  controller=ctrlArg==='null'?ambient.controller:literal(ctrlArg);
  values=valArg==='null'?{}:object(valArg);
 }
 // Reserved route values can change endpoint selection. Keep this overload
 // unresolved until its precedence against explicit/ambient values is proven.
 if(values&&Object.keys(values).some(k=>['controller','action'].includes(k.toLowerCase())))return {verb,route:null,reason:'URL_ACTION_UNVERIFIED'};
 const areaKey=values?Object.keys(values).find(k=>k.toLowerCase()==='area'):undefined;
 const explicitArea=areaKey!==undefined?values[areaKey]:undefined;
 if(!action||!controller||!values||explicitArea!==undefined&&explicitArea.includes('@'))return {verb,route:null,reason:'URL_ACTION_UNVERIFIED'};
 const area=explicitArea??ambient.area;
 const matchesControllerAction=a=>projectRoot(sources,a.type.file)===ambient.project&&a.type.name.toLowerCase()===(controller+'Controller').toLowerCase()&&(a.method.attributes.find(x=>x.name==='ActionName')?.value||a.method.name).toLowerCase()===action.toLowerCase()&&a.verb===verb;
 let targets=actions.filter(a=>matchesControllerAction(a)&&area!==null&&(a.area||'').toLowerCase()===area?.toLowerCase());
 const parameters=a=>[...a.route.matchAll(/\{(\w+)(?::[^}=?]+)?(?:=[^}?]+)?\??\}/g)].map(m=>m[1]);
 targets=targets.filter(a=>bindGeneratedRoute(a,values,ambient));
 if(targets.some(a=>!a.conventional))targets=targets.filter(a=>!a.conventional);
 if(targets.length>1&&targets.every(a=>a.type===targets[0].type&&a.method===targets[0].method)){
  const count=Math.max(...targets.map(a=>parameters(a).length));targets=targets.filter(a=>parameters(a).length===count);
  if(targets.length>1&&targets.every(a=>a.conventional&&a.registration===targets[0].registration)){
   targets=[targets.sort((a,b)=>b.route.length-a.route.length)[0]];
  }
 }
 if(targets.length!==1)return {verb,route:null,reason:'URL_ACTION_ROUTE_AMBIGUOUS'};
 const target=targets[0];
 const generated=bindGeneratedRoute(target,values,ambient);
 const boundKeys=new Set(Object.keys(generated.routeBindings).map(k=>k.toLowerCase()));
 if(Object.entries(values).some(([k,v])=>k.toLowerCase()!=='area'&&v.includes('@')&&!boundKeys.has(k.toLowerCase())))return {verb,route:null,reason:'URL_ACTION_UNVERIFIED'};
 return {verb,route:target.route,target,...generated,dynamic:Object.values(generated.routeBindings).some(v=>v.includes('@')),queryOnlyDynamic:Boolean(normalized.querySuffix?.includes('{dynamic}')),reason:'RAZOR_URL_ACTION'};
}
