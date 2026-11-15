// CycloneDX 1.5 SBOM for the bank package. Offline: reads only files already copied into the package directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SBOM_FILENAME = 'SBOM.cdx.json';
const NOASSERTION = 'NOASSERTION';
const SPDX_LICENSES = new Set(['MIT', 'Apache-2.0', 'BSD-3-Clause', 'BSD-2-Clause', 'ISC', 'MS-PL']);

// VS_FIXEDFILEINFO (signature 0xFEEF04BD) inside the PE version resource; null when the file has none.
export function peFileVersion(buffer) {
  const at = buffer.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]));
  if (at < 0 || at + 16 > buffer.length) return null;
  const ms = buffer.readUInt32LE(at + 8), ls = buffer.readUInt32LE(at + 12);
  return [ms >>> 16, ms & 0xffff, ls >>> 16, ls & 0xffff];
}

const license = id => id && SPDX_LICENSES.has(id) ? { license: { id } } : { license: { name: NOASSERTION } };
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const listFiles = (dir, pattern) => { try { return fs.readdirSync(dir).filter(n => pattern.test(n)).sort(); } catch { return []; } };

export function buildSbom({ distDir, fileHashes, productVersion, sourceCommit, createdAt }) {
  const components = [];
  const refs = new Set();
  const add = c => {
    if (!c.name || !c.version) return;
    let ref = `${c.type}:${c.name}@${c.version}`;
    for (let n = 2; refs.has(ref); n++) ref = `${c.type}:${c.name}@${c.version}#${n}`;
    refs.add(ref);
    const hashes = (c.paths || []).filter(p => fileHashes[p]).map(p => ({ alg: 'SHA-256', content: fileHashes[p] }));
    if (c.sha256) hashes.push({ alg: 'SHA-256', content: c.sha256 });
    components.push({
      type: c.type, 'bom-ref': ref, name: c.name, version: c.version,
      ...(c.purl ? { purl: c.purl } : {}),
      licenses: [license(c.license)],
      ...(hashes.length ? { hashes } : {}),
      ...(c.paths?.length ? { properties: c.paths.map(p => ({ name: 'trace:path', value: p })) } : {})
    });
  };
  const present = rel => fs.existsSync(path.join(distDir, ...rel.split('/')));
  const fileVersion = (rel, parts = 4) => {
    try { const v = peFileVersion(fs.readFileSync(path.join(distDir, ...rel.split('/')))); return v ? v.slice(0, parts).join('.') : null; } catch { return null; }
  };

  const traceMap = readJson(path.join(distDir, 'trace-map', 'manifest.json'));
  const toolchain = readJson(path.join(distDir, 'trace-map', 'runtime', 'toolchain.json'))?.toolchain;

  // Runtimes
  if (traceMap?.node && present('trace-map/runtime/node/node.exe')) {
    const v = String(traceMap.node).replace(/^v/u, '');
    add({ type: 'application', name: 'Node.js', version: v, purl: `pkg:generic/nodejs@${v}`, license: 'MIT', paths: ['trace-map/runtime/node/node.exe', 'trace-map/runtime/node/LICENSE'] });
  }
  if (traceMap?.dotnetRuntime) {
    add({ type: 'framework', name: 'Microsoft.NETCore.App', version: traceMap.dotnetRuntime, purl: `pkg:generic/microsoft.netcore.app@${traceMap.dotnetRuntime}`, license: 'MIT', paths: ['trace-map/runtime/dotnet/LICENSE.txt'] });
  }
  if (toolchain?.referencePackVersion) {
    add({ type: 'library', name: 'Microsoft.NETCore.App.Ref', version: toolchain.referencePackVersion, purl: `pkg:nuget/Microsoft.NETCore.App.Ref@${toolchain.referencePackVersion}`, license: 'MIT' });
  }
  if (toolchain?.aspNetCoreReferencePackVersion) {
    add({ type: 'library', name: 'Microsoft.AspNetCore.App.Ref', version: toolchain.aspNetCoreReferencePackVersion, purl: `pkg:nuget/Microsoft.AspNetCore.App.Ref@${toolchain.aspNetCoreReferencePackVersion}`, license: 'MIT' });
  }

  // TRACE Browser native pieces (WPF / WebView2 / ASP.NET Core module)
  for (const name of ['PresentationNative_cor3.dll', 'PenImc_cor3.dll', 'wpfgfx_cor3.dll', 'aspnetcorev2_inprocess.dll']) {
    const rel = `pilot/browser/${name}`;
    if (present(rel)) add({ type: 'library', name: name.replace(/\.dll$/u, ''), version: fileVersion(rel), license: 'MIT', paths: [rel] });
  }
  for (const name of ['D3DCompiler_47_cor3.dll', 'vcruntime140_cor3.dll']) {
    const rel = `pilot/browser/${name}`;
    if (present(rel)) add({ type: 'library', name: name.replace(/\.dll$/u, ''), version: fileVersion(rel), license: NOASSERTION, paths: [rel] });
  }

  // WebView2 SDK loader (the Edge WebView2 Runtime itself is not packaged)
  const loaders = ['pilot/browser/WebView2Loader.dll', 'pilot/browser/runtimes/win-x64/native/WebView2Loader.dll'].filter(present);
  if (loaders.length) add({ type: 'library', name: 'Microsoft.Web.WebView2', version: fileVersion(loaders[0]), purl: `pkg:nuget/Microsoft.Web.WebView2@${fileVersion(loaders[0])}`, license: NOASSERTION, paths: loaders });

  // NuGet-derived DLLs shipped next to the analysis tools
  const nugetId = { 'Microsoft.CodeAnalysis': 'Microsoft.CodeAnalysis.Common' };
  for (const file of listFiles(path.join(distDir, 'trace-map', 'runtime', 'tools', 'shared'), /\.dll$/iu)) {
    const rel = `trace-map/runtime/tools/shared/${file}`, name = file.replace(/\.dll$/iu, ''), version = fileVersion(rel, 3);
    add({ type: 'library', name, version, purl: version ? `pkg:nuget/${nugetId[name] || name}@${version}` : undefined, license: 'MIT', paths: [rel] });
  }

  // OpenTelemetry .NET automatic instrumentation
  const otelRoot = fs.existsSync(path.join(distDir, 'tools-ext')) ? listFiles(path.join(distDir, 'tools-ext'), /^otel-dotnet-auto-/u)[0] : null;
  if (otelRoot) {
    const otelVersion = otelRoot.replace(/^otel-dotnet-auto-/u, '');
    add({ type: 'application', name: 'OpenTelemetry .NET Automatic Instrumentation', version: otelVersion,
      purl: `pkg:github/open-telemetry/opentelemetry-dotnet-instrumentation@v${otelVersion}`, license: 'Apache-2.0',
      paths: [`tools-ext/${otelRoot}/dist/LICENSE`] });
    for (const file of listFiles(path.join(distDir, 'tools-ext', otelRoot, 'dist', 'net'), /\.dll$/iu)) {
      const rel = `tools-ext/${otelRoot}/dist/net/${file}`, name = file.replace(/\.dll$/iu, '');
      add({ type: 'library', name, version: fileVersion(rel) || otelVersion, license: /^OpenTelemetry/u.test(name) ? 'Apache-2.0' : name === 'Google.Protobuf' ? 'BSD-3-Clause' : NOASSERTION, paths: [rel] });
    }
  }

  // npm packages
  for (const [rel, id, lic] of [['node_modules/typescript', 'typescript', 'Apache-2.0'], ['pilot/browser/mvc-parser/vendor/acorn', 'acorn', 'MIT']]) {
    const pkg = readJson(path.join(distDir, ...rel.split('/'), 'package.json'));
    if (pkg?.version) add({ type: 'library', name: id, version: pkg.version, purl: `pkg:npm/${id}@${pkg.version}`, license: lic, paths: [`${rel}/package.json`] });
  }

  // Offline reference packs (metadata/reference DLLs only)
  const refPacks = readJson(path.join(distDir, 'trace-map', 'reference-packs', 'MANIFEST.json'));
  for (const p of refPacks?.packages || []) {
    add({ type: 'library', name: p.packageId, version: p.version, purl: `pkg:nuget/${p.packageId}@${p.version}`, license: p.license, sha256: p.nupkgSha256 });
  }

  components.sort((a, b) => a['bom-ref'] < b['bom-ref'] ? -1 : 1);
  const serial = crypto.createHash('sha256').update(`${sourceCommit}|${productVersion}|${components.map(c => c['bom-ref']).join(',')}`).digest('hex');
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${serial.slice(0, 8)}-${serial.slice(8, 12)}-5${serial.slice(13, 16)}-8${serial.slice(17, 20)}-${serial.slice(20, 32)}`,
    version: 1,
    metadata: {
      timestamp: createdAt,
      component: { type: 'application', 'bom-ref': 'trace:package', name: 'TRACE', version: productVersion },
      properties: [{ name: 'trace:source_commit', value: sourceCommit || 'UNKNOWN' }]
    },
    components
  };
}
