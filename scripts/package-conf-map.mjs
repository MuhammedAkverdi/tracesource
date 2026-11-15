#!/usr/bin/env node
// Offline Windows package from installed runtimes. No downloads/install/restore
// of customer dependencies; only the two analysis tools are built locally.
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { compileConfidenceWorkerTool } from '../packages/csharp-dotnet-adapter/src/confidence-engine-worker.js';
import { formatConfMapError } from '../packages/cli/src/conf-map-messages.js';
import { verifyReferencePackPackage, resolveReferencePacksRoot } from '../packages/cli/src/conf-map-package-versions.js';
import { compileEfModelTool, efModelAnalyzerSources } from './conf-efmodel/index.mjs';
import { buildReferencePacks } from './build-reference-packs.mjs';

try {
const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (process.platform !== 'win32' || process.arch !== 'x64' || !args.length) throw new Error('CONF_MAP_PACKAGE_ARGUMENTS_INVALID');
let outArg = null, refPacksArg = null, sharedParent = false;
for (let i = 0; i < args.length; i++) {
  const flag = args[i];
  if (flag === '--shared-parent') {
    if (sharedParent) throw new Error('CONF_MAP_PACKAGE_ARGUMENTS_INVALID');
    sharedParent = true;
    continue;
  }
  const val = args[++i];
  if (!val || val.startsWith('--')) throw new Error('CONF_MAP_PACKAGE_ARGUMENTS_INVALID');
  if (flag === '--out' && !outArg) outArg = val;
  else if ((flag === '--reference-packs' || flag === '--reference-packs-src') && !refPacksArg) refPacksArg = val;
  else throw new Error('CONF_MAP_PACKAGE_ARGUMENTS_INVALID');
}
if (!outArg) throw new Error('CONF_MAP_PACKAGE_ARGUMENTS_INVALID');
const out = resolve(outArg);
if (existsSync(out)) throw new Error('CONF_MAP_PACKAGE_OUTPUT_EXISTS');
mkdirSync(out, { recursive: true });
let referencePacksSummary = null;
if (refPacksArg) {
  const refInput = resolve(refPacksArg);
  if (!existsSync(refInput)) throw new Error('CONF_MAP_PATH_NOT_FOUND');
  const candidatePackRoot = resolveReferencePacksRoot(refInput);
  if (existsSync(join(candidatePackRoot, 'MANIFEST.json'))) {
    const destPackRoot = join(out, 'reference-packs');
    cpSync(candidatePackRoot, destPackRoot, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(destPackRoot, 'MANIFEST.json'), 'utf8'));
    if (!Array.isArray(manifest?.packages) || !manifest.packages.every(p => verifyReferencePackPackage(destPackRoot, p.id, null, true))) {
      throw new Error('CONF_MAP_FAILED');
    }
    const totalBytes = manifest.packages.reduce((sum, p) => sum + p.files.reduce((s, f) => s + f.bytes, 0), 0);
    referencePacksSummary = { packages: manifest.packages.length, totalMb: Number((totalBytes / (1024 * 1024)).toFixed(2)) };
  } else {
    const { manifest } = buildReferencePacks({ src: refInput, out });
    referencePacksSummary = { packages: manifest.packageCount, totalMb: Number((manifest.totalBytes / (1024 * 1024)).toFixed(2)) };
  }
}
const SHARED_PARENT_PACKAGE_MODULES = new Set([
  'packages/csharp-dotnet-adapter/src/compile-membership.js',
  'packages/csharp-dotnet-adapter/src/source-decoding.js',
  'packages/frontend-instrumenter/src/server-rendered.js',
  'packages/javascript-typescript-adapter/src/ast-utils.js',
  'packages/javascript-typescript-adapter/src/compiler.js',
  'packages/javascript-typescript-adapter/src/errors.js',
  'packages/multi-repo-workspace/src/canonical.js',
  'packages/multi-repo-workspace/src/errors.js',
  'packages/multi-repo-workspace/src/known-api-model.js',
  'packages/multi-repo-workspace/src/razor-opt-out.js'
]);
const copied = new Set();
function copyModule(file) {
  file = resolve(file);
  if (copied.has(file)) return;
  const rel = relative(sourceRoot, file).replace(/\\/g, '/');
  if (rel.startsWith('..')) throw new Error('CONF_MAP_PACKAGE_SOURCE_ESCAPE');
  if (sharedParent && SHARED_PARENT_PACKAGE_MODULES.has(rel)) return;
  copied.add(file);
  let text = readFileSync(file, 'utf8');
  const targets = [];
  for (const match of text.matchAll(/(?:from\s*|import\s*)['"](\.[^'"]+)['"]/g)) {
    const targetFile = resolve(dirname(file), match[1]);
    const targetRel = relative(sourceRoot, targetFile).replace(/\\/g, '/');
    targets.push(targetFile);
    if (sharedParent && SHARED_PARENT_PACKAGE_MODULES.has(targetRel)) {
      const depth = rel.split('/').length;
      const up = '../'.repeat(depth);
      text = text.replaceAll(`'${match[1]}'`, `'${up}${targetRel}'`).replaceAll(`"${match[1]}"`, `"${up}${targetRel}"`);
    }
  }
  if (sharedParent && rel === 'packages/multi-repo-workspace/src/tag-helper-scope.js') {
    text = text.replace("'./aspnetcore-taghelpers-net9.json'", "'../../../../packages/multi-repo-workspace/src/aspnetcore-taghelpers-net9.json'");
  }
  const dest = join(out, rel);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, text, 'utf8');
  for (const targetFile of targets) copyModule(targetFile);
}
copyModule(join(sourceRoot, 'scripts/conf-map.mjs'));
copyModule(join(sourceRoot, 'scripts/trace-map.mjs'));
copyModule(join(sourceRoot, 'scripts/trace-map-launch.mjs'));
copyModule(join(sourceRoot, 'packages/cli/src/trace-map/observe-launcher.js'));
copyModule(join(sourceRoot, 'packages/cli/src/trace-map/observe-chain.js'));
// Worker entry points referenced by URL are not reached by the static import walker.
copyModule(join(sourceRoot, 'packages/cli/src/trace-map/observe-analysis-worker.js'));
copyModule(join(sourceRoot, 'packages/cli/src/trace-map/otlp-http-receiver.js'));
const engineCommit = execFileSync('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
if (!/^[a-f0-9]{40}$/.test(engineCommit)) throw new Error('CONF_MAP_PACKAGE_SOURCE_ESCAPE');
writeFileSync(join(out, 'engine-version.json'), JSON.stringify({ commit: engineCommit }) + '\n');
const workspace = 'packages/multi-repo-workspace/src/';
if (!sharedParent) {
  copyFileSync(join(sourceRoot, workspace, 'aspnetcore-taghelpers-net9.json'), join(out, workspace, 'aspnetcore-taghelpers-net9.json'));
}
writeFileSync(join(out, 'package.json'), '{"private":true,"type":"module"}\n');
if (!sharedParent) {
  const req = createRequire(import.meta.url), tsRoot = dirname(req.resolve('typescript/package.json'));
  mkdirSync(join(out, 'node_modules/typescript/lib'), { recursive: true });
  for (const name of ['package.json', 'LICENSE.txt', 'ThirdPartyNoticeText.txt', 'lib/typescript.js']) {
    copyFileSync(join(tsRoot, name), join(out, 'node_modules/typescript', name));
  }
}
mkdirSync(join(out, 'runtime/node'), { recursive: true });
copyFileSync(process.execPath, join(out, 'runtime/node/node.exe'));
// Node LICENSE: kurulu calistirici yaninda yoksa depodaki resmi kopya (tools/bank-measure/third-party/node, surum SOURCE.txt'de) kullanilir.
const vendoredNode = join(sourceRoot, 'tools/bank-measure/third-party/node');
const nodeLicenseSource = [join(dirname(process.execPath), 'LICENSE'), join(vendoredNode, 'LICENSE')].find(p => existsSync(p));
if (!nodeLicenseSource) throw new Error('CONF_MAP_PACKAGE_NODE_LICENSE_MISSING');
if (nodeLicenseSource.startsWith(vendoredNode) && !readFileSync(join(vendoredNode, 'SOURCE.txt'), 'utf8').includes('NODE_VERSION=' + process.version)) throw new Error('CONF_MAP_PACKAGE_NODE_LICENSE_MISSING');
copyFileSync(nodeLicenseSource, join(out, 'runtime/node/LICENSE'));
writeFileSync(join(out, 'runtime/node/NOTICE.txt'), `Node.js ${process.version}; local installed runtime copy. https://nodejs.org/\n`);

const toolchain = locateDotnetSdk();
const listing = execFileSync(toolchain.command, ['--list-runtimes'], { encoding: 'utf8', windowsHide: true });
const major = toolchain.targetFramework.match(/^net(\d+)\./)[1];
const runtimes = [...listing.matchAll(/^Microsoft\.NETCore\.App\s+(\d+\.\d+\.\d+)\s+\[([^\]]+)\]/gm)]
  .filter(m => m[1].startsWith(major + '.')).sort((a,b) => a[1].localeCompare(b[1], 'en', { numeric: true }));
const runtime = runtimes.at(-1);
if (!runtime) throw new Error('CONF_MAP_PACKAGE_RUNTIME_MISSING');
const dotnetRoot = resolve(runtime[2], '../..'), dotnet = join(out, 'runtime/dotnet');
mkdirSync(dotnet, { recursive: true });
copyFileSync(join(dotnetRoot, 'dotnet.exe'), join(dotnet, 'dotnet.exe'));
for (const name of ['LICENSE.txt', 'ThirdPartyNotices.txt']) copyFileSync(join(dotnetRoot, name), join(dotnet, name));
cpSync(join(runtime[2], runtime[1]), join(dotnet, 'shared/Microsoft.NETCore.App', runtime[1]), { recursive: true });
const fxr = readdirSync(join(dotnetRoot, 'host/fxr')).filter(v => v.startsWith(major + '.')).sort((a,b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
cpSync(join(dotnetRoot, 'host/fxr', fxr), join(dotnet, 'host/fxr', fxr), { recursive: true });
cpSync(toolchain.facadeDir, join(out, 'runtime/references/net'), { recursive: true, filter: p => !p.toLowerCase().endsWith('.xml') });
cpSync(toolchain.aspNetCoreReferenceDir, join(out, 'runtime/references/aspnet'), { recursive: true, filter: p => !p.toLowerCase().endsWith('.xml') });
const toolNames = ['ConfidenceCatalog', 'TagHelperCatalog', 'ConfidenceMetadata', 'ConfidenceComponentIl', 'ConfidenceSemantics', 'ConfidenceDataSyntax', 'ConfidenceBundleSyntax'];
const compiledTools = new Map();
for (const name of toolNames) {
  const source = name === 'TagHelperCatalog' ? workspace + 'TagHelperCatalog.cs' : 'packages/csharp-dotnet-adapter/src/' + name + '.cs';
  const additionalSources=name==='ConfidenceCatalog'?['ConfigurationConstruction.cs','Mvc5ChildAction.cs'].map(f=>join(sourceRoot,'packages/csharp-dotnet-adapter/src',f)):[];
  compiledTools.set(name, compileWithDotnetSdk(join(sourceRoot, source), { toolchain, additionalSources }));
}
compiledTools.set('ConfidenceEfModel', compileEfModelTool(toolchain));
toolNames.push('ConfidenceEfModel');
compiledTools.set('ConfidenceEngineWorker', compileConfidenceWorkerTool(toolchain));
toolNames.push('ConfidenceEngineWorker');

const sharedToolDir = join(out, 'runtime/tools/shared');
mkdirSync(sharedToolDir, { recursive: true });
const firstToolDir = dirname(compiledTools.get(toolNames[0]).executable);
const sharedFiles = {};
const recordSharedFile = relPath => {
  const bytes = readFileSync(join(sharedToolDir, relPath));
  sharedFiles[relPath] = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};
for (const dll of ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll', 'Newtonsoft.Json.dll']) {
  copyFileSync(join(firstToolDir, dll), join(sharedToolDir, dll));
  recordSharedFile(dll);
}
for (const locale of ['en', 'tr']) {
  const srcLocaleDir = join(firstToolDir, locale);
  if (existsSync(srcLocaleDir)) {
    const destLocaleDir = join(sharedToolDir, locale);
    mkdirSync(destLocaleDir, { recursive: true });
    for (const entry of readdirSync(srcLocaleDir).sort()) {
      copyFileSync(join(srcLocaleDir, entry), join(destLocaleDir, entry));
      recordSharedFile(`${locale}/${entry}`);
    }
  }
}
writeFileSync(join(sharedToolDir, 'engine-cache-manifest.json'), JSON.stringify({
  version: 1,
  digest: 'shared-roslyn-runtime',
  buildId: 'shared',
  files: sharedFiles
}) + '\n');

for (const name of toolNames) {
  const compiled = compiledTools.get(name);
  const srcDir = dirname(compiled.executable);
  const destDir = join(out, 'runtime/tools', name);
  mkdirSync(destDir, { recursive: true });
  for (const suffix of ['.exe', '.dll', '.runtimeconfig.json']) {
    copyFileSync(join(srcDir, name + suffix), join(destDir, name + suffix));
  }
  const deps = JSON.parse(readFileSync(join(srcDir, name + '.deps.json'), 'utf8'));
  for (const target of Object.values(deps.targets || {})) {
    for (const lib of Object.values(target || {})) {
      if (lib.resources) {
        const filteredResources = {};
        for (const [asset, meta] of Object.entries(lib.resources)) {
          if (meta?.locale === 'tr' || meta?.locale === 'en') {
            filteredResources[asset] = meta;
          }
        }
        if (Object.keys(filteredResources).length > 0) lib.resources = filteredResources;
        else delete lib.resources;
      }
    }
  }
  for (const [libKey, libVal] of Object.entries(deps.libraries || {})) {
    if (!libKey.startsWith(name + '/') && libVal && typeof libVal === 'object') {
      libVal.type = 'package';
      libVal.path = '.';
    }
  }
  writeFileSync(join(destDir, name + '.deps.json'), JSON.stringify(deps, null, 2) + '\n');
  const toolFiles = {};
  for (const suffix of ['.deps.json', '.dll', '.exe', '.runtimeconfig.json']) {
    const f = name + suffix;
    const bytes = readFileSync(join(destDir, f));
    toolFiles[f] = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  const origManifest = JSON.parse(readFileSync(join(srcDir, 'engine-cache-manifest.json'), 'utf8'));
  writeFileSync(join(destDir, 'engine-cache-manifest.json'), JSON.stringify({
    version: 1,
    digest: origManifest.digest,
    buildId: origManifest.buildId,
    files: toolFiles
  }) + '\n');
}
// Hash/guard inputs are retained so packaged and developer snapshots agree.
for (const source of [...efModelAnalyzerSources.map(f => 'scripts/conf-efmodel/' + f), 'packages/csharp-dotnet-adapter/src/ConfidenceSemantics.cs']) {
  mkdirSync(dirname(join(out, source)), { recursive: true });
  copyFileSync(join(sourceRoot, source), join(out, source));
}
// This adapter exists only in the generated package. Shared repository engines
// retain their original SDK behavior. Package runtime never probes an SDK.
copyFileSync(join(sourceRoot, 'packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js'),
  join(out, 'packages/csharp-dotnet-adapter/src/dotnet-sdk-source.js'));
copyFileSync(join(sourceRoot, 'scripts/package-dotnet-sdk-backend.js'),
  join(out, 'packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js'));
writeFileSync(join(out, 'runtime/toolchain.json'), JSON.stringify({ tools: toolNames, toolchain: {
  targetFramework: toolchain.targetFramework, sdkVersion: toolchain.sdkVersion,
  referencePackVersion: toolchain.referencePackVersion,
  aspNetCoreReferencePackVersion: toolchain.aspNetCoreReferencePackVersion
} }) + '\n');
writeFileSync(join(out, 'trace-map.cmd'), "@echo off\r\nsetlocal\r\nchcp 65001 >nul\r\nset \"DOTNET_ROOT=%~dp0runtime\\dotnet\"\r\nset \"DOTNET_ROOT_X64=%~dp0runtime\\dotnet\"\r\nset \"DOTNET_MULTILEVEL_LOOKUP=0\"\r\nset \"DOTNET_CLI_TELEMETRY_OPTOUT=1\"\r\nset \"NODE_OPTIONS=\"\r\nset \"NODE_PATH=\"\r\n\"%~dp0runtime\\node\\node.exe\" \"%~dp0scripts\\trace-map-launch.mjs\" %*\r\nexit /b %errorlevel%\r\n");
writeFileSync(join(out, 'RUN_TRACE_MAP.cmd'), "@echo off\r\nsetlocal\r\nchcp 65001 >nul\r\nif \"%~1\"==\"\" goto usage\r\nif not \"%~2\"==\"\" goto usage\r\nset \"TRACE_MAP_OUTPUT=%~dp0results\\trace-map-%RANDOM%-%RANDOM%\"\r\ncall \"%~dp0trace-map.cmd\" --timed-run \"%~1\" \"%TRACE_MAP_OUTPUT%\"\r\nif errorlevel 1 exit /b 1\r\necho Rapor hazir: \"%TRACE_MAP_OUTPUT%\\rapor.html\"\r\necho Yalniz TRACE-MAP-OZET.txt dosyasini geri gonderin.\r\nexit /b 0\r\n:usage\r\necho Kullanim: .\\RUN_TRACE_MAP.cmd \"REPO_KOK\"\r\nexit /b 1\r\n");
// Tek musteri kilavuzu kok KILAVUZ.md dosyasindadir (eski KILAVUZ-TRACE-MAP.md birlestirildi).
let importIntegrity;
try {
  const verifyArgs = ['--experimental-vm-modules', '--disable-warning=ExperimentalWarning',
    join(sourceRoot, 'scripts/verify-package-imports.mjs'), '--root', out,
    ...(sharedParent ? ['--shared-root', sourceRoot] : [])];
  importIntegrity = JSON.parse(execFileSync(process.execPath, verifyArgs, {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000
  }));
} catch { throw new Error('CONF_MAP_PACKAGE_IMPORT_INVALID'); }
const files = [];
function manifest(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
    const file = join(dir, e.name);
    if (e.isDirectory()) manifest(file);
    else {
      const bytes = readFileSync(file);
      files.push({ file: relative(out, file).replace(/\\/g, '/'), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
  }
}
manifest(out);
const report = { schemaVersion: 'trace.conf-map-package/1', platform: process.platform, arch: process.arch,
  engineCommit, ...(sharedParent ? { sharedParent: true } : {}), importIntegrity, ...(referencePacksSummary ? { referencePacks: referencePacksSummary } : {}),
  node: process.version, dotnetRuntime: runtime[1], tools: toolNames, files, totalBytes: files.reduce((n,f) => n + f.bytes, 0) };
writeFileSync(join(out, 'manifest.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ files: files.length, totalBytes: report.totalBytes, node: report.node, dotnetRuntime: report.dotnetRuntime, importIntegrity, ...(referencePacksSummary ? { referencePacks: referencePacksSummary } : {}) }));
} catch (error) {
  console.error(formatConfMapError(error));
  process.exitCode = 1;
}
