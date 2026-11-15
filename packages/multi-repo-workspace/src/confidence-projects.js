import { posix } from 'node:path';

// Only declared, unambiguous source project edges expose source types.
// Template lookup can additionally restrict this closure to compiled Razor.
export function sourceProjectClosure(sources,{razorOnly=false,assemblyReferences=false}={}){
 const projects=[...sources].filter(([f])=>f.endsWith('.csproj')).map(([file,raw])=>{
  const text=raw.replace(/<!--[\s\S]*?-->/g,'');
  return {file,root:posix.dirname(file),text,name:/<AssemblyName>\s*([^<>]+)\s*<\/AssemblyName>/.exec(text)?.[1].trim()||posix.basename(file,'.csproj'),
   supported:!/<(?:\w+:)?(?:Import|Choose)\b|\bCondition\s*=/.test(text),
   razor:/\bSdk\s*=\s*["']Microsoft\.NET\.Sdk\.Razor["']/.test(text)&&/<AddRazorSupportForMvc>\s*true\s*<\/AddRazorSupportForMvc>/.test(text)&&!/<(?:RazorCompileOnBuild|EnableDefaultRazorGenerateItems)>\s*false\s*</.test(text)};
 });
 for(const p of projects)if(projects.filter(other=>other.root===p.root).length!==1)p.supported=false;
 const edges=new Map(projects.map(p=>[p.root,[]]));
 for(const p of projects)if(p.supported){
  for(const m of p.text.matchAll(/<ProjectReference\b[^>]*\bInclude\s*=\s*["']([^"']+)["']/g)){
   if(m[1].includes('$')||/^(?:[A-Za-z]:|[\\/])/.test(m[1]))continue;
   const path=posix.normalize(posix.join(p.root,m[1].replace(/\\/g,'/'))),targets=projects.filter(t=>t.file===path);
   if(targets.length===1&&targets[0].supported)edges.get(p.root).push(targets[0]);
  }
  if(assemblyReferences)for(const m of p.text.matchAll(/<Reference\b[^>]*\bInclude\s*=\s*["']([^"',]+)(?:,[^"']*)?["']/g)){
   const targets=projects.filter(t=>t.name===m[1]);
   if(targets.length===1&&targets[0].supported)edges.get(p.root).push(targets[0]);
  }
 }
 return root=>{
  const reachable=new Set(),visited=new Set([root]);
  function visit(from){for(const target of edges.get(from)||[]){if(visited.has(target.root))continue;visited.add(target.root);if(!razorOnly||target.razor)reachable.add(target.root);visit(target.root);}}
  visit(root);return reachable;
 };
}

// Template lookup still requires Razor compilation; C# type lookup does not.
export const razorProjectClosure=sources=>sourceProjectClosure(sources,{razorOnly:true,assemblyReferences:true});

// Razor generates a vc: tag helper only for an imported component assembly.
// Keep unsupported import patterns closed; an HTML tag name alone is no proof.
// Calls nested inside View(await client.Read()) produce its model, not a
// second component result. Only a containing Roslyn source span can exclude one.
export function componentResultCalls(method) {
 const calls=method.calls.filter(c=>c.returnsResult);
 const bounds=c=>{
  if(!Number.isInteger(c.line)||!Number.isInteger(c.column)||!Number.isInteger(c.spanLength)||typeof c.expression!=='string'||c.expression.length!==c.spanLength)return null;
  const lines=c.expression.split('\n');
  return {line:c.line,column:c.column,endLine:c.line+lines.length-1,endColumn:lines.length===1?c.column+c.spanLength:lines.at(-1).length};
 };
 return calls.filter(c=>!calls.some(parent=>{
  if(parent===c||parent.spanLength<=c.spanLength)return false;
  const p=bounds(parent),child=bounds(c);if(!p||!child)return false;
  return (p.line<child.line||p.line===child.line&&p.column<=child.column)&&
   (p.endLine>child.endLine||p.endLine===child.endLine&&p.endColumn>=child.endColumn);
 }));
}

// A narrow source recipe for Core 8 generated component tags. The versioned
// HTML-helper table is Core 9; unknown activation/dependencies still fail closed.
export function sourceComponentActivation(sources, file) {
 const projects=[...sources].filter(([f])=>f.endsWith('.csproj')&&(posix.dirname(f)==='.'||file.startsWith(posix.dirname(f)+'/'))).sort(([a],[b])=>b.length-a.length);
 if(!projects.length)return false;
 const [project,xml]=projects[0],root=posix.dirname(project);
 if(!/Sdk\s*=\s*["']Microsoft\.NET\.Sdk\.Web["']/.test(xml)||!/<TargetFramework>\s*net8\.0\s*<\/TargetFramework>/.test(xml)||
  /<(?:Import|Reference|ProjectReference|Choose)\b|\bCondition\s*=|\$\(/.test(xml))return false;
 for(const m of xml.matchAll(/<PackageReference\b[^>]*>/g)){
  const name=/\bInclude\s*=\s*["'](Refit(?:\.HttpClientFactory)?|Microsoft\.EntityFrameworkCore(?:\.(?:InMemory|Relational|SqlServer))?)["']/.exec(m[0])?.[1];
  const version=/\bVersion\s*=\s*["'](\d+)\.\d+\.\d+["']/.exec(m[0])?.[1];
  if(!name||version!==(name.startsWith('Refit')?'7':'8'))return false;
 }
 for(const [path,text]of sources){
  if(/(?:^|\/)Directory\.(?:Build|Packages)\.(?:props|targets)$/.test(path))return false;
  if(path.endsWith('.cs')&&(root==='.'||path.startsWith(root+'/'))&&/\b(?:ITagHelperActivator|ITagHelperFactory|IViewComponentActivator|IViewComponentFactory|IViewComponentSelector|AddTagHelpersAsServices|AddViewComponentsAsServices)\b/.test(text))return false;
 }
 return true;
}

export function componentTagReferences(sources, types, file, active, dependencies) {
 if (active.unknown || !active.defaultActivation) return [];
 const projects=[...sources].filter(([f])=>f.endsWith('.csproj'));
 const owner=path=>projects.filter(([f])=>posix.dirname(f)==='.'||path.startsWith(posix.dirname(f)+'/')).sort(([a],[b])=>b.length-a.length)[0];
 const current=owner(file);if(!current)return [];
 const roots=new Set([posix.dirname(current[0]),...dependencies(posix.dirname(current[0]))]);
 const imports=[...sources].filter(([f])=>posix.basename(f)==='_ViewImports.cshtml'&&f!==file&&(posix.dirname(f)==='.'||file.startsWith(posix.dirname(f)+'/'))).sort(([a],[b])=>a.split('/').length-b.split('/').length||(a<b?-1:a>b?1:0));
 const directives=[];let prefix='';
 for(const [,raw]of [...imports,[file,sources.get(file)]]){
  const text=raw.replace(/@\*[\s\S]*?\*@/g,m=>m.replace(/[^\r\n]/g,' '));
  for(const line of text.split(/\r?\n/)){
   if(!/^\s*(?:$|@(?:using\s+[\w.]+|model\s|inherits\s|inject\s|namespace\s|page(?:\s|$)|attribute\s|implements\s|addTagHelper\b|removeTagHelper\b|tagHelperPrefix\b))/.test(line))break;
   const directive=/^\s*@(addTagHelper|removeTagHelper|tagHelperPrefix)\s+(.+?)\s*$/.exec(line);
   if(!directive)continue;
   const value=directive[2].replace(/^"([^"]*)"$|^'([^']*)'$/g,(_,a,b)=>a??b);
   if(directive[1]==='tagHelperPrefix'){prefix=value;continue;}
   const pair=/^(\*|[\w.]+\*?)\s*,\s*([\w.-]+)$/.exec(value);if(!pair)return [];
   directives.push({kind:directive[1],pattern:pair[1],assembly:pair[2]});
  }
 }
 const candidates=types.filter(t=>!t.metadataOnly&&!t.isAbstract&&!t.syntaxErrors&&!t.preprocessorUncertain&&
  !t.attributes.some(a=>a.name==='NonViewComponent')&&(t.name.endsWith('ViewComponent')||t.bases?.some(b=>/(?:^|\.)ViewComponent$/.test(b)))&&
  owner(t.file)&&roots.has(posix.dirname(owner(t.file)[0])));
 const componentName=type=>(type.attributes.find(a=>a.name==='ViewComponent')?.named?.Name||type.attributes.find(a=>a.name==='ViewComponent')?.value||type.name.replace(/ViewComponent$/,'')).split('.').at(-1);
 const imported=candidates.filter(type=>{
  const project=owner(type.file);if(!project||!roots.has(posix.dirname(project[0])))return false;
  const assembly=/<AssemblyName>\s*([^<>]+)\s*<\/AssemblyName>/.exec(project[1])?.[1].trim()||posix.basename(project[0],'.csproj');
  let isEnabled=false;
  for(const d of directives){
   if(d.assembly.toLowerCase()!==assembly.toLowerCase())continue;
   if(d.pattern==='*'||d.pattern===type.qualifiedName||d.pattern.endsWith('*')&&type.qualifiedName.startsWith(d.pattern.slice(0,-1)))isEnabled=d.kind==='addTagHelper';
  }
  return isEnabled;
 });
 const result=[];
 for(const type of imported){
  const name=componentName(type);
  const unique=imported.filter(t=>componentName(t).toLowerCase()===name.toLowerCase()).length===1;
  const invoke=type.methods.filter(m=>m.publicAction&&['Invoke','InvokeAsync'].includes(m.name));
  const returns=invoke.length===1?componentResultCalls(invoke[0]):[];
  const selectionVerified=unique&&returns.length>0&&!type.methods.some(m=>m.name==='View')&&returns.every(c=>c.name==='View'&&(!c.receiver||c.receiver==='this')&&(c.argumentCount===0||c.arguments[0]==='Default'||c.argumentNames?.[0]==='model'||c.argumentCount===1&&c.arguments[0]===null&&c.argumentTypes?.[0]&&!['string','System.String','dynamic'].includes(c.argumentTypes[0].replace(/\?$/,''))));
  const tag=prefix+'vc:'+name.replace(/([A-Z]+)([A-Z][a-z])/g,'$1-$2').replace(/([a-z0-9])([A-Z])/g,'$1-$2').toLowerCase();
  if(!result.some(r=>r.tag===tag))result.push({name,tag,selectionVerified});
 }
 return result;
}
