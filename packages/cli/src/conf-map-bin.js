import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { resolve, relative, posix } from 'node:path';

// Only declared, exact local identities authorize bin inputs. Never evaluate MSBuild.
export function binReferences(sources) {
  const projects = new Map([...sources].filter(([f]) => f.endsWith('.csproj')));
  const result = new Map(), uncertainProjects = new Set(), projectClosures = new Map();
  const version = s => /^\d+\.\d+\.\d+(?:\.\d+)?$/.test(s || '') ? (s.split('.').length === 3 ? s + '.0' : s) : null;
  for (const [owner] of projects) {
    const refs = new Map(), seen = new Set(); let closed = true;
    const add = (name, ver) => {
      if (!/^[\w.-]+$/.test(name || '') || !version(ver)) { closed = false; return; }
      const key = name.toLowerCase();
      if (!refs.has(key)) refs.set(key, new Set());
      refs.get(key).add(version(ver));
    };
    const visit = file => {
      if (seen.has(file)) return;
      if (seen.size >= 128 || !projects.has(file)) { closed = false; return; }
      seen.add(file);
      const text = projects.get(file).replace(/<!--[\s\S]*?-->/g, '');
      if (/<(?:Import|Choose)\b|\bCondition\s*=/.test(text)) { closed = false; return; }
      if (file !== owner) add(/<AssemblyName>\s*([^<]+)\s*<\/AssemblyName>/.exec(text)?.[1] || posix.basename(file, '.csproj'),
        /<AssemblyVersion>\s*([^<]+)\s*<\/AssemblyVersion>/.exec(text)?.[1] || /<Version>\s*([^<]+)\s*<\/Version>/.exec(text)?.[1] || '1.0.0.0');
      for (const m of text.matchAll(/<PackageReference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/PackageReference>)/g)) {
        const attrs = Object.fromEntries([...m[1].matchAll(/(\w+)\s*=\s*"([^"]*)"/g)].map(x => [x[1], x[2]]));
        add(attrs.Include, attrs.Version || /<Version>\s*([^<]+)\s*<\/Version>/.exec(m[2] || '')?.[1]);
      }
      for (const m of text.matchAll(/<ProjectReference\b[^>]*\bInclude="([^"]+)"/g)) visit(posix.normalize(posix.join(posix.dirname(file), m[1].replace(/\\/g, '/'))));
    };
    visit(owner); if (!closed) { refs.clear(); uncertainProjects.add(owner); } result.set(owner, refs); projectClosures.set(owner, seen);
  }
  Object.defineProperty(result,'projectClosures',{value:projectClosures});
  Object.defineProperty(result,'uncertainProjects',{value:uncertainProjects}); return result;
}

export function discoverBinInputs(root, sources, inside, warnings) {
  const references = binReferences(sources), found = [], hintPaths = [];
  let entries = 0;
  const skip = new Set(['.git', 'node_modules', 'obj', 'packages', '.trace', 'archive', 'kesin_bilgiler', 'reference-packs']);
  function walk(dir, inBin = false, depth = 0) {
    if (depth > 24 || entries > 12000 || found.length >= 256) { warnings.push({code:'CONF_MAP_BIN_SCAN_LIMIT'}); return; }
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (++entries > 12000) { warnings.push({ code:'CONF_MAP_BIN_SCAN_LIMIT' }); return; }
      const path = resolve(dir, entry.name);
      if (entry.isSymbolicLink() || !inside(root, realpathSync(path))) continue;
      if (entry.isDirectory()) {
        if (!skip.has(entry.name.toLowerCase())) walk(path, inBin || entry.name.toLowerCase() === 'bin', depth + 1);
      } else if (inBin && entry.isFile() && /\.dll$/i.test(entry.name) && !/\.Views\.dll$/i.test(entry.name)) {
        if (found.length >= 256) { warnings.push({code:'CONF_MAP_BIN_SCAN_LIMIT'}); return; }
        const name = entry.name.slice(0, -4).toLowerCase();
        const owners = [...references].filter(([, refs]) => refs.get(name)?.size === 1);
        if (owners.length) found.push({ path, file:relative(root, path).replace(/\\/g, '/'),
          expectedName:entry.name.slice(0,-4), expectedVersions:[...new Set(owners.map(([,refs]) => [...refs.get(name)][0]))],
          owners:owners.map(([project,refs]) => ({ project, version:[...refs.get(name)][0] })) });
      }
    }
  }
  if (existsSync(root) && [...references.values()].some(r => r.size)) walk(root);
  // A literal HintPath binds a local image directly; it does not authorize a
  // scan by assembly name. Unversioned References bind the PE at that path,
  // while an explicit Reference/package version must match its assembly version.
  let hintDeclarations = 0;
  for (const [project, raw] of sources) {
    if (!project.endsWith('.csproj')) continue;
    const text = raw.replace(/<!--[\s\S]*?-->/g, '');
    const declarations = [...text.matchAll(/<Reference\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Reference>)/g)];
    hintDeclarations += declarations.length;
    if (hintDeclarations > 12000) { warnings.push({code:'CONF_MAP_BIN_SCAN_LIMIT'}); break; }
    const nameCounts = new Map();
    for (const d of declarations) {
      const name = /\bInclude\s*=\s*"([^"]+)"/.exec(d[1])?.[1].split(',')[0].trim().toLowerCase();
      if (name) nameCounts.set(name,(nameCounts.get(name) || 0) + 1);
    }
    for (const match of declarations) {
      if (match[2] === undefined || /<Reference\b/.test(match[2])) continue;
      const include = /\bInclude\s*=\s*"([^"]+)"/.exec(match[1])?.[1];
      const parts = include?.split(',').map(s => s.trim()), name = parts?.[0];
      const versionParts = parts?.slice(1).filter(s => /^Version=/i.test(s)) || [];
      if (!/^[\w.-]+$/.test(name || '') || versionParts.length > 1 || parts?.slice(1).some(s => !/^Version=/i.test(s))) continue;
      if (nameCounts.get(name.toLowerCase()) !== 1) continue;
      const rawVersion = versionParts[0]?.slice(8);
      if (rawVersion && !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(rawVersion)) continue;
      const declaredVersion = rawVersion ? rawVersion.split('.').length === 3 ? rawVersion + '.0' : rawVersion : null;
      const paths = [...match[2].matchAll(/<HintPath>\s*([^<>]+?)\s*<\/HintPath>/g)];
      if (paths.length !== 1 || /[$*?]/.test(paths[0][1])) continue;
      const file = posix.normalize(posix.join(posix.dirname(project), paths[0][1].replace(/\\/g, '/'))), path = resolve(root, file);
      if (!inside(root,path) || !existsSync(path) || !inside(root,realpathSync(path)) || !/\.dll$/i.test(file) || /(?:^|\/)obj\/|\.Views\.dll$/i.test(file)) continue;
      const owners = [];
      for (const [owner, refs] of references) {
        if (references.uncertainProjects.has(owner) || !references.projectClosures.get(owner).has(project)) continue;
        const versions = refs.get(name.toLowerCase());
        if (versions && (versions.size !== 1 || declaredVersion && !versions.has(declaredVersion))) continue;
        owners.push({project:owner,version:declaredVersion || (versions ? [...versions][0] : null)});
      }
      if (!owners.length) continue;
      if (found.length + hintPaths.length >= 256) { warnings.push({code:'CONF_MAP_BIN_SCAN_LIMIT'}); break; }
      hintPaths.push({path,file,expectedName:name,hintPath:true,owners});
    }
  }
  Object.defineProperty(found,'hintPaths',{value:hintPaths});
  Object.defineProperty(found,'uncertainProjects',{value:references.uncertainProjects}); return found;
}
