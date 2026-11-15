// Compiler resolution runs offline in a disposable mirror. No customer writes,
// restore, compiler invocation, analyzer loading, or raw MSBuild output escapes.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { xml, generatedDirectives } from './global-usings.js';
import { compilerSourceInventory } from './compile-membership.js';
import { analyzerMetadata, inertKnownGenerators, SDK_REGEX_SHA256 } from './analyzer-metadata.js';
import { compilerOptions, compilerOptionProperties } from './compiler-options.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fold = path => process.platform === 'win32' ? path.toLowerCase() : path;
const physical = path => fold(realpathSync.native(path));
const reject = reason => { throw Error(`Compiler reference authority: ${reason}.`); };
const cache = new Map();
const inside = (root, path) => { const rel = relative(root, path); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`); };
const sdkNames = new Set(['Microsoft.NET.Sdk', 'Microsoft.NET.Sdk.Web', 'Microsoft.NET.Sdk.Razor', 'Microsoft.NET.Sdk.Worker']);
function versionComparison(value) {
  const property = /\$\(\[System.Version\]::Parse\(\$\(([A-Za-z_]\w*)\)\)/u.exec(value)?.[1];
  return !!property && value.trim() === `'$([System.Version]::Parse($(${property})).CompareTo($([System.Version]::Parse($(MSBuildVersion)))))' > '0'`;
}
function frameworkCondition(value) {
  const reduced = value.replace(/\$\(\[MSBuild\]::IsTargetFrameworkCompatible\('\$\(TargetFramework\)', '(?:net\d+(?:\.\d+)?|netcoreapp\d+\.\d+)'\)\)/gu, 'true');
  return reduced !== value && /^(?:\s|!|\(|\)|AND|OR|true|false)+$/u.test(reduced);
}
function mirroredExists(value, context) {
  // Name-only inventory preserves Exists for a literal relative suffix under
  // the relocated project directory. Absolute comparisons are never equivalent.
  const match = /^\s*!?\s*Exists\(['"]\$\(MSBuildProjectDirectory\)[\\/]([^'"$@%]*)['"]\)\s*$/iu.exec(value);
  return !!match && !!context && !isAbsolute(match[1]) &&
    inside(context.root, resolve(dirname(context.project), match[1].replaceAll('\\', '/')));
}

// Customer-defined tasks are never executed. Package build inputs must be
// declarative too; the SDK's own tasks are the installed local toolchain.
function declarative(bytes, project = false, sdkTargets = null, customer = false, inactive = new Set(), outputContext = null) {
  const doc = xml(bytes);
  if (project && !sdkNames.has(doc.attrs.Sdk)) reject('REFERENCE_PATH_SDK_UNSUPPORTED');
  if ((project || customer) && (doc.attrs.InitialTargets || doc.attrs.DefaultTargets)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
  const walk = node => {
    if (node.name === 'Target' &&
        (['Build', 'Publish', 'Clean'].includes(node.attrs.AfterTargets) || node.attrs.BeforeTargets === 'BeforePublish')) {
      // A newly named target scheduled only after Build/Publish cannot run in
      // ResolveReferences/GetTargetPath. Overrides and dependency hooks stop.
      if (!/^[A-Za-z_]\w*$/u.test(node.attrs.Name || '') ||
          Object.keys(node.attrs).some(name => !['Name', 'AfterTargets', 'BeforeTargets', 'Condition'].includes(name)) ||
          node.attrs.BeforeTargets && node.attrs.AfterTargets || !sdkTargets || sdkTargets.has(node.attrs.Name)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
      inactive.add(node.attrs.Name);
      return;
    }
    if ((project || customer) && node.name === 'Target') reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
    if (['UsingTask', 'Exec', 'MSBuild', 'Sdk', 'CodeTaskFactory'].includes(node.name)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
    if (/^(?:BaseIntermediateOutputPath|IntermediateOutputPath|GeneratedGlobalUsingsFile|MSBuildProjectExtensionsPath|CustomBefore.*|CustomAfter.*)$/iu.test(node.name)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
    if ((project || customer) && node.name !== 'Import' && /^(?:MSBuild.*|CustomBefore.*|CustomAfter.*|.*DependsOn|.*TargetsPath|Import.*|BaseIntermediateOutputPath|IntermediateOutputPath|GeneratedGlobalUsingsFile|ProjectAssetsFile|NuGetPackageRoot|NuGetPackageFolders)$/iu.test(node.name)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
    if (['OutputPath', 'BaseOutputPath', 'OutDir'].includes(node.name)) {
      if (!outputContext) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
      let value = node.text.trim().replaceAll('\\', '/');
      if (node.name === 'OutDir' && value === '$(OutputPath)') return;
      if (value.includes('$(SolutionDir)')) {
        if (outputContext.solutionDir === null) reject('PROJECT_SOLUTION_UNPROVEN');
        value = value.replaceAll('$(SolutionDir)', (relative(dirname(outputContext.project), join(outputContext.root, outputContext.solutionDir)) || '.') + '/');
      }
      value = value.replaceAll('$(Configuration)', 'Debug').replaceAll('$(TargetFramework)', outputContext.tfm);
      if (/[$@%]\(/u.test(value) || isAbsolute(value) || !inside(outputContext.root, resolve(dirname(outputContext.project), value))) reject('REFERENCE_PATH_OUTPUT_ESCAPE');
    }
    if (node.parent?.name === 'Target' && !['PropertyGroup', 'ItemGroup', 'Error', 'Warning'].includes(node.name)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
    for (const value of [node.text, ...Object.values(node.attrs)]) {
      // Relocated project/props paths and absolute item metadata have different
      // values in the mirror. Do not grant MSBUILD_COMPILE without equivalence.
      const decoded = (value || '').replace(/%([0-9a-f]{2})/giu, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      if (/\$\(\s*Registry\s*:/iu.test(decoded)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
      if ((project || customer) && /\bExists\s*\(/iu.test(decoded)) {
        const conditions = [...decoded.matchAll(/\bExists\s*\(\s*(['"])(.*?)\1\s*\)/giu)];
        if (!conditions.length || /\bExists\s*\(/iu.test(decoded.replace(/\bExists\s*\(\s*(['"])(.*?)\1\s*\)/giu, 'true')) || conditions.some(([, , path]) => {
          if (mirroredExists(`Exists('${path}')`, outputContext)) return false;
          return !outputContext || /[$@%]\(/u.test(path) || isAbsolute(path) || /^[A-Za-z]:|^[/\\]/u.test(path) ||
            !inside(outputContext.root, resolve(dirname(outputContext.project), path.replaceAll('\\', '/')));
        })) reject('REFERENCE_PATH_RELOCATION_UNPROVEN');
      }
      if (!(node.attrs.Condition === value && mirroredExists(decoded, outputContext)) && (/\$\(\s*(?:MSBuildProject(?:Directory(?:NoRoot)?|FullPath)|Project(?:Dir|Path)|Target(?:Dir|Path)|MSBuildStartupDirectory)\b/iu.test(decoded) ||
          (project || customer) && /\$\(\s*MSBuildThisFile(?:Directory(?:NoRoot)?|FullPath)\b/iu.test(decoded) ||
          /%\(\s*(?:\w+\.)?(?:FullPath|RootDir|Directory|RelativeDir|DefiningProjectDirectory|DefiningProjectFullPath|ModifiedTime|CreatedTime|AccessedTime)\s*\)/iu.test(decoded) ||
          /%\(\s*Compile\.Identity\s*\)/iu.test(decoded) ||
          (project || customer) && node.attrs.Condition === value && /%\(\s*Identity\s*\)/iu.test(decoded) ||
          node.attrs.Condition === value && /\$\(\s*Solution(?:Dir|Path)\b/iu.test(decoded))) {
        reject('REFERENCE_PATH_RELOCATION_UNPROVEN');
      }
      // MSBuild also evaluates static property functions with whitespace after "$(" (e.g. "$( [System.Math]::Max(1,2) )").
      if (/\$\(\s*\[/u.test(value || '') &&
          !/^\$\(\[System.String\]::Copy\('%\([A-Za-z_]+\.Identity\)'\)\.IndexOf\('roslyn4'\)\) >= 0$/u.test(value) &&
          !versionComparison(value) && !frameworkCondition(value)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
    }
    node.children.forEach(walk);
  };
  walk(doc);
}

export function assertCompilerReferenceInputs(plan) {
  for (const { path, sha256 } of plan.compilerPhysicalInputs || []) {
    if ((existsSync(path) ? sha(readFileSync(path)) : null) !== sha256) reject('REFERENCE_PATH_INPUT_CHANGED');
  }
  for (const ref of plan.references || []) if (sha(readFileSync(ref.path)) !== ref.sha256) reject('REFERENCE_PATH_HASH_CHANGED');
}

export function resolveCompilerReferences({ root, project, input, sourceInput, expected, buildInputs, parseOptions, globalUsingsFile }) {
  root = realpathSync.native(root);
  const copied = new Map(), controls = new Map(), graph = new Map();
  const buildEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|HOME|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|LOCALAPPDATA|APPDATA|DOTNET_ROOT(?:_X64)?|LANG|LC_ALL|NUMBER_OF_PROCESSORS)$/iu.test(name)));
  const inactiveTargets = new Set();
  const listing = spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  const installed = [...(listing.stdout || '').matchAll(/^9\.0\.318\s+\[([^\]\r\n]+)\]\s*$/gmu)];
  if (listing.status !== 0 || installed.length !== 1) reject('REFERENCE_PATH_SDK_UNAVAILABLE');
  const sdkRoot = join(installed[0][1], '9.0.318'), dotnetRoot = dirname(installed[0][1]);
  const host = join(dotnetRoot, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  for (const full of [host, join(sdkRoot, 'MSBuild.dll'), join(sdkRoot, 'Microsoft.Build.dll'), join(sdkRoot, 'Microsoft.Build.Tasks.Core.dll'),
    join(sdkRoot, 'Sdks/Microsoft.NET.Sdk/tools/net9.0/Microsoft.NET.Build.Tasks.dll'),
    join(sdkRoot, 'Roslyn/Microsoft.Build.Tasks.CodeAnalysis.dll'), join(sdkRoot, 'Roslyn/bincore/csc.dll'),
    join(sdkRoot, 'Roslyn/bincore/Microsoft.CodeAnalysis.CSharp.dll')]) controls.set(full, sha(readFileSync(full)));
  const sdkTargets = new Set();
  const targetNames = dir => {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, file.name);
      if (file.isDirectory()) targetNames(path);
      else if (file.isFile() && /\.(?:props|targets)$/u.test(file.name)) {
        const bytes = readFileSync(path); controls.set(path, sha(bytes));
        for (const match of bytes.toString('utf8').matchAll(/<Target\s[^>]*\bName="([A-Za-z_]\w*)"/gu)) sdkTargets.add(match[1]);
      }
    }
  };
  targetNames(sdkRoot);
  const add = (path, bytes = null) => {
    const full = resolve(root, path);
    if (!inside(root, full) || existsSync(full) && lstatSync(full).isSymbolicLink()) reject('REFERENCE_PATH_INPUT_UNSAFE');
    const data = bytes ?? (existsSync(full) ? readFileSync(full) : null);
    controls.set(full, data ? sha(data) : null);
    if (data) copied.set(path, data);
  };
  const visit = (path, active = new Set()) => {
    if (active.has(path)) reject('REFERENCE_PATH_PROJECT_CYCLE');
    if (graph.has(path)) return;
    const own = sourceInput(path); graph.set(path, own);
    for (const file of own.inputs) {
      add(file.path);
      if (file.sha256 !== null && /\.(?:csproj|props|targets)$/u.test(file.path)) declarative(copied.get(file.path), file.path.endsWith('.csproj'), sdkTargets, true, inactiveTargets,
        { root, project: join(root, path), solutionDir: own.solutionDir, tfm: own.tfm });
    }
    const obj = join(dirname(path), 'obj');
    add(join(obj, 'project.assets.json'));
    for (const extension of ['props', 'targets']) {
      const generated = join(obj, `${basename(path)}.nuget.g.${extension}`);
      add(generated);
      if (copied.has(generated)) declarative(copied.get(generated));
    }
    let dir = dirname(path);
    while (true) {
      add(join(dir, 'global.json'));
      if (dir === '.') break;
      dir = dirname(dir);
    }
    for (const dependency of own.references) visit(dependency, new Set([...active, path]));
  };
  visit(project);
  for (const ref of expected) if (inside(root, ref.path)) add(relative(root, ref.path).split(sep).join('/'));
  let nugetRoot = join(process.env.USERPROFILE || process.env.HOME || '', '.nuget/packages');
  let declaredNugetRoot = null;
  for (const [path, bytes] of copied) if (/\.nuget\.g\.props$/u.test(path)) {
    const walk = node => {
      if (node.name === 'NuGetPackageRoot') {
        const value = node.text.trim().replace(/\$\(UserProfile\)/giu, process.env.USERPROFILE || process.env.HOME || '').replaceAll('\\', '/');
        if (!isAbsolute(value) || value.includes('$(')) reject('REFERENCE_PATH_RESTORE_IMPORT_UNSUPPORTED');
        if (declaredNugetRoot && physical(declaredNugetRoot) !== physical(value)) reject('REFERENCE_PATH_RESTORE_IMPORT_UNSUPPORTED');
        nugetRoot = value; declaredNugetRoot = value;
      }
      node.children.forEach(walk);
    };
    walk(xml(bytes));
  }
  const imports = (bytes, path) => {
    const walk = node => {
      if (node.name === 'Import') {
        const value = (node.attrs.Project || '').replaceAll('\\', '/');
        const nuget = /^\$\(NuGetPackageRoot\)(.+)$/u.exec(value);
        const full = nuget ? join(nugetRoot, nuget[1]) : value.replace('$(MSBuildThisFileDirectory)', dirname(path) + '/');
        if (!buildInputs.some(file => !file.analyzer && isAbsolute(full) && existsSync(full) && physical(file.path) === physical(full))) reject('REFERENCE_PATH_IMPORT_UNPROVEN');
      }
      node.children.forEach(walk);
    };
    walk(xml(bytes));
  };
  for (const [path, bytes] of copied) if (/\.nuget\.g\.(?:props|targets)$/u.test(path)) {
    const doc = xml(bytes);
    const walk = node => {
      if (node.parent?.name === 'PropertyGroup' && !/^(?:RestoreSuccess|RestoreTool|ProjectAssetsFile|NuGetPackageRoot|NuGetPackageFolders|NuGetProjectStyle|NuGetToolVersion|Pkg[A-Za-z0-9_]+)$/u.test(node.name)) reject('REFERENCE_PATH_RESTORE_IMPORT_UNSUPPORTED');
      if (node.name === 'ProjectAssetsFile' && node.text.trim() !== '$(MSBuildThisFileDirectory)project.assets.json') reject('REFERENCE_PATH_RESTORE_IMPORT_UNSUPPORTED');
      if (node.parent?.name === 'ItemGroup' && node.name !== 'SourceRoot' || node.parent?.name === 'ImportGroup' && node.name !== 'Import') reject('REFERENCE_PATH_RESTORE_IMPORT_UNSUPPORTED');
      node.children.forEach(walk);
    };
    walk(doc); imports(bytes, join(root, path));
  }
  // All imported package build files were authenticated against their nupkg.
  for (const file of buildInputs) {
    if (!file.analyzer) {
      declarative(file.bytes, false, sdkTargets, false, inactiveTargets,
        { root, project: join(root, project), solutionDir: input.solutionDir, tfm: input.tfm }); imports(file.bytes, file.path);
      const walk = node => {
        if (node.parent?.name === 'PropertyGroup' && /^(?:NuGetPackageRoot|NuGetPackageFolders|ProjectAssetsFile|MSBuild.*|.*DependsOn)$/iu.test(node.name)) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
        node.children.forEach(walk);
      };
      walk(xml(file.bytes));
    }
    controls.set(file.path, file.sha256);
  }
  for (const bytes of [...copied.values(), ...buildInputs.filter(file => !file.analyzer).map(file => file.bytes)]) {
    if (!bytes.toString('utf8').trimStart().startsWith('<')) continue;
    const walk = node => {
      if (node.attrs.DependsOnTargets?.split(';').some(name => inactiveTargets.has(name.trim()))) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
      if (node.attrs.InitialTargets?.split(';').some(name => inactiveTargets.has(name.trim()))) reject('REFERENCE_PATH_BUILD_UNSUPPORTED');
      node.children.forEach(walk);
    };
    walk(xml(bytes));
  }
  // Include SDK/toolchain identity. Changing an SDK target invalidates receipts.
  for (const name of ['Microsoft.Common.CurrentVersion.targets', 'Sdks/Microsoft.NET.Sdk/targets/Microsoft.NET.Sdk.FrameworkReferenceResolution.targets',
    'Sdks/Microsoft.NET.Sdk/targets/Microsoft.PackageDependencyResolution.targets', 'Sdks/Microsoft.NET.Sdk/targets/Microsoft.NET.Sdk.targets',
    'Roslyn/Microsoft.CSharp.Core.targets']) {
    const full = join(sdkRoot, name); controls.set(full, sha(readFileSync(full)));
  }
  const environmentSha256 = sha(JSON.stringify(buildEnv));
  for (const name of ['./analyzer-metadata.js', './package-closure.js', './dotnet-sdk-backend.js', './compiler.js', './compiler-options.js',
    '../engine/AnalyzerMetadata.cs', '../engine/SdkRegexGeneration.cs', '../engine/TraceCSharpEngine.cs']) {
    const full = fileURLToPath(new URL(name, import.meta.url)); controls.set(full, sha(readFileSync(full)));
  }
  const inventory = compilerSourceInventory(root);
  // Generator absence depends on source contents, not just file membership.
  for (const [path, type] of inventory.entries) if (type === 'F' && /\.cs$/iu.test(path)) {
    const full = join(root, path); controls.set(full, sha(readFileSync(full)));
  }
  const token = sha(JSON.stringify({ root, project, inventory: inventory.sha256, inputs: [...controls], expected: expected.map(ref => [ref.path, ref.sha256]), parseOptions, globalUsingsSha256: globalUsingsFile?.sha256, environmentSha256 }));
  const cached = cache.get(token);
  if (cached) {
    assertCompilerReferenceInputs(cached);
    return cached;
  }
  const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'trace-reference-path-')));
  try {
    for (const [path, type] of inventory.entries) {
      const dest = join(scratch, path);
      if (type === 'D') mkdirSync(dest, { recursive: true });
      else if (!copied.has(path)) { mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, ''); }
    }
    for (const [path, bytes] of copied) { const dest = join(scratch, path); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, bytes); }
    const args = ['msbuild', join(scratch, project), '-t:ResolveReferences', '-getItem:Compile,ReferencePath,Analyzer,ResolvedFrameworkReference,AddModules',
      '-getProperty:TargetFramework,MSBuildAllProjects,NETCoreSdkVersion,DefineConstants,LangVersion,CodePage,OutputType,AssemblyName,OutputPath,BaseOutputPath,GeneratedGlobalUsingsFile,' + compilerOptionProperties.join(','), '-p:BuildProjectReferences=false', '-p:NuGetAudit=false',
      '-p:Restore=false', '-p:EnablePackageDownload=false', '-p:MSBuildEnableWorkloadResolver=false', '-p:UseSharedCompilation=false'];
    if (input.solutionDir !== null) args.push(`-p:SolutionDir=${join(scratch, input.solutionDir)}/`);
    const run = spawnSync(host, args, { cwd: scratch, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024,
      env: { ...buildEnv, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
        MSBUILDDISABLENODEREUSE: '1', NuGetAudit: 'false' } });
    if (run.status !== 0) reject('REFERENCE_PATH_UNAVAILABLE');
    let result;
    try { result = JSON.parse(run.stdout.slice(run.stdout.indexOf('{'))); } catch { reject('REFERENCE_PATH_INVALID'); }
    if (result.Properties?.TargetFramework !== input.tfm || result.Properties?.NETCoreSdkVersion !== '9.0.318' || result.Properties?.AssemblyName !== input.assemblyName || !result.Items?.ReferencePath?.length) reject('REFERENCE_PATH_CONTEXT_MISMATCH');
    if (result.Properties.InterceptorsPreviewNamespaces) reject('REFERENCE_PATH_GENERATION_UNSUPPORTED');
    for (const name of ['OutputPath', 'BaseOutputPath']) {
      const value = result.Properties[name];
      if (value && !inside(scratch, resolve(scratch, dirname(project), value))) reject('REFERENCE_PATH_OUTPUT_ESCAPE');
    }
    if (!Array.isArray(result.Items.Compile)) reject('PROJECT_SOURCE_MEMBERSHIP_UNPROVEN');
    const files = [], memberNames = new Set(), originalFiles = new Set(inventory.entries.filter(([, type]) => type === 'F').map(([name]) => fold(name)));
    const generatedGlobalUsings = result.Properties.GeneratedGlobalUsingsFile && resolve(scratch, dirname(project), result.Properties.GeneratedGlobalUsingsFile);
    let generatedUsingCount = 0;
    for (const item of result.Items.Compile) {
      const full = item.FullPath;
      if (!full || !isAbsolute(full) || !inside(scratch, full)) reject('PROJECT_SOURCE_ESCAPE_UNPROVEN');
      const path = relative(scratch, full).split(sep).join('/');
      if (generatedGlobalUsings && fold(full) === fold(generatedGlobalUsings)) {
        if (!globalUsingsFile || ++generatedUsingCount > 1 ||
            JSON.stringify(generatedDirectives(readFileSync(full, 'utf8'))) !== JSON.stringify(generatedDirectives(globalUsingsFile.content))) reject('PROJECT_SOURCE_GENERATION_UNPROVEN');
        continue; // Same proven SDK global-usings witness is supplied by the engine.
      }
      if (!originalFiles.has(fold(path))) reject('PROJECT_SOURCE_GENERATION_UNPROVEN');
      if (memberNames.has(fold(path))) reject('PROJECT_SOURCE_DUPLICATE_UNPROVEN');
      memberNames.add(fold(path)); files.push(path);
    }
    files.sort();
    if (globalUsingsFile && generatedDirectives(globalUsingsFile.content).length && generatedUsingCount !== 1) reject('PROJECT_SOURCE_GENERATION_UNPROVEN');
    if (compilerSourceInventory(root).sha256 !== inventory.sha256) reject('PROJECT_SOURCE_MEMBERSHIP_CHANGED');
    const sourceMembership = { authority: 'MSBUILD_COMPILE', files, inventorySha256: inventory.sha256,
      generatedUsingCount, globalUsingsSha256: generatedUsingCount ? globalUsingsFile.sha256 : null };
    const outputKind = result.Properties.OutputType?.toLowerCase();
    if (!['library', 'exe', 'winexe'].includes(outputKind)) reject('REFERENCE_PATH_OUTPUT_KIND_UNSUPPORTED');
    if (parseOptions) {
      const defines = [...new Set((result.Properties.DefineConstants || '').split(';').filter(Boolean))].sort();
      if (JSON.stringify(defines) !== JSON.stringify(parseOptions.preprocessorSymbols) ||
          Number(result.Properties.LangVersion) !== Number(parseOptions.languageVersion) ||
          (result.Properties.CodePage ? Number(result.Properties.CodePage) : null) !== parseOptions.codePage) reject('REFERENCE_PATH_PARSE_CONTEXT_MISMATCH');
    }
    const options = compilerOptions(result.Properties, parseOptions, outputKind);
    if (result.Items.AddModules?.length) reject('REFERENCE_PATH_COMPILER_OPTIONS_UNSUPPORTED');
    const originals = new Map(expected.map(ref => [physical(ref.path), ref]));
    const packs = new Map();
    for (const framework of result.Items.ResolvedFrameworkReference || []) {
      if (!['Microsoft.NETCore.App', 'Microsoft.AspNetCore.App'].includes(framework.Identity)) reject('REFERENCE_PATH_FRAMEWORK_UNSUPPORTED');
      const pack = join(dotnetRoot, 'packs', `${framework.Identity}.Ref`, framework.TargetingPackVersion, 'ref', input.tfm);
      if (!existsSync(pack) || physical(framework.TargetingPackPath || '') !== physical(dirname(dirname(pack)))) reject('REFERENCE_PATH_FRAMEWORK_UNPROVEN');
      packs.set(framework.Identity, { path: pack, version: framework.TargetingPackVersion });
    }
    const references = [], projectOutputs = [], names = new Set();
    for (const item of result.Items.ReferencePath) {
      let full = item.FullPath || item.Identity;
      if (!isAbsolute(full) || !full.toLowerCase().endsWith('.dll') || item.Aliases && !['global', ''].includes(item.Aliases) || item.EmbedInteropTypes === 'true') reject('REFERENCE_PATH_ITEM_UNSUPPORTED');
      if (item.ReferenceSourceTarget === 'ProjectReference') {
        const origin = item.MSBuildSourceProjectFile;
        const original = origin && relative(scratch, origin).split(sep).join('/');
        if (!original || !input.references.includes(original) || !graph.has(original)) reject('REFERENCE_PATH_PROJECT_UNPROVEN');
        projectOutputs.push(sha(original)); continue; // Roslyn CompilationReference supplies this proven project.
      }
      if (inside(scratch, full)) full = join(root, relative(scratch, full));
      const name = basename(full).toLowerCase();
      if (names.has(name)) reject('REFERENCE_PATH_VERSION_CONFLICT');
      names.add(name);
      const exact = existsSync(full) && originals.get(physical(full));
      let ref;
      if (exact) ref = { ...exact };
      else {
        const framework = packs.get(item.FrameworkReferenceName);
        if (!framework || !inside(framework.path, full) || dirname(physical(full)) !== physical(framework.path) || item.NuGetPackageVersion !== framework.version) reject('REFERENCE_PATH_UNEXPLAINED');
        ref = { path: full, sha256: sha(readFileSync(full)), asset: `${item.FrameworkReferenceName}/${framework.version}/${name}`, package: null,
          framework: item.FrameworkReferenceName, frameworkVersion: framework.version };
      }
      if (sha(readFileSync(full)) !== ref.sha256) reject('REFERENCE_PATH_HASH_CHANGED');
      references.push(ref);
    }
    if (input.references.length !== projectOutputs.length) reject('REFERENCE_PATH_PROJECT_INCOMPLETE');
    references.sort((a, b) => Number(!!a.framework) - Number(!!b.framework));
    // Every requested compile DLL must survive conflict resolution or have an
    // authenticated framework substitute. Silent omission is not authority.
    // Resolve each physical path once in this resolution, rather than once per
    // expected/reference pair. These sets never survive the current invocation;
    // the physical inputs are still re-read and hashed before returning a plan.
    const resolvedPaths = new Set(references.map(ref => physical(ref.path)));
    const frameworkNames = new Set(references.filter(ref => ref.framework).map(ref => basename(ref.path).toLowerCase()));
    for (const original of expected) {
      if (!resolvedPaths.has(physical(original.path)) && !frameworkNames.has(basename(original.path).toLowerCase())) reject('REFERENCE_PATH_INCOMPLETE');
    }
    const analyzers = [], analyzerItems = [];
    for (const item of result.Items.Analyzer || []) {
      const full = item.FullPath || item.Identity;
      // Analyzer/generator bytes never enter MetadataReference. Only the installed
      // SDK/pack or authenticated NuGet build inputs may explain their presence.
      const framework = [...packs.values()].find(pack => inside(dirname(dirname(pack.path)), full));
      const trustedPackage = buildInputs.find(file => file.analyzer && physical(file.path) === physical(full));
      if (!inside(sdkRoot, full) && !framework && !trustedPackage) reject('REFERENCE_PATH_ANALYZER_UNPROVEN');
      const sha256 = sha(readFileSync(full));
      if (trustedPackage && trustedPackage.sha256 !== sha256) reject('REFERENCE_PATH_HASH_CHANGED');
      controls.set(full, sha256); analyzers.push(sha256);
      analyzerItems.push({ path: full, sha256, sdk: !trustedPackage && (inside(sdkRoot, full) || !!framework) });
    }
    const generatorSources = files.map(file => join(root, file));
    for (const path of generatorSources) controls.set(path, sha(readFileSync(path)));
    const metadata = analyzerMetadata(analyzerItems.map(item => item.path), generatorSources,
      { defines: (result.Properties.DefineConstants || '').split(';').filter(Boolean), codePage: parseOptions?.codePage || null });
    let sdkRegexGenerator = null;
    for (let i = 0; i < analyzerItems.length; i++) {
      const item = analyzerItems[i], proof = metadata.analyzers[i];
      if (proof.sha256 !== item.sha256 || !Array.isArray(proof.generators)) reject('REFERENCE_PATH_ANALYZER_METADATA_UNPROVEN');
      if (proof.generators.length && !inertKnownGenerators(proof.generators, metadata.attributes, item.sha256)) {
        if (!item.sdk || item.sha256 !== SDK_REGEX_SHA256 || proof.generators.length !== 1 ||
            proof.generators[0] !== 'System.Text.RegularExpressions.Generator.RegexGenerator' || sdkRegexGenerator) reject('REFERENCE_PATH_GENERATION_UNSUPPORTED');
        sdkRegexGenerator = { path: item.path, sha256: item.sha256, authority: 'SDK_REGEX_GENERATOR_DRIVER' };
      }
    }
    for (const full of (result.Properties.MSBuildAllProjects || '').split(';').filter(Boolean)) {
      if (inside(scratch, full)) continue;
      if (!controls.has(full) && !inside(sdkRoot, full) && !buildInputs.some(file => physical(file.path) === physical(full))) reject('REFERENCE_PATH_IMPORT_UNPROVEN');
      controls.set(full, sha(readFileSync(full)));
    }
    const identity = { authority: 'MSBUILD_REFERENCE_PATH', compileAuthority: 'MSBUILD_COMPILE', compileCount: files.length,
      compileSha256: sha(JSON.stringify(sourceMembership)), outputKind, compilerOptions: options, referenceCount: references.length, projectReferenceCount: projectOutputs.length,
      references: references.map(ref => ({ sha256: ref.sha256, origin: ref.framework ? 'FRAMEWORK' : ref.package ? 'PACKAGE' : 'LOCAL' })).sort((a, b) => a.sha256.localeCompare(b.sha256)),
      analyzers: analyzers.sort(), analyzerAuthority: 'PE_METADATA_GENERATOR_ABSENCE', inputHashes: [...controls.values()].filter(Boolean).sort(), environmentSha256 };
    const plan = { references, sourceMembership, compilerReferenceIdentity: identity, sdkRegexGenerator, compilerPhysicalInputs: [...controls].map(([path, sha256]) => ({ path, sha256 })) };
    assertCompilerReferenceInputs(plan);
    cache.set(token, plan); if (cache.size > 128) cache.delete(cache.keys().next().value);
    return plan;
  } finally {
    if (!inside(realpathSync.native(tmpdir()), scratch) || !basename(scratch).startsWith('trace-reference-path-')) reject('REFERENCE_PATH_SCRATCH_UNSAFE');
    rmSync(scratch, { recursive: true, force: true });
  }
}
