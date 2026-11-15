// Static upper set of Razor tag-helper targets. No customer build or code runs.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { posix } from 'node:path';
import { runCachedEngineSync as execFileSync, compileWithDotnetSdk, locateDotnetSdk } from '../../csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { sha256, canonicalJson } from './canonical.js';

const BUILTIN = 'Microsoft.AspNetCore.Mvc.TagHelpers';
const RAW = /\b(?:HtmlString|MvcHtmlString|IHtmlContent|IHtmlString|HtmlContentBuilder|IHtmlContentBuilder|HtmlFormattableString|TagBuilder|TagHelper|ITagHelper|ITagHelperComponent|TagHelperComponent|HtmlTextWriter|ContentResult|IHtmlLocalizer|IViewLocalizer|HtmlLocalizer|ViewLocalizer|LocalizedHtmlString)\b|\bResponse\s*\.\s*(?:Write|WriteAsync|Output|OutputStream|Filter|Body)\b|text\/html/u;
const table = JSON.parse(readFileSync(new URL('./aspnetcore-taghelpers-net9.json', import.meta.url), 'utf8'));
const toolSource = fileURLToPath(new URL('./TagHelperCatalog.cs', import.meta.url));
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
let tool = null;
let cache = null; // One snapshot only; never evict evidence inside a returned index.

export function runTagHelperCatalog(sources, framework = false, conventions = null, binaries = []) {
  const toolchain = locateDotnetSdk();
  if (!toolchain.aspNetCoreReferenceDir) throw new Error('TAG_HELPER_REFERENCE_PACK_UNAVAILABLE');
  const compiled = tool ??= compileWithDotnetSdk(toolSource, { toolchain });
  const output = execFileSync(compiled.executable, [], { windowsHide: true, encoding: 'utf8', timeout: 120000,
    maxBuffer: 64 * 1024 * 1024, input: Buffer.from(JSON.stringify({ sources, binaries, framework, referenceDir: toolchain.aspNetCoreReferenceDir, facadeDir: toolchain.facadeDir,
      conventions, razorCompiler: conventions ? posix.join(posix.dirname(toolchain.newtonsoftJson.replace(/\\/gu,'/')),'Sdks/Microsoft.NET.Sdk.Razor/source-generators/Microsoft.CodeAnalysis.Razor.Compiler.dll') : null }),'utf8'),
    stdio: ['pipe', 'pipe', 'pipe'] });
  return { result: JSON.parse(output), toolchain };
}

export function referenceProfile(toolchain) {
  return { targetFramework: toolchain.targetFramework, referencePackVersion: toolchain.aspNetCoreReferencePackVersion,
    assemblies: ['Microsoft.AspNetCore.Mvc.TagHelpers.dll', 'Microsoft.AspNetCore.Razor.dll'].map(file => ({ file,
      sha256: sha256(readFileSync(posix.join(toolchain.aspNetCoreReferenceDir.replace(/\\/gu, '/'), file))) })) };
}

function projectCatalog(sources, packageAuthority) {
  const projects = [...sources].filter(([file]) => /\.csproj$/iu.test(file)).map(([file, bytes]) => {
    let text = bytes.toString('utf8').replace(/<!--[\s\S]*?-->/gu, '');
    const plan = packageAuthority?.projects.find(p => p.project === file);
    const packageReady = packageAuthority?.schemaVersion === 'trace.a3.package-metadata/1' &&
      /^[a-f0-9]{64}$/u.test(packageAuthority.closureSha256) && plan?.verified === true && plan.generationStatus === 'VERIFIED' &&
      plan.projectSha256 === sha256(bytes) && /^[a-f0-9]{64}$/u.test(plan.assetsSha256 ?? '');
    if (packageReady) text = text.replace(/<PackageReference\b[^>]*(?:\/>|>[\s\S]*?<\/PackageReference>)/gu, '');
    const name = /<AssemblyName>\s*([A-Za-z_][\w.-]*)\s*<\/AssemblyName>/u.exec(text)?.[1] ?? posix.basename(file, '.csproj');
    // Includes/generation/evaluated assembly names can add unseen helper types.
    const uncertain = plan?.generationStatus === 'UNVERIFIED' ||
      !/^\s*<Project\s+Sdk="Microsoft\.NET\.Sdk(?:\.Web|\.Razor)?"/u.test(text) || !/<\/Project>\s*$/u.test(text) ||
      [...text.matchAll(/<AssemblyName\b/gu)].length > 1 ||
      /<Compile\b(?![^>]*\bRemove\s*=)|<(?:Import|Target|Analyzer|RazorGenerate|PackageReference)\b|<Link\b|<AssemblyName\b[^>]+>|<AssemblyName>[^<]*\$|<EnableDefaultCompileItems>\s*false/iu.test(text);
    return { file, dir: posix.dirname(file), name, uncertain, packageReady, packagePlan: plan };
  });
  const owner = file => projects.filter(p => p.dir === '.' || file.startsWith(p.dir + '/')).sort((a, b) => b.dir.length - a.dir.length)[0];
  const assemblies = new Map();
  for (const project of projects) {
    if (assemblies.has(project.name)) project.uncertain = true;
    const previous = assemblies.get(project.name);
    assemblies.set(project.name, { unknown: project.uncertain || !!previous, descriptors: [], project });
  }
  // Imported props/targets and analyzer source generation cannot prove source closure.
  // Ordinary properties such as TargetFramework are allowed; source item changes are not.
  for (const [file, bytes] of sources) {
    if (!/\.(?:props|targets|csproj)$/iu.test(file)) continue;
    if (/\.(?:props|targets)$/iu.test(file) && /<AssemblyName\b/iu.test(bytes.toString('utf8'))) {
      // An evaluated name can alias another source assembly or a DLL-only one.
      for (const assembly of assemblies.values()) assembly.unknown = true;
    }
    if (/<Compile\b(?![^>]*\bRemove\s*=)|<(?:Import|Target|Analyzer|RazorGenerate|PackageReference)\b|<Link\b|OutputItemType\s*=\s*"Analyzer"|GeneratePathProperty/iu.test(bytes.toString('utf8'))) {
      for (const assembly of assemblies.values()) {
        const ancestor = posix.dirname(file);
        const applicable = /\.csproj$/iu.test(file) ? assembly.project.file === file
          : ancestor === '.' || assembly.project.file.startsWith(ancestor + '/');
        let text = bytes.toString('utf8');
        if (assembly.project.packageReady) text = text.replace(/<PackageReference\b[^>]*(?:\/>|>[\s\S]*?<\/PackageReference>)/gu, '');
        if (applicable && /<Compile\b(?![^>]*\bRemove\s*=)|<(?:Import|Target|Analyzer|RazorGenerate|PackageReference)\b|<Link\b|OutputItemType\s*=\s*"Analyzer"|GeneratePathProperty/iu.test(text)) assembly.unknown = true;
      }
    }
  }
  for (const [file, bytes] of sources) if (/\.cshtml$/iu.test(file) && /@(functions|code|inherits|attribute)\b/u.test(bytes.toString('utf8'))) {
    const assembly = assemblies.get(owner(file)?.name);
    if (assembly) assembly.unknown = true;
  }
  return { assemblies, owner };
}

export function buildTagHelperScope(sources, packageAuthority = null) {
  const identity = sha256(canonicalJson({packageAuthority,sources:[...sources].sort(([a], [b]) => compare(a,b)).map(([file, bytes]) => [file, sha256(bytes)])}));
  if (cache?.identity === identity) return cache.scope;
  const { assemblies, owner } = projectCatalog(sources, packageAuthority);
  const binaries = [];
  // Explicit local references and verified A8 package byte keys are eligible.
  // Unproven/evaluated references stay unknown; paths never access the filesystem.
  for (const assembly of assemblies.values()) {
    assembly.references = [];
    if (assembly.project.packageReady) for (const ref of assembly.project.packagePlan.binaries) {
      const image = sources.get(ref.path);
      if (!ref.path.startsWith('@nuget:') || !Buffer.isBuffer(image) || sha256(image) !== ref.sha256 || image.length > 16*1024*1024) {
        assembly.unknown = true; continue;
      }
      const binary = binaries.find(b => b.path === ref.path) ?? {path:ref.path,assembly:null,package:ref.package,
        metadataOnly:!ref.compile,sha256:ref.sha256,image:image.toString('base64')};
      assembly.references.push(binary);
      if (!binaries.some(b => b.path === binary.path)) binaries.push(binary);
    }
    const text=sources.get(assembly.project.file).toString('utf8').replace(/<!--[\s\S]*?-->/gu,'');
    const references=[...text.matchAll(/<Reference\s+Include="([A-Za-z_][\w.-]*)"\s*>\s*<HintPath>\s*([^<>]+?)\s*<\/HintPath>\s*<\/Reference>/gu)];
    if ([...text.matchAll(/<Reference\b/gu)].length!==references.length) assembly.unknown=true;
    for (const [,name,hint] of references) {
      const path=posix.normalize(posix.join(assembly.project.dir,hint.replace(/\\/gu,'/')));
      if (path==='..'||path.startsWith('../')||path.startsWith('/')||hint.includes('$')||!path.endsWith('.dll')||!sources.has(path)) {assembly.unknown=true;continue;}
      const image=sources.get(path);
      if (image.length>16*1024*1024) {assembly.unknown=true;continue;}
      const binary={path,assembly:name,sha256:sha256(image),image:image.toString('base64')};
      assembly.references.push(binary);
      if (!binaries.some(b=>b.path===path&&b.assembly===name)) binaries.push(binary);
    }
  }
  const externalNames=new Set(binaries.filter(b=>b.assembly).map(b=>b.assembly));
  for(const name of externalNames) {
    if(assemblies.has(name)||new Set(binaries.filter(b=>b.assembly===name).map(b=>b.sha256)).size!==1) {
      for(const assembly of assemblies.values()) assembly.unknown=true;
    } else assemblies.set(name,{unknown:true,descriptors:[],external:true});
  }
  const cs = [...sources].filter(([file]) => /\.cs$/iu.test(file)).map(([path, bytes]) => ({ path, text: bytes.toString('utf8'), assembly: owner(path)?.name ?? '' }));
  const rawFiles = new Set(cs.filter(s => RAW.test(s.text)).map(s => s.path));
  const activationFiles = new Set();
  let profileReady = false;
  try {
    if (cs.reduce((n,s) => n + s.text.length,0)+binaries.reduce((n,b)=>n+b.image.length,0) > 64 * 1024 * 1024 || binaries.length>256) throw new Error('TAG_HELPER_CATALOG_LIMIT');
    const { result, toolchain } = cs.length || binaries.length ? runTagHelperCatalog(cs,false,null,binaries) : { result:{ uncertain:[], descriptors:[], files:[], external:[] }, toolchain:locateDotnetSdk() };
    profileReady = canonicalJson(referenceProfile(toolchain)) === canonicalJson(table.profile);
    if (!profileReady) throw new Error('TAG_HELPER_REFERENCE_PROFILE_MISMATCH');
    if (!Array.isArray(result.files) || result.files.length !== cs.length || new Set(result.files.map(f=>f.file)).size !== cs.length ||
      result.files.some(f=>!cs.some(s=>s.path===f.file) || typeof f.helperOnly!=='boolean' || typeof f.rawGuard!=='boolean' || typeof f.activationUnknown!=='boolean') ||
      !Array.isArray(result.uncertain) || !Array.isArray(result.descriptors) || result.descriptors.some(item =>
        !cs.some(s=>s.path===item.descriptor?.file && s.assembly===item.assembly) || typeof item.descriptor.type!=='string' ||
        typeof item.descriptor.unknown!=='boolean' || !Array.isArray(item.descriptor.rules) || item.descriptor.rules.length===0 ||
        item.descriptor.rules.some(r=>typeof r.tag!=='string' || typeof r.attributes!=='string' || (r.parentTag!==null && typeof r.parentTag!=='string') || ![0,1,2].includes(r.tagStructure))))
      throw new Error('TAG_HELPER_CATALOG_MALFORMED');
    for (const name of result.uncertain) if (assemblies.has(name)) assemblies.get(name).unknown = true;
    if(!Array.isArray(result.external)||result.external.length!==binaries.length) throw new Error('TAG_HELPER_METADATA_MALFORMED');
    for(const item of result.external) {
      const binary=binaries.find(b=>b.path===item.path&&b.sha256===item.identity?.sha256);
      if (binary?.package) {
        binary.assembly = item.assembly;
        const existing = assemblies.get(item.assembly);
        if (existing && (!existing.external || existing.package !== binary.package)) {
          for (const a of assemblies.values()) a.unknown=true;
          throw new Error('TAG_HELPER_ASSEMBLY_COLLISION');
        }
        if (!existing) assemblies.set(item.assembly,{external:true,package:binary.package,unknown:false,descriptors:[]});
      }
      const assembly=assemblies.get(item.assembly);
      if(!binary||!assembly?.external||typeof item.unknown!=='boolean'||typeof item.activationUnknown!=='boolean'||!Array.isArray(item.descriptors)||item.descriptors.some(d=>
        typeof d.type!=='string'||typeof d.unknown!=='boolean'||d.file!==binary.path||!Array.isArray(d.rules)||!d.rules.length||d.rules.some(r=>
          typeof r.tag!=='string'||typeof r.attributes!=='string'||r.parentTag!==null&&typeof r.parentTag!=='string'||![0,1,2].includes(r.tagStructure)))) throw new Error('TAG_HELPER_METADATA_MALFORMED');
      for(const d of item.descriptors) if(d.rules.some(r=>!/^(?:\*|[A-Za-z][A-Za-z0-9:_.-]*)$/u.test(r.tag) ||
        r.parentTag && !/^[A-Za-z][A-Za-z0-9:_.-]*$/u.test(r.parentTag))) d.unknown=true;
      const unknown=item.unknown||item.descriptors.some(d=>d.unknown);
      if (binary.package) {
        assembly.unknown ||= unknown; assembly.activationUnknown ||= item.activationUnknown;
        assembly.descriptors.push(...item.descriptors);
        assembly.identity=item.identity; assembly.closureReasons=item.closureReasons;
      } else Object.assign(assembly,{unknown,activationUnknown:item.activationUnknown,descriptors:item.descriptors,identity:item.identity,closureReasons:item.closureReasons});
    }
    for (const item of result.descriptors) if (assemblies.has(item.assembly)) {
      if (item.descriptor.rules.some(r => !/^(?:\*|[A-Za-z][A-Za-z0-9:_.-]*)$/u.test(r.tag) ||
        (r.parentTag && !/^[A-Za-z][A-Za-z0-9:_.-]*$/u.test(r.parentTag)))) item.descriptor.unknown = true;
      assemblies.get(item.assembly).descriptors.push(item.descriptor);
    }
    for (const item of result.files) {
      const assembly = assemblies.get(owner(item.file)?.name);
      if (item.helperOnly && assembly && !assembly.unknown) rawFiles.delete(item.file);
      if (item.activationUnknown) { rawFiles.add(item.file); activationFiles.add(item.file); }
    }
  } catch (error) {
    if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error;
    for (const assembly of assemblies.values()) assembly.unknown = true;
  }
  // Input type identity does not prove the instance selected by Razor's factory.
  // Service-based activation permits DI replacement even with built-in imports.
  for (const assembly of assemblies.values()) if (assembly.project) assembly.activationUnknown =
    assembly.unknown ||
    cs.some(s=>activationFiles.has(s.path) && owner(s.path)?.name===assembly.project.name) ||
    (assembly.references??[]).some(b=>assemblies.get(b.assembly)?.activationUnknown || assemblies.get(b.assembly)?.unknown);
  // Referenced source projects can register activation through startup extensions.
  // Only exact in-snapshot project paths prove this dependency; evaluated or
  // missing references cannot silently inherit default activation.
  const dependencies = new Map();
  for (const assembly of assemblies.values()) if (assembly.project) {
    const text=sources.get(assembly.project.file).toString('utf8').replace(/<!--[\s\S]*?-->/gu,'');
    const refs=[...text.matchAll(/<ProjectReference\s+Include="([^"<>]+)"\s*(?:\/>|>\s*<\/ProjectReference\s*>)/gu)];
    if ([...text.matchAll(/<ProjectReference\b/gu)].length!==refs.length) assembly.activationUnknown=true;
    dependencies.set(assembly,[]);
    for (const [,hint] of refs) {
      const path=posix.normalize(posix.join(assembly.project.dir,hint.replace(/\\/gu,'/')));
      const target=[...assemblies.values()].find(a=>a.project?.file===path);
      if (hint.includes('$') || path==='..' || path.startsWith('../') || path.startsWith('/') || !target) assembly.activationUnknown=true;
      else dependencies.get(assembly).push(target);
    }
  }
  let activationChanged=true;
  while (activationChanged) {
    activationChanged=false;
    for (const [assembly,refs] of dependencies) if (!assembly.activationUnknown && refs.some(a=>a.activationUnknown || a.unknown)) {
      assembly.activationUnknown=true;activationChanged=true;
    }
  }
  // This version models the local pinned net9 reference pack only. Unknown source
  // target/runtime/reference versions retain the global guard.
  const frameworks = new Set([...sources].filter(([file]) => /\.(?:csproj|props)$/iu.test(file)).flatMap(([,bytes]) =>
    [...bytes.toString('utf8').matchAll(/<TargetFrameworks?>\s*([^<]+)\s*<\/TargetFrameworks?>/gu)].flatMap(m => m[1].trim().split(';'))));
  const versionMismatch = [...sources].some(([file,bytes]) => /\.(?:csproj|props|targets)$/iu.test(file) &&
    [...bytes.toString('utf8').matchAll(/<(?:RuntimeFrameworkVersion|MicrosoftAspNetCoreAppRefPackageVersion)>\s*([^<]+)\s*<\//gu)].some(m => m[1].trim() !== table.profile.referencePackVersion));
  const frameworkReady = profileReady && frameworks.size === 1 && frameworks.has('net9.0') && !versionMismatch;
  assemblies.set(BUILTIN, { unknown: !frameworkReady, descriptors: table.descriptors.map(d => ({ ...d, builtin: true })) });

  const directives = file => {
    const text = sources.get(file)?.toString('utf8').replace(/@\*[\s\S]*?\*@/gu, m => m.replace(/[^\r\n]/gu,' ')) ?? '';
    let headerEnd = 0;
    for (const line of text.split(/(?<=\n)/u)) {
      if (!/^\s*(?:$|@(using\s+[\w.]+|model\s|inherits\s|inject\s|namespace\s|page(?:\s|$)|attribute\s|implements\s|addTagHelper\b|removeTagHelper\b|tagHelperPrefix\b))/u.test(line)) break;
      headerEnd += line.length;
    }
    const list = [];
    for (const match of text.matchAll(/@(addTagHelper|removeTagHelper|tagHelperPrefix)\b([^\r\n]*)/gu)) {
      const prefix = match[1] === 'tagHelperPrefix';
      const value = match[2].trim().replace(/^"([^"]*)"$/u, '$1').replace(/^'([^']*)'$/u, '$1');
      const pair = /^([A-Za-z_][\w.]*\*?|\*)\s*,\s*([A-Za-z_][\w.-]*)$/u.exec(value);
      const validLine = match.index < headerEnd && /^\s*$/u.test(text.slice(text.lastIndexOf('\n',match.index)+1,match.index));
      list.push(prefix ? { kind: 'prefix', value, unknown: !validLine || !/^[A-Za-z][\w:-]*$/u.test(value) }
        : { kind: match[1], pattern: pair?.[1], assembly: pair?.[2], unknown: !validLine || !pair });
    }
    return list;
  };
  const forView = file => {
    const dirs = ['.']; let dir = posix.dirname(file);
    while (dir !== '.') { dirs.push(dir); dir = posix.dirname(dir); }
    const inherited = [...new Set(dirs)].sort((a,b) => a.split('/').length - b.split('/').length || compare(a,b))
      .map(d => d === '.' ? '_ViewImports.cshtml' : `${d}/_ViewImports.cshtml`).filter(p => p !== file && sources.has(p));
    const active = new Map(); let prefix = ''; let unknown = false;
    for (const path of [...inherited, file]) for (const d of directives(path)) {
      if (d.unknown) { unknown = true; continue; }
      if (d.kind === 'prefix') { prefix = d.value; continue; }
      const matches = type => d.pattern === '*' || (d.pattern.endsWith('*') ? type.startsWith(d.pattern.slice(0,-1)) : type === d.pattern);
      if (d.kind === 'removeTagHelper') {
        for (const [key,item] of active) if (item.assembly.toLowerCase() === d.assembly.toLowerCase() && (d.pattern === '*' || item.pattern === d.pattern || (!item.unresolved && matches(item.type)))) active.delete(key);
        continue;
      }
      const matchingAssemblies = [...assemblies].filter(([name])=>name.toLowerCase()===d.assembly.toLowerCase());
      const assembly = matchingAssemblies.length===1?matchingAssemblies[0][1]:null;
      const assemblyName=matchingAssemblies.length===1?matchingAssemblies[0][0]:d.assembly.toLowerCase();
      if (!assembly || assembly.unknown) active.set(`${assemblyName}:${d.pattern}`, { assembly:assemblyName, pattern:d.pattern, unresolved:true });
      for (const descriptor of assembly?.descriptors ?? []) if (matches(descriptor.type)) active.set(`${assemblyName}:${descriptor.type}`, { ...descriptor, assembly:assemblyName });
    }
    const ambiguousPaths = [...sources.keys()].some(p => posix.basename(p).toLowerCase()==='_viewimports.cshtml' && posix.basename(p)!=='_ViewImports.cshtml');
    const generationEvaluationFailed = owner(file)?.packagePlan?.generationStatus === 'UNVERIFIED' &&
      owner(file)?.packagePlan?.generationReason === 'PACKAGE_GENERATION_EVALUATION_FAILED';
    return { generationEvaluationFailed, prefix, defaultActivation: !assemblies.get(owner(file)?.name)?.activationUnknown,
      unknown: ambiguousPaths || unknown || [...active.values()].some(d => d.unresolved || d.unknown), descriptors: [...active.values()].filter(d => !d.unresolved) };
  };
  const scope = { forView, rawFiles, assemblies, frameworkReady, profile:table.profile, packageAuthority };
  cache = { identity, scope }; return scope;
}

// False means a proved exclusion; unsupported selectors/dynamic values remain true.
function attributesMayMatch(selector, element) {
  if (!selector) return true;
  const pieces = selector.split(',').map(s => s.trim());
  return pieces.every(piece => {
    const presence = /^([A-Za-z_:][\w:.-]*)(\*)?$/u.exec(piece);
    const value = /^\[([A-Za-z_:][\w:.-]*)(\^=|\$=|=)(?:"([^"]*)"|'([^']*)'|([^\]"']+))\]$/u.exec(piece);
    const name = (presence?.[1] ?? value?.[1])?.toLowerCase();
    if (!name) return true;
    const attrs = element.attributes.filter(a => presence?.[2] ? a.name.startsWith(name) : a.name === name);
    if (attrs.length === 0) return !!element.dynamicTag;
    if (!value) return true;
    return attrs.some(a => {
      if (a.dynamic || a.value?.includes('&') || a.value?.includes('@')) return true;
      const expected = (value[3] ?? value[4] ?? value[5].trim());
      const actual = (a.value ?? '');
      return value[2] === '=' ? actual === expected : value[2] === '^=' ? actual.startsWith(expected) : actual.endsWith(expected);
    });
  });
}

export function possibleTagHelpers(view, element, parentTag, parentExact) {
  if (element.optOut) return [];
  if (view.prefix && !element.tagLower.startsWith(view.prefix.toLowerCase())) return [];
  const tag = view.prefix ? element.tagLower.slice(view.prefix.length) : element.tagLower;
  return view.descriptors.filter(d => d.unknown || d.rules.some(rule => {
    if (rule.tag !== '*' && rule.tag.toLowerCase() !== tag && !element.dynamicTag) return false;
    if (rule.parentTag && parentExact && parentTag?.toLowerCase() !== rule.parentTag.toLowerCase()) return false;
    // TagStructure governs allowed syntax, not an exclusion from target matching.
    return attributesMayMatch(rule.attributes, element);
  }));
}
