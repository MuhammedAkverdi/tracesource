// Separate byte inventory from generation effects. Only trusted SDK evaluation
// and metadata inspection run; package targets/tasks/generators never execute.
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { xml } from './global-usings.js';
import { runCachedEngineSync as execFileSync, compileWithDotnetSdk, locateDotnetSdk } from './dotnet-sdk-backend.js';
import { evaluateGenerationEffect, PACKAGE_GENERATION_EVALUATION_FAILED } from './package-generation-evaluation.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const PACKAGE_GENERATION_PROFILE_SHA256 = digest(Buffer.concat([
  readFileSync(new URL('./package-generation.js', import.meta.url)), readFileSync(new URL('./package-generation-evaluation.js', import.meta.url)), readFileSync(new URL('./PackageGeneratorCatalog.cs', import.meta.url))
]));
const metadataCache = new Map(), evaluationCache = new Map();
let metadataTool;
function generatorInert(bytes) {
  const key = digest(bytes);
  if (metadataCache.has(key)) return metadataCache.get(key);
  try {
    metadataTool ??= compileWithDotnetSdk(fileURLToPath(new URL('./PackageGeneratorCatalog.cs', import.meta.url)));
    const output = execFileSync(metadataTool.executable, [], { windowsHide: true, input: bytes.toString('base64'),
      encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
    const inert = output === 'INERT'; metadataCache.set(key, inert); return inert;
  } catch (error) { if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error; return false; }
}

// The supported no-effect grammar is intentionally small. Unknown properties
// might alter later SDK Compile/Razor/generator behavior, so remain a veto.
function propertyOnly(doc) {
  return doc.name === 'Project' && projectAttributes(doc.attrs) && !doc.text.trim() && doc.children.every(group =>
    group.name === 'PropertyGroup' && !Object.keys(group.attrs).length && !group.text.trim() && group.children.every(item =>
      /^[A-Za-z][A-Za-z0-9]*Marker$/u.test(item.name) && !Object.keys(item.attrs).length && !item.children.length &&
      /^[A-Za-z0-9_. -]*$/u.test(item.text)));
}
const projectAttributes = attrs => Object.keys(attrs).every(name => ['ToolsVersion','xmlns'].includes(name)) &&
  (!attrs.xmlns || attrs.xmlns === 'http://schemas.microsoft.com/developer/msbuild/2003');
function evaluationOnly(doc) {
  const condition = value => value === undefined || /^\s*'(?:\$\(TargetFramework\)|[A-Za-z0-9_. -]*)'\s*(?:==|!=)\s*'[A-Za-z0-9_. -]*'\s*$/u.test(value);
  const conditional = attrs => Object.keys(attrs).every(name => name === 'Condition') && condition(attrs.Condition);
  return doc.name === 'Project' && projectAttributes(doc.attrs) && !doc.text.trim() && doc.children.every(group =>
    group.name === 'PropertyGroup' ? propertyOnly({name:'Project',attrs:{},text:'',children:[group]}) :
    group.name === 'ItemGroup' && conditional(group.attrs) && !group.text.trim() && group.children.every(item =>
      /^(?:Compile|AdditionalFiles|Analyzer|Content|RazorGenerate)$/u.test(item.name) && !item.children.length && !item.text.trim() &&
      Object.keys(item.attrs).every(name => ['Include','Condition'].includes(name)) && condition(item.attrs.Condition) &&
      typeof item.attrs.Include === 'string' && !/[@%]|\$\(/u.test(item.attrs.Include.replaceAll('$(MSBuildThisFileDirectory)', '')) &&
      !/^[\\/]/u.test(item.attrs.Include) && /^[A-Za-z0-9_./\\; ()$-]+$/u.test(item.attrs.Include)));
}
function propertyEffectInert(bytes, tfm, diagnostics) {
  let key;
  try {
    const sdk = locateDotnetSdk();
    // Environment changes can change SDK resolution even after a warm cache.
    // Hashes stay internal; neither environment names nor values are emitted.
    const environment = Object.entries(process.env).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
    key = sdk.sdkVersion + ':' + tfm + ':' + digest(readFileSync(join(dirname(dirname(dirname(sdk.codeAnalysis))), 'MSBuild.dll'))) + ':' + digest(bytes) + ':' + digest(JSON.stringify(environment));
    if (evaluationCache.has(key)) return evaluationCache.get(key);
    const result = evaluateGenerationEffect(bytes, tfm, { locateSdk: () => sdk });
    if (result.reason) { Object.assign(diagnostics, { reason: result.reason, failureCode: result.failureCode }); return false; }
    evaluationCache.set(key, result.inert); return result.inert;
  } catch {
    Object.assign(diagnostics, { reason: PACKAGE_GENERATION_EVALUATION_FAILED, failureCode: 'SDK_UNAVAILABLE' }); return false;
  }
}

export function classifyPackageGeneration({ restoreInputs, packages, tfm, diagnostics = {} }) {
  diagnostics.reason = null; diagnostics.failureCode = null;
  try {
    const assets = new Map();
    for (const pkg of packages) for (const asset of pkg.assets) {
      const bytes = readFileSync(asset.path);
      if (!pkg.entries.has(asset.asset) || !bytes.equals(pkg.entries.get(asset.asset)())) return 'UNVERIFIED';
      const path = resolve(asset.path).toLowerCase();
      if (assets.has(path)) return 'UNVERIFIED';
      assets.set(path, { ...asset, bytes, pkg });
      if ((/^analyzers\/.*\.(?:dll|exe)$/iu.test(asset.asset) || Object.hasOwn(pkg.target.analyzers || {}, asset.asset)) &&
          !generatorInert(bytes)) return 'UNVERIFIED';
    }
    const imported = new Set();
    const properties = { UserProfile: process.env.USERPROFILE || '', NuGetPackageRoot: process.env.NuGetPackageRoot || '' };
    const expand = (value, file) => value.replace(/\$\(([A-Za-z][A-Za-z0-9]*)\)/gu, (_, name) => {
      if (name === 'MSBuildThisFileDirectory') return dirname(file) + '/';
      if (!Object.hasOwn(properties, name)) throw Error('GENERATION_PROPERTY_UNPROVEN');
      return properties[name];
    });
    const restoreCondition = value => value === undefined || /^\s*'\$\(ExcludeRestorePackageImports\)'\s*!=\s*'true'\s*$/u.test(value);
    const onlyCondition = attrs => Object.keys(attrs).every(name => name === 'Condition') && restoreCondition(attrs.Condition);
    const visit = (bytes, file) => {
      const doc = xml(bytes);
      if (!doc.children.length && !Object.keys(doc.attrs).length && !doc.text.trim()) return true;
      if (evaluationOnly(doc)) return propertyEffectInert(bytes, tfm, diagnostics);
      if (Object.keys(doc.attrs).some(name => !['ToolsVersion','xmlns'].includes(name)) ||
          doc.attrs.xmlns && doc.attrs.xmlns !== 'http://schemas.microsoft.com/developer/msbuild/2003' || doc.text.trim()) return false;
      const visitNodes = nodes => { for (const node of nodes) {
        if (node.name === 'PropertyGroup') {
          // Restore metadata properties are not compiler inputs. Expressions
          // and conditions in imports are unsupported and stay fail-closed.
          if (!onlyCondition(node.attrs) || node.text.trim()) return false;
          for (const item of node.children) {
            if (item.children.length || Object.keys(item.attrs).some(name => name !== 'Condition') ||
                !/^(?:NuGetPackageRoot|NuGetPackageFolders|NuGetProjectStyle|NuGetToolVersion|ProjectAssetsFile|RestoreSuccess|RestoreTool)$/u.test(item.name) ||
                item.attrs.Condition && item.attrs.Condition.trim() !== `'$(${item.name})' == ''` || /[@%]|\$\[/u.test(item.text)) return false;
            const value = expand(item.text.trim(), file);
            if (/\$\(/u.test(value)) return false;
            if (!item.attrs.Condition || !properties[item.name]) properties[item.name] = value;
          }
          continue;
        }
        if (node.name === 'ItemGroup' && onlyCondition(node.attrs) && !node.text.trim() && node.children.every(item =>
          item.name === 'SourceRoot' && !item.children.length && !item.text.trim() && Object.keys(item.attrs).length === 1 && typeof item.attrs.Include === 'string')) continue;
        if (node.name === 'ImportGroup') {
          if (!onlyCondition(node.attrs) || node.text.trim() || !visitNodes(node.children)) return false;
          continue;
        }
        if (node.name !== 'Import' || node.children.length || node.text.trim() || Object.keys(node.attrs).some(name => !['Project','Condition'].includes(name)) || !node.attrs.Project) return false;
        const expanded = expand(node.attrs.Project, file).replace(/\\/gu, '/');
        if (/\$|@|%/u.test(expanded)) return false;
        if (node.attrs.Condition && node.attrs.Condition.trim() !== `Exists('${node.attrs.Project}')`) return false;
        const path = resolve(dirname(file), expanded).toLowerCase();
        const asset = assets.get(path);
        if (!asset || !/\.(props|targets)$/iu.test(asset.asset) || imported.has(path)) return false;
        imported.add(path);
        if (!visit(asset.bytes, asset.path)) return false;
      }
      return true; };
      return visitNodes(doc.children);
    };
    for (const input of restoreInputs) if (input.bytes && !visit(input.bytes, input.path)) return 'UNVERIFIED';
    for (const pkg of packages) {
      // Missing restore files cannot prove that an executable build asset is
      // inactive. Harmless property assets retain the B3 positive value.
      for (const asset of pkg.assets.filter(asset => /^(?:build|buildTransitive|buildMultiTargeting)\/.*\.(?:props|targets)$/iu.test(asset.asset))) {
        if (!imported.has(resolve(asset.path).toLowerCase()) && restoreInputs.some(input => !input.bytes) &&
            !propertyOnly(xml(assets.get(resolve(asset.path).toLowerCase()).bytes))) return 'UNVERIFIED';
      }
      for (const group of ['build','buildTransitive','buildMultiTargeting']) for (const name of Object.keys(pkg.target[group] || {})) {
        if (name.endsWith('/_._')) continue;
        const asset = pkg.assets.find(asset => asset.asset === name);
        // An active assets record without its restore import is contradictory.
        if (!asset || !imported.has(resolve(asset.path).toLowerCase())) return 'UNVERIFIED';
      }
      for (const item of Object.values(pkg.target.contentFiles || {})) {
        if (!['None','Content','EmbeddedResource'].includes(item.buildAction)) return 'UNVERIFIED';
      }
      // Unmodeled nuspec declarations cannot be erased from project.assets.
      for (const group of pkg.metadata.children.filter(node => node.name === 'contentFiles'))
        if (group.children.some(node => !['None','Content','EmbeddedResource'].includes(node.attrs.buildAction))) return 'UNVERIFIED';
    }
    return 'VERIFIED';
  } catch (error) { if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error; return 'UNVERIFIED'; }
}
