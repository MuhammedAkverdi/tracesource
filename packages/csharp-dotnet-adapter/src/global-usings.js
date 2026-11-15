// Bounded, read-only SDK 9.0.318 global-using reconstruction. No MSBuild execution.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, dirname, posix, relative, sep, isAbsolute } from 'node:path';

export const GLOBAL_USINGS_UNVERIFIED = 'CSHARP_GLOBAL_USINGS_UNVERIFIED';
export const GLOBAL_USINGS_SCHEMA = 'trace.csharp.global-usings/2';
export const GLOBAL_USINGS_SDK = '9.0.318';
const hash = value => createHash('sha256').update(value).digest('hex');
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const canonical = value => JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort(order).map(key => [key, item[key]])) : item);
const unsupported = reason => { throw new Error(reason); };
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
}
function local(root, path, checkedAncestors = null) {
  if (!path || path.includes('\\') || path.includes(':') || path.startsWith('/') || path.split('/').some(p => !p || p === '.' || p === '..')) unsupported('PATH_UNSUPPORTED');
  let current = root;
  for (const part of path.split('/')) {
    current = join(current, part);
    if (!checkedAncestors?.has(current)) {
      if (existsSync(current) && lstatSync(current).isSymbolicLink()) unsupported('LINK_UNSUPPORTED');
      checkedAncestors?.add(current);
    }
  }
  if (existsSync(current)) {
    const rel = relative(root, realpathSync.native(current));
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) unsupported('PATH_ESCAPE');
  }
  return current;
}
export function xml(bytes, rootName = 'Project') {
  const source = bytes.toString('utf8').replace(/^\uFEFF/u, '').replace(/<!--[\s\S]*?-->/gu, '').replace(/^\s*<\?xml[^?]*\?>/u, '');
  if (source.includes('\uFFFD') || /<!|<\?/u.test(source)) unsupported('XML_UNSUPPORTED');
  const root = { name: '', attrs: {}, children: [], text: '' }, stack = [root];
  const tokens = /<[^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*>|[^<]+/gu;
  let consumed = '';
  for (const match of source.matchAll(tokens)) {
    const token = match[0]; consumed += token;
    if (!token.startsWith('<')) { stack.at(-1).text += token; continue; }
    if (token.startsWith('</')) {
      if (stack.length === 1 || token !== `</${stack.at(-1).name}>`) unsupported('XML_UNSUPPORTED');
      stack.pop(); continue;
    }
    const tag = /^<([\w.:-]+)([\s\S]*?)(\/?)>$/u.exec(token);
    if (!tag) unsupported('XML_UNSUPPORTED');
    const attrs = {}; let rest = tag[2].trim();
    while (rest) {
      const attr = /^([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*/u.exec(rest);
      if (!attr || Object.hasOwn(attrs, attr[1])) unsupported('XML_UNSUPPORTED');
      const value = attr[2] ?? attr[3];
      if (/&(?!amp;|quot;|apos;|lt;|gt;)/u.test(value)) unsupported('XML_UNSUPPORTED');
      attrs[attr[1]] = value.replace(/&quot;/gu, '"').replace(/&apos;/gu, "'").replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
      rest = rest.slice(attr[0].length);
    }
    const parent = stack.at(-1), node = { name: tag[1], attrs, text: '', children: [], parent };
    parent.children.push(node); if (!tag[3]) stack.push(node);
  }
  if (consumed !== source || stack.length !== 1 || root.children.length !== 1 || root.children[0].name !== rootName || root.text.trim()) unsupported('XML_UNSUPPORTED');
  return root.children[0];
}
const literal = value => {
  if (/[$@%]\(|[&*?]/u.test(value)) unsupported('EXPRESSION_UNSUPPORTED');
  return value.trim();
};
function unconditional(node) {
  for (let parent = node; parent?.name; parent = parent.parent) {
    if (Object.keys(parent.attrs).some(key => key.toLowerCase() === 'condition') || ['choose', 'when', 'otherwise', 'target'].includes(parent.name.toLowerCase())) unsupported('CONDITION_UNSUPPORTED');
  }
}
const relevantProperties = new Set(['ImplicitUsings', 'TargetFramework', 'TargetFrameworks', 'AssemblyName',
  'DefineConstants', 'LangVersion', 'Configuration', 'DisableImplicitFrameworkDefines', 'CodePage']);
const forbiddenProperties = /^(?:DirectoryBuild(?:Props|Targets)Path|ImportDirectoryBuild(?:Props|Targets)|GeneratedGlobalUsingsFile|IntermediateOutputPath|BaseIntermediateOutputPath|MSBuildProjectExtensionsPath|CustomBefore.*|CustomAfter.*|BeforeMicrosoft.*|AfterMicrosoft.*|LanguageTargets|UsingMicrosoftNETSdk.*|.*Define.*|TargetFrameworkIdentifier|TargetFrameworkVersion|TargetPlatform.*|SupportedNET.*|DisableDiagnosticTracing|DebugSymbols)$/iu;
function usingItems(node) {
  unconditional(node);
  if (Object.keys(node.attrs).some(key => !['Include', 'Remove', 'Alias', 'Static'].includes(key))) unsupported('USING_ITEM_UNSUPPORTED');
  const operations = ['Include', 'Remove'].filter(key => Object.hasOwn(node.attrs, key));
  if (operations.length !== 1) unsupported('USING_ITEM_UNSUPPORTED');
  const metadata = { Alias: node.attrs.Alias, Static: node.attrs.Static };
  for (const child of node.children) {
    unconditional(child);
    if (!['Alias', 'Static'].includes(child.name) || metadata[child.name] !== undefined || child.children.length || Object.keys(child.attrs).length) unsupported('USING_ITEM_UNSUPPORTED');
    metadata[child.name] = child.text.trim();
  }
  const includes = literal(node.attrs[operations[0]]).split(';').map(value => value.trim());
  if (includes.some(value => !/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/u.test(value))) unsupported('NAMESPACE_UNSUPPORTED');
  const alias = metadata.Alias === undefined ? '' : literal(metadata.Alias);
  const staticValue = metadata.Static === undefined ? 'false' : literal(metadata.Static).toLowerCase();
  if (alias && !/^[A-Za-z_]\w*$/u.test(alias) || !['true', 'false'].includes(staticValue) || alias && staticValue === 'true' || alias && includes.length !== 1) unsupported('USING_METADATA_UNSUPPORTED');
  return includes.map(include => ({ operation: operations[0], include: include.replace(/^global::/u, ''), alias, static: staticValue === 'true' }));
}
function apply(items, operations) {
  for (const item of operations) {
    if (item.operation === 'Remove') items = items.filter(prior => prior.include.toLowerCase() !== item.include.toLowerCase());
    else items.push(item);
  }
  return items;
}
const directive = item => `global using ${item.alias ? `${item.alias} = ` : item.static ? 'static ' : ''}global::${item.include};`;
export function generatedDirectives(content) {
  const text = content.replace(/^\uFEFF/u, '').replace(/\/\/[^\r\n]*/gu, '').replace(/\/\*[\s\S]*?\*\//gu, '').trim();
  const pattern = /global\s+using\s+(?:(static)\s+|([A-Za-z_]\w*)\s*=\s*)?(?:global::)?([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*;/gu;
  const matches = [...text.matchAll(pattern)];
  if (text.replace(pattern, '').trim() || content.includes('\uFFFD')) unsupported('GENERATED_SOURCE_UNSUPPORTED');
  return [...new Set(matches.map(match => directive({ include: match[3], alias: match[2] || '', static: !!match[1] })))].sort(order);
}
let installedSdk;
function sdkRoot() {
  if (installedSdk) return installedSdk;
  const listing = execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8', windowsHide: true, timeout: 10000,
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' } });
  const locations = [...listing.matchAll(/^9\.0\.318\s+\[([^\]\r\n]+)\]\s*$/gmu)];
  if (locations.length !== 1) unsupported('SDK_PIN_UNAVAILABLE');
  installedSdk = realpathSync.native(join(locations[0][1], GLOBAL_USINGS_SDK, 'Sdks')); return installedSdk;
}
function sdkItems(sdk, tfm, inputs, physical) {
  // These are source file identities, not namespace tables. Namespace entries
  // are read from the pinned SDK itself, including its item-level conditions.
  const paths = ['Microsoft.NET.Sdk/targets/Microsoft.NET.Sdk.CSharp.props'];
  if (sdk === 'Microsoft.NET.Sdk.Web') paths.push('Microsoft.NET.Sdk.Web/Targets/Sdk.Server.props');
  if (sdk === 'Microsoft.NET.Sdk.Worker') paths.push('Microsoft.NET.Sdk.Worker/targets/Microsoft.NET.Sdk.Worker.props');
  if (!['Microsoft.NET.Sdk', 'Microsoft.NET.Sdk.Web', 'Microsoft.NET.Sdk.Razor', 'Microsoft.NET.Sdk.Worker'].includes(sdk)) unsupported('SDK_UNSUPPORTED');
  if (!/^net(?:[6-9]|[1-9]\d+)\.\d+$/u.test(tfm)) unsupported('TARGET_FRAMEWORK_UNSUPPORTED');
  const items = [];
  for (const path of paths) {
    const full = local(sdkRoot(), path), bytes = readFileSync(full);
    inputs.push({ path: `sdk/${GLOBAL_USINGS_SDK}/${path}`, sha256: hash(bytes) }); physical.set(full, hash(bytes));
    const document = xml(bytes);
    for (const group of document.children) {
      const usings = group.children.filter(child => child.name === 'Using'); if (!usings.length) continue;
      const expected = path.includes('CSharp.props') ? "'$(ImplicitUsings)' == 'true' Or '$(ImplicitUsings)' == 'enable'"
        : "'$(Language)' == 'C#' AND ('$(ImplicitUsings)' == 'true' or '$(ImplicitUsings)' == 'enable')";
      if (group.name !== 'ItemGroup' || group.attrs.Condition !== expected) unsupported('SDK_RULE_UNSUPPORTED');
      for (const node of usings) {
        if (node.attrs.Condition && node.attrs.Condition !== "'$(TargetFrameworkIdentifier)' != '.NETFramework'") unsupported('SDK_RULE_UNSUPPORTED');
        if (Object.keys(node.attrs).some(key => !['Include', 'Condition'].includes(key)) || node.children.length) unsupported('SDK_RULE_UNSUPPORTED');
        const include = literal(node.attrs.Include);
        if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/u.test(include)) unsupported('SDK_RULE_UNSUPPORTED');
        items.push({ operation: 'Include', include, alias: '', static: false });
      }
    }
  }
  return items;
}

// The supported rule interpreter is tied to exact local SDK source bytes.
// Unknown SDK rules cannot silently supply an incomplete symbol set.
const parseRulePins = {
  'Microsoft.NET.Sdk.props': '140bf7bbb85268c497fe78facd7abf0ca76bfbffa733f82f38c51d65f18aed17',
  'Microsoft.NET.Sdk.CSharp.props': '1cb4c9a0a55a062a7b7d4336ac76eff17e0228adb3dc769439d994beba0c467c',
  'Microsoft.NET.Sdk.CSharp.targets': 'f05ee0aec38b9b74207809e9212162aa8de1117ecdc14276b5e07dbe777c6954',
  'Microsoft.NET.Sdk.BeforeCommon.targets': '68f1a16b71387be481b3f49e2cbd11242e86300cade8f5610193ea05076d006a',
  'Microsoft.NET.SupportedTargetFrameworks.props': '18a7f7cbaccc85f2fda7a343622fef3e9692225c0c3dba854b0b62ef09bbf9e8'
};
function sdkParseOptions(tfm, properties, inputs, physical) {
  const sources = {};
  for (const [name, expected] of Object.entries(parseRulePins)) {
    const path = `Microsoft.NET.Sdk/targets/${name}`, full = local(sdkRoot(), path), bytes = readFileSync(full), sha256 = hash(bytes);
    inputs.push({ path: `sdk/${GLOBAL_USINGS_SDK}/${path}`, sha256 }); physical.set(full, sha256);
    if (sha256 !== expected) unsupported('SDK_PARSE_RULE_UNSUPPORTED');
    sources[name] = bytes.toString('utf8');
  }
  const version = tfm.slice(3), [major, minor] = version.split('.').map(Number);
  const supported = [...sources['Microsoft.NET.SupportedTargetFrameworks.props'].matchAll(/SupportedNETCoreAppTargetFramework Include="\.NETCoreApp,Version=v(\d+\.\d+)"/gu)].map(match => match[1]);
  if (!supported.includes(version)) unsupported('SDK_PARSE_TARGET_UNSUPPORTED');
  const configuration = properties.Configuration || 'Debug';
  if (!['Debug', 'Release'].includes(configuration)) unsupported('CONFIGURATION_UNSUPPORTED');
  const disable = properties.DisableImplicitFrameworkDefines || 'false';
  if (!['true', 'false'].includes(disable.toLowerCase())) unsupported('FRAMEWORK_DEFINES_UNSUPPORTED');
  const defines = (properties.DefineConstants ?? 'TRACE').split(';').map(value => value.trim()).filter(Boolean);
  defines.push(configuration.toUpperCase());
  if (disable.toLowerCase() !== 'true') {
    defines.push('NET', `NET${major}_${minor}`, 'NETCOREAPP');
    for (const candidate of supported) {
      const [a, b] = candidate.split('.').map(Number);
      if (a < major || a === major && b <= minor) defines.push(`${a >= 5 ? 'NET' : 'NETCOREAPP'}${candidate.replace('.', '_')}_OR_GREATER`);
    }
  }
  if (defines.some(value => !/^[A-Za-z_]\w*$/u.test(value))) unsupported('DEFINE_CONSTANTS_UNSUPPORTED');
  const languageVersion = properties.LangVersion || String(major + 4) + '.0';
  if (!/^(?:[1-9]|1[0-3])(?:\.0)?$/u.test(languageVersion)) unsupported('LANG_VERSION_UNSUPPORTED');
  const codePage = properties.CodePage === undefined ? null : Number(properties.CodePage);
  if (codePage !== null && (!/^(1254|65001)$/u.test(properties.CodePage) || ![1254, 65001].includes(codePage))) unsupported('CODE_PAGE_UNSUPPORTED');
  return { preprocessorSymbols: [...new Set(defines)].sort(order), languageVersion, codePage };
}

export function buildGlobalUsings(root, projects) {
  root = realpathSync.native(root);
  let physical = new Map(), directories = new Map();
  const allPhysical = new Map(), allDirectories = new Map(), plans = [], sdkSelections = new Map();
  const read = (path, inputs, required = false) => {
    const full = local(root, path), bytes = existsSync(full) ? readFileSync(full) : null;
    physical.set(full, bytes ? hash(bytes) : null); inputs.push({ path, sha256: bytes ? hash(bytes) : null });
    if (!bytes && required) unsupported('INPUT_MISSING'); return bytes;
  };
  const nearest = (project, name, inputs) => {
    let dir = posix.dirname(project);
    while (true) {
      const path = posix.join(dir, name), bytes = read(path, inputs);
      if (bytes) return { path, bytes };
      if (dir === '.') {
        // MSBuild also searches above the repository. Such an input cannot be
        // admitted as repository authority; do not silently assume it is absent.
        let ancestor = dirname(root);
        while (ancestor !== dirname(ancestor)) {
          const candidate = join(ancestor, name);
          physical.set(candidate, existsSync(candidate) ? hash(readFileSync(candidate)) : null);
          if (existsSync(candidate)) unsupported('EXTERNAL_BUILD_INPUT_UNSUPPORTED');
          ancestor = dirname(ancestor);
        }
        return null;
      }
      dir = posix.dirname(dir);
    }
  };
  for (const [project, bytes] of [...projects].sort(([a], [b]) => order(a, b))) {
    physical = new Map(); directories = new Map();
    const inputs = [], targets = [];
    try {
      if (!read(project, inputs, true).equals(bytes)) unsupported('PROJECT_SNAPSHOT_MISMATCH');
      const document = xml(bytes), sdk = literal(document.attrs.Sdk || '');
      if (Object.keys(document.attrs).some(key => !['Sdk', 'ToolsVersion', 'xmlns'].includes(key))) unsupported('SDK_UNSUPPORTED');
      const props = nearest(project, 'Directory.Build.props', inputs), targetFile = nearest(project, 'Directory.Build.targets', inputs);
      const globalJson = nearest(project, 'global.json', inputs);
      if (globalJson) {
        let settings;
        try { settings = JSON.parse(globalJson.bytes.toString('utf8').replace(/^\uFEFF/u, '')); } catch { unsupported('SDK_PIN_UNVERIFIED'); }
        if (!/^\d+\.\d+\.\d+$/u.test(settings.sdk?.version || '') || settings['msbuild-sdks']) unsupported('SDK_PIN_UNVERIFIED');
        // SDK selection honors global.json rollForward. This CLI query only
        // resolves the installed SDK; it does not evaluate/build the project.
        if (!sdkSelections.has(globalJson.path)) {
          let selected;
          try {
            selected = execFileSync('dotnet', ['--version'], { cwd: dirname(local(root, globalJson.path)), encoding: 'utf8',
              windowsHide: true, timeout: 10000, env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1',
                DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1' } }).trim();
          } catch { unsupported('SDK_PIN_UNVERIFIED'); }
          sdkSelections.set(globalJson.path, selected);
        }
        if (sdkSelections.get(globalJson.path) !== GLOBAL_USINGS_SDK) unsupported('SDK_PIN_UNVERIFIED');
      }
      const expand = (path, doc, active = new Set()) => {
        if (active.has(path)) unsupported('IMPORT_CYCLE'); active.add(path); const nodes = [];
        const visit = node => {
          const propertyName = [...relevantProperties].find(name => name.toLowerCase() === node.name.toLowerCase());
          if (node.name.toLowerCase() === 'import') {
            unconditional(node);
            if (Object.keys(node.attrs).some(key => key !== 'Project')) unsupported('IMPORT_UNSUPPORTED');
            const included = posix.normalize(posix.join(posix.dirname(path), literal(node.attrs.Project || '').replace(/\\/gu, '/')));
            nodes.push(...expand(included, xml(read(included, inputs, true)), new Set(active))); return;
          }
          if (node.name.toLowerCase() === 'sdk') unsupported('SDK_UNSUPPORTED');
          if (propertyName || forbiddenProperties.test(node.name)) {
            unconditional(node);
            if (!propertyName && forbiddenProperties.test(node.name) || node.children.length || Object.keys(node.attrs).length) unsupported('PROPERTY_UNSUPPORTED');
            const value = propertyName === 'DefineConstants' ? node.text.trim() : literal(node.text);
            if (propertyName === 'DefineConstants') literal(value.replaceAll('$(DefineConstants)', ''));
            nodes.push({ property: propertyName, value }); return;
          }
          if (node.name.toLowerCase() === 'using') { nodes.push({ items: usingItems(node) }); return; }
          node.children.forEach(visit);
        };
        doc.children.forEach(visit); return nodes;
      };
      const before = props ? expand(props.path, xml(props.bytes)) : [], own = expand(project, document), after = targetFile ? expand(targetFile.path, xml(targetFile.bytes)) : [];
      const properties = {};
      const assign = nodes => {
        for (const node of nodes) if (node.property) properties[node.property] = node.property === 'DefineConstants'
          ? node.value.replaceAll('$(DefineConstants)', properties.DefineConstants || '') : node.value;
      };
      assign(before);
      // SDK CSharp.props is imported after Directory.Build.props and before the project.
      properties.DefineConstants = [properties.DefineConstants, 'TRACE'].filter(Boolean).join(';');
      assign([...own, ...after]);
      if (properties.TargetFramework && properties.TargetFrameworks) unsupported('TARGET_AMBIGUOUS');
      const tfms = (properties.TargetFramework || properties.TargetFrameworks || '').split(';');
      if (new Set(tfms).size !== tfms.length || tfms.some(tfm => !/^net(?:[6-9]|[1-9]\d+)\.\d+$/u.test(tfm))) unsupported('TARGET_FRAMEWORK_UNSUPPORTED');
      const implicit = (properties.ImplicitUsings || '').toLowerCase();
      if (!['', 'enable', 'true', 'disable', 'false'].includes(implicit)) unsupported('IMPLICIT_USINGS_UNSUPPORTED');
      for (const tfm of tfms) {
        const parseOptions = sdkParseOptions(tfm, properties, inputs, physical);
        let items = apply([], before.flatMap(node => node.items || []));
        if (['enable', 'true'].includes(implicit)) items = apply(items, sdkItems(sdk, tfm, inputs, physical));
        else if (!['Microsoft.NET.Sdk', 'Microsoft.NET.Sdk.Web', 'Microsoft.NET.Sdk.Razor', 'Microsoft.NET.Sdk.Worker'].includes(sdk)) unsupported('SDK_UNSUPPORTED');
        items = apply(items, [...own, ...after].flatMap(node => node.items || []));
        const lines = [...new Set(items.map(directive))].sort(order);
        const generated = [], obj = posix.join(posix.dirname(project), 'obj');
        const scan = path => {
          const full = local(root, path);
          if (!existsSync(full)) { physical.set(full, null); return; }
          const entries = readdirSync(full, { withFileTypes: true }).sort((a, b) => order(a.name, b.name));
          directories.set(full, hash(JSON.stringify(entries.map(entry => [entry.name, entry.isDirectory(), entry.isSymbolicLink()]))));
          if (directories.size > 4096) unsupported('GENERATED_DISCOVERY_LIMIT');
          for (const entry of entries) {
            const child = posix.join(path, entry.name);
            if (entry.isSymbolicLink()) unsupported('LINK_UNSUPPORTED');
            if (entry.isDirectory()) scan(child);
            else if (entry.name === `${posix.basename(project, '.csproj')}.GlobalUsings.g.cs`) {
              const segments = path.slice(obj.length).split('/').filter(Boolean);
              const frameworkSegments = segments.filter(segment => /^net(?:standard|coreapp)?\d+(?:\.\d+)*(?:-[\w.-]+)?$/u.test(segment));
              if (frameworkSegments.length && (frameworkSegments.length !== 1 || frameworkSegments[0] !== tfm)) continue;
              const data = read(child, inputs, true), content = data.toString('utf8');
              if (!frameworkSegments.length && tfms.length !== 1) unsupported('GENERATED_TARGET_UNVERIFIED');
              if (canonical(generatedDirectives(content)) !== canonical(lines)) unsupported('GENERATED_CONTEXT_MISMATCH');
              generated.push({ path: child, content, sha256: hash(data) });
            }
          }
        };
        scan(obj);
        if (generated.length && generated.some(file => file.sha256 !== generated[0].sha256)) unsupported('GENERATED_CONFIGURATION_AMBIGUOUS');
        const file = generated[0] || { path: posix.join(obj, 'trace-sdk', tfm, `${posix.basename(project, '.csproj')}.GlobalUsings.g.cs`),
          content: '// <auto-generated/>\n' + lines.join('\n') + (lines.length ? '\n' : '') };
        file.sha256 ||= hash(Buffer.from(file.content, 'utf8'));
        targets.push({ tfm, mode: generated.length ? 'GENERATED' : 'SDK_DERIVED', file, parseOptions });
      }
      plans.push({ project, status: 'VERIFIED', sdk, assemblyName: properties.AssemblyName || posix.basename(project, '.csproj'), inputs, targets });
    } catch (error) {
      plans.push({ project, status: GLOBAL_USINGS_UNVERIFIED, reason: /^[A-Z_]+$/u.test(error.message) ? error.message : 'INPUT_UNREADABLE', inputs, targets: [] });
    }
    // Private project-scoped freshness inputs are never part of portable identity.
    Object.assign(plans.at(-1), { physicalInputs: [...physical].map(([path, sha256]) => ({ path, sha256 })),
      directories: [...directories].map(([path, sha256]) => ({ path, sha256 })) });
    for (const [path, value] of physical) allPhysical.set(path, value);
    for (const [path, value] of directories) allDirectories.set(path, value);
  }
  const identity = { schemaVersion: GLOBAL_USINGS_SCHEMA, sdkVersion: GLOBAL_USINGS_SDK, sourceGenerators: 'UNSUPPORTED',
    projects: plans.map(({ physicalInputs, directories, ...plan }) => ({ ...plan, targets: plan.targets.map(target => ({ tfm: target.tfm, mode: target.mode, path: target.file.path, sha256: target.file.sha256, parseOptions: target.parseOptions })) })) };
  return freeze({ root, plans, identity, sha256: hash(canonical(identity)),
    physicalInputs: [...allPhysical].map(([path, sha256]) => ({ path, sha256 })), directories: [...allDirectories].map(([path, sha256]) => ({ path, sha256 })) });
}

export function assertGlobalUsingsInputs(closure, projects = null) {
  if (!closure) return;
  // Scoped to this assertion only: every ancestor is checked again on the next
  // claim. Every file's bytes and physical containment are still re-read.
  const checkedAncestors = new Set(), checkedInputs = new Map();
  const selected = projects ? closure.plans.filter(plan => projects.includes(plan.project)) : [closure];
  for (const input of selected.flatMap(plan => plan.physicalInputs)) {
    if (checkedInputs.has(input.path)) {
      if (checkedInputs.get(input.path) !== input.sha256) unsupported('GLOBAL_USINGS_INPUT_CONFLICT');
      continue;
    }
    checkedInputs.set(input.path, input.sha256);
    // The same path/link containment checks apply on every reuse, including
    // replacement of an ancestor by a junction after the initial snapshot.
    const repositoryRelative = relative(closure.root, input.path);
    if (!repositoryRelative.startsWith(`..${sep}`) && repositoryRelative !== '..' && !isAbsolute(repositoryRelative)) {
      local(closure.root, repositoryRelative.split(sep).join('/'), checkedAncestors);
    } else if (input.sha256 !== null && input.path.startsWith(sdkRoot() + sep)) {
      local(sdkRoot(), relative(sdkRoot(), input.path).split(sep).join('/'), checkedAncestors);
    } else if (existsSync(input.path) && lstatSync(input.path).isSymbolicLink()) unsupported('LINK_UNSUPPORTED');
    if ((existsSync(input.path) ? hash(readFileSync(input.path)) : null) !== input.sha256) unsupported('GLOBAL_USINGS_INPUT_CHANGED');
  }
  for (const input of selected.flatMap(plan => plan.directories)) {
    local(closure.root, relative(closure.root, input.path).split(sep).join('/'), checkedAncestors);
    const entries = readdirSync(input.path, { withFileTypes: true }).sort((a, b) => order(a.name, b.name));
    if (hash(JSON.stringify(entries.map(entry => [entry.name, entry.isDirectory(), entry.isSymbolicLink()]))) !== input.sha256) unsupported('GLOBAL_USINGS_DISCOVERY_CHANGED');
  }
}
