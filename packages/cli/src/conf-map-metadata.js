import { readdirSync, existsSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, relative, isAbsolute, sep, basename, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileWithDotnetSdk, locateDotnetSdk } from '../../csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { runConfidenceWorkerSync } from '../../csharp-dotnet-adapter/src/confidence-engine-worker.js';
import { buildDataSyntax } from '../../csharp-dotnet-adapter/src/confidence-data-syntax.js';
import { sourceFiles, readBoundedFile, warningCollector } from './trace-map-io.js';
import { localPackageVersions, resolveReferencePacksRoot, isReferencePackCorrupt } from './conf-map-package-versions.js';
import { knownPackageClosure } from './conf-map-package-closure.js';
import { discoverBinInputs } from './conf-map-bin.js';
import { classifyCompiledComponent } from '../../multi-repo-workspace/src/confidence-compiled-component.js';
import { inspectComponentMetadata } from './conf-map-component-metadata.js';

export const METADATA_PROCESS_LIMITS = Object.freeze({ timeout:300000, maxBuffer:256 * 1024 * 1024 });
export function readMetadataCatalog(tool, request, run = execFileSync) {
  try {
    const input = JSON.stringify(request);
    const execOptions = { encoding:'utf8', windowsHide:true, ...METADATA_PROCESS_LIMITS, stdio:['pipe','pipe','pipe'] };
    const raw = run === execFileSync
      ? runConfidenceWorkerSync('metadata', tool, input, execOptions, run)
      : run(tool.executable, [], { input, ...execOptions });
    const catalog = JSON.parse(raw);
    if (!Array.isArray(catalog.types) || !Array.isArray(catalog.assemblies) || !Array.isArray(catalog.warnings)) throw new Error();
    const invalid = catalog.warnings.filter(w => w.code === 'CONF_MAP_METADATA_INVALID').map(w => w.file);
    if (invalid.length) catalog.failedFiles = [...new Set([...(catalog.failedFiles || []),...invalid])];
    return catalog;
  } catch {
    return { types:[], assemblies:[], warnings:request.binaries.map(b=>({code:'CONF_MAP_METADATA_INVALID',file:b.file})),
      failedFiles:request.binaries.map(b=>b.file) };
  }
}

const inside = (root, file) => { const rel = relative(root, file); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep); };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const textCompare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
let cachedMetadataTools = null;
function getMetadataTools() {
  const envKey = `${process.env.TRACE_CSHARP_CACHE_BASE || ''}:${process.env.TRACE_CSHARP_CACHE_ONLY || ''}`;
  if (cachedMetadataTools?.envKey === envKey && !process.env.TRACE_CSHARP_CACHE_ONLY && existsSync(cachedMetadataTools.tool.executable)) {
    return cachedMetadataTools;
  }
  const toolchain = locateDotnetSdk();
  const tool = compileWithDotnetSdk(fileURLToPath(new URL('../../csharp-dotnet-adapter/src/ConfidenceMetadata.cs', import.meta.url)), { toolchain });
  const references = [toolchain.facadeDir, toolchain.aspNetCoreReferenceDir].filter(Boolean).flatMap(dir => readdirSync(dir).filter(n => n.endsWith('.dll')).map(n => join(dir, n)));
  cachedMetadataTools = { envKey, toolchain, tool, references };
  return cachedMetadataTools;
}
const defaultReferencePacksRoot = () => {
  const rootPacks = fileURLToPath(new URL('../../../reference-packs/', import.meta.url));
  return existsSync(rootPacks) ? rootPacks : fileURLToPath(new URL('../../csharp-dotnet-adapter/reference-packs/', import.meta.url));
};

// Enumerate local PE inputs, never execute MSBuild/NuGet or load assemblies.
// Cache access is limited to compile assets explicitly listed by project.assets.json.
export function discoverConfMapMetadata(root, sources, { run = execFileSync, referencePacksRoot = defaultReferencePacksRoot(), requireReferencePacksManifest = false, disablePackageVersionSubstitution = false, disableKnownPackageClosure = false, _legacyPackageVersions = false } = {}) {
  const resolvedPacksRoot = resolveReferencePacksRoot(referencePacksRoot);
  const projects = [...sources].filter(([f]) => f.endsWith('.csproj'));
  const candidates = new Map(), assets = [], warnings = [], substitutions = [], knownApiBlocked = new Set(), ioWarnings = warningCollector();
  const read = path => readBoundedFile(path, ioWarnings, inside(root,path)?relative(root,path).replace(/\\/g,'/'):'LOCAL_REFERENCE:'+sha(path));
  const text = path => read(path)?.toString('utf8') ?? '';
  let sourceFacts, usedKnownClosure = false;
  let totalBytes = 0;
  function add(path, file, authority = root, project = null, semanticOnly = false, binIdentity = null) {
    if (!existsSync(path) || !/\.dll$/i.test(path)) return;
    const real = realpathSync(path);
    if (!inside(authority, real)) throw new Error('CONF_MAP_SOURCE_ESCAPE');
    const pdb = real.replace(/\.dll$/i, '.pdb');
    if (existsSync(pdb) && !inside(authority, realpathSync(pdb))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
    if (candidates.has(file)) {
      const candidate = candidates.get(file);
      if (project) {
        candidate.projects.add(project); candidate.legacyProjects.add(project);
        if (file.startsWith('NUGET: ')) candidate.componentProjects.add(project);
      }
      candidate.semanticOnly &&= semanticOnly;
      return;
    }
    const localComponent = binIdentity || binInputs.hintPaths.some(input => input.file === file);
    const nextBytes = statSync(real).size + (existsSync(pdb) ? statSync(pdb).size : 0);
    if (localComponent && statSync(real).size > 64 * 1024 * 1024) { warnings.push({code:'CONF_MAP_BIN_FILE_LIMIT',file}); return; }
    if (localComponent && (totalBytes + nextBytes > 128 * 1024 * 1024 || candidates.size >= 2048)) { warnings.push({code:'CONF_MAP_BIN_METADATA_LIMIT',file}); return; }
    const bytes = localComponent ? readBoundedFile(real, ioWarnings, file, 64 * 1024 * 1024) : read(real), symbols = existsSync(pdb) ? read(pdb) : null;
    if (bytes === null || existsSync(pdb) && symbols === null) return;
    if (!binIdentity && (totalBytes + nextBytes > 128 * 1024 * 1024 || candidates.size >= 2048)) { warnings.push({code:'CONF_MAP_METADATA_LIMIT',file}); return; }
    totalBytes += nextBytes;
    candidates.set(file, { path: real, file, image: bytes.toString('base64'), sha256: sha(bytes), projects: new Set(project ? [project] : []), semanticOnly,
      legacyProjects:new Set(project ? [project] : []), componentProjects:new Set(project && file.startsWith('NUGET: ') ? [project] : []),
      ...(binIdentity ? { expectedName:binIdentity.expectedName, expectedVersions:binIdentity.expectedVersions, binOwners:binIdentity.owners } : {}),
      ...(symbols ? { pdbImage: symbols.toString('base64'), pdbSha256: sha(symbols) } : {}) });
  }
  function walk(dir) {
    for (const path of sourceFiles(root, ioWarnings, dir)) {
        if (resolvedPacksRoot && existsSync(resolvedPacksRoot) && inside(resolvedPacksRoot, path)) continue;
        const file = relative(root, path).replace(/\\/g, '/');
        if (/\.dll$/i.test(file)) add(path, file);
    }
  }
  const binInputs = discoverBinInputs(root, sources, inside, warnings);
  walk(root);
  // Read only the declared project's single assets file; never walk obj/bin trees.
  for (const [project] of projects) {
    const asset = resolve(root, posix.dirname(project), 'obj/project.assets.json');
    if (existsSync(asset)) {
      if (!inside(root,realpathSync(asset))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
      assets.push(asset);
    }
  }
  for (const [project, text] of projects) for (const match of text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<Reference\b[^>]*>[\s\S]*?<HintPath>\s*([^<>]+?)\s*<\/HintPath>[\s\S]*?<\/Reference>/g)) {
    const file = posix.normalize(posix.join(posix.dirname(project), match[1].replace(/\\/g, '/'))), path = resolve(root, file);
    if (!inside(root, path)) continue; // source root boundary remains authoritative
    add(path, file, root, project);
  }
  // Offline cache only. A version substitute carries a distinct evidence tier.
  const defaultCache = resolve(join(process.env.USERPROFILE || process.env.HOME || '', '.nuget/packages'));
  const cache = resolve(process.env.NUGET_PACKAGES || defaultCache);
  const assetsWithPackages = new Set();
  for (const file of assets) {
    let asset;
    try { asset = JSON.parse(text(file)); }
    catch { warnings.push({ code: 'CONF_MAP_METADATA_ASSETS_INVALID', file: relative(root, file).replace(/\\/g, '/') }); continue; }
    const relativeAsset = relative(root, file).replace(/\\/g, '/');
    const owner = projects.filter(([p]) => relativeAsset.startsWith(posix.join(posix.dirname(p), 'obj') + '/')).sort(([a],[b]) => b.length - a.length)[0]?.[0];
    let hasPackageAsset = false, resolvedPackageAsset = false;
    for (const target of Object.values(asset.targets || {})) for (const [id, item] of Object.entries(target)) {
      const library = asset.libraries?.[id];
      if (library?.type !== 'package' || !library.path) continue;
      hasPackageAsset = true;
      for (const rawPackageRoot of Object.keys(asset.packageFolders || {})) {
        const isDefaultGlobal = resolve(rawPackageRoot).toLowerCase() === defaultCache.toLowerCase() || /NuGetFallbackFolder|Microsoft Visual Studio[\\/]Shared[\\/]NuGetPackages/i.test(rawPackageRoot);
        const packageRoot = process.env.NUGET_PACKAGES && isDefaultGlobal ? cache : rawPackageRoot;
        if (!existsSync(packageRoot)) continue;
        const authority = realpathSync(packageRoot);
        for (const name of Object.keys(item.compile || {})) {
          const path = resolve(authority, library.path, name);
          if (!inside(authority, path)) throw new Error('CONF_MAP_SOURCE_ESCAPE');
          if (existsSync(path)) resolvedPackageAsset = true;
          add(path, 'NUGET: ' + library.path.replace(/\\/g, '/') + '/' + name, authority, owner);
        }
      }
    }
    if (!hasPackageAsset || resolvedPackageAsset) assetsWithPackages.add(file);
  }
  const visitedPackages = new Set(), inheritedEvidence = new Map();
  function availableKnownClosure(id, version, roots, seen = new Set()) {
    const key=id.toLowerCase()+'/'+version;
    if (seen.has(key) || seen.size >= 32) return null;
    seen.add(key);
    const recipe=knownPackageClosure(id,version);
    return recipe?.dependencies.some(d=>localPackageVersions(roots,d.id,d.version,text).length || availableKnownClosure(d.id,d.version,roots,seen)) ? recipe : null;
  }
  function cachedPackage(id, version, project, framework, inherited = []) {
    const key = project + ':' + id.toLowerCase() + '/' + version;
    if (visitedPackages.has(key)) return;
    visitedPackages.add(key);
    if (visitedPackages.size > 1024) { warnings.push({code:'CONF_MAP_METADATA_LIMIT',file:project}); return; }
    // The bounded Dapper model covers major 2. An unsupported declaration must
    // not become a modeled high claim merely because its cache is absent.
    if (/^Dapper$/i.test(id) && !/^2\.\d+\.\d+$/.test(version || '')) knownApiBlocked.add('dapper');
    if (!/^[a-z0-9_.-]+$/i.test(id) || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(version)) return;
    const packageRoot = resolve(cache,id.toLowerCase());
    if (/^(?:Dapper|Microsoft\.EntityFrameworkCore(?:\.[A-Za-z]+)*)$/i.test(id) && existsSync(packageRoot)) {
      const authority = realpathSync(cache);
      if (!inside(authority,realpathSync(packageRoot))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
      const versions = readdirSync(packageRoot,{withFileTypes:true});
      // A foreign-major directory is never loaded or substituted. The bounded
      // EF 8/9 source contract remains independent of those unused bytes.
      // A compatible, malformed or unknown cache entry still blocks fallback.
      const sourceContractOnly = /^Microsoft\.EntityFrameworkCore(?:\.[A-Za-z]+)*$/i.test(id) && /^[89]\.\d+\.\d+$/.test(version) && versions.length > 0 &&
        versions.every(v=>v.isDirectory()&&!v.isSymbolicLink()&&/^\d+\.\d+\.\d+$/.test(v.name)&&v.name.split('.')[0]!==version.split('.')[0]&&inside(authority,realpathSync(join(packageRoot,v.name))));
      if (sourceContractOnly) warnings.push({code:'CONF_MAP_SOURCE_API_CONTRACT_ONLY',file:project,reference:id});
      else knownApiBlocked.add(id.toLowerCase());
    }
    const packCorrupt = !_legacyPackageVersions && resolvedPacksRoot &&
      isReferencePackCorrupt(resolvedPacksRoot, id, read, requireReferencePacksManifest);
    if (packCorrupt) {
      knownApiBlocked.add(id.toLowerCase());
      if (/^Microsoft\.EntityFrameworkCore(?:\.[A-Za-z]+)*$/i.test(id)) knownApiBlocked.add('microsoft.entityframeworkcore');
    }
    const roots = [
      cache,
      !packCorrupt && resolvedPacksRoot ? { path: resolvedPacksRoot, source: 'reference-packs', readBytes: read, requireManifest: requireReferencePacksManifest } : null
    ].filter(Boolean);
    let library = id.toLowerCase() + '/' + version, folder = resolve(cache, library), substitute = false, fromReferencePack = false;
    let authority = existsSync(cache) ? realpathSync(cache) : cache, versionCandidates = [];
    // Exact version in the user's NuGet cache takes priority; reference-packs is strictly a substitution source.
    if (!existsSync(folder)) {
      const packageFolder = resolve(cache, id.toLowerCase());
      sourceFacts ??= buildDataSyntax(sources);
      const shadowed = !sourceFacts.declaredTypes || sourceFacts.declaredTypes.some(n => ['DbContext','DbSet','ModelBuilder','EntityTypeBuilder','SqlMapper','IDbConnection'].includes(n) ||
        !_legacyPackageVersions && ['IMapper','Profile','IValidator','AbstractValidator'].includes(n)) ||
        sourceFacts.declaredExtensions.some(n => ['ToTable','Entity','Set','Add','AddAsync','Update','Remove','Find','SaveChanges','SaveChangesAsync','Query','QueryAsync','Execute','ExecuteAsync'].includes(n));
      if (_legacyPackageVersions && !shadowed && /^(?:Microsoft\.EntityFrameworkCore(?:\.[A-Za-z]+)*|Dapper)$/i.test(id) && existsSync(packageFolder)) {
        const authority = realpathSync(cache);
        if (!inside(authority, realpathSync(packageFolder))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
        const versions = readdirSync(packageFolder).filter(v => /^\d+\.\d+\.\d+$/.test(v) && v.split('.')[0]===version.split('.')[0])
          .sort((a,b) => Math.abs(+a.split('.')[0]-+version.split('.')[0])-Math.abs(+b.split('.')[0]-+version.split('.')[0]) || b.localeCompare(a, 'en', {numeric:true}));
        for (const selected of versions) {
          const candidate = join(packageFolder, selected), stamp = join(candidate, '.nupkg.metadata'), spec = join(candidate, id.toLowerCase()+'.nuspec');
          if (![candidate,stamp,spec].every(p=>existsSync(p)&&inside(authority,realpathSync(p)))) continue;
          let metadata; try { metadata=JSON.parse(text(stamp)); } catch { continue; }
          const nuspec=text(spec);
          if (metadata.source !== 'https://api.nuget.org/v3/index.json' || !new RegExp('<id>\\s*'+id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\s*</id>','i').test(nuspec) || !nuspec.includes('<version>'+selected+'</version>')) continue;
          library=id.toLowerCase()+'/'+selected; folder=candidate; substitute=true; break;
        }
      }
      if (!_legacyPackageVersions && !disablePackageVersionSubstitution && !shadowed) {
        versionCandidates = localPackageVersions(roots, id, version, text);
        const selected = versionCandidates[0];
        if (selected) {
          library = id.toLowerCase()+'/'+selected.version; folder = selected.folder; authority = selected.authority; substitute = true;
          fromReferencePack = selected.source === 'reference-packs';
        }
      }
      if (!substitute) {
        warnings.push({ code: 'CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE', file: project, reference: id });
        if (!_legacyPackageVersions) {
          const recipe = !packCorrupt && !disableKnownPackageClosure && !disablePackageVersionSubstitution && !shadowed ? availableKnownClosure(id,version,roots) : null;
          warnings.push({code:'PACKAGE_CLOSURE_UNKNOWN',file:project,reference:id,requested:version,
            ...(recipe ? {recipeVersion:recipe.version,source:recipe.source,dependencies:recipe.dependencies} : {})});
          // A finite recipe can expose local descendants even when this parent
          // has no nuspec. Keep its missing-reference diagnostic: no parent API
          // is thereby proven. Every member uses the original R49 selector.
          if (recipe) usedKnownClosure = true;
          for (const dep of recipe?.dependencies || []) cachedPackage(dep.id,dep.version,project,framework,inherited);
        }
        return;
      }
    }
    if (!inside(authority, realpathSync(folder))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
    const effectiveFramework = substitute ? locateDotnetSdk().targetFramework : framework;
    const compatible = input => {
      const name = input.replace(/^\.NETStandard/i, 'netstandard').replace(/^\.NETCoreApp/i, 'net');
      const net = /^net(\d+)\.0$/.exec(name), target = /^net(\d+)\.0$/.exec(effectiveFramework || '');
      return net && target && +net[1] <= +target[1] ? 100 + +net[1] : name === 'netstandard2.1' ? 21 : name === 'netstandard2.0' ? 20 : -1;
    };
    let added = false;
    for (const kind of ['ref', 'lib']) {
      const dir = join(folder, kind);
      if (!existsSync(dir)) continue;
      const tfm = readdirSync(dir).filter(n => compatible(n) >= 0).sort((a,b) => compatible(b) - compatible(a))[0];
      if (!tfm) continue;
      const selected = join(dir, tfm);
      if (!inside(authority, realpathSync(selected))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
      for (const name of readdirSync(selected).filter(n => n.endsWith('.dll')).sort()) { add(join(selected, name), 'NUGET: ' + library + '/' + kind + '/' + tfm + '/' + name, authority, project, true); added=true; }
      break;
    }
    let closureEvidence = inherited;
    if (substitute && (added || !_legacyPackageVersions && /<dependency\b/.test(text(join(folder, id.toLowerCase()+'.nuspec'))))) {
      const selected = library.split('/')[1];
      const evidence={code:'PACKAGE_VERSION_SUBSTITUTED',file:project,reference:id,requested:version,selected,
        ...(_legacyPackageVersions ? {} : {
          candidates:versionCandidates.map(c=>c.version),
          majorSubstituted:selected.split('.')[0]!==version.split('.')[0],
          ...(fromReferencePack ? {source:'reference-packs'} : {})
        })};
      substitutions.push(evidence); warnings.push(evidence);
      if (!_legacyPackageVersions && fromReferencePack) {
        warnings.push({code:'PACKAGE_REFERENCE_PACK',file:project,reference:id,requested:version,selected,source:'reference-packs'});
      }
      closureEvidence = _legacyPackageVersions ? [] : [...inherited, evidence];
    }
    for (const candidate of candidates.values()) if (candidate.projects.has(project) && candidate.file.startsWith('NUGET: '+library+'/') && closureEvidence.length) {
      const key = project+':'+candidate.file; inheritedEvidence.set(key, [...(inheritedEvidence.get(key)||[]), ...closureEvidence]);
    }
    const spec = join(folder, id.toLowerCase() + '.nuspec');
    if (!existsSync(spec)) return;
    if (!inside(authority, realpathSync(spec))) throw new Error('CONF_MAP_SOURCE_ESCAPE');
    const specText = text(spec);
    const groups = [...specText.matchAll(/<group\s+targetFramework="([^"]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/group>)/g)].filter(m => compatible(m[1]) >= 0).sort((a,b) => compatible(b[1]) - compatible(a[1]));
    const dependencies = groups.length ? (groups[0][2] || '') : (/<dependencies>([\s\S]*?)<\/dependencies>/.exec(specText)?.[1] || '').replace(/<group\b[^>]*>[\s\S]*?<\/group>|<group\b[^>]*\/>/g, '');
    for (const dep of dependencies.matchAll(/<dependency\b([^>]*?)\/?>/g)) {
      const attrs = Object.fromEntries([...dep[1].matchAll(/(\w+)\s*=\s*"([^"]*)"/g)].map(m => [m[1], m[2]]));
      if (/\b(?:Compile|All)\b/i.test(attrs.exclude || '')) continue;
      // A range is deliberately not solved without an evaluated assets graph.
      const exact = /^\[(\d+\.\d+\.\d+)\]$/.exec(attrs.version || '')?.[1];
      const minimum = /^\[(\d+\.\d+\.\d+),\s*(?:\d+\.\d+\.\d+\))?$/.exec(attrs.version || '')?.[1];
      if (attrs.id && (/^[0-9]/.test(attrs.version || '') || closureEvidence.length && (exact || minimum))) cachedPackage(attrs.id, closureEvidence.length && (exact || minimum) || attrs.version, project, effectiveFramework, closureEvidence);
      else if (closureEvidence.length && attrs.id) warnings.push({code:'CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE',file:project,reference:attrs.id});
    }
  }
  const directConflicts = new Set();
  for (const [project, text] of projects) {
    const folder = posix.dirname(project);
    if (assetsWithPackages.has(resolve(root, folder, 'obj/project.assets.json'))) continue;
    const framework = /<TargetFramework>\s*([^<>]+)\s*<\/TargetFramework>/.exec(text)?.[1];
    const clean = text.replace(/<!--[\s\S]*?-->/g, '');
    const seenDirect = new Map();
    for (const match of clean.matchAll(/<PackageReference\s+Include="([^"]+)"\s+Version="([^"]+)"/g)) {
      const pkg = match[1].toLowerCase(), ver = match[2];
      if (seenDirect.has(pkg) && seenDirect.get(pkg) !== ver) directConflicts.add(project + ':' + pkg);
      seenDirect.set(pkg, ver);
      cachedPackage(match[1], match[2], project, framework);
    }
  }
  const nugetByProjectPkg = new Map();
  for (const candidate of candidates.values()) {
    if (!candidate.semanticOnly || !candidate.file.startsWith('NUGET: ')) continue;
    const [pkg, ver] = candidate.file.slice(7).split('/');
    if (!pkg || !ver) continue;
    for (const project of candidate.projects) {
      const key = project + ':' + pkg.toLowerCase();
      if (directConflicts.has(key)) continue;
      if (!nugetByProjectPkg.has(key)) nugetByProjectPkg.set(key, new Set());
      nugetByProjectPkg.get(key).add(ver);
    }
  }
  for (const [key, versions] of nugetByProjectPkg) {
    if (versions.size <= 1) continue;
    const best = [...versions].sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
    const project = key.slice(0, key.lastIndexOf(':')), pkg = key.slice(key.lastIndexOf(':') + 1);
    for (const [file, candidate] of [...candidates]) {
      if (!candidate.semanticOnly || !file.startsWith('NUGET: ' + pkg + '/')) continue;
      const ver = file.slice(7).split('/')[1];
      if (ver !== best) {
        candidate.projects.delete(project);
        if (candidate.projects.size === 0) candidates.delete(file);
      }
    }
  }
  // The additive tier cannot evict or change a legacy declared/cache input.
  for (const input of [...binInputs,...binInputs.hintPaths]) {
    if (candidates.has(input.file)) {
      const candidate = candidates.get(input.file), previous = candidate.componentBinIdentity;
      if (!previous) candidate.componentBinIdentity = input;
      else if (previous.hintPath && input.hintPath) {
        candidate.componentBinIdentity = previous.expectedName?.toLowerCase() === input.expectedName.toLowerCase()
          ? {...previous,owners:[...previous.owners,...input.owners]} : {...previous,expectedName:null};
      }
      continue;
    }
    add(input.path, input.file, root, null, false, input);
    const candidate = candidates.get(input.file);
    for (const owner of input.owners) candidate?.projects.add(owner.project);
  }
  // Identical discovered/declared copies are one input. Conflicting images stay separate
  // candidates; no filesystem order may decide an assembly version silently.
  const binaries = [], identities = new Set();
  for (const candidate of [...candidates.values()].sort((a,b) => textCompare(a.file, b.file))) {
    const key = basename(candidate.path).toLowerCase() + ':' + candidate.sha256 + (candidate.expectedName ? ':BIN:'+candidate.file :
      candidate.file.startsWith('NUGET: ') && [...candidate.projects].some(p => inheritedEvidence.has(p+':'+candidate.file)) ? ':'+candidate.file : '');
    if (!identities.has(key)) { identities.add(key); binaries.push(candidate); }
    else {
      const previous = binaries.find(b => basename(b.path).toLowerCase() + ':' + b.sha256 === key);
      for (const project of candidate.projects) previous.projects.add(project);
      for (const project of candidate.legacyProjects) previous.legacyProjects.add(project);
      for (const project of candidate.componentProjects) previous.componentProjects.add(project);
      previous.semanticOnly &&= candidate.semanticOnly;
    }
  }
  // Existing discovered DLLs can satisfy a declared assembly reference even when
  // its stale HintPath no longer exists. Associate by declaration, never by cwd.
  for (const [project, text] of projects) for (const match of text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(?:Reference|ProjectReference)\s+Include="([^",]+)(?:,[^"]*)?"/g)) {
    const name = posix.basename(match[1].replace(/\\/g, '/')).replace(/\.csproj$/i, '');
    for (const binary of binaries) if (basename(binary.path, '.dll').toLowerCase() === name.toLowerCase()) binary.projects.add(project);
  }
  const semanticBinaries = binaries.map(({ file, image, projects }) => {
    const evidence = [...projects].flatMap(p => inheritedEvidence.get(p+':'+file) || []);
    return { file, image, projects: [...projects].sort(), ...(evidence.length ? {evidence:'PACKAGE_VERSION_SUBSTITUTED', substitutions:evidence} : _legacyPackageVersions && substitutions.some(s=>file.startsWith('NUGET: '+s.reference.toLowerCase()+'/'+s.selected+'/')) ? {evidence:'PACKAGE_VERSION_SUBSTITUTED'} : {}) };
  });
  const metadataBinaries = binaries.filter(b => !b.semanticOnly && !b.expectedName);
  let catalog = { types:[], assemblies:[], warnings:[] };
  let tool, references;
  try {
    if (binaries.length) {
      ({ tool, references } = getMetadataTools());
      if (metadataBinaries.length) catalog = readMetadataCatalog(tool, { binaries:metadataBinaries, references }, run);
    }
  } catch {
    catalog = { types:[], assemblies:[], warnings:metadataBinaries.map(b=>({code:'CONF_MAP_METADATA_INVALID',file:b.file})),failedFiles:metadataBinaries.map(b=>b.file) };
  }
  if (tool && (binaries.some(b => b.semanticOnly || b.expectedName) || catalog.types.some(t => t.componentCandidate))) {
    catalog = inspectComponentMetadata(catalog, binaries, tool, references, run, readMetadataCatalog, METADATA_PROCESS_LIMITS);
  }
  // New package body inspection exposes only ViewComponents; preserve the old catalog universe.
  catalog.types = catalog.types.filter(t => !binaries.find(b => b.file === t.file)?.semanticOnly || t.isViewComponent || t.attributes?.some(a => a.name === 'ViewComponent'));
  catalog.assemblies = catalog.assemblies.filter(a => !binaries.find(b => b.file === a.file)?.semanticOnly || catalog.types.some(t => t.file === a.file));
  // HintPath evidence fills absent source components. Source declarations keep
  // the legacy path and its byte-stable default output (including the summary).
  const missingHintComponents = new Set();
  if (binInputs.hintPaths.length) {
    sourceFacts ??= buildDataSyntax(sources);
    if (Array.isArray(sourceFacts.declaredTypes)) for (const type of catalog.types) {
      if (type.componentCandidate && !sourceFacts.declaredTypes.includes(type.name)) missingHintComponents.add(type.file);
    }
  }
  const ownerMatches = (input, owner, assembly) => (input.hintPath && owner.version === null) || owner.version === assembly.version;
  for (const assembly of catalog.assemblies) {
    const binary = binaries.find(b => b.file === assembly.file);
    if (binary?.binOwners) {
      binary.componentProjects = new Set(binary.binOwners.filter(o => o.version === assembly.version).map(o => o.project));
      binary.projects = new Set([...binary.legacyProjects,...binary.componentProjects]);
    }
    // A legacy HintPath may already own the same bin file. Keep its old
    // metadata universe, adding body proof only for an exact R55 identity.
    const declaredBin = binary?.componentBinIdentity;
    if (declaredBin?.expectedName?.toLowerCase() === assembly.name.toLowerCase() && (!declaredBin.hintPath || missingHintComponents.has(binary.file))) {
      for (const owner of declaredBin.owners) if (ownerMatches(declaredBin,owner,assembly)) binary.componentProjects.add(owner.project);
    }
  }
  for (const binary of binaries) for (const project of binInputs.uncertainProjects || []) binary.componentProjects.delete(project);
  // An unreadable additive inventory can hide another component with the same
  // MVC name. Keep legacy routes intact, but do not certify compiled selection
  // in that owner's project. Body-only failures retain their known declarations.
  const unknownComponentProjects = new Set(catalog.warnings.filter(w => w.code === 'CONF_MAP_METADATA_INVALID')
    .flatMap(w => { const b = binaries.find(b => b.file === w.file); return b?.expectedName ? [...b.projects] : []; }));
  for (const type of catalog.types) {
    const binary = binaries.find(b => b.file === type.file);
    const assembly = catalog.assemblies.find(a => a.file === type.file);
    type.metadataProjects = [...(binary?.componentProjects || [])].sort();
    const declaredBin = binary?.componentBinIdentity;
    const exactDeclaredBin = declaredBin?.expectedName?.toLowerCase() === assembly?.name.toLowerCase() &&
      (!declaredBin.hintPath || missingHintComponents.has(type.file) && !sourceFacts.declaredTypes.includes(type.name)) &&
      declaredBin.owners.some(o => ownerMatches(declaredBin,o,assembly));
    if (type.componentIl && (binary?.expectedName || binary?.file.startsWith('NUGET: ') || exactDeclaredBin)) {
      type.compiledComponent = classifyCompiledComponent(type, assembly);
      const packageVersion = binary.file.startsWith('NUGET: ') ? binary.file.slice(7).split('/')[1] : null;
      const identityMismatch = assembly?.name.toLowerCase() !== basename(binary.path,'.dll').toLowerCase() ||
        packageVersion && assembly?.version !== packageVersion + '.0';
      const substitutedVersion = semanticBinaries.find(b => b.file === type.file)?.substitutions?.some(s => s.requested !== s.selected);
      if (!type.metadataProjects.length || type.metadataProjects.some(p => unknownComponentProjects.has(p)) || identityMismatch || substitutedVersion || warnings.some(w => /LIMIT$/.test(w.code)) || ioWarnings.values().length || catalog.failedFiles?.length) {
        type.compiledComponent = {...type.compiledComponent,effect:'UNKNOWN',confidence:.65,code:'COMPILED_COMPONENT_EFFECT_UNKNOWN'};
      }
    }
  }
  // Deduplicate bin copies only AFTER their individual reference identities
  // have been checked. Equal bytes must never transfer an unvalidated owner.
  if (binInputs.length) {
    const mergedTypes = new Map();
    catalog.types = catalog.types.filter(type => {
      if (!type.compiledComponent) return true;
      const binary = binaries.find(b => b.file === type.file), proof = type.compiledComponent;
      const key = binary.sha256 + ':' + type.qualifiedName + ':' + proof.effect + ':' + proof.confidence;
      const previous = mergedTypes.get(key);
      if (!previous) { mergedTypes.set(key,type); return true; }
      previous.metadataProjects = [...new Set([...previous.metadataProjects,...type.metadataProjects])].sort(); return false;
    });
  }
  const rejected = new Set(catalog.rejectedFiles || []);
  for (let i = warnings.length - 1; i >= 0; i--) {
    const w = warnings[i];
    if (['CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE','PACKAGE_CLOSURE_UNKNOWN'].includes(w.code) &&
        binaries.some(b => (b.expectedName || b.componentBinIdentity?.expectedName)?.toLowerCase() === w.reference?.toLowerCase() && !rejected.has(b.file) &&
          b.componentProjects.has(w.file) && catalog.assemblies.some(a => a.file === b.file))) warnings.splice(i, 1);
  }
  const incompleteProjects = new Set();
  // An exhausted additive search with no R55 input must leave the legacy path intact.
  if (!binInputs.length && !catalog.types.some(t => t.compiledComponent)) {
    for (let i = warnings.length - 1; i >= 0; i--) if (warnings[i].code === 'CONF_MAP_BIN_SCAN_LIMIT') warnings.splice(i,1);
  }
  if (ioWarnings.values().length || warnings.some(w=>w.code==='CONF_MAP_METADATA_LIMIT')) incompleteProjects.add('*');
  for (const file of catalog.failedFiles || []) {
    const candidate = binaries.find(b=>b.file===file);
    if (!candidate?.projects.size) incompleteProjects.add('*');
    else for (const project of candidate.projects) incompleteProjects.add(project);
  }
  const result = { ...catalog, semanticBinaries:semanticBinaries.filter(b=>!catalog.failedFiles?.includes(b.file) && !rejected.has(b.file)).map(b => ({...b, projects:[...(binaries.find(x => x.file === b.file)?.projects || [])].sort()})), incompleteProjects:[...incompleteProjects], knownApiBlocked:[...knownApiBlocked].sort(), warnings: [...warnings, ...ioWarnings.values(), ...catalog.warnings,
    ...catalog.assemblies.filter(a => a.compiledViews.length).map(a => ({ code: 'CONF_MAP_RAZOR_BODY_UNAVAILABLE', file: a.file, reference: a.name }))],
    binaryFiles: binaries.map(({ file, sha256, pdbSha256 }) => ({ file, sha256, ...(pdbSha256 ? { pdbSha256 } : {}) })) };
  if (binInputs.length) {
    const mergedImages = new Map();
    result.semanticBinaries = result.semanticBinaries.filter(binary => {
      const key = sha(Buffer.from(binary.image,'base64')) + ':' + (binary.evidence || '') + ':' + JSON.stringify(binary.substitutions || []);
      const previous = mergedImages.get(key);
      if (!previous) { mergedImages.set(key,binary); return true; }
      previous.projects = [...new Set([...previous.projects,...binary.projects])].sort(); return false;
    });
  }
  const inspected = binaries.filter(b => b.expectedName || binInputs.some(input => input.file === b.file) || catalog.types.some(t => t.file === b.file && t.compiledComponent));
  if (binInputs.length || inspected.length) result.compiledComponentStats = {dllsRead:inspected.length,componentsResolved:catalog.types.filter(t => t.compiledComponent?.effect === 'LOCAL_RENDER').length};
  if (!_legacyPackageVersions && (substitutions.length || usedKnownClosure)) {
    // The pre-R49 universe owns topology/high claims. Keep this internal,
    // non-enumerable snapshot out of metadata reports and wire formats.
    const baseline = discoverConfMapMetadata(root, sources, {run,referencePacksRoot:null,_legacyPackageVersions:true});
    // R55 has a separate exact-identity input tier. A same-version local RCL
    // body is not a version-substitution inference. No substituted version or
    // non-component package may cross the R49 baseline's evidence boundary.
    const exactComponents = result.semanticBinaries.filter(b => b.substitutions?.length &&
      b.substitutions.every(s => s.source === 'reference-packs' && s.requested === s.selected &&
        catalog.assemblies.some(a => a.file === b.file && a.name.toLowerCase() === s.reference.toLowerCase() && a.version === s.requested + '.0')) &&
      catalog.types.some(t => t.file === b.file && t.compiledComponent));
    const exactFiles = new Set(exactComponents.map(b => b.file));
    for (const b of exactComponents) if (!baseline.semanticBinaries.some(x => x.file === b.file)) {
      const {evidence,substitutions,...exact} = b; baseline.semanticBinaries.push(exact);
      baseline.types.push(...catalog.types.filter(t => t.file === b.file));
      baseline.assemblies.push(...catalog.assemblies.filter(a => a.file === b.file));
      baseline.binaryFiles.push(...result.binaryFiles.filter(f => f.file === b.file));
    }
    if (exactFiles.size) {
      baseline.warnings = baseline.warnings.filter(w => !['CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE','PACKAGE_CLOSURE_UNKNOWN'].includes(w.code) ||
        !exactComponents.some(b => b.projects.includes(w.file) && b.substitutions.some(s => s.reference === w.reference)));
      baseline.compiledComponentStats = result.compiledComponentStats;
    }
    Object.defineProperty(result, 'r49Baseline', {value:baseline});
  }
  // Internal filesystem authority must never enter public summaries or wire data.
  Object.defineProperty(result, 'targetFrameworkReferencePacksRoot', { value: resolvedPacksRoot, configurable:true });
  if (result.r49Baseline) Object.defineProperty(result.r49Baseline, 'targetFrameworkReferencePacksRoot', { value: resolvedPacksRoot, configurable:true });
  return result;
}
