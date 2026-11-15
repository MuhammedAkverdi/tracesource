#!/usr/bin/env node
// Deterministic offline reference-packs builder from read-only local .nupkg archives.
// Never executes package scripts, MSBuild targets/props, analyzers, or tools.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const REFERENCE_PACKS_SCHEMA = 'trace.reference-packs/1';
export const ALLOWED_TFMS = Object.freeze(['netstandard2.0', 'netstandard2.1', 'net6.0', 'net7.0', 'net8.0', 'net9.0']);
const ALLOWED_TFM_SET = new Set(ALLOWED_TFMS);

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const textOrder = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const inside = (root, target) => {
  const rel = relative(root, target);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
};
const stableVersion = v => /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(v) &&
  v.split('.').every(n => Number.isSafeInteger(Number(n)) && Number(n) <= 2147483647);

function fail(code) {
  throw new Error(code);
}

function safeEntryPath(raw) {
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { fail('REFERENCE_PACK_ZIP_CORRUPT'); }
  const normalized = decoded.replace(/\\/g, '/');
  if (!normalized || normalized.includes('\0') || normalized.includes(':') || normalized.startsWith('/') ||
      normalized.split('/').some(part => !part || part === '.' || part === '..')) {
    fail('REFERENCE_PACK_UNSAFE_ENTRY');
  }
  return normalized;
}

// Minimal deterministic ZIP32 central-directory reader using node:zlib only.
export function readNupkgEntries(bytes) {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) {
      end = i;
      break;
    }
  }
  if (end < 0 || bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== bytes.readUInt16LE(end + 10)) {
    fail('REFERENCE_PACK_ZIP_UNSUPPORTED');
  }
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  if (count === 65535 || offset + bytes.readUInt32LE(end + 12) !== end) {
    fail('REFERENCE_PACK_ZIP_UNSUPPORTED');
  }
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) fail('REFERENCE_PACK_ZIP_CORRUPT');
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const compressed = bytes.readUInt32LE(offset + 20);
    const size = bytes.readUInt32LE(offset + 24);
    const nameLen = bytes.readUInt16LE(offset + 28);
    const extraLen = bytes.readUInt16LE(offset + 30);
    const commentLen = bytes.readUInt16LE(offset + 32);
    const local = bytes.readUInt32LE(offset + 42);
    const rawName = bytes.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    offset += 46 + nameLen + extraLen + commentLen;
    if (rawName.endsWith('/')) continue;
    const name = safeEntryPath(rawName);
    if ((flags & 1) || ![0, 8].includes(method) || local + 30 > end || size > 128 * 1024 * 1024) {
      fail('REFERENCE_PACK_ZIP_UNSUPPORTED');
    }
    const extract = () => {
      if (bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 8) !== method) {
        fail('REFERENCE_PACK_ZIP_CORRUPT');
      }
      const localNameLen = bytes.readUInt16LE(local + 26);
      const localExtraLen = bytes.readUInt16LE(local + 28);
      if (bytes.subarray(local + 30, local + 30 + localNameLen).toString('utf8') !== rawName) {
        fail('REFERENCE_PACK_ZIP_CORRUPT');
      }
      const start = local + 30 + localNameLen + localExtraLen;
      if (start + compressed > end) fail('REFERENCE_PACK_ZIP_CORRUPT');
      const slice = bytes.subarray(start, start + compressed);
      const out = method === 0 ? Buffer.from(slice) : inflateRawSync(slice, { maxOutputLength: 128 * 1024 * 1024 });
      if (out.length !== size) fail('REFERENCE_PACK_ZIP_CORRUPT');
      return out;
    };
    if (entries.has(name) && !entries.get(name)().equals(extract())) fail('REFERENCE_PACK_ZIP_DUPLICATE');
    entries.set(name, extract);
  }
  if (offset !== end) fail('REFERENCE_PACK_ZIP_CORRUPT');
  return entries;
}

function isForbiddenEntry(name) {
  const lower = name.toLowerCase();
  const top = lower.split('/')[0];
  if (['tools', 'build', 'buildtransitive', 'analyzers', 'runtimes', 'content', 'contentfiles', 'package', '_rels'].includes(top)) {
    return true;
  }
  if (/\.(?:ps1|psm1|psd1|targets|props|exe|cmd|bat|sh|vbs|js|mjs|cjs|p7s|psmdcp|rels|pdb|png|jpg|jpeg|gif|svg|ico)$/i.test(lower)) {
    return true;
  }
  return false;
}

function isLicenseEntry(name, declaredLicenseFile) {
  if (isForbiddenEntry(name)) return false;
  if (declaredLicenseFile && name.toLowerCase() === declaredLicenseFile.toLowerCase()) return true;
  return /^(?:license|licence|notice|third[-_]?party[-_]?notices?)(?:\.(?:txt|md))?$/i.test(name) ||
    /^license\/(?:license|licence)(?:\.(?:txt|md))?$/i.test(name);
}

function collectNupkgs(srcRoot) {
  const found = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => textOrder(a.name, b.name))) {
      const full = join(dir, entry.name);
      if (lstatSync(full).isSymbolicLink()) fail('REFERENCE_PACK_SOURCE_ESCAPE');
      const real = realpathSync(full);
      if (!inside(srcRoot, real)) fail('REFERENCE_PACK_SOURCE_ESCAPE');
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.nupkg$/i.test(entry.name)) {
        found.push(relative(srcRoot, full).replace(/\\/g, '/'));
      }
    }
  }
  walk(srcRoot);
  found.sort(textOrder);
  const sumsFile = join(srcRoot, 'SHA256SUMS.txt');
  if (existsSync(sumsFile)) {
    if (lstatSync(sumsFile).isSymbolicLink()) fail('REFERENCE_PACK_SOURCE_ESCAPE');
    const lines = readFileSync(sumsFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
    const expected = new Map();
    for (const line of lines) {
      const match = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
      if (!match) fail('REFERENCE_PACK_SUMS_INVALID');
      const rel = safeEntryPath(match[2].trim());
      expected.set(rel, match[1].toLowerCase());
    }
    if (expected.size !== found.length || found.some(f => !expected.has(f))) {
      fail('REFERENCE_PACK_SUMS_MISMATCH');
    }
    return found.map(rel => ({ rel, expectedSha256: expected.get(rel) }));
  }
  return found.map(rel => ({ rel, expectedSha256: null }));
}

export function buildReferencePacks({ src, out } = {}) {
  const defaultSrc = fileURLToPath(new URL('../../reference-packs-src/', import.meta.url));
  const srcPath = resolve(src || defaultSrc);
  if (!out || !existsSync(srcPath) || lstatSync(srcPath).isSymbolicLink()) fail('REFERENCE_PACK_ARGUMENTS_INVALID');
  const srcRoot = realpathSync(srcPath);
  const outRoot = resolve(out);
  const packRoot = posix.basename(outRoot.replace(/\\/g, '/')) === 'reference-packs' ? outRoot : join(outRoot, 'reference-packs');
  if (inside(srcRoot, outRoot) || inside(outRoot, srcRoot) || inside(srcRoot, packRoot) || inside(packRoot, srcRoot)) {
    fail('REFERENCE_PACK_OUTPUT_OVERLAP');
  }
  let ancestor = packRoot;
  while (true) {
    if (existsSync(ancestor) && lstatSync(ancestor).isSymbolicLink()) fail('REFERENCE_PACK_OUTPUT_ESCAPE');
    const parent = resolve(ancestor, '..');
    if (parent === ancestor) break;
    ancestor = parent;
  }

  const nupkgs = collectNupkgs(srcRoot);
  if (!nupkgs.length) fail('REFERENCE_PACK_SOURCES_EMPTY');

  if (existsSync(packRoot)) rmSync(packRoot, { recursive: true, force: true });
  mkdirSync(packRoot, { recursive: true });

  const packages = [];
  const seenPackages = new Set();
  let totalFiles = 0;
  let totalBytes = 0;

  for (const { rel, expectedSha256 } of nupkgs) {
    const fullPath = join(srcRoot, rel);
    const nupkgBytes = readFileSync(fullPath);
    const nupkgSha256 = sha256(nupkgBytes);
    if (expectedSha256 && nupkgSha256 !== expectedSha256) fail('REFERENCE_PACK_SUMS_MISMATCH');

    const entries = readNupkgEntries(nupkgBytes);
    const nuspecNames = [...entries.keys()].filter(name => /^[^/]+\.nuspec$/i.test(name)).sort(textOrder);
    if (nuspecNames.length !== 1) fail('REFERENCE_PACK_NUSPEC_INVALID');
    const nuspecBytes = entries.get(nuspecNames[0])();
    const nuspecXml = nuspecBytes.toString('utf8').replace(/<!--[\s\S]*?-->/g, '');
    const packageId = /<id>\s*([^<>]+?)\s*<\/id>/i.exec(nuspecXml)?.[1]?.trim();
    const version = /<version>\s*([^<>]+?)\s*<\/version>/i.exec(nuspecXml)?.[1]?.trim();
    if (!packageId || !/^[a-z0-9_.-]+$/i.test(packageId) || !version || !stableVersion(version)) {
      fail('REFERENCE_PACK_IDENTITY_INVALID');
    }
    const id = packageId.toLowerCase();
    const pkgKey = id + '/' + version;
    if (seenPackages.has(pkgKey)) fail('REFERENCE_PACK_DUPLICATE');
    seenPackages.add(pkgKey);

    const licenseTag = /<license\b([^>]*)>\s*([^<>]+?)\s*<\/license>/i.exec(nuspecXml);
    const licenseAttrs = licenseTag ? licenseTag[1] : '';
    const licenseVal = licenseTag ? licenseTag[2].trim() : '';
    const declaredLicenseFile = /\btype\s*=\s*["']file["']/i.test(licenseAttrs) ? safeEntryPath(licenseVal) : null;
    const license = (!declaredLicenseFile && licenseVal) || /<licenseUrl>\s*([^<>]+?)\s*<\/licenseUrl>/i.exec(nuspecXml)?.[1]?.trim() || 'UNKNOWN';

    const refDlls = [];
    const libDlls = [];
    const licenseEntries = [];

    for (const name of [...entries.keys()].sort(textOrder)) {
      if (isForbiddenEntry(name)) continue;
      const refMatch = /^ref\/([^/]+)\/([^/]+\.dll)$/i.exec(name);
      if (refMatch) {
        const tfm = refMatch[1].toLowerCase();
        // R56 adds .NET 5 framework contracts only. It must not relax the
        // existing sanitizer for arbitrary package lib/ref assets.
        const frameworkNet5 = tfm === 'net5.0' && ['microsoft.netcore.app.ref', 'microsoft.aspnetcore.app.ref'].includes(id);
        if (ALLOWED_TFM_SET.has(tfm) || frameworkNet5) refDlls.push({ entryName: name, kind: 'ref', tfm, fileName: refMatch[2] });
        continue;
      }
      const libMatch = /^lib\/([^/]+)\/([^/]+\.dll)$/i.exec(name);
      if (libMatch) {
        const tfm = libMatch[1].toLowerCase();
        if (ALLOWED_TFM_SET.has(tfm)) libDlls.push({ entryName: name, kind: 'lib', tfm, fileName: libMatch[2] });
        continue;
      }
      if (isLicenseEntry(name, declaredLicenseFile)) {
        licenseEntries.push(name);
      }
    }

    const selectedDlls = refDlls.length ? refDlls : libDlls;
    const tfms = [...new Set(selectedDlls.map(d => d.tfm))].sort(textOrder);
    const pkgOutDir = join(packRoot, id, version);
    mkdirSync(pkgOutDir, { recursive: true });

    const writtenFiles = new Map();
    const writeOut = (relInsidePkg, contentBytes) => {
      const normalizedRel = safeEntryPath(relInsidePkg);
      const dest = join(pkgOutDir, normalizedRel);
      const relFromPackRoot = posix.join(id, version, normalizedRel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, contentBytes);
      writtenFiles.set(relFromPackRoot, {
        path: relFromPackRoot,
        bytes: contentBytes.length,
        sha256: sha256(contentBytes)
      });
    };

    writeOut(id + '.nuspec', nuspecBytes);
    for (const dll of selectedDlls) {
      writeOut(posix.join(dll.kind, dll.tfm, dll.fileName), entries.get(dll.entryName)());
    }
    for (const licName of licenseEntries) {
      writeOut(licName, entries.get(licName)());
    }

    const files = [...writtenFiles.values()].sort((a, b) => textOrder(a.path, b.path));
    for (const f of files) {
      totalFiles++;
      totalBytes += f.bytes;
    }

    packages.push({
      id,
      packageId,
      version,
      license,
      nupkgSha256,
      tfms,
      files
    });
  }

  packages.sort((a, b) => textOrder(a.id, b.id) || textOrder(a.version, b.version));
  const manifest = {
    schemaVersion: REFERENCE_PACKS_SCHEMA,
    packageCount: packages.length,
    totalFiles,
    totalBytes,
    packages
  };
  writeFileSync(join(packRoot, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { packRoot, manifest };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    let src, out;
    for (let i = 0; i < args.length; i += 2) {
      const flag = args[i], val = args[i + 1];
      if (!val || val.startsWith('--')) fail('REFERENCE_PACK_ARGUMENTS_INVALID');
      if (flag === '--src' && !src) src = val;
      else if (flag === '--out' && !out) out = val;
      else fail('REFERENCE_PACK_ARGUMENTS_INVALID');
    }
    if (!out) fail('REFERENCE_PACK_ARGUMENTS_INVALID');
    const { manifest } = buildReferencePacks({ src, out });
    console.log(JSON.stringify({
      packageCount: manifest.packageCount,
      totalFiles: manifest.totalFiles,
      totalBytes: manifest.totalBytes,
      totalMb: Number((manifest.totalBytes / (1024 * 1024)).toFixed(2))
    }));
  } catch (error) {
    console.error(error?.message || 'REFERENCE_PACK_BUILD_FAILED');
    process.exitCode = 1;
  }
}
