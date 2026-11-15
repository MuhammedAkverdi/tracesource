// Offline assets consistency + actual compiler reference authority. Customer read-only.
import { createHash } from 'node:crypto';
import { sdkRegexSources } from './analyzer-metadata.js';
import { existsSync, lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { CSHARP_ERROR_CODES, CsharpDotnetAdapterError } from './errors.js';
import { buildGlobalUsings, assertGlobalUsingsInputs, xml } from './global-usings.js';
import { range, sameRange, satisfies, compileAssets, nearestFramework } from './nuget-semantics.js';
import { assetMask, assetFlags, flattenAssetFlow, ALL_ASSETS, COMPILE_ASSET, DEFAULT_PRIVATE_ASSETS } from './nuget-assets.js';
import { compileProperty, unsupportedCompileProperty, compilePatterns, compileMember, compileOwners, provenCompileOwners, compileInventory, compileSdkInputs } from './compile-membership.js';
import { classifyPackageGeneration, PACKAGE_GENERATION_PROFILE_SHA256 } from './package-generation.js';
import { resolveCompilerReferences, assertCompilerReferenceInputs } from './compiler-references.js';

export const PACKAGE_CLOSURE_SCHEMA = 'trace.csharp.package-closure/1';
export const PACKAGE_ASSETS_MISSING = 'CSHARP_PACKAGE_ASSETS_MISSING';
const hash = (bytes, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const planCaches = new WeakMap();
const immutableFileSets = new WeakSet();
function immutableFiles(files) {
  if (immutableFileSets.has(files)) return true;
  if (!Object.isFrozen(files) || !files.every(file => Object.isFrozen(file) &&
      typeof Object.getOwnPropertyDescriptor(file, 'path')?.value === 'string' &&
      typeof Object.getOwnPropertyDescriptor(file, 'content')?.value === 'string')) return false;
  immutableFileSets.add(files); return true;
}
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort(order).map(key => [key, item[key]])) : item);
const key = path => {
  const physical = (existsSync(path) ? realpathSync.native(path) : resolve(path)).replace(/\\/gu, '/');
  return process.platform === 'win32' ? physical.toLowerCase() : physical;
};
function fail(reason) {
  throw new CsharpDotnetAdapterError(CSHARP_ERROR_CODES.PACKAGE_CLOSURE_UNVERIFIED,
    `Offline package closure could not be proven: ${reason}.`);
}
function safePath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.includes(':') || path.includes('\0') ||
      path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..')) fail('UNSAFE_PATH');
  return path;
}
function localFile(root, path) {
  path = safePath(path);
  const result = resolve(root, ...path.split('/'));
  let current = root;
  for (const part of path.split('/')) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) fail('LINK_UNSUPPORTED');
  }
  if (existsSync(result)) {
    const physical = realpathSync.native(result);
    const rel = relative(realpathSync.native(root), physical);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) fail('PATH_ESCAPE');
  }
  return result;
}
function json(bytes) {
  const text = bytes.toString('utf8').replace(/^\uFEFF/u, '');
  if (text.includes('\uFFFD')) fail('INVALID_JSON');
  // Reject duplicate object keys, including escaped spellings. JSON.parse alone
  // silently accepts contradictory assets. Track keys at each object depth.
  const stack = []; const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]:,]/gu;
  let expectingKey = false;
  for (const match of text.matchAll(tokens)) {
    const token = match[0];
    if (token === '{') { stack.push(new Set()); expectingKey = true; }
    else if (token === '[') { stack.push(null); expectingKey = false; }
    else if (token === '}' || token === ']') { stack.pop(); expectingKey = false; }
    else if (token === ',') expectingKey = stack.at(-1) !== null;
    else if (token === ':') expectingKey = false;
    else if (expectingKey && stack.at(-1)) {
      const name = JSON.parse(token);
      if (stack.at(-1).has(name)) fail('DUPLICATE_JSON_KEY');
      stack.at(-1).add(name); expectingKey = false;
    }
  }
  try { return JSON.parse(text); } catch { fail('INVALID_JSON'); }
}

// ZIP32 central-directory reader: only store/deflate, bounded uncompressed data,
// unique names and exact local headers. The archive is SHA-512-verified first.
function zipEntries(bytes) {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  }
  if (end < 0 || bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)) fail('ZIP_UNSUPPORTED');
  const count = bytes.readUInt16LE(end + 10); let offset = bytes.readUInt32LE(end + 16);
  if (count === 65535 || offset + bytes.readUInt32LE(end + 12) !== end) fail('ZIP_UNSUPPORTED');
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) fail('ZIP_CORRUPT');
    const flags = bytes.readUInt16LE(offset + 8), method = bytes.readUInt16LE(offset + 10);
    const compressed = bytes.readUInt32LE(offset + 20), size = bytes.readUInt32LE(offset + 24);
    const length = bytes.readUInt16LE(offset + 28), extra = bytes.readUInt16LE(offset + 30), comment = bytes.readUInt16LE(offset + 32);
    const local = bytes.readUInt32LE(offset + 42);
    const rawName = bytes.subarray(offset + 46, offset + 46 + length).toString('utf8');
    // PackageArchiveReader.GetFiles returns URI-unescaped ZIP entry names.
    // Keep the original name for byte/header verification; decoded aliases
    // cannot escape containment or conceal a conflicting archive entry.
    const name = decodeURIComponent(rawName);
    if (name !== rawName) safePath(name.replace(/\/$/u, ''));
    if (flags & 1 || ![0, 8].includes(method) || local + 30 > offset || size > 128 * 1024 * 1024) fail('ZIP_UNSUPPORTED');
    const extract = () => {
      if (bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 8) !== method) fail('ZIP_CORRUPT');
      const localLength = bytes.readUInt16LE(local + 26), localExtra = bytes.readUInt16LE(local + 28);
      if (bytes.subarray(local + 30, local + 30 + localLength).toString('utf8') !== rawName) fail('ZIP_CORRUPT');
      const start = local + 30 + localLength + localExtra;
      if (start + compressed > offset) fail('ZIP_CORRUPT');
      const data = bytes.subarray(start, start + compressed);
      const inflated = method === 0 ? data : inflateRawSync(data, { maxOutputLength: 128 * 1024 * 1024 });
      if (inflated.length !== size) fail('ZIP_CORRUPT');
      return inflated;
    };
    if (entries.has(name) && !entries.get(name)().equals(extract())) fail('ZIP_DUPLICATE_CONFLICT');
    entries.set(name, extract);
    offset += 46 + length + extra + comment;
  }
  if (offset !== end) fail('ZIP_CORRUPT');
  return entries;
}

// NuGet v2 metadata/assets use the unsigned ZIP content hash. .nupkg.sha512
// covers the signed archive. Reconstruct the unsigned ZIP only for the supported
// standard layout (signature is the final local entry); all other layouts stop.
function packageContentHash(bytes) {
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && bytes.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) fail('ZIP_CORRUPT');
  const start = bytes.readUInt32LE(end + 16), count = bytes.readUInt16LE(end + 10);
  let offset = start, signature = null; const locals = [];
  for (let i = 0; i < count; i++) {
    const length = 46 + bytes.readUInt16LE(offset + 28) + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    const local = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + bytes.readUInt16LE(offset + 28)).toString('utf8');
    if (name === '.signature.p7s') signature = { offset, length, local,
      end: local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28) + bytes.readUInt32LE(offset + 20) };
    else locals.push(local);
    offset += length;
  }
  if (!signature) return hash(bytes, 'sha512', 'base64');
  if (signature.end !== start || locals.some(local => local >= signature.local)) fail('SIGNED_ZIP_UNSUPPORTED');
  const footer = Buffer.from(bytes.subarray(end));
  footer.writeUInt16LE(count - 1, 8); footer.writeUInt16LE(count - 1, 10);
  footer.writeUInt32LE(footer.readUInt32LE(12) - signature.length, 12);
  footer.writeUInt32LE(signature.local, 16);
  return hash(Buffer.concat([bytes.subarray(0, signature.local), bytes.subarray(start, signature.offset),
    bytes.subarray(signature.offset + signature.length, end), footer]), 'sha512', 'base64');
}
function packageMetadata(entries, id, selected) {
  const specs = [...entries.keys()].filter(name => /^[^/]+\.nuspec$/iu.test(name));
  if (specs.length !== 1) fail('PACKAGE_METADATA_AMBIGUOUS');
  const doc = xml(entries.get(specs[0])(), 'package');
  const metadata = doc.children.filter(node => node.name === 'metadata');
  if (metadata.length !== 1) fail('PACKAGE_METADATA_AMBIGUOUS');
  const ids = metadata[0].children.filter(node => node.name === 'id'), versions = metadata[0].children.filter(node => node.name === 'version');
  if (ids.length !== 1 || versions.length !== 1 || ids[0].text.trim().toLowerCase() !== id.toLowerCase() ||
      !satisfies(versions[0].text.trim(), `[${selected}]`)) fail('PACKAGE_METADATA_IDENTITY_MISMATCH');
  return metadata[0];
}
function metadataItems(container, tfm) {
  const groups = container.children.filter(node => node.name === 'group');
  if (!groups.length) return container.children;
  if (groups.length !== container.children.length) fail('PACKAGE_DEPENDENCY_UNSUPPORTED');
  const frameworks = groups.map(node => node.attrs.targetFramework || '');
  if (new Set(frameworks).size !== frameworks.length || groups.some(node => Object.keys(node.attrs).some(name => name !== 'targetFramework'))) fail('PACKAGE_METADATA_AMBIGUOUS');
  const selected = nearestFramework(tfm, frameworks.filter(Boolean));
  return groups.find(node => node.attrs.targetFramework === selected)?.children || groups.find(node => !node.attrs.targetFramework)?.children || null;
}
function packageReferenceFilter(metadata, compile) {
  const containers = metadata.children.filter(node => node.name === 'references');
  if (containers.length > 1) fail('PACKAGE_METADATA_AMBIGUOUS');
  if (!containers.length || !compile.length || compile[0].startsWith('ref/')) return compile;
  const nodes = metadataItems(containers[0], compile[0].split('/')[1]);
  if (nodes === null) return compile;
  const names = new Set();
  for (const node of nodes) {
    if (node.name !== 'reference' || node.children.length || Object.keys(node.attrs).length !== 1 ||
        !node.attrs.file || safePath(node.attrs.file).includes('/')) fail('PACKAGE_REFERENCE_FILTER_UNSUPPORTED');
    names.add(node.attrs.file.toLowerCase());
  }
  return compile.filter(file => file.endsWith('/_._') || names.has(posix.basename(file).toLowerCase()));
}
function packageDependencies(metadata, tfm) {
  const containers = metadata.children.filter(node => node.name === 'dependencies');
  if (containers.length > 1) fail('PACKAGE_METADATA_AMBIGUOUS');
  const container = containers[0];
  if (!container) return {};
  const nodes = metadataItems(container, tfm) || [];
  const result = {};
  for (const node of nodes) {
    const { id, version: requested, exclude, include } = node.attrs;
    if (node.name !== 'dependency' || node.children.length || !/^[\w.-]+$/u.test(id || '') || !requested ||
        Object.keys(node.attrs).some(name => !['id', 'version', 'exclude', 'include'].includes(name))) fail('PACKAGE_DEPENDENCY_UNSUPPORTED');
    if (Object.hasOwn(result, id.toLowerCase())) fail('PACKAGE_METADATA_AMBIGUOUS');
    range(requested); result[id.toLowerCase()] = { requested, ...assetMask({ include, exclude }) };
  }
  return result;
}
function projectInputs(root, path, bytes, { compilerAuthority = false } = {}) {
  const inputs = [{ path, sha256: hash(bytes) }];
  if (!readFileSync(localFile(root, path)).equals(bytes)) fail('PROJECT_SNAPSHOT_MISMATCH');
  const read = input => {
    const full = localFile(root, input), data = existsSync(full) ? readFileSync(full) : null;
    inputs.push({ path: input, sha256: data ? hash(data) : null });
    return data;
  };
  const nearest = name => {
    let dir = posix.dirname(path);
    while (true) {
      const input = posix.join(dir, name), data = read(input);
      if (data) return { path: input, data };
      if (dir === '.') break;
      dir = posix.dirname(dir);
    }
    let ancestor = dirname(root);
    while (ancestor !== dirname(ancestor)) {
      if (existsSync(join(ancestor, name))) fail('EXTERNAL_BUILD_INPUT_UNSUPPORTED');
      ancestor = dirname(ancestor);
    }
    return null;
  };
  const properties = {}, references = [], assemblyReferences = [], packages = [], central = new Map(), visited = new Set();
  let solutionDir = null;
  // A standalone project query needs the same explicit SolutionDir used by a
  // solution build. Bind it only to unique, source-backed solution membership.
  if (compilerAuthority) {
    let directory = posix.dirname(path);
    while (true) {
      const matches = [];
      for (const name of readdirSync(join(root, directory)).filter(name => name.endsWith('.sln'))) {
        const file = posix.join(directory, name), data = read(file);
        for (const match of data.toString('utf8').matchAll(/^Project\("\{[0-9A-F-]+\}"\)\s*=\s*"[^"]*",\s*"([^"\r\n]+\.csproj)",\s*"\{[0-9A-F-]+\}"/gimu)) {
          if (posix.normalize(posix.join(directory, match[1].replaceAll('\\', '/'))) === path) matches.push(directory);
        }
      }
      if (matches.length > 1) fail('PROJECT_SOLUTION_AMBIGUOUS');
      if (matches.length === 1) { solutionDir = directory; break; }
      if (directory === '.') break;
      directory = posix.dirname(directory);
    }
  }
  const compileProperties = {}, sourceOperations = { before: [], after: [] };
  const literal = value => {
    if (typeof value !== 'string' || /[$@%]\(|[&*?]/u.test(value)) fail('PROJECT_INPUT_UNSUPPORTED');
    return value.trim();
  };
  const unconditional = node => {
    for (let current = node; current?.name; current = current.parent) {
      if (Object.keys(current.attrs).some(name => name.toLowerCase() === 'condition') ||
          ['choose', 'when', 'otherwise', 'target'].includes(current.name.toLowerCase())) fail('PROJECT_INPUT_UNSUPPORTED');
    }
  };
  const metadata = (node, allowed) => {
    unconditional(node);
    const attr = { ...node.attrs };
    for (const child of node.children) {
      unconditional(child);
      if (child.children.length || Object.keys(child.attrs).length || Object.hasOwn(attr, child.name)) fail('PROJECT_INPUT_UNSUPPORTED');
      attr[child.name] = literal(child.text);
    }
    if (Object.keys(attr).some(name => !allowed.includes(name))) fail('PROJECT_INPUT_UNSUPPORTED');
    for (const name of Object.keys(attr)) attr[name] = literal(attr[name]);
    return attr;
  };
  const evaluate = (input, data, phase = 'after') => {
    if (visited.has(input)) fail('PROJECT_IMPORT_AMBIGUOUS');
    visited.add(input);
    const doc = xml(data);
    const walk = node => {
      if (['Import', 'PackageReference', 'PackageVersion', 'ProjectReference', 'Reference', 'FrameworkReference'].some(name => node.name !== name && node.name.toLowerCase() === name.toLowerCase())) fail('PROJECT_INPUT_UNSUPPORTED');
      if (node.name.toLowerCase() === 'compile') {
        if (compilerAuthority && node.name === 'Compile') return;
        unconditional(node);
        const operations = ['Include', 'Remove'].filter(name => Object.hasOwn(node.attrs, name));
        if (node.name !== 'Compile' || operations.length !== 1 || Object.keys(node.attrs).some(name => !['Include', 'Remove', 'Exclude', 'Link'].includes(name)) ||
            node.attrs.Remove && (node.attrs.Exclude || node.attrs.Link) || node.children.some(child => child.name !== 'Link')) fail('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
        for (const child of node.children) {
          unconditional(child);
          if (child.children.length || Object.keys(child.attrs).length || node.attrs.Link) fail('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
          literal(child.text);
        }
        if (node.attrs.Link) literal(node.attrs.Link);
        try { sourceOperations[phase === 'before' ? 'before' : 'after'].push({ operation: operations[0], patterns: compilePatterns(node.attrs[operations[0]]), excludes: compilePatterns(node.attrs.Exclude || '') }); }
        catch { fail('PROJECT_SOURCE_ITEMS_UNSUPPORTED'); }
        return;
      }
      if (compileProperty.test(node.name)) {
        if (compilerAuthority) return;
        unconditional(node);
        if (!['EnableDefaultItems', 'EnableDefaultCompileItems', 'DefaultItemExcludes', 'DefaultItemExcludesInProjectFolder', 'DefaultExcludesInProjectFolder'].includes(node.name) ||
            node.children.length || Object.keys(node.attrs).length || phase === 'targets') fail('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
        const value = node.text.trim().replaceAll(`$(${node.name})`, compileProperties[node.name] || '');
        if (/[$@%]\(/u.test(value)) fail('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
        compileProperties[node.name] = value; return;
      }
      if (unsupportedCompileProperty.test(node.name) && !(compilerAuthority && ['BaseOutputPath', 'OutputPath'].includes(node.name))) fail('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
      if (node.name === 'Reference') {
        const attr = metadata(node, ['Include', 'HintPath']);
        if (!/^[\w.-]+$/u.test(attr.Include || '') || !attr.HintPath) fail('PROJECT_REFERENCE_UNSUPPORTED');
        const asset = safePath(posix.normalize(posix.join(posix.dirname(input), attr.HintPath.replace(/\\/gu, '/'))));
        const data = read(asset);
        if (!data || posix.basename(asset, '.dll').toLowerCase() !== attr.Include.toLowerCase()) fail('PROJECT_REFERENCE_UNSUPPORTED');
        assemblyReferences.push({ path: localFile(root, asset), asset, package: null, sha256: hash(data) }); return;
      }
      if (node.name === 'Import') {
        const attr = metadata(node, ['Project']);
        const imported = safePath(posix.normalize(posix.join(posix.dirname(input), (attr.Project || '').replace(/\\/gu, '/'))));
        const contents = read(imported);
        if (!contents) fail('PROJECT_IMPORT_MISSING');
        evaluate(imported, contents, phase); return;
      }
      if (['TargetFramework', 'TargetFrameworks', 'AssemblyName', 'ManagePackageVersionsCentrally', 'CentralPackageVersionOverrideEnabled', 'CentralPackageTransitivePinningEnabled'].includes(node.name)) {
        unconditional(node);
        if (node.children.length || Object.keys(node.attrs).length) fail('PROJECT_INPUT_UNSUPPORTED');
        properties[node.name] = literal(node.text); return;
      }
      if (/^(?:DirectoryBuild(?:Props|Targets)Path|DirectoryPackagesPropsPath|ImportDirectory.*|CustomBefore.*|CustomAfter.*|MSBuildProjectExtensionsPath|DisableTransitiveProjectReferences|AssetTargetFallback|PackageTargetFallback)$/u.test(node.name)) fail('PROJECT_INPUT_UNSUPPORTED');
      if (node.name === 'PackageReference') { packages.push(metadata(node, ['Include', 'Version', 'VersionOverride', 'IncludeAssets', 'ExcludeAssets', 'PrivateAssets'])); return; }
      if (node.name === 'PackageVersion') {
        const attr = metadata(node, ['Include', 'Version']), id = attr.Include?.toLowerCase();
        if (!id || !attr.Version || central.has(id)) fail('CENTRAL_PACKAGE_AMBIGUOUS');
        range(attr.Version); central.set(id, attr.Version); return;
      }
      if (node.name === 'ProjectReference') {
        // Expansion is rooted in the hashed .sln context, never inferred from
        // assets alone. The subsequent real MSBuild result must match it.
        let original = node.attrs.Include;
        if (compilerAuthority && original?.includes('$(SolutionDir)')) {
          if (solutionDir === null) fail('PROJECT_SOLUTION_UNPROVEN');
          node.attrs.Include = original.replaceAll('$(SolutionDir)', (posix.relative(posix.dirname(input), solutionDir) || '.') + '/');
        }
        const attr = metadata(node, ['Include']);
        if (original !== undefined) node.attrs.Include = original;
        if (!attr.Include) fail('PROJECT_REFERENCE_UNSUPPORTED');
        references.push(safePath(posix.normalize(posix.join(posix.dirname(input), attr.Include.replace(/\\/gu, '/'))))); return;
      }
      node.children.forEach(walk);
    };
    walk(doc);
  };
  const props = nearest('Directory.Build.props'), cpm = nearest('Directory.Packages.props'), targets = nearest('Directory.Build.targets');
  if (props) evaluate(props.path, props.data, 'before');
  if (cpm) evaluate(cpm.path, cpm.data);
  evaluate(path, bytes);
  if (targets) evaluate(targets.path, targets.data, 'targets');
  const boolean = name => {
    const value = (compileProperties[name] || 'true').toLowerCase();
    if (!['true', 'false'].includes(value)) fail('PROJECT_SOURCE_ITEMS_UNSUPPORTED');
    return value === 'true';
  };
  let sourceMembership;
  try {
    sourceMembership = compilerAuthority ? null : { defaults: boolean('EnableDefaultItems') && boolean('EnableDefaultCompileItems'), before: sourceOperations.before,
      after: sourceOperations.after, excludes: compilePatterns([compileProperties.DefaultItemExcludes, 'bin/**;obj/**;**/*.user;**/*.*proj;**/*.sln;**/*.slnx;**/*.vssscc;**/.DS_Store',
        compileProperties.DefaultExcludesInProjectFolder, compileProperties.DefaultItemExcludesInProjectFolder, '**/.*/**'].filter(Boolean).join(';')),
      sdkInputs: compileSdkInputs() };
  } catch { fail('PROJECT_SOURCE_ITEMS_UNSUPPORTED'); }
  if (!/^net(?:[5-9]|[1-9]\d+)\.\d+$/u.test(properties.TargetFramework || '') || properties.TargetFrameworks) fail('TARGET_AMBIGUOUS');
  if (properties.CentralPackageTransitivePinningEnabled && properties.CentralPackageTransitivePinningEnabled.toLowerCase() !== 'false') fail('CENTRAL_PACKAGE_PINNING_UNSUPPORTED');
  const centralized = properties.ManagePackageVersionsCentrally?.toLowerCase() === 'true';
  if (properties.ManagePackageVersionsCentrally && !['true', 'false'].includes(properties.ManagePackageVersionsCentrally.toLowerCase())) fail('CENTRAL_PACKAGE_AMBIGUOUS');
  const dependencies = {}, masks = {};
  for (const attr of packages) {
    if (!/^[\w.-]+$/u.test(attr.Include || '') || Object.keys(dependencies).some(id => id.toLowerCase() === attr.Include.toLowerCase())) fail('PROJECT_INPUT_UNSUPPORTED');
    if (centralized && attr.Version || !centralized && attr.VersionOverride || attr.VersionOverride && properties.CentralPackageVersionOverrideEnabled?.toLowerCase() === 'false') fail('CENTRAL_PACKAGE_AMBIGUOUS');
    const requested = centralized ? attr.VersionOverride || central.get(attr.Include.toLowerCase()) : attr.Version;
    if (!requested) fail('PROJECT_PACKAGE_VERSION_MISSING');
    range(requested); dependencies[attr.Include] = requested; masks[attr.Include.toLowerCase()] = assetMask(attr, 'project');
  }
  if (new Set(references).size !== references.length || properties.AssemblyName && !/^[\w.-]+$/u.test(properties.AssemblyName)) fail('PROJECT_INPUT_UNSUPPORTED');
  return { tfm: properties.TargetFramework, assemblyName: properties.AssemblyName || posix.basename(path, '.csproj'), inputs, dependencies, masks, assemblyReferences, sourceMembership, solutionDir, references: references.sort(order) };
}

/** Pure read-only reconstruction. projects is Map<relative csproj, exact bytes>.
 * identity contains no absolute paths, source text or restore-source URLs.
 * references remain private process data; Razor may use the same project plan.
 */
export function buildPackageClosure(root, projects) {
  const packageCache = new Map(), sourceInputs = new Map(); const plans = [];
  try {
    root = realpathSync.native(root);
    const globalUsings = buildGlobalUsings(root, projects);
    const sourceInput = path => {
      if (!projects.has(path)) fail('PROJECT_REFERENCE_UNSUPPORTED');
      if (!sourceInputs.has(path)) sourceInputs.set(path, projectInputs(root, path, projects.get(path),
        { compilerAuthority: existsSync(localFile(root, posix.join(posix.dirname(path), 'obj/project.assets.json'))) }));
      return sourceInputs.get(path);
    };
    for (const [path, bytes] of [...projects].sort(([a], [b]) => order(a, b))) {
      safePath(path);
      try {
      const assetsPath = posix.join(posix.dirname(path), 'obj/project.assets.json');
      const full = localFile(root, assetsPath);
      const generationInputs = [];
      const restoreInputs = [], generationPackages = [];
      let generationStatus = 'VERIFIED';
      const generationDiagnostics = {};
      // Presence and bytes of restore imports are snapshot inputs even when
      // assets are absent. Import-free source-only projects retain their value.
      for (const suffix of ['props', 'targets']) {
        const asset = posix.join(posix.dirname(path), 'obj', `${posix.basename(path)}.nuget.g.${suffix}`);
        const full = localFile(root, asset), bytes = existsSync(full) ? readFileSync(full) : null;
        generationInputs.push({ asset, sha256: bytes ? hash(bytes) : null });
        restoreInputs.push({ path: full, bytes });
      }
      if (!existsSync(full)) {
        generationStatus = classifyPackageGeneration({ restoreInputs, packages: [], tfm: 'net9.0', diagnostics: generationDiagnostics });
        plans.push({ project: path, status: PACKAGE_ASSETS_MISSING, projectSha256: hash(bytes), generationStatus, generationReason: generationDiagnostics.reason, generationFailureCode: generationDiagnostics.failureCode, generationInputs, references: [] }); continue;
      }
      const input = sourceInput(path);
      const assetBytes = readFileSync(full), assets = json(assetBytes);
      const restore = assets.project?.restore, framework = assets.project?.frameworks?.[input.tfm];
      if (assets.version !== 3 || !restore || key(restore.projectPath || '') !== key(localFile(root, path)) ||
          restore.projectStyle !== 'PackageReference' || !framework || !assets.targets?.[input.tfm] ||
          Object.keys(assets.project.frameworks).length !== 1 || restore.originalTargetFrameworks?.join(';') !== input.tfm) fail('ASSETS_PROJECT_MISMATCH');
      const direct = Object.fromEntries(Object.entries(framework.dependencies || {}).filter(([, item]) => item.target === 'Package').map(([id, item]) => [id, item.version]));
      const expected = Object.fromEntries(Object.entries(input.dependencies).map(([id, requested]) => [id.toLowerCase(), requested]));
      const actual = Object.fromEntries(Object.entries(direct).map(([id, requested]) => [id.toLowerCase(), requested]));
      if (Object.keys(actual).length !== Object.keys(direct).length || canonical(Object.keys(actual).sort(order)) !== canonical(Object.keys(expected).sort(order)) ||
          Object.keys(expected).some(id => !sameRange(actual[id], expected[id]))) fail('ASSETS_DEPENDENCY_MISMATCH');
      for (const [id, item] of Object.entries(framework.dependencies || {})) {
        if (item.target !== 'Package') fail('ASSETS_DEPENDENCY_MISMATCH');
        const mask = input.masks[id.toLowerCase()];
        if ((assetFlags(item.include, 'assets') & ~assetFlags(item.exclude, 'assets', 0)) !== mask.includeFlags ||
            assetFlags(item.suppressParent, 'assets', DEFAULT_PRIVATE_ASSETS) !== mask.privateFlags) fail('ASSETS_ASSET_MASK_MISMATCH');
      }
      const refs = Object.keys(restore.frameworks?.[input.tfm]?.projectReferences || {}).map(file =>
        safePath(relative(root, realpathSync.native(file)).split(sep).join('/'))).sort(order);
      if (canonical(refs) !== canonical(input.references) || refs.some(file => !projects.has(file))) fail('ASSETS_PROJECT_REFERENCE_MISMATCH');
      const folders = Object.keys(assets.packageFolders || {});
      if (!folders.length) folders.push(join(process.env.USERPROFILE || '', '.nuget/packages'));
      if (folders.some(folder => !isAbsolute(folder) || /^[/\\]{2}/u.test(folder))) fail('PACKAGE_FOLDER_UNSUPPORTED');
      const packages = [], references = [...input.assemblyReferences], metadataReferences = []; const versions = new Map(), assemblyNames = new Map(input.assemblyReferences.map(ref => [posix.basename(ref.asset).toLowerCase(), ref.sha256]));
      let metadataStatus = 'VERIFIED';
      const selections = new Map(), nodes = new Map(), packageRecords = [];
      for (const [name, target] of Object.entries(assets.targets[input.tfm])) {
        const split = name.lastIndexOf('/'), id = name.slice(0, split).toLowerCase(), selected = name.slice(split + 1);
        if (split < 1 || selections.has(id)) fail('PACKAGE_VERSION_CONFLICT');
        selections.set(id, { version: selected, type: target.type });
      }
      for (const [id, requested] of Object.entries(expected)) {
        const selected = selections.get(id);
        if (selected?.type !== 'package' || !satisfies(selected.version, requested)) fail('DIRECT_PACKAGE_VERSION_MISMATCH');
      }
      const downgradedEdges = [];
      for (const target of Object.values(assets.targets[input.tfm])) {
        for (const [id, requested] of Object.entries(target.dependencies || {})) {
          const selected = selections.get(id.toLowerCase());
          if (!selected) fail('TRANSITIVE_DEPENDENCY_MISMATCH');
          if (!satisfies(selected.version, requested)) downgradedEdges.push({ id, requested });
        }
      }
      for (const [libraryKey, target] of Object.entries(assets.targets[input.tfm]).sort(([a], [b]) => order(a, b))) {
        if (target.type === 'project') continue;
        if (target.type !== 'package') fail('LIBRARY_TYPE_UNSUPPORTED');
        const split = libraryKey.lastIndexOf('/'), id = libraryKey.slice(0, split), version = libraryKey.slice(split + 1);
        if (!/^[\w.-]+$/u.test(id) || !/^\d+(?:\.\d+){1,3}(?:-[\w.-]+)?$/u.test(version)) fail('PACKAGE_ID_INVALID');
        if (versions.has(id.toLowerCase())) fail('PACKAGE_VERSION_CONFLICT');
        versions.set(id.toLowerCase(), version);
        const library = assets.libraries?.[libraryKey];
        const packagePath = `${id.toLowerCase()}/${version.toLowerCase()}`;
        if (library?.type !== 'package' || library.path !== packagePath || !/^[A-Za-z0-9+/]{86}==$/u.test(library.sha512 || '')) fail('LIBRARY_INCONSISTENT');
        const available = folders.filter(folder => existsSync(localFile(folder, packagePath)));
        if (available.length !== 1) fail(available.length ? 'PACKAGE_FOLDER_AMBIGUOUS' : 'PACKAGE_FOLDER_MISSING');
        const packageRoot = localFile(available[0], packagePath);
        const cacheKey = `${key(packageRoot)}:${library.sha512}`;
        let pkg = packageCache.get(cacheKey);
        if (!pkg) {
          const base = `${id.toLowerCase()}.${version.toLowerCase()}.nupkg`;
          const nupkg = readFileSync(localFile(packageRoot, base));
          const sha = readFileSync(localFile(packageRoot, `${base}.sha512`)).toString('ascii').trim();
          const metadata = json(readFileSync(localFile(packageRoot, '.nupkg.metadata')));
          const entries = zipEntries(nupkg);
          if (metadata.version !== 2 || metadata.contentHash !== library.sha512 || hash(nupkg, 'sha512', 'base64') !== sha ||
              packageContentHash(nupkg) !== library.sha512) fail('PACKAGE_SHA512_MISMATCH');
          pkg = { entries, sha512: library.sha512, archiveSha512: sha, assemblies: new Map() }; packageCache.set(cacheKey, pkg);
        }
        const metadata = packageMetadata(pkg.entries, id, version);
        // A DLL-only catalog cannot prove absence of generated helpers/Razor.
        // Preserve compiler metadata eligibility, but veto A3 for this project.
        // Pin risky archive assets AND extracted inventory (including tools
        // sources a target can consume); physical cache paths stay private.
        const risky = /^(?:build|buildTransitive|buildMultiTargeting|analyzers|tools|content|contentFiles)\//iu;
        const assetsToPin = new Set([...pkg.entries.keys()].filter(asset => risky.test(asset)));
        for (const group of ['build', 'buildTransitive', 'buildMultiTargeting', 'analyzers', 'contentFiles']) {
          for (const asset of Object.keys(target[group] || {})) assetsToPin.add(safePath(asset));
        }
        for (const name of ['build', 'buildTransitive', 'buildMultiTargeting', 'analyzers', 'tools', 'content', 'contentFiles']) {
          const visit = asset => {
            const full = localFile(packageRoot, asset);
            if (!existsSync(full)) return;
            if (lstatSync(full).isDirectory()) for (const child of readdirSync(full).sort(order)) visit(`${asset}/${child}`);
            else assetsToPin.add(asset);
          };
          visit(name);
        }
        const generationAssets = [];
        for (const asset of [...assetsToPin].sort(order)) {
          const full = localFile(packageRoot, asset);
          generationAssets.push({ asset, path: full });
          generationInputs.push({ package: libraryKey, asset,
            sha256: existsSync(full) ? hash(readFileSync(full)) : null,
            archiveSha256: pkg.entries.has(asset) ? hash(pkg.entries.get(asset)()) : null });
        }
        generationPackages.push({ target, metadata, entries: pkg.entries, assets: generationAssets });
        // Tag-helper absence in a reference assembly is not runtime absence.
        // Pin every packaged managed image, including alternative runtime assets,
        // to the same verified archive. No restore, load or customer execution.
        try {
          for (const asset of [...pkg.entries.keys()].filter(asset => /\.dll$/iu.test(asset)).sort(order)) {
            const path = localFile(packageRoot, asset), data = readFileSync(path);
            if (!data.equals(pkg.entries.get(asset)())) fail('METADATA_ASSET_TAMPERED');
            // Compiler analyzers are generation inputs, not runtime helper
            // assemblies. Their generator closure is checked independently.
            if (/^analyzers\//iu.test(asset)) continue;
            metadataReferences.push({ path, asset, package: libraryKey, sha256: hash(data) });
          }
        } catch { metadataStatus = 'UNVERIFIED'; }
        const declared = packageDependencies(metadata, input.tfm);
        const dependencies = Object.fromEntries(Object.entries(target.dependencies || {}).map(([id, requested]) => [id.toLowerCase(), requested]));
        if (canonical(Object.keys(declared).sort(order)) !== canonical(Object.keys(dependencies).sort(order)) ||
            Object.keys(declared).some(id => !sameRange(declared[id].requested, dependencies[id]))) fail('PACKAGE_DEPENDENCY_METADATA_MISMATCH');
        nodes.set(id.toLowerCase(), { dependencies: Object.entries(declared).map(([id, edge]) => ({ id, ...edge })) });
        const compile = Object.keys(target.compile || {}).sort(order), selectedAssets = packageReferenceFilter(metadata, compileAssets(pkg.entries, input.tfm));
        packageRecords.push({ id, version, libraryKey, pkg, packageRoot, compile, selectedAssets });
      }
      const projectIds = new Map([[path, '@root']]), graphProjects = new Set(), visiting = new Set();
      const addProject = project => {
        if (visiting.has(project)) fail('PROJECT_REFERENCE_CYCLE');
        if (graphProjects.has(project)) return;
        visiting.add(project); graphProjects.add(project);
        const source = sourceInput(project);
        if (source.tfm !== input.tfm) fail('PROJECT_TARGET_MISMATCH');
        for (const dependency of source.references) {
          if (!projectIds.has(dependency)) {
            const matches = Object.entries(assets.targets[input.tfm]).filter(([name, target]) => {
              const library = assets.libraries?.[name];
              if (target.type !== 'project' || library?.type !== 'project' || !library.msbuildProject) return false;
              return posix.normalize(posix.join(posix.dirname(path), library.msbuildProject.replace(/\\/gu, '/'))) === dependency;
            });
            if (matches.length !== 1) fail('ASSETS_PROJECT_REFERENCE_MISMATCH');
            const [name, target] = matches[0], id = name.slice(0, name.lastIndexOf('/')).toLowerCase();
            if (nearestFramework(input.tfm, [target.framework]) !== target.framework || nodes.has(id) || [...projectIds.values()].includes(id)) fail('ASSETS_PROJECT_REFERENCE_MISMATCH');
            projectIds.set(dependency, id);
          }
          addProject(dependency);
        }
        const edges = Object.entries(source.dependencies).map(([name, requested]) => ({ id: name.toLowerCase(), requested, ...source.masks[name.toLowerCase()] }));
        for (const edge of edges) {
          // Entirely private dependencies do not enter a consumer's restore
          // graph. They remain verified in the referenced project's own plan.
          if (project !== path && edge.privateFlags === ALL_ASSETS) continue;
          const selected = selections.get(edge.id);
          if (selected?.type !== 'package') fail('TRANSITIVE_DEPENDENCY_MISMATCH');
          if (!satisfies(selected.version, edge.requested)) downgradedEdges.push({ id: edge.id, requested: edge.requested });
        }
        const visible = edges.filter(edge => project === path || edge.privateFlags !== ALL_ASSETS);
        for (const dependency of source.references) visible.push({ id: projectIds.get(dependency), includeFlags: ALL_ASSETS, privateFlags: DEFAULT_PRIVATE_ASSETS });
        if (project !== path) {
          const target = Object.entries(assets.targets[input.tfm]).find(([name]) => name.slice(0, name.lastIndexOf('/')).toLowerCase() === projectIds.get(project))?.[1];
          const declared = Object.fromEntries(Object.entries(target?.dependencies || {}).map(([id, requested]) => [id.toLowerCase(), requested]));
          if (canonical(Object.keys(declared).sort(order)) !== canonical(visible.map(edge => edge.id).sort(order)) ||
              visible.some(edge => edge.requested && !sameRange(edge.requested, declared[edge.id]))) fail('PROJECT_DEPENDENCY_METADATA_MISMATCH');
        }
        nodes.set(projectIds.get(project), { dependencies: visible }); visiting.delete(project);
      };
      addProject(path);
      if (Object.values(assets.targets[input.tfm]).filter(target => target.type === 'project').length !== projectIds.size - 1) fail('ASSETS_PROJECT_REFERENCE_MISMATCH');
      const flow = flattenAssetFlow('@root', nodes);
      for (const record of packageRecords) {
        const { id, version, libraryKey, pkg, packageRoot, compile, selectedAssets } = record;
        if (!flow.has(id.toLowerCase())) fail('PACKAGE_GRAPH_UNREACHABLE');
        const compileEnabled = !!(flow.get(id.toLowerCase()) & COMPILE_ASSET);
        // LockFileUtils.ExcludeItems/ClearIfExists preserves a group's path as
        // a synthetic _._ when Compile is excluded. It contributes no assembly
        // and need not exist in the archive; the original group is authoritative.
        const expectedCompile = compileEnabled || !selectedAssets.length ? selectedAssets : [posix.join(posix.dirname(selectedAssets[0]), '_._')];
        if (canonical(compile) !== canonical(expectedCompile)) fail('COMPILE_SELECTION_MISMATCH');
        for (const file of compile) {
          safePath(file);
          if (file.endsWith('/_._')) continue;
          if (!/^(?:ref|lib)\/[^/]+\/[^/]+\.dll$/iu.test(file)) fail('COMPILE_ASSET_UNSUPPORTED');
          let assembly = pkg.assemblies.get(file);
          if (!assembly) {
            const diskPath = localFile(packageRoot, file), data = readFileSync(diskPath);
            if (!pkg.entries.has(file) || !data.equals(pkg.entries.get(file)())) fail('COMPILE_ASSET_TAMPERED');
            assembly = { path: diskPath, sha256: hash(data), asset: file, package: libraryKey }; pkg.assemblies.set(file, assembly);
          }
          const name = posix.basename(file).toLowerCase();
          if (assemblyNames.has(name) && assemblyNames.get(name) !== assembly.sha256) fail('ASSEMBLY_VERSION_CONFLICT');
          if (!assemblyNames.has(name)) references.push(assembly);
          assemblyNames.set(name, assembly.sha256);
        }
        packages.push({ id, version, sha512: pkg.sha512, archiveSha512: pkg.archiveSha512, compile, includeFlags: flow.get(id.toLowerCase()) });
      }
      if (Object.keys(input.dependencies).some(id => !versions.has(id.toLowerCase()))) fail('DIRECT_PACKAGE_MISSING');
      const buildInputs = [];
      for (const record of packageRecords) {
        for (const file of record.pkg.entries.keys()) {
          if (!/^(?:build(?:Transitive|MultiTargeting)?\/.*\.(?:props|targets)|analyzers\/.*\.dll)$/iu.test(file)) continue;
          const full = localFile(record.packageRoot, file), bytes = readFileSync(full);
          if (!bytes.equals(record.pkg.entries.get(file)())) fail('PACKAGE_BUILD_INPUT_TAMPERED');
          buildInputs.push({ path: full, bytes, sha256: hash(bytes), analyzer: file.startsWith('analyzers/') });
        }
      }
      // NU1605 does not by itself authorize a downgrade. Only an actual framework
      // replacement satisfying every mismatched edge explains this graph.
      if (downgradedEdges.some(edge => !packageRecords.find(record => record.id.toLowerCase() === edge.id.toLowerCase())?.compile.length)) fail('TRANSITIVE_DEPENDENCY_MISMATCH');
      const compiler = resolveCompilerReferences({ root, project: path, input, sourceInput, expected: references, buildInputs,
        parseOptions: globalUsings.plans.find(plan => plan.project === path)?.targets.find(target => target.tfm === input.tfm)?.parseOptions,
        globalUsingsFile: globalUsings.plans.find(plan => plan.project === path && plan.status === 'VERIFIED')?.targets.find(target => target.tfm === input.tfm)?.file });
      for (const edge of downgradedEdges) {
        const files = packageRecords.find(record => record.id.toLowerCase() === edge.id.toLowerCase()).compile.filter(file => file.endsWith('.dll'));
        if (!files.length || files.some(file => !compiler.references.some(ref => ref.framework &&
            posix.basename(ref.path.replace(/\\/gu, '/')).toLowerCase() === posix.basename(file).toLowerCase() && satisfies(ref.frameworkVersion, edge.requested)))) fail('TRANSITIVE_DEPENDENCY_MISMATCH');
      }
      generationStatus = classifyPackageGeneration({ restoreInputs, packages: generationPackages, tfm: input.tfm, diagnostics: generationDiagnostics });
      const identity = { project: path, status: 'VERIFIED', tfm: input.tfm, assemblyName: input.assemblyName, inputs: input.inputs,
        assetsSha256: hash(assetBytes), projectReferences: refs, sourceMembership: compiler.sourceMembership, packages,
        compilerReferenceIdentity: compiler.compilerReferenceIdentity,
        assemblies: compiler.references.map(({ asset, package: pkg, sha256 }) => ({ asset, package: pkg, sha256 })),
        generationStatus, generationReason: generationDiagnostics.reason, generationFailureCode: generationDiagnostics.failureCode, generationInputs, generationProfileSha256: PACKAGE_GENERATION_PROFILE_SHA256,
        metadataStatus, metadataAssemblies: metadataStatus === 'VERIFIED' ? metadataReferences.map(({ asset, package: pkg, sha256 }) => ({ asset, package: pkg, sha256 })) : [] };
      plans.push({ ...identity, references: compiler.references, metadataReferences, sdkRegexGenerator: compiler.sdkRegexGenerator,
        compilerPhysicalInputs: compiler.compilerPhysicalInputs, identitySha256: hash(canonical(identity)) });
      } catch (error) {
        const reason = /: ([A-Z_]+)\./u.exec(error.message)?.[1] || 'PACKAGE_INPUT_UNREADABLE';
        plans.push({ project: path, status: 'PACKAGE_CONTEXT_UNVERIFIED', reason, projectSha256: hash(bytes), references: [] });
      }
    }
    const sourceOnly = (path, active = new Set()) => {
      if (active.has(path)) return false;
      active = new Set(active); active.add(path);
      const globals = globalUsings.plans.find(item => item.project === path);
      if (globals?.status !== 'VERIFIED' || globals.targets.length !== 1) return false;
      const input = sourceInput(path);
      return !Object.keys(input.dependencies).length && !input.assemblyReferences.length &&
        input.references.every(dependency => projects.has(dependency) && sourceOnly(dependency, active));
    };
    for (const plan of plans) {
      const globals = globalUsings.plans.find(item => item.project === plan.project);
      plan.globalUsings = globals;
      try {
        const input = sourceInput(plan.project);
        if (plan.status !== 'VERIFIED') plan.sourceMembership = input.sourceMembership;
        plan.compileFiles = compileInventory(root, plan);
      } catch {
        delete plan.sourceMembership;
        plan.reason ||= 'PROJECT_SOURCE_MEMBERSHIP_UNPROVEN';
        if (plan.status === 'VERIFIED') plan.status = 'PACKAGE_CONTEXT_UNVERIFIED';
      }
      // An unrestored project can use a literal source graph and the existing
      // metadata universe. Unproven project references keep the legacy behavior.
      if (plan.status === PACKAGE_ASSETS_MISSING && globals.status === 'VERIFIED' && globals.targets.length === 1 &&
          plans.filter(item => posix.dirname(item.project) === posix.dirname(plan.project)).length === 1) {
        try {
          const input = projectInputs(root, plan.project, projects.get(plan.project));
          if (!sourceOnly(plan.project) ||
              input.references.some(path => !projects.has(path) ||
                globalUsings.plans.find(item => item.project === path)?.status !== 'VERIFIED' ||
                globalUsings.plans.find(item => item.project === path)?.targets.length !== 1)) continue;
          // A literal unrestored source graph still binds each tree to its own
          // parse context and project references; unknown imports never opt in.
          if (!plan.sourceMembership || !plan.compileFiles) continue;
          Object.assign(plan, { tfm: input.tfm, assemblyName: input.assemblyName, projectReferences: input.references, inputs: input.inputs,
            globalCompilation: true });
        } catch { /* No new semantic context without a proven literal graph. */ }
      }
    }
    // Run only the pinned SDK Regex binary, against the complete proven source
    // graph. Unsupported dependencies stop the affected generator project only.
    for (const owner of plans.filter(plan => plan.status === 'VERIFIED' && plan.sdkRegexGenerator)) {
      try {
        const component = new Set();
        const visit = plan => {
          if (!plan || plan.status !== 'VERIFIED' || !plan.compileFiles) throw Error();
          if (component.has(plan.project)) return;
          component.add(plan.project);
          for (const path of plan.projectReferences) visit(plans.find(candidate => candidate.project === path));
        };
        visit(owner);
        const graph = plans.filter(plan => component.has(plan.project)).map(plan => ({ project: plan.project,
          assemblyName: plan.assemblyName, projectReferences: plan.projectReferences, references: plan.references,
          outputKind: plan.compilerReferenceIdentity.outputKind, compilerOptions: plan.compilerReferenceIdentity.compilerOptions,
          files: plan.compileFiles, sdkRegexGenerator: plan.sdkRegexGenerator,
          parseOptions: plan.globalUsings.targets[0].parseOptions, globalUsings: [plan.globalUsings.targets[0].file] }));
        const result = sdkRegexSources(graph, root);
        if (!result.generatedSources || !Array.isArray(result.generatedSources[owner.project])) throw Error();
        owner.generatedSources = result.generatedSources[owner.project];
        owner.compilerReferenceIdentity = { ...owner.compilerReferenceIdentity,
          analyzerAuthority: 'PE_METADATA_AND_SDK_REGEX_GENERATOR_DRIVER',
          generatedSourcesSha256: hash(canonical(owner.generatedSources)), generatedSourceCount: owner.generatedSources.length };
        owner.identitySha256 = hash(canonical({ prior: owner.identitySha256, compilerReferenceIdentity: owner.compilerReferenceIdentity }));
      } catch {
        owner.status = 'PACKAGE_CONTEXT_UNVERIFIED'; owner.reason = 'REFERENCE_PATH_GENERATION_UNSUPPORTED'; owner.references = [];
        delete owner.generatedSources;
      }
    }
    const identity = { schemaVersion: PACKAGE_CLOSURE_SCHEMA, projects: plans.map(({ references, metadataReferences, compilerPhysicalInputs, globalUsings: globals, ...plan }) => plan),
      globalUsingsSha256: globalUsings.sha256 };
    return freeze({ root, plans, identity, globalUsings, sha256: hash(canonical(identity)) });
  } catch (error) {
    if (error instanceof CsharpDotnetAdapterError) throw error;
    fail('PACKAGE_INPUT_UNREADABLE');
  }
}

export function assertPackageClosureInputs(closure, projects = null) {
  if (!closure) return;
  try {
    assertGlobalUsingsInputs(closure.globalUsings, projects);
    compileSdkInputs();
    for (const plan of closure.plans.filter(plan => !projects || projects.includes(plan.project))) {
      if (plan.sourceMembership && canonical(compileInventory(closure.root, plan)) !== canonical(plan.compileFiles)) fail('PROJECT_SOURCE_MEMBERSHIP_CHANGED');
      const path = posix.join(posix.dirname(plan.project), 'obj/project.assets.json');
      if (plan.status !== 'VERIFIED') {
        if (plan.status !== PACKAGE_ASSETS_MISSING || existsSync(localFile(closure.root, path))) fail('ASSETS_CHANGED');
        if (plan.inputs?.some(input => (existsSync(localFile(closure.root, input.path)) ? hash(readFileSync(localFile(closure.root, input.path))) : null) !== input.sha256)) fail('ASSETS_CHANGED');
        continue;
      }
      if (hash(readFileSync(localFile(closure.root, path))) !== plan.assetsSha256 ||
          plan.inputs.some(input => {
            const full = localFile(closure.root, input.path);
            return (existsSync(full) ? hash(readFileSync(full)) : null) !== input.sha256;
          })) fail('ASSETS_CHANGED');
      assertCompilerReferenceInputs(plan);
      for (const name of ['Directory.Build.props', 'Directory.Build.targets', 'Directory.Packages.props']) {
        if (plan.inputs.some(input => posix.basename(input.path) === name && input.sha256 !== null)) continue;
        let ancestor = dirname(closure.root);
        while (ancestor !== dirname(ancestor)) {
          if (existsSync(join(ancestor, name))) fail('EXTERNAL_BUILD_INPUT_UNSUPPORTED');
          ancestor = dirname(ancestor);
        }
      }
    }
  } catch (error) {
    if (error instanceof CsharpDotnetAdapterError) throw error;
    fail('PACKAGE_INPUT_UNREADABLE');
  }
}

export async function packageClosureForContext(context) {
  const paths = context.configuration?.projectFiles || [];
  if (!paths.length) return null;
  const root = context.configuration?.repositoryRoot || context.repositoryRootIdentity;
  const projects = new Map();
  for (const path of paths) projects.set(path.replace(/\\/gu, '/'), Buffer.from(await context.readSource(path)));
  // Synthetic contexts with an opaque repository identity have no disk authority.
  if (!root || !existsSync(root)) return null;
  return buildPackageClosure(root, projects);
}

export function compilationPlan(closure, path, files, { composition = false } = {}) {
  if (!closure || !projectContextForFile(closure, path).verified) return null;
  const owner = provenCompileOwners(closure, path)[0];
  if (!owner || owner.status !== 'VERIFIED' && !owner.globalCompilation) return null;
  // Every compilation gets all of its actual Compile members. A nested project
  // boundary does not remove a source from its parent's default glob.
  let cache = null;
  const cacheKey = `${composition ? 'COMPOSITION' : 'COMPILATION'}:${owner.project}`;
  if (Object.isFrozen(closure) && immutableFiles(files)) {
    if (!planCaches.has(closure)) planCaches.set(closure, new WeakMap());
    const byFiles = planCaches.get(closure);
    if (!byFiles.has(files)) byFiles.set(files, new Map());
    cache = byFiles.get(files);
    if (cache.has(cacheKey)) return cache.get(cacheKey);
  }
  const projects = new Set();
  let complete = true;
  const visit = plan => {
    if (projects.has(plan.project)) return;
    projects.add(plan.project);
    for (const project of plan.projectReferences) {
      const dependency = closure.plans.find(item => item.project === project);
      if (!dependency || dependency.globalUsings.status !== 'VERIFIED' || dependency.globalUsings.targets.length !== 1 || dependency.status !== 'VERIFIED' && !dependency.globalCompilation) {
        complete = false; continue;
      }
      if (dependency.tfm !== owner.tfm) {
        complete = false; continue;
      }
      visit(dependency);
    }
  };
  visit(owner);
  // Literal source-only projects share a composition index, while each tree is
  // still bound by its own Roslyn compilation. A downstream Web composition
  // can register an implementation used by an upstream Service. Include only
  // the proven ProjectReference component, never unrelated solution sources.
  if (composition && owner.globalCompilation) {
    let expanded;
    do {
      expanded = false;
      for (const plan of closure.plans) {
        if (!plan.globalCompilation || plan.tfm !== owner.tfm || projects.has(plan.project) ||
            !plan.projectReferences.some(project => projects.has(project))) continue;
        visit(plan);
        expanded = true;
      }
    } while (expanded);
  }
  if (!complete) return null;
  const graphPlans = closure.plans.filter(plan => projects.has(plan.project));
  const available = new Set(files.map(file => file.path));
  if (graphPlans.some(plan => !plan.compileFiles || plan.compileFiles.some(path => !available.has(path)))) return null;
  // The current worker binds one semantic model to each physical source tree.
  // Preserve every project's Compile inventory, but never flatten overlapping
  // ProjectReference compilations into that representation.
  const memberships = graphPlans.flatMap(plan => plan.compileFiles);
  if (new Set(memberships).size !== memberships.length) return null;
  // Payloads are shared by the worker. Distinct project decoding options for a
  // shared source cannot be represented by one text tree; stop that graph.
  for (const file of files) {
    const members = provenCompileOwners(closure, file.path);
    if (members.some(plan => projects.has(plan.project)) && new Set(members.map(plan =>
      plan.globalUsings?.status === 'VERIFIED' ? plan.globalUsings.targets[0]?.parseOptions.codePage ?? null : null)).size > 1) return null;
  }
  const selected = files.filter(file => graphPlans.some(plan => compileMember(plan, file.path) === true));
  const graph = closure.plans.filter(plan => projects.has(plan.project)).map(plan => ({ project: plan.project,
    assemblyName: plan.assemblyName, projectReferences: plan.projectReferences, references: plan.references,
    packageStatus: plan.status, referenceAuthority: plan.compilerReferenceIdentity?.authority || null,
    outputKind: plan.compilerReferenceIdentity?.outputKind || 'library',
    compilerOptions: plan.compilerReferenceIdentity?.compilerOptions || null,
    sdkRegexGenerator: plan.sdkRegexGenerator || null, generatedSources: plan.generatedSources || [],
    parseOptions: plan.globalUsings.targets.find(target => target.tfm === plan.tfm)?.parseOptions,
    globalUsings: plan.globalUsings.targets.filter(target => target.tfm === plan.tfm).map(target => target.file),
    files: selected.filter(file => compileMember(plan, file.path) === true).map(file => file.path) }));
  // All owners in a source-only component use the same request/snapshot. The
  // root identifies the payload; graph.files retains actual Compile ownership.
  const root = composition && owner.globalCompilation ? graphPlans[0] : owner;
  const result = freeze({ project: root.project, tfm: root.tfm,
    files: selected.map(file => Object.isFrozen(file) ? file : { path: file.path, content: file.content }), references: root.references, graph,
    sha256: hash(canonical({ closureSha256: closure.sha256, root: root.project, projects: graph.map(project => project.project) })) });
  if (cache) {
    cache.set(cacheKey, result);
    if (composition && owner.globalCompilation) for (const plan of graphPlans) cache.set(`COMPOSITION:${plan.project}`, result);
  }
  return result;
}

export function projectContextForFile(closure, path) {
  if (!closure) return { verified: true, project: null, dependencies: [] };
  const explicitProject = closure.plans.find(plan => plan.project === path);
  // Even an unverified second compilation is an ambiguous file authority. Its
  // source still enters proven parents' compilations; it cannot acquire a file
  // claim by silently choosing the one context that happens to be available.
  const owners = explicitProject ? [explicitProject] : compileOwners(closure, path);
  const owner = owners[0], dependencies = [], visiting = new Set(), visited = new Set();
  let reason = owners.length !== 1 || !explicitProject && compileMember(owner, path) !== true ?
    owners.length ? 'PARSE_CONTEXT_MEMBERSHIP_UNPROVEN' : compileOwners(closure, path).length ? 'PROJECT_CONTEXT_UNPROVEN' : 'PROJECT_SOURCE_EXCLUDED' : null;
  const visit = plan => {
    if (!plan || visiting.has(plan.project)) { reason ||= 'PROJECT_GRAPH_INVALID'; return; }
    if (visited.has(plan.project)) return;
    visited.add(plan.project); dependencies.push(plan.project); visiting.add(plan.project);
    if (closure.plans.filter(item => posix.dirname(item.project) === posix.dirname(plan.project)).length !== 1 ||
        plan.globalUsings?.status !== 'VERIFIED' || plan.globalUsings.targets.length !== 1 ||
        plan.status !== 'VERIFIED' && !plan.globalCompilation) reason ||= plan.reason || plan.globalUsings?.reason || plan.status;
    else {
      if (plan.tfm !== owner.tfm) reason ||= 'TARGET_GRAPH_MISMATCH';
      for (const project of plan.projectReferences) visit(closure.plans.find(item => item.project === project));
    }
    visiting.delete(plan.project);
  };
  visit(owner);
  return { verified: !reason, project: owner?.project || null, dependencies, reasonCode: reason ? 'PACKAGE_CONTEXT_UNVERIFIED' : null, detailCode: reason };
}
