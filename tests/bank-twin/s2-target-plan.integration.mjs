import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build, command, dotnet, getTwinConfig, git, sha, sourceManifest } from './run-twin-score.mjs';
import { bankS2TargetPlan } from './s2-target-plan.mjs';
import { startRuntimeWitnessBroker } from '../../pilot/runtime/runtime-witness-session.mjs';

// Owned synthetic Bank.Web build and deployment selection. No browser/card or
// compiler source certificate is claimed by a successful deployment plan.
const [output, inputPackage] = process.argv.slice(2).map(p => resolve(p));
if (existsSync(output)) throw Error('BANK_PLAN_OUTPUT_NOT_FRESH');
mkdirSync(output, { recursive: true });
const config = { ...getTwinConfig('v3'), twinRepo: resolve('tests/bank-twin-v3') };
let session;
try {
  const sources = sourceManifest(config);
  const artifacts = await build(output, config);
  const pkg = join(output, 'package'); cpSync(inputPackage, pkg, { recursive: true });
  const receiver = join(pkg, 'receiver/TraceRuntimeWitnessReceiver.dll');
  const described = JSON.parse(command(dotnet, [receiver, '--s2-target-plan', artifacts.webDll]));
  const selected = bankS2TargetPlan(JSON.parse(readFileSync(join(pkg, 's2-launch.json'), 'utf8')), described);
  const image = sha(readFileSync(artifacts.webDll));
  assert.equal(described.imageSha256, image);
  assert.equal(described.symbolsSha256, sha(readFileSync(artifacts.webDll.replace(/\.dll$/u, '.pdb'))));
  const asyncMethods = described.methods.filter(m => m.type.endsWith('Controller') && m.moveNextToken != null);
  assert.equal(asyncMethods.length, 15);
  assert.equal(selected.async.kickoffs.length, asyncMethods.length);
  assert.ok(selected.targets.length > 32 && selected.targets.length <= 64);
  for (const m of asyncMethods) {
    assert.ok(selected.async.kickoffs.some(i => selected.targets[i - 1].mvid === described.mvid && selected.targets[i - 1].token === m.metadataToken));
    assert.ok(selected.targets.some(t => t.mvid === described.mvid && t.token === m.moveNextToken));
  }
  const profilePath = join(pkg, 's2-launch.json'); writeFileSync(profilePath, JSON.stringify(selected));
  const manifestPath = join(pkg, 'integrity.json');
  const offlinePin = sha(readFileSync(manifestPath)), planPin = sha(readFileSync(profilePath));
  const options = { manifestPath, offlinePin, locatorPath: join(output, 'locator.json'), dotnet,
    s2LaunchProfile: { path: profilePath, offlinePin: planPin } };
  session = await startRuntimeWitnessBroker(options);
  assert.equal(session.state, 'OBSERVED'); assert.equal(session.counts().confirmedClaims, 0);
  await session.close({ stopChildren: true }); session = null;
  const wrong = await startRuntimeWitnessBroker({ ...options, s2LaunchProfile: { path: profilePath, offlinePin: '0'.repeat(64) } });
  try { assert.equal(wrong.state, 'UNVERIFIED'); }
  finally { if (wrong.close) await wrong.close({ stopChildren: true }); }
  assert.deepEqual(sourceManifest(config), sources);
  const summary = { state: 'PASS', sourceCommit: git('rev-parse', 'HEAD'), sourceDigest: sources.digest,
    sourceFiles: sources.fileCount, targets: selected.targets.length, asyncActions: asyncMethods.length,
    imageSha256: image, symbolsSha256: described.symbolsSha256, packagePin: offlinePin, planPin,
    scope: 'OWNED_BANK_WEB_DEPLOYMENT_PLAN', sourceClosure: 'UNVERIFIED', confirmedClaims: 0, wrongConfirmed: 0, exit: 0 };
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary));
  console.log(JSON.stringify({ state: summary.state, targets: summary.targets, asyncActions: summary.asyncActions, confirmedClaims: 0, wrongConfirmed: 0, exit: 0 }));
} catch {
  writeFileSync(join(output, 'summary.json'), JSON.stringify({ state: 'FAIL', scope: 'OWNED_BANK_WEB_DEPLOYMENT_PLAN', exit: 1 }));
  console.log('BANK_WEB_TARGET_PLAN_FAILED'); process.exitCode = 1;
} finally { if (session) await session.close({ stopChildren: true }); }
