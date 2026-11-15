import { spawnSync } from 'node:child_process';
import { realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { discoverTools, createCandidateManifest, verifyFreeze, checkExternalRepo } from './freeze-candidate.mjs';

if (process.argv.length !== 4) {
  console.error('Usage: check-real.mjs <external-root> <portable-manifest-file>');
  process.exit(1);
}

const [externalRoot, portableManifestFile] = process.argv.slice(2);

// Invalidate pre-existing output
try { unlinkSync(portableManifestFile); } catch {}

console.log('TRACE-032.6: Discovering offline toolchains and external baseline...');
const tools = discoverTools();
const input = {
  externalRoot: realpathSync(externalRoot),
  tools
};

// Verify offline network denial
const curl = spawnSync('/usr/bin/curl', ['--noproxy', '*', '-s', '--connect-timeout', '2', 'http://example.com'], { stdio: ['ignore', 'pipe', 'pipe'] });
const networkDenied = curl.status !== 0;
if (!networkDenied) {
  console.error('CRITICAL: Network denial check failed — outbound network access detected!');
  process.exit(1);
}

console.log('TRACE-032.6: Verifying external Conductor baseline...');
checkExternalRepo(tools.git, input.externalRoot);

console.log('TRACE-032.6: Creating immutable pilot candidate manifest...');
const manifest = createCandidateManifest(input);

// Write portable candidate manifest
writeFileSync(portableManifestFile, JSON.stringify(manifest, null, 2) + '\n');

console.log('TRACE-032.6: Verifying frozen candidate manifest integrity...');
const result = verifyFreeze(manifest, input);

// Re-verify external Conductor cleanliness
console.log('TRACE-032.6: Re-verifying external repository cleanliness...');
checkExternalRepo(tools.git, input.externalRoot);

console.log(JSON.stringify({
  state: 'TRACE0326_FREEZE_COMPLETE',
  scope: manifest.scope,
  traceCandidate: manifest.traceCandidate,
  external: manifest.external,
  candidateSha256: result.candidateSha256,
  wrongConfirmed: result.wrongConfirmed,
  networkDenied,
  valid: result.valid
}));
