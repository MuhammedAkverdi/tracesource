// Bounded outbound routing proof. Complex templates and unproved ambient values
// fail closed; matching an inbound action alone never proves link generation.
const parameter=/^\{(\w+)(?::([\w:()]+))?(?:=([^{}/?#]+))?(\?)?\}$/;
const actionName=t=>t.method.attributes.find(a=>a.name==='ActionName')?.value||t.method.name;

export function ambientRouteValues(template,page){
 const segments=template.replace(/^~?\/|\/$/g,'').split('/'),path=page.split(/[?#]/)[0].replace(/^\/|\/$/g,'').split('/');
 const values={};
 for(let i=0;i<segments.length;i++){
  const token=parameter.exec(segments[i]);
  if(token){
   if(path[i]===undefined){if(!token[3]&&!token[4])return null;continue;}
   if(/[{}%@]/.test(path[i]))return null;
   values[token[1].toLowerCase()]=path[i];
  }else if(segments[i].toLowerCase()!==path[i]?.toLowerCase())return null;
 }
 return path.length<=segments.length?values:null;
}

export function bindGeneratedRoute(target,explicit,ambient={}){
 const values=Object.fromEntries(Object.entries(explicit).map(([k,v])=>[k.toLowerCase(),v]));
 // Reusing only the same selected route/action avoids inventing ambient values
 // after ASP.NET invalidates them on a controller/action/route change.
 let reuse=ambient.route===target.route&&ambient.controller===target.type.name.replace(/Controller$/,'')&&ambient.action===actionName(target)&&
  (ambient.area||'').toLowerCase()===(target.area||'').toLowerCase();
 const bindings={},parts=[];let parameterBinding=false,omitted=false,dynamic=false;
 for(const segment of target.route.replace(/^~?\/|\/$/g,'').split('/')){
  const token=parameter.exec(segment);
  if(!token){if(omitted||/[{}?#@]/.test(segment))return null;parts.push(segment);continue;}
  if(token[2]&&!['int','long','guid'].includes(token[2]))return null;
  const [,name,,fallback,optional]=token,key=name.toLowerCase();
  // A changed explicit parameter invalidates ambient values to its right.
  if(Object.hasOwn(values,key)&&values[key]!==ambient.values?.[key])reuse=false;
  let value=Object.hasOwn(values,key)?values[key]:reuse?ambient.values?.[key]:undefined;
  if(value===undefined)value=fallback;
  if(value===undefined||value===''){
   if(optional){omitted=true;continue;}
   return null;
  }
  if(omitted||typeof value!=='string')return null;
  if(value.includes('@')){
   if(!/^@[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(value))return null;
   parts.push('{'+name+'}');
   dynamic=true;
  }else{
   if(/[\/\\{}\r\n]/.test(value))return null;
   parts.push(encodeURIComponent(value));
  }
  bindings[name]=value;parameterBinding=true;
 }
 return {generatedUrl:'/'+parts.join('/'),routeBindings:bindings,parameterBinding,dynamic};
}
