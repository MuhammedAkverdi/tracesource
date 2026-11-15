// Veto reduction requires trusted offline Razor generation and Roslyn binding.
// Unsupported project/reference profiles retain the veto; names never prove exclusion.
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCachedEngineSync as execFileSync, compileWithDotnetSdk, locateDotnetSdk } from '../../csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { canonicalJson, sha256 } from './canonical.js';

const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const toolSource = fileURLToPath(new URL('./RazorRawGuard.cs', import.meta.url));
const profile=JSON.parse(readFileSync(new URL('./razor-raw-profile-net9.json',import.meta.url),'utf8'));
let tool;
const caches = new Map();
const copyScope=scope=>({...scope,profile:scope.profile?JSON.parse(canonicalJson(scope.profile)):null,views:new Map([...scope.views].map(([file,row])=>[file,{...row,reasons:new Set(row.reasons),dependencies:new Set(row.dependencies),layouts:[...row.layouts],partials:[...row.partials],components:[...row.components]}]))});
export function buildRazorRawScope(sources, tagHelperScope, { verify = false } = {}) {
  const views = [...sources.keys()].filter(file=>/\.cshtml$/iu.test(file)).sort(compare);
  if (!views.length) return {identity:sha256('NO_RAZOR_VIEWS'),profile:null,views:new Map()};
  let toolchain,razorCompiler,profileReady=false;
  try {
    toolchain=locateDotnetSdk();
    const dir=posix.join(posix.dirname(toolchain.newtonsoftJson.replace(/\\/gu,'/')),'Sdks/Microsoft.NET.Sdk.Razor/source-generators');
    razorCompiler=posix.join(dir,'Microsoft.CodeAnalysis.Razor.Compiler.dll');
    profileReady=toolchain.sdkVersion===profile.sdkVersion && toolchain.targetFramework===profile.targetFramework &&
      toolchain.aspNetCoreReferencePackVersion===profile.referencePackVersion && profile.assemblies.every(a=>sha256(readFileSync(posix.join(dir,a.file)))===a.sha256);
  } catch { /* Every view retains a veto below. */ }
  const identity = sha256(canonicalJson({verify,profileReady,packageAuthority:tagHelperScope.packageAuthority,
    sources:[...sources].sort(([a],[b])=>compare(a,b)).map(([file,bytes])=>[file,sha256(bytes)])}));
  const cache=caches.get(verify);
  if (cache?.identity === identity) return copyScope(cache.scope);
  const rows = new Map(views.map(file=>[file,{ file, compiled:false, reasons:new Set(), layouts:[], partials:[], components:[], dependencies:new Set() }]));
  for (const file of views) {
    const text=sources.get(file).toString('utf8');
    // User preprocessor directives can hide execution behind #line mappings or
    // build-dependent branches. This profile requires unmodified source maps.
    if (/^\s*#/mu.test(text)) rows.get(file).reasons.add('RAZOR_PREPROCESSOR_UNVERIFIED');
    // The source-span contract is UTF-8 without BOM, with LF / CRLF lines.
    if (text.startsWith('\uFEFF') || /\r(?!\n)|[\u0000\u0085\u2028\u2029]/u.test(text)) rows.get(file).reasons.add('RAZOR_SOURCE_ENCODING_UNVERIFIED');
    if (posix.basename(file)==='_ViewImports.cshtml') {
      const directives=text.replace(/@\*[\s\S]*?\*@/gu,'').split(/\r?\n/u).map(line=>line.trim()).filter(Boolean);
      const allowed=line=>/^@using\s+(?:static\s+)?(?:global::)?[A-Za-z_][A-Za-z0-9_.]*\s*;?$/u.test(line) ||
        /^@model\s+[^{}();@#]+$/u.test(line) || /^@(?:addTagHelper|removeTagHelper|tagHelperPrefix)\s+[^{};@#]+$/u.test(line);
      if (directives.some(line=>!allowed(line))) rows.get(file).reasons.add('RAZOR_IMPORTS_UNVERIFIED');
    }
  }
  const projects = [...tagHelperScope.assemblies.values()].filter(a=>a.project);
  const owner = file => projects.filter(a=>a.project.dir==='.' || file.startsWith(a.project.dir+'/')).sort((a,b)=>b.project.dir.length-a.project.dir.length)[0];
  const groups = new Map();
  for (const file of views) {
    const assembly = owner(file);
    if (assembly?.activationUnknown) rows.get(file).reasons.add('RAZOR_TAG_HELPER_ACTIVATION_UNVERIFIED');
    // Unknown build inputs, missing packages or source generators cannot be closed offline.
    if (!profileReady) { rows.get(file).reasons.add('RAZOR_COMPILER_PROFILE_UNVERIFIED'); continue; }
    if (!assembly || assembly.unknown || !tagHelperScope.frameworkReady) { rows.get(file).reasons.add('RAZOR_SOURCE_CLOSURE_UNVERIFIED'); continue; }
    const project=sources.get(assembly.project.file).toString('utf8');
    if (/<Razor(?:LangVersion|Configuration|Extension|Generate|Compile|EmbeddedResource|TargetAssemblyAttribute)\b/iu.test(project) ||
        [...project.matchAll(/<LangVersion>\s*([^<]+)\s*<\/LangVersion>/gu)].some(m=>!['default','latest','13','13.0'].includes(m[1].trim()))) {
      rows.get(file).reasons.add('RAZOR_PROJECT_PROFILE_UNVERIFIED'); continue;
    }
    if (!groups.has(assembly)) groups.set(assembly,[]);
    groups.get(assembly).push(file);
  }
  for (const [assembly,files] of groups) {
    try {
      const dir=assembly.project.dir;
      const relative=file=>dir==='.'?file:file.slice(dir.length+1);
      const invalidEncoding=[...sources].some(([file,bytes])=>/\.(?:cs|cshtml)$/iu.test(file) && owner(file)===assembly &&
        !Buffer.from(bytes.toString('utf8'),'utf8').equals(bytes));
      if (invalidEncoding) {
        for (const file of files) rows.get(file).reasons.add('RAZOR_SOURCE_ENCODING_UNVERIFIED');
        continue;
      }
      const inputs=[...sources].filter(([file])=>/\.(?:cs|cshtml)$/iu.test(file) && owner(file)===assembly)
        .map(([file,bytes])=>({path:relative(file),text:bytes.toString('utf8')}));
      // Generated view construction / activation is outside the body graph.
      // Extensions to that protocol never inherit the default Razor-page proof.
      const activation=inputs.some(s=>s.path.endsWith('.cshtml') && /@(?:inherits|implements|inject|functions|attribute|code)\b/u.test(s.text));
      if (inputs.reduce((n,s)=>n+s.text.length,0)>32*1024*1024 || files.length>2048) throw new Error('RAZOR_SCOPE_LIMIT');
      const t=toolchain;
      // Loading this file cannot load any customer DLL/analyzer/build target.
      readFileSync(razorCompiler);
      const executable=(tool??=compileWithDotnetSdk(toolSource,{toolchain:t})).executable;
      const output=execFileSync(executable,[],{windowsHide:true,encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024,
        input:Buffer.from(JSON.stringify({verify,sources:inputs,binaries:(assembly.references??[]).filter(b=>!b.metadataOnly),assembly:assembly.project.name,referenceDir:t.aspNetCoreReferenceDir,facadeDir:t.facadeDir,razorCompiler}),'utf8'),stdio:['pipe','pipe','pipe']});
      const result=JSON.parse(output);
      const expected=new Map(files.map(file=>[relative(file),file]));
      if (!Array.isArray(result.views) || result.views.length!==files.length || new Set(result.views.map(r=>r.file)).size!==files.length ||
          result.views.some(r=>!expected.has(r.file) || typeof r.compiled!=='boolean' || ![r.reasons,r.layouts,r.partials,r.components].every(a=>Array.isArray(a)&&a.every(v=>typeof v==='string')) || r.reasons.some(v=>!/^RAZOR_[A-Z_]+$/u.test(v)))) throw new Error('RAZOR_SCOPE_MALFORMED');
      for (const r of result.views) {
        const row=rows.get(expected.get(r.file));
        Object.assign(row,{compiled:r.compiled,layouts:r.layouts,partials:r.partials,components:r.components});
        for (const reason of r.reasons) row.reasons.add(reason);
        if (activation) row.reasons.add('RAZOR_ACTIVATION_UNVERIFIED');
        if (!r.compiled) row.reasons.add('RAZOR_GENERATED_VIEW_MISSING');
      }
    } catch (error) {
      if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error;
      const code=error?.stderr?.toString('utf8')==='RAZOR_INPUT_ENCODING_UNVERIFIED'
        ? 'RAZOR_INPUT_ENCODING_UNVERIFIED' : 'RAZOR_RAW_GUARD_UNAVAILABLE';
      for (const file of files) rows.get(file).reasons.add(code);
    }
  }
  const base = file=>posix.basename(file).replace(/\.cshtml$/iu,'');
  const resolveView = (row,name) => {
    const own=owner(row.file);
    const pool=views.filter(file=>owner(file)===own && !/^_View(?:Imports|Start)$/u.test(base(file)));
    const normalized=name.replace(/^~?\//u,'').replace(/\.cshtml$/iu,'');
    // A conservative set of every applicable convention candidate. No first-match guess.
    const matches=pool.filter(file=>name.includes('/') ?
      file.replace(/\.cshtml$/iu,'')===posix.join(own?.project.dir??'.',normalized) || file.replace(/\.cshtml$/iu,'')===posix.normalize(posix.join(posix.dirname(row.file),normalized)) : base(file)===normalized);
    if (!matches.length || name.includes('\\') || normalized.split('/').includes('..')) row.reasons.add('RAZOR_VIEW_DEPENDENCY_UNRESOLVED');
    for (const file of matches) row.dependencies.add(file);
  };
  for (const row of rows.values()) {
    for (const name of [...row.layouts,...row.partials]) resolveView(row,name);
    for (const name of row.components) {
      const matches=views.filter(file=>owner(file)===owner(row.file) && file.toLowerCase().includes(`/components/${name.toLowerCase()}/`));
      for (const file of matches) row.dependencies.add(file);
      row.reasons.add('RAZOR_VIEW_COMPONENT_UNVERIFIED');
    }
    // Execute all applicable ViewStart files, outer to inner; including partials
    // is conservative. A local Layout=null never erases another possible dependency.
    for (const file of views) if (['_ViewStart','_ViewImports'].includes(base(file)) && owner(file)===owner(row.file) && file!==row.file &&
      (posix.dirname(file)==='.' || row.file.startsWith(posix.dirname(file)+'/'))) row.dependencies.add(file);
    if (views.some(file=>file.toLowerCase()===row.file.toLowerCase() && file!==row.file) ||
        views.some(file=>/^_view(?:start|imports)$/u.test(base(file).toLowerCase()) && !/^_View(?:Start|Imports)$/u.test(base(file)))) row.reasons.add('RAZOR_PATH_AMBIGUOUS');
  }
  let changed=true;
  while (changed) {
    changed=false;
    for (const row of rows.values()) for (const file of row.dependencies) {
      const dependency=rows.get(file);
      const size=row.reasons.size;
      for (const reason of dependency.reasons) row.reasons.add(reason);
      if (dependency.reasons.size) row.reasons.add('RAZOR_DOCUMENT_DEPENDENCY_VETO');
      changed ||= row.reasons.size!==size;
    }
  }
  const scope={identity,profile:profileReady?profile:null,views:rows};
  caches.set(verify,{identity,scope}); return copyScope(scope);
}
