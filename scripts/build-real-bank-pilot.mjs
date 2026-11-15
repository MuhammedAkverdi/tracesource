import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, writeFileSync
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { verifyPackageIntegrity } from '../pilot/runtime/verify-integrity.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const versionMetaPath = join(root, 'tools', 'bank-measure', 'version.json');
const versionMeta = existsSync(versionMetaPath)
  ? JSON.parse(readFileSync(versionMetaPath, 'utf8'))
  : { version: '2.0.0-dev', fileVersion: '2.0.0.0', company: 'TRACE', product: 'TRACE', copyright: 'Copyright (c) TRACE. Tum haklari saklidir.' };
const outputRoot = join(root, 'dist', 'pilot');
const staging = join(outputRoot, 'TRACE-REAL-BANK-PILOT');
const zipPath = join(outputRoot, 'TRACE-REAL-BANK-PILOT.zip');
const extensionSource = join(root, 'apps', 'devtools-extension');
const extensionDist = join(extensionSource, 'dist');
const protectedFiles = new Set([
  'docs/acceptance/TRACE-0326-PILOT-CANDIDATE.json',
  'docs/TRACE-0327-INDEPENDENT-AUDIT.md',
  'docs/acceptance/TRACE-0327-INDEPENDENT-AUDIT.json'
]);
const V12_3_ARCHIVE_SHA256 = 'dc2a3048b04aa65d2babb138f50bed8e377c7f75fb309830adf33f4049155a20';
const V12_3_SOURCE_COMMIT = 'd240ff4745eff6f7f04c43dfaba006b2bfabf932';

function command(args, encoding = 'utf8') {
  const output = execFileSync('git', ['-C', root, ...args], { encoding, windowsHide: true });
  return Buffer.isBuffer(output) ? output : output.trim();
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function safeRemove(target) {
  const resolved = resolve(target);
  // Only this builder's own output directories may be removed. BANK V10 adds the
  // browser publish directory; nothing outside dist/ is ever touched.
  const allowedPrefixes = [
    resolve(root, 'dist', 'pilot') + sep,
    resolve(root, 'dist', 'browser') + sep
  ];
  if (!allowedPrefixes.some(prefix => resolved.startsWith(prefix))) {
    throw new Error('Refusing unsafe pilot output removal.');
  }
  if (existsSync(resolved)) rmSync(resolved, { recursive: true, force: true });
}

function copy(source, destination) {
  cpSync(join(root, source), join(staging, destination), {
    recursive: true,
    filter: item => {
      const rel = relative(root, item).replace(/\\/gu, '/');
      return !/(?:^|\/)(?:__tests__|test|tests|test-results|fixtures?|dist)(?:\/|$)/u.test(rel) &&
        !/(?:^|\/)node_modules(?:\/|$)/u.test(rel) &&
        !/(?:^|\/)packages\/[^/]+\/README\.md$/iu.test(rel) &&
        !/(?:^|\/)(?:confidence-[^/]+\.js|(?:Confidence\w+|ConfigurationConstruction|Mvc5ChildAction)\.cs)$/u.test(rel);
    }
  });
}

function filesUnder(directory) {
  const result = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) result.push(full);
    }
  };
  visit(directory);
  return result.sort((a, b) => relative(directory, a).localeCompare(relative(directory, b), 'en'));
}

function componentDigest(path) {
  const absolute = join(staging, path);
  const entries = statSync(absolute).isDirectory() ? filesUnder(absolute) : [absolute];
  return sha256(canonicalJson(entries.map(file => ({
    file: relative(staging, file).replace(/\\/gu, '/'),
    sha256: sha256(readFileSync(file))
  }))));
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let crc = n;
  for (let k = 0; k < 8; k++) crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
  crcTable[n] = crc >>> 0;
}
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function u16(value) { const out = Buffer.alloc(2); out.writeUInt16LE(value); return out; }
function u32(value) { const out = Buffer.alloc(4); out.writeUInt32LE(value >>> 0); return out; }

function deterministicZip(directory, target) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const file of filesUnder(directory)) {
    const name = relative(directory, file).replace(/\\/gu, '/');
    const nameBytes = Buffer.from(name, 'utf8');
    const raw = readFileSync(file);
    const compressed = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const header = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0x0800), u16(8), u16(0), u16(0),
      u32(crc), u32(compressed.length), u32(raw.length), u16(nameBytes.length), u16(0), nameBytes
    ]);
    local.push(header, compressed);
    const centralHeader = Buffer.concat([
      u32(0x02014b50), u16(0x0314), u16(20), u16(0x0800), u16(8), u16(0), u16(0),
      u32(crc), u32(compressed.length), u32(raw.length), u16(nameBytes.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset), nameBytes
    ]);
    central.push(centralHeader);
    offset += header.length + compressed.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length),
    u32(centralBytes.length), u32(offset), u16(0)
  ]);
  writeFileSync(target, Buffer.concat([...local, centralBytes, end]));
}

const changed = command(['status', '--porcelain=v1']).split(/\r?\n/u).filter(Boolean)
  .map(line => line.slice(3).replace(/\\/gu, '/'));
for (const file of changed) {
  if (protectedFiles.has(file)) throw new Error(`Frozen TRACE-032 authority was modified: ${file}`);
}

mkdirSync(outputRoot, { recursive: true });
safeRemove(staging);
if (existsSync(zipPath)) rmSync(zipPath, { force: true });
mkdirSync(staging, { recursive: true });

function isBinary(buffer) {
  const len = Math.min(buffer.length, 8000);
  for (let i = 0; i < len; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function normalizeStagedFiles(directory) {
  const browserPrefix = join(staging, 'pilot', 'browser') + sep;
  for (const file of filesUnder(directory)) {
    // BANK V10: the portable browser ships exactly the bytes dotnet publish
    // produced. Rewriting line endings inside a published binary would corrupt it
    // and would break the package integrity digest for no benefit.
    if (file.startsWith(browserPrefix)) continue;
    const raw = readFileSync(file);
    if (isBinary(raw)) continue;
    let text = raw.toString('utf8');
    text = text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n');
    if (/\.(cmd|bat|ps1)$/iu.test(file)) {
      text = text.replace(/\n/gu, '\r\n');
    }
    const normalized = Buffer.from(text, 'utf8');
    if (!normalized.equals(raw)) {
      writeFileSync(file, normalized);
    }
  }
}

// A development host without an SDK can reuse only the unchanged, integrity-
// checked V12.3 browser/extension/TypeScript assets. Current TRACE source code
// and all component digests are always rebuilt from this checkout.
let reuseRoot = null;
const reuseArchive = process.env.TRACE_PILOT_REUSE_V12_3_ARCHIVE;
if (reuseArchive) {
  if (sha256(readFileSync(reuseArchive)) !== V12_3_ARCHIVE_SHA256) throw new Error('V12.3 asset archive identity mismatch.');
  if (command(['diff', '--name-only', V12_3_SOURCE_COMMIT, '--', 'apps/devtools-extension', 'pilot/browser']) ||
      command(['ls-files', '--others', '--exclude-standard', '--', 'apps/devtools-extension', 'pilot/browser'])) {
    throw new Error('V12.3 browser or extension source changed; asset reuse is forbidden.');
  }
  reuseRoot = mkdtempSync(join(tmpdir(), 'trace-v12-3-assets-'));
  process.on('exit', () => { if (reuseRoot && existsSync(reuseRoot)) rmSync(reuseRoot, { recursive: true, force: true }); });
  execFileSync('tar.exe', ['-xf', reuseArchive, '-C', reuseRoot], { windowsHide: true, stdio: 'pipe' });
  const baseVersion = JSON.parse(readFileSync(join(reuseRoot, 'VERSION.json'), 'utf8'));
  if (baseVersion.traceSourceCommit !== V12_3_SOURCE_COMMIT || baseVersion.implementationState !== 'CLEAN_COMMIT' ||
      !verifyPackageIntegrity(reuseRoot)) throw new Error('V12.3 package authority rejected.');
  // These sources are not modified by V12.4 and are copied byte-for-byte.
  for (const asset of ['pilot/extension', 'pilot/browser', 'node_modules/typescript']) {
    if (!existsSync(join(reuseRoot, asset))) throw new Error(`V12.3 asset missing: ${asset}`);
  }
} else if (existsSync(join(extensionSource, 'node_modules', 'vite', 'bin', 'vite.js'))) {
  execFileSync(process.execPath, [join(extensionSource, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
    cwd: extensionSource,
    windowsHide: true,
    stdio: 'pipe'
  });
} else if (!existsSync(extensionDist) && !existsSync(join(root, 'pilot', 'extension', 'manifest.json'))) {
  throw new Error('Extension build assets missing.');
}

// BANK V10: the portable TRACE Browser is published self-contained for win-x64, so
// the bank workstation needs no .NET runtime, no installer and no administrator
// rights. The SDK is a build-machine tool only; nothing about it ships.
function resolveDotnet() {
  const candidates = [
    process.env.TRACE_DOTNET,
    join(process.env.ProgramFiles || '', 'dotnet', 'dotnet.exe'),
    join(process.env.LOCALAPPDATA || '', 'Microsoft', 'dotnet', 'dotnet.exe')
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'dotnet';
}

function publishBrowser() {
  const project = join(root, 'pilot', 'browser', 'src', 'TraceBrowser', 'TraceBrowser.csproj');
  const output = join(root, 'dist', 'browser', 'publish');
  const stampFile = join(root, 'dist', 'browser', 'publish-stamp.txt');
  const browserInputs = [
    ...(existsSync(versionMetaPath) ? [versionMetaPath] : []),
    ...filesUnder(join(root, 'pilot', 'browser')).filter(f => !/(?:^|[\\/])(?:bin|obj)(?:[\\/]|$)/iu.test(relative(root, f))),
    ...filesUnder(join(root, 'pilot', 'runtime-witness')).filter(f => !/(?:^|[\\/])(?:bin|obj|dist|certified)(?:[\\/]|$)/iu.test(relative(root, f)))
  ];
  const currentStamp = sha256(canonicalJson(browserInputs.map(file => ({
    file: relative(root, file).replace(/\\/gu, '/'),
    sha256: sha256(readFileSync(file))
  }))));
  if (existsSync(join(output, 'TRACE_BROWSER.exe')) && existsSync(stampFile) && readFileSync(stampFile, 'utf8').trim() === currentStamp) {
    return output;
  }
  safeRemove(output);
  mkdirSync(join(root, 'dist', 'browser'), { recursive: true });
  execFileSync(resolveDotnet(), [
    'publish', project,
    '-c', 'Release',
    '-r', 'win-x64',
    '--self-contained', 'true',
    '--nologo',
    '-v', 'quiet',
    '--configfile', join(root, 'pilot', 'runtime-witness', 'NuGet.Config'),
    '-p:NuGetAudit=false',
    '-p:UseSharedCompilation=false',
    `-p:Version=${versionMeta.version}`,
    `-p:InformationalVersion=${versionMeta.version}`,
    `-p:FileVersion=${versionMeta.fileVersion || '2.0.0.0'}`,
    `-p:AssemblyVersion=${versionMeta.fileVersion || '2.0.0.0'}`,
    `-p:Company=${versionMeta.company || 'TRACE'}`,
    `-p:Product=${versionMeta.product || 'TRACE'}`,
    `-p:Copyright=${versionMeta.copyright || 'Copyright (c) TRACE. Tum haklari saklidir.'}`,
    '-o', output
  ], {
    cwd: root,
    windowsHide: true,
    stdio: 'pipe',
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' }
  });
  writeFileSync(stampFile, currentStamp + '\n', 'utf8');
  return output;
}

const browserPublish = reuseRoot ? join(reuseRoot, 'pilot', 'browser') : publishBrowser();

const packagePaths = [
  'multi-repo-workspace', 'language-adapter-sdk', 'csharp-dotnet-adapter',
  'javascript-typescript-adapter', 'frontend-instrumenter', 'cross-language-contracts',
  'evidence-model'
];
for (const name of packagePaths) copy(`packages/${name}`, `packages/${name}`);
copy('pilot/runtime', 'pilot/runtime');
copy('pilot/windows', 'pilot/windows');
// Only the offline-built net5 hook is distributable. Diagnostic net9 builds are excluded.
const witnessDist = join(root, 'pilot', 'runtime-witness', 'dist');
if (existsSync(join(witnessDist, 'integrity.json'))) {
  const witnessManifest = JSON.parse(readFileSync(join(witnessDist, 'integrity.json'), 'utf8'));
  if (witnessManifest.hookTfm !== 'net5.0') throw new Error('TRACE_STOPPED_RW_S1_TFM_INCOMPATIBLE');
  copy('pilot/runtime-witness/dist', 'pilot/runtime-witness/dist');
}
copy('pilot/diagnostics', 'pilot/diagnostics');
const extSrc = reuseRoot
  ? join(reuseRoot, 'pilot', 'extension')
  : existsSync(extensionDist)
    ? extensionDist
    : join(root, 'pilot', 'extension');
cpSync(extSrc, join(staging, 'pilot', 'extension'), { recursive: true });
mkdirSync(join(staging, 'pilot', 'browser'), { recursive: true });
for (const entry of readdirSync(browserPublish)) {
  const input = join(browserPublish, entry);
  if ((statSync(input).isFile() && /\.(?:exe|dll)$/iu.test(entry)) || entry === 'runtimes') {
    cpSync(input, join(staging, 'pilot', 'browser', entry), { recursive: true });
  }
}
const tsRoot = reuseRoot
  ? join(reuseRoot, 'node_modules', 'typescript')
  : existsSync(join(root, 'node_modules', 'typescript'))
    ? join(root, 'node_modules', 'typescript')
    : dirname(createRequire(import.meta.url).resolve('typescript/package.json'));
mkdirSync(join(staging, 'node_modules', 'typescript', 'lib'), { recursive: true });
for (const tsFile of ['package.json', 'LICENSE.txt', 'ThirdPartyNoticeText.txt', 'lib/typescript.js']) {
  const srcFile = join(tsRoot, tsFile);
  if (existsSync(srcFile)) {
    cpSync(srcFile, join(staging, 'node_modules', 'typescript', tsFile), { dereference: true });
  }
}
if (reuseRoot) rmSync(reuseRoot, { recursive: true, force: true });
copy('packages/evidence-model', 'node_modules/evidence-model');
const readmeFirst = existsSync(join(root, 'tools', 'bank-measure', 'README-FIRST.txt'))
  ? join(root, 'tools', 'bank-measure', 'README-FIRST.txt')
  : join(root, 'pilot', 'README-FIRST.txt');
cpSync(readmeFirst, join(staging, 'README-FIRST.txt'));
cpSync(join(root, 'pilot', 'windows', 'ROOT_START_TRACE_PILOT.cmd'), join(staging, 'START_TRACE_PILOT.cmd'));
cpSync(join(root, 'pilot', 'windows', 'ROOT_START_TRACE_BROWSER.cmd'), join(staging, 'START_TRACE_BROWSER.cmd'));

normalizeStagedFiles(staging);

const components = [
  'packages/multi-repo-workspace', 'packages/language-adapter-sdk', 'packages/csharp-dotnet-adapter',
  'packages/javascript-typescript-adapter', 'packages/frontend-instrumenter', 'packages/cross-language-contracts',
  'packages/evidence-model',
  'pilot/runtime', 'pilot/windows', 'pilot/diagnostics', 'pilot/extension',
  // BANK V10: every production file of the portable browser is under the same
  // integrity authority as the rest of the package. Tampering with the executable,
  // a browser DLL or a browser asset changes packageContentSha256 and the package
  // is rejected (V10 section 28).
  'pilot/browser',
  'node_modules/typescript', 'node_modules/evidence-model',
  'START_TRACE_PILOT.cmd', 'START_TRACE_BROWSER.cmd', 'README-FIRST.txt'
].map(path => ({ path, sha256: componentDigest(path) }));
if (existsSync(join(staging, 'pilot/runtime-witness/dist/integrity.json'))) {
  components.push({ path: 'pilot/runtime-witness/dist', sha256: componentDigest('pilot/runtime-witness/dist') });
}

const head = command(['rev-parse', 'HEAD']);
const diff = command(['diff', 'HEAD', '--binary'], 'buffer');
const untracked = command(['ls-files', '--others', '--exclude-standard', '-z'], 'buffer')
  .toString('utf8').split('\0').filter(Boolean).sort((a, b) => a.localeCompare(b, 'en'));
const untrackedDigest = sha256(canonicalJson(untracked.filter(file => existsSync(join(root, file))).map(file => ({ file, sha256: sha256(readFileSync(join(root, file))) }))));
const version = {
  schemaVersion: 'trace.real-bank-pilot-version/1',
  version: versionMeta.version,
  pilotVersion: versionMeta.version,
  company: versionMeta.company || 'TRACE',
  product: versionMeta.product || 'TRACE',
  copyright: versionMeta.copyright || 'Copyright (c) TRACE. Tum haklari saklidir.',
  traceSourceCommit: head,
  traceSourceTree: command(['rev-parse', 'HEAD^{tree}']),
  implementationState: changed.length === 0 ? 'CLEAN_COMMIT' : 'WORKTREE_CANDIDATE',
  sourceDiffSha256: sha256(Buffer.concat([Buffer.from(diff), Buffer.from(untrackedDigest)])),
  historicalAuthority: 'TRACE-032.x historical certification remains intact.',
  archiveReceiptFile: 'TRACE-REAL-BANK-PILOT.receipt.json',
  components,
  packageContentSha256: sha256(canonicalJson(components))
};
writeFileSync(join(staging, 'VERSION.json'), `${canonicalJson(version)}\n`);
deterministicZip(staging, zipPath);
const archiveSha256 = sha256(readFileSync(zipPath));
writeFileSync(join(outputRoot, 'TRACE-REAL-BANK-PILOT.receipt.json'), `${canonicalJson({
  pilotVersion: version.pilotVersion,
  traceSourceCommit: version.traceSourceCommit,
  traceSourceTree: version.traceSourceTree,
  packageContentSha256: version.packageContentSha256,
  archiveSha256
})}\n`);
console.log(JSON.stringify({
  output: relative(root, zipPath).replace(/\\/gu, '/'),
  sha256: archiveSha256,
  packageContentSha256: version.packageContentSha256,
  fileCount: filesUnder(staging).length,
  traceSourceCommit: head,
  implementationState: version.implementationState
}));
