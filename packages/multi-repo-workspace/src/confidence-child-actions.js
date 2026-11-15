import {balancedEnd,helperCall,helperUnshadowed,helperContext,routeObject} from './confidence-legacy.js';
import {controllerArea,projectRoot} from './confidence-conventions.js';

const literal=s=>/^"[\w]*"$/.test(s||'')?s.slice(1,-1):null;
export function childSelectorMatches(call,selector,ambient){
 if(call.text===selector)return true;
 const helper=/^@?(Html\.(?:Action|RenderAction))\s*\(/.exec(selector)?.[1];
 const args=helper&&helperCall(selector.replace(/^@/,''),helper);
 if(!args||args.length<1||args.length>3||!call.descriptor||call.descriptor.helper!==helper)return false;
 const action=literal(args[0]);let controller=literal(args[1]),values={};
 if(args.length===2&&controller===null)values=routeObject(args[1]);
 if(args.length===3)values=routeObject(args[2]);
 if(!action||!values||Object.hasOwn(values,'action')||controller!==null&&values.controller!==undefined&&values.controller!==controller)return false;
 controller=controller??values.controller??ambient.controller;
 const area=values.area??ambient.area;
 if(typeof controller!=='string'||typeof area!=='string')return false;
 return action.toLowerCase()===call.descriptor.action.toLowerCase()&&controller.toLowerCase()===call.descriptor.controller.toLowerCase()&&
  area.toLowerCase()===call.descriptor.area.toLowerCase()&&Object.entries(values).every(([key,value])=>['area','controller'].includes(key)||call.descriptor.values[key]===value);
}
function codeMask(text){
 const chars=text.split(''),ranges=[];
 for(const block of text.matchAll(/(?<!@)@\{/g)){
  let depth=1,i=block.index+2;
  for(;i<text.length&&depth;i++){
   let end=-1;
   if(text.startsWith('//',i)){end=text.indexOf('\n',i);if(end<0)end=text.length;}
   else if(text.startsWith('/*',i)){const close=text.indexOf('*/',i+2);end=close<0?text.length:close+2;}
   else if(text[i]==='"'||text.startsWith('@"',i)||text[i]==="'"){
    const verbatim=text.startsWith('@"',i),quote=verbatim?'"':text[i];
    const raw=/^"{3,}/.exec(text.slice(i));
    if(raw){const close=text.indexOf(raw[0],i+raw[0].length);end=close<0?text.length:close+raw[0].length;}
    else {let j=i+(verbatim?2:1);for(;j<text.length;j++){if(!verbatim&&text[j]==='\\'){j++;continue;}if(text[j]===quote){if(verbatim&&text[j+1]==='"'){j++;continue;}break;}}end=Math.min(text.length,j+1);}
   }
   if(end>=0){for(let j=i;j<end;j++)if(chars[j]!=='\n'&&chars[j]!=='\r')chars[j]=' ';i=end-1;continue;}
   if(text[i]==='{')depth++;else if(text[i]==='}')depth--;
  }
  ranges.push([block.index,i]);
 }
 return {text:chars.join(''),ranges};
}
// MVC5 child actions use route values rather than an HTTP endpoint. Never borrow
// this framework meaning for a Core helper, custom helper or dynamic route name.
export function childActionCalls(view,ambient,types,sources,catalog){
 const calls=[];
 const masked=view.text.replace(/@\*[\s\S]*?\*@|<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi,s=>s.replace(/[^\r\n]/g,' '));
 const code=codeMask(masked);
 for(const match of code.text.matchAll(/(?<!@)@Html\.(Action|RenderAction)\s*\(|(?<![\w.@])Html\.(RenderAction)\s*\(/g)){
  const start=match.index,open=masked.indexOf('(',start),end=balancedEnd(masked,open);
  if(match[2]){
   const range=code.ranges.find(([a,b])=>start>a&&start<b);
   if(!range||/=>|\b(?:delegate|return|throw)\b/.test(code.text.slice(range[0],start)))continue;
  }
  const helper='Html.'+(match[1]||match[2]),text=end<0?'':view.text.slice(start,end),args=end<0?null:helperCall(text.replace(/^@/,''),helper);
  const call={text,at:start,end,target:null,views:[],proven:false};calls.push(call);
  if(!args||args.length<1||args.length>3)continue;
  const action=literal(args[0]);let controller=literal(args[1]),values={};
  if(args.length===2&&controller===null)values=routeObject(args[1]);
  if(args.length===3)values=routeObject(args[2]);
  if(!action||!values||Object.hasOwn(values,'action'))continue;
  if(controller!==null&&values.controller!==undefined&&values.controller!==controller)continue;
  controller=controller??values.controller??ambient.controller;
  const area=values.area??ambient.area;
  if(!/^[\w]+$/.test(controller||'')||area===null||area===undefined||!/^\w*$/.test(area))continue;
  call.descriptor={helper,action,controller,area,values};
  const scopedArea=t=>/(?:^|\/)Areas\/[^/]+\/Controllers\//.test(t.file)?t.mvc5AreaName:controllerArea(t,types);
  const owners=types.filter(t=>projectRoot(sources,t.file)===ambient.project&&t.name.toLowerCase()===(controller+'Controller').toLowerCase()&&
    (scopedArea(t)??null)?.toLowerCase()===area.toLowerCase()&&!t.isAbstract);
  const targets=owners.flatMap(type=>type.methods.filter(m=>m.publicAction&&!m.genericArity&&
    (m.attributes.find(a=>a.name==='ActionName')?.value||m.name).toLowerCase()===action.toLowerCase()&&
    !m.attributes.some(a=>['NonAction','HttpPost','HttpPut','HttpDelete','HttpPatch'].includes(a.name))).map(method=>({type,method,area,verb:'GET'})));
  if(targets.length!==1)continue;
  call.target=targets[0];
  const {type,method}=call.target;
  // Source framework identity survives an unavailable .NET Framework reference pack.
  const projectFiles=[...sources].filter(([f])=>f.endsWith('.csproj')&&projectRoot(sources,type.file)===(f.includes('/')?f.slice(0,f.lastIndexOf('/')):'.'));
  const legacy=projectFiles.length===1&&/<TargetFramework(?:Version)?>\s*(?:net4\d{1,2}|v4\.[\d.]+)\s*</.test(projectFiles[0][1]);
  const mvc=type.bases.some(b=>b==='System.Web.Mvc.Controller'||b==='Controller'&&type.usings.includes('System.Web.Mvc'))&&
    !type.usings.includes('Microsoft.AspNetCore.Mvc')&&!type.aliases.length&&!types.some(t=>t.name==='Controller');
  const conditional=/@(?:if|switch|for|foreach|while|try)\b/.test(masked)||/\b(?:if|switch|for|foreach|while)\s*\(/.test(masked.slice(0,start));
  const attributes=method.attributes.every(a=>['ChildActionOnly','ActionName','HttpGet'].includes(a.name))&&type.attributes.length===0;
  call.proven=legacy&&mvc&&attributes&&type.mvc5ChildActivationProven&&!catalog.customControllerActivation&&!type.syntaxErrors&&!type.preprocessorUncertain&&
    ![...sources].some(([file,text])=>file.endsWith('.cs')&&/\busing\s+Controller\s*=/.test(text))&&
    !conditional&&helperUnshadowed(helperContext(view.file,view.text,sources),types,'Html')&&
    !types.some(t=>t.methods.some(m=>['OnActionExecuting','OnActionExecuted','OnResultExecuting','OnResultExecuted'].includes(m.name))||/^(?:ChildActionOnly|ActionName|HttpGet)(?:Attribute)?$/.test(t.name));
 }
 return calls;
}
