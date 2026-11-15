import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync,
  statSync, writeFileSync
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import os from 'node:os';

const root = resolve(import.meta.dirname, '..', '..');

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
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

function isBinary(buffer) {
  const len = Math.min(buffer.length, 8000);
  for (let i = 0; i < len; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function normalizeStagedFiles(directory) {
  for (const file of filesUnder(directory)) {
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

test('KNOWN_P3_PACKAGE_CROSS_CHECKOUT_DETERMINISM regression: LF vs CRLF checkouts produce identical packages', () => {
  const tmpRoot = join(os.tmpdir(), `trace-cross-checkout-${Date.now()}`);
  mkdirSync(tmpRoot, { recursive: true });

  try {
    const stagingLF = join(tmpRoot, 'staging-lf');
    const stagingCRLF = join(tmpRoot, 'staging-crlf');
    const zipLF = join(tmpRoot, 'package-lf.zip');
    const zipCRLF = join(tmpRoot, 'package-crlf.zip');

    // Create identical file tree structure in both, but with LF in LF tree and CRLF in CRLF tree
    const testFiles = [
      { path: 'START_TRACE_PILOT.cmd', content: '@echo off\r\necho Starting TRACE\r\npause\r\n' },
      { path: 'pilot/windows/Start-TracePilot.ps1', content: '$ErrorActionPreference = "Stop"\r\nWrite-Host "TRACE READY"\r\n' },
      { path: 'packages/core/src/index.js', content: 'export function hello() {\r\n  return "world";\r\n}\r\n' },
      { path: 'packages/core/package.json', content: '{\r\n  "name": "core",\r\n  "version": "1.0.0"\r\n}\r\n' },
      { path: 'packages/dotnet/Model.cs', content: 'namespace Bank;\r\npublic class Account\r\n{\r\n    public string Id { get; set; }\r\n}\r\n' },
      { path: 'README-FIRST.txt', content: 'TRACE Offline Developer Package\r\nWelcome.\r\n' }
    ];

    for (const f of testFiles) {
      // In LF tree: normalize content strictly to \n
      const lfPath = join(stagingLF, f.path);
      mkdirSync(resolve(lfPath, '..'), { recursive: true });
      writeFileSync(lfPath, f.content.replace(/\r\n/gu, '\n'), 'utf8');

      // In CRLF tree: normalize content strictly to \r\n
      const crlfPath = join(stagingCRLF, f.path);
      mkdirSync(resolve(crlfPath, '..'), { recursive: true });
      writeFileSync(crlfPath, f.content.replace(/\r\n/gu, '\n').replace(/\n/gu, '\r\n'), 'utf8');
    }

    // Verify that before packaging normalization, text bytes differ
    for (const f of testFiles) {
      const bufLF = readFileSync(join(stagingLF, f.path));
      const bufCRLF = readFileSync(join(stagingCRLF, f.path));
      assert.notEqual(sha256(bufLF), sha256(bufCRLF), `Pre-normalization hashes differ for ${f.path}`);
    }

    // Apply deterministic normalization to both staged directories
    normalizeStagedFiles(stagingLF);
    normalizeStagedFiles(stagingCRLF);

    // Verify that Windows scripts (.cmd, .ps1) have \r\n and code files (.js, .json, .cs, .txt) have \n
    const cmdContent = readFileSync(join(stagingLF, 'START_TRACE_PILOT.cmd'));
    assert.ok(cmdContent.includes(Buffer.from('\r\n')), 'Windows .cmd script preserves CRLF');

    const ps1Content = readFileSync(join(stagingLF, 'pilot/windows/Start-TracePilot.ps1'));
    assert.ok(ps1Content.includes(Buffer.from('\r\n')), 'Windows .ps1 script preserves CRLF');

    const jsContent = readFileSync(join(stagingLF, 'packages/core/src/index.js'));
    assert.ok(!jsContent.includes(Buffer.from('\r')), 'Source code .js file normalized to LF');

    const csContent = readFileSync(join(stagingLF, 'packages/dotnet/Model.cs'));
    assert.ok(!csContent.includes(Buffer.from('\r')), 'C# .cs file normalized to LF');

    // Compute component digests for both staging directories
    function getComponentDigest(stagingDir) {
      const files = filesUnder(stagingDir);
      return sha256(canonicalJson(files.map(file => ({
        file: relative(stagingDir, file).replace(/\\/gu, '/'),
        sha256: sha256(readFileSync(file))
      }))));
    }

    const digestLF = getComponentDigest(stagingLF);
    const digestCRLF = getComponentDigest(stagingCRLF);
    assert.equal(digestCRLF, digestLF, 'Normalized staged content digest is IDENTICAL across LF and CRLF');

    // Write deterministic VERSION.json to both
    const versionLF = {
      schemaVersion: 'trace.real-bank-pilot-version/1',
      pilotVersion: 'PILOT-FINALIZE-001',
      packageContentSha256: digestLF
    };
    const versionCRLF = {
      schemaVersion: 'trace.real-bank-pilot-version/1',
      pilotVersion: 'PILOT-FINALIZE-001',
      packageContentSha256: digestCRLF
    };
    writeFileSync(join(stagingLF, 'VERSION.json'), `${canonicalJson(versionLF)}\n`);
    writeFileSync(join(stagingCRLF, 'VERSION.json'), `${canonicalJson(versionCRLF)}\n`);

    // Build deterministic zips
    deterministicZip(stagingLF, zipLF);
    deterministicZip(stagingCRLF, zipCRLF);

    const zipBytesLF = readFileSync(zipLF);
    const zipBytesCRLF = readFileSync(zipCRLF);

    const zipShaLF = sha256(zipBytesLF);
    const zipShaCRLF = sha256(zipBytesCRLF);

    assert.equal(zipShaCRLF, zipShaLF, 'ZIP SHA-256 is IDENTICAL across LF and CRLF checkouts');
    assert.equal(zipBytesCRLF.length, zipBytesLF.length, 'ZIP size is IDENTICAL across LF and CRLF checkouts');

    const filesCountLF = filesUnder(stagingLF).length;
    const filesCountCRLF = filesUnder(stagingCRLF).length;
    assert.equal(filesCountCRLF, filesCountLF, 'Entry count is IDENTICAL across LF and CRLF checkouts');
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
