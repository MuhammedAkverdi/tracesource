import { randomBytes, randomUUID, createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { dirname, join, resolve, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RuntimeWitnessIndex } from './runtime-witness-index.mjs';
import { RuntimeWitnessBrowserLaunches } from './runtime-witness-browser-launch.mjs';
import { runtimeWitnessFailure } from '../../packages/evidence-model/src/runtime-witness.js';
function nativeLongPath(p) {
  if (!p) return p;
  try { return realpathSync.native(p); }
  catch {
    try {
      const full = resolve(p);
      const parent = dirname(full);
      if (parent && existsSync(parent)) {
        return join(realpathSync.native(parent), basename(full));
      }
      return full;
    } catch {
      return resolve(p);
    }
  }
}
const deny = (suffix, gate) => runtimeWitnessFailure(suffix, `S1_G_${gate}`, !suffix.startsWith('RUNTIME_NOT_TESTED'));
export function verifyWitnessPackage({ hookBytes, hookSha256, packageDigest, offlinePin, loadedSha256,
  loadedMvid, hookMvid, loadedVerified = false, aclVerified = false }) {
  if (createHash('sha256').update(hookBytes).digest('hex') !== hookSha256) return deny('HOOK_INTEGRITY', '01_PACKAGE');
  if (!offlinePin || packageDigest !== offlinePin || !aclVerified) return deny('PACKAGE_PIN', '01_PACKAGE');
  if (loadedSha256 !== hookSha256 || loadedMvid !== hookMvid) return deny('LOADED_HOOK_IDENTITY', '01_PACKAGE');
  if (!loadedVerified) return deny('HOOK_UNVERIFIED', '01_PACKAGE');
  return { state: 'OBSERVED', confirmedClaims: 0 };
}
export function verifyWitnessRuntime(r) {
  if (r.hookTfm !== 'net5.0' || !Number.isInteger(r.clr) || r.clr < 5) return deny('TFM_INCOMPATIBLE', '02_RUNTIME');
  if (r.host !== 'FRAMEWORK_DEPENDENT') return deny('HOST_UNSUPPORTED', '02_RUNTIME');
  if (r.hotReload !== 'CLOSED') return deny('HOT_RELOAD', '02_RUNTIME');
  if (r.runtimeCompilation !== 'CLOSED') return deny('RUNTIME_COMPILATION', '02_RUNTIME');
  if (r.listener !== 'SUPPORTED' || r.refit !== 'SUPPORTED') return deny('CAPABILITY_UNKNOWN', '02_RUNTIME');
  if (!r.realRuntimeTested) return deny('RUNTIME_NOT_TESTED', '02_RUNTIME');
  return { state: 'OBSERVED', confirmedClaims: 0 };
}
export function verifyWitnessLaunch(r) {
  if (r.existingHooksVerified !== true) return deny('EXISTING_HOOK_UNVERIFIED', '10_LAUNCH');
  if (r.mode === 'VS' && (r.freshInstance !== true || r.envInherited !== true || r.buildDisabled !== true))
    return deny('VS_ENV_UNVERIFIED', '10_LAUNCH');
  if (r.readonly !== true || r.attach || r.build || r.restore || !['DLL', 'VS', 'NO_BUILD'].includes(r.mode))
    return deny('REPO_WRITE_FORBIDDEN', '10_LAUNCH');
  return { state: 'OBSERVED', confirmedClaims: 0 };
}
export function verifyWitnessChannel(c) {
  if (c.kind === 'HTTP') return deny('CHANNEL_REQUIRED', '05_CHANNEL');
  if (c.kind !== 'WINDOWS_NAMED_PIPE') return deny('UNTRUSTED_SINK', '05_CHANNEL');
  if (c.remote !== false) return deny('REMOTE_CLIENT', '05_CHANNEL');
  if (c.operatorOnly !== true) return deny('PIPE_ACL', '05_CHANNEL');
  if (c.serverVerified !== true) return deny('SERVER_IDENTITY', '05_CHANNEL');
  if (c.bridgeVerified !== true) return deny('BRIDGE_IDENTITY', '05_CHANNEL');
  return { state: 'OBSERVED', confirmedClaims: 0 };
}
export class RuntimeWitnessSession {
  #token = randomBytes(32); #challenges = new Map(); #used = new Set(); #processes = new Map();
  #roles = new Map(); #closed = false;
  constructor() { this.sessionId = randomUUID(); }
  // Child environment only. Never serialize the session object/token or write it to disk.
  childEnvironment() { return { TRACE_RW_SESSION: this.sessionId, TRACE_RW_TOKEN: this.#token.toString('hex') }; }
  register(record) {
    if (this.#closed) return deny('STALE_SESSION', '03_SESSION');
    if (!['WEB', 'API'].includes(record.role) || this.#roles.has(record.role)) return deny('ROLE_SLOT', '04_PROCESS');
    if (!Number.isSafeInteger(record.pid) || record.pid <= 0 || !/^\d{18}$/u.test(record.startTimeUtcTicks) ||
        record.ancestryVerified !== true) return deny('LAUNCH_ANCESTRY', '04_PROCESS');
    const processInstanceId = randomUUID();
    this.#processes.set(processInstanceId, Object.freeze({ ...record, processInstanceId }));
    this.#roles.set(record.role, processInstanceId);
    return { state: 'OBSERVED', processInstanceId, confirmedClaims: 0 };
  }
  challenge(processInstanceId) {
    if (!this.#processes.has(processInstanceId) || this.#closed) return null;
    const nonce = randomBytes(32).toString('hex'); this.#challenges.set(nonce, processInstanceId); return nonce;
  }
  authenticate(h, os, proof) {
    if (this.#closed || h.sessionId !== this.sessionId) return deny('STALE_SESSION', '03_SESSION');
    if (h.scope !== 'WITNESS') return deny('AUTH_SCOPE', '03_SESSION');
    if (this.#used.has(h.challenge)) return deny('CHALLENGE_REPLAY', '03_SESSION');
    const id = this.#challenges.get(h.challenge), p = this.#processes.get(id);
    if (!p || id !== h.processInstanceId) return deny('HANDSHAKE_REQUIRED', '03_SESSION');
    // Consume every challenge attempt, including a bad MAC.
    this.#challenges.delete(h.challenge); this.#used.add(h.challenge);
    const mac = createHmac('sha256', this.#token).update(handshakeTranscript(h)).digest();
    const received = typeof proof === 'string' && /^[a-f0-9]{64}$/u.test(proof) ? Buffer.from(proof, 'hex') : Buffer.alloc(0);
    if (received.length !== mac.length || !timingSafeEqual(received, mac)) return deny('AUTH', '03_SESSION');
    if (os.pid !== p.pid || h.pid !== p.pid) return deny('PEER_PID', '04_PROCESS');
    if (os.alive !== true || os.startTimeUtcTicks !== p.startTimeUtcTicks || h.startTimeUtcTicks !== p.startTimeUtcTicks)
      return deny('PROCESS_EPOCH', '04_PROCESS');
    if (os.ancestryVerified !== true) return deny('LAUNCH_ANCESTRY', '04_PROCESS');
    if (h.role !== p.role) return deny('ROLE_SLOT', '04_PROCESS');
    if (h.entryMvid !== p.entryMvid) return deny('ENTRY_MVID', '04_PROCESS');
    this.#processes.set(id, Object.freeze({ ...p, authenticated: true }));
    return { state: 'OBSERVED', processInstanceId: id, confirmedClaims: 0 };
  }
  accepts(id) { return !this.#closed && this.#processes.get(id)?.authenticated === true; }
  revoke(id) { const p = this.#processes.get(id); if (p) this.#roles.delete(p.role); this.#processes.delete(id); }
  close() { this.#closed = true; this.#token.fill(0); this.#processes.clear(); this.#roles.clear(); this.#challenges.clear(); this.#used.clear(); }
}
export function handshakeTranscript(h) {
  return [1, h.sessionId, h.processInstanceId, h.role, h.pid, h.startTimeUtcTicks,
    h.entryMvid, h.hookMvid, h.hookSha256, h.capabilities, h.challenge].join('|');
}

// Only this locally spawned, offline-pinned C# broker can mutate the index.
// The browser token and HTTP server have no reference to its ingest method.
export function writeWitnessLocator(locatorPath, locator, { run = execFileSync } = {}) {
  const normLocatorPath = nativeLongPath(locatorPath);
  mkdirSync(dirname(normLocatorPath), { recursive: true });
  const payload = {
    ...locator,
    receiverPath: locator?.receiverPath ? nativeLongPath(locator.receiverPath) : locator?.receiverPath
  };
  if (process.platform === 'win32') {
    try {
      run(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
          fileURLToPath(new URL('./write-witness-locator.ps1', import.meta.url)), '-LocatorPath', normLocatorPath],
        { input: JSON.stringify(payload), windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], timeout: 10000 });
    } catch { throw Error('TRACE_STOPPED_RW_S1_LOCATOR_ACL'); }
  } else {
    writeFileSync(normLocatorPath, JSON.stringify(payload), { mode: 0o600 });
  }
}
export function writeWitnessStatus(locatorPath, statusRecord) {
  if (!locatorPath) return;
  const dir = dirname(resolve(locatorPath));
  mkdirSync(dir, { recursive: true });
  const role = String(statusRecord.role || 'all').toLowerCase();
  const file = join(dir, `status-${role}.json`);
  const generalFile = join(dir, 'status.json');
  const payload = JSON.stringify({ ...statusRecord, updatedAtUtc: new Date().toISOString() }) + '\n';
  try {
    writeFileSync(file, payload, 'utf8');
    writeFileSync(generalFile, payload, 'utf8');
  } catch { /* diagnostics only */ }
}
export async function startRuntimeWitnessBroker({ manifestPath, offlinePin, locatorPath, s2LaunchProfile,
  dotnet = process.env.TRACE_RW_DOTNET_EXE ?? 'dotnet' }) {
  const unavailable = suffix => ({ state: 'UNVERIFIED', code: `UNVERIFIED_RW_S1_${suffix}`, confirmedClaims: 0,
    counts: () => ({ observed: 0, unverified: 0, stopped: 0, rejected: 0, confirmedClaims: 0 }), close: async () => {} });
  if (process.platform !== 'win32') return unavailable('HOST_UNSUPPORTED');
  if (!manifestPath || !offlinePin || !existsSync(manifestPath)) return unavailable('PACKAGE_PIN');
  let manifest, receiverPath;
  const normManifestPath = nativeLongPath(manifestPath);
  try {
    const bytes = readFileSync(normManifestPath);
    if (createHash('sha256').update(bytes).digest('hex') !== offlinePin) return unavailable('PACKAGE_PIN');
    manifest = JSON.parse(bytes); const root = dirname(normManifestPath);
    if (manifest.protocol !== 1 || manifest.hookTfm !== 'net5.0' || !Array.isArray(manifest.runtimeAcceptance)) return unavailable('TFM_INCOMPATIBLE');
    for (const component of [manifest.hook, manifest.receiver]) {
      const path = nativeLongPath(resolve(root, component.file));
      if (!path.startsWith(root + sep) || createHash('sha256').update(readFileSync(path)).digest('hex') !== component.sha256)
        return unavailable('PACKAGE_PIN');
    }
    receiverPath = nativeLongPath(resolve(root, manifest.receiver.file));
  } catch { return unavailable('PACKAGE_PIN'); }
  const registry = { sessionId: null, processes: new Set(), metadata: new Set(), routes: new Set() };
  const index = new RuntimeWitnessIndex(registry);
  let ticks;
  try { ticks = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Process -Id ${process.pid}).StartTime.ToUniversalTime().Ticks.ToString()`], { encoding: 'utf8', windowsHide: true }).trim(); }
  catch { return unavailable('BRIDGE_IDENTITY'); }
  if (s2LaunchProfile && (typeof s2LaunchProfile.path !== 'string' || !/^[a-f0-9]{64}$/u.test(s2LaunchProfile.offlinePin ?? '')))
    return unavailable('S2_PACKAGE_PIN');
  const childEnv = { ...process.env };
  if (childEnv.TEMP) childEnv.TEMP = nativeLongPath(childEnv.TEMP);
  if (childEnv.TMP) childEnv.TMP = nativeLongPath(childEnv.TMP);
  const serve = s2LaunchProfile ? ['--serve-s2', normManifestPath, offlinePin, String(process.pid), ticks,
    nativeLongPath(resolve(s2LaunchProfile.path)), s2LaunchProfile.offlinePin] : ['--serve', normManifestPath, offlinePin, String(process.pid), ticks];
  const child = spawn(dotnet, [receiverPath, ...serve],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: childEnv, cwd: nativeLongPath(process.cwd()) });
  let buffer = '', ready = false, closed = false, timer, browserLaunches;
  const allStopped = () => { browserLaunches?.close(); for (const id of registry.processes) index.stop(id, 'CHANNEL_LOST'); };
  const startup = new Promise(resolveStartup => {
    const failStartup = (suffix = 'BRIDGE_IDENTITY') => { allStopped(); resolveStartup(unavailable(suffix)); };
    timer = setTimeout(() => { child.stdin.end('STOP_CHILDREN\n'); failStartup(); }, 5000);
    child.once('error', () => failStartup()); child.once('exit', () => { clearTimeout(timer); allStopped(); if (!ready) failStartup(); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 65536) { allStopped(); child.stdin.end('STOP_CHILDREN\n'); return; }
      let pos;
      while ((pos = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, pos).replace(/\r$/u, ''); buffer = buffer.slice(pos + 1);
        try {
          if (Buffer.byteLength(line) > 4096) throw Error();
          const e = JSON.parse(line);
          if (e.kind === 'READY' && !ready) {
            if (e.receiverPid !== child.pid || e.protocol !== 1 || !/^[a-f0-9-]{36}$/u.test(e.sessionId) ||
                !/^trace-rw-control-[a-f0-9]{32}$/u.test(e.controlPipe) || !/^\d{18}$/u.test(e.receiverTicks)) throw Error();
            registry.sessionId = e.sessionId; clearTimeout(timer);
            let s2 = null;
            if (s2LaunchProfile) {
              const bytes = readFileSync(s2LaunchProfile.path);
              if (createHash('sha256').update(bytes).digest('hex') !== s2LaunchProfile.offlinePin) throw Error();
              const profile = JSON.parse(bytes), root = dirname(resolve(s2LaunchProfile.path));
              const hookPath = resolve(root, profile.hook.file);
              if (!hookPath.startsWith(root + sep) || createHash('sha256').update(readFileSync(hookPath)).digest('hex') !== profile.hook.sha256) throw Error();
              s2 = { s2Path: hookPath, s2Hash: profile.hook.sha256 };
              if (profile.browserBootstrap) {
                const path = resolve(root, profile.browserBootstrap.file);
                if (!path.startsWith(root + sep) || createHash('sha256').update(readFileSync(path)).digest('hex') !== profile.browserBootstrap.sha256) throw Error();
                s2.bootstrapPath = path; s2.bootstrapHash = profile.browserBootstrap.sha256; s2.bootstrapMvid = profile.browserBootstrap.mvid;
              }
            }
            browserLaunches = new RuntimeWitnessBrowserLaunches(e.sessionId, {
              receiverPid: child.pid, receiverTicks: e.receiverTicks, receiverPath, receiverHash: manifest.receiver.sha256,
              hostPid: process.pid, hostTicks: ticks
            }, s2);
            if (locatorPath) {
              try {
                writeWitnessLocator(locatorPath, { protocol: 1, receiverPid: child.pid, receiverTicks: e.receiverTicks,
                  controlPipe: e.controlPipe, receiverPath: nativeLongPath(receiverPath), receiverSha256: manifest.receiver.sha256, packagePin: offlinePin });
              } catch { child.stdin.end('STOP_CHILDREN\n'); failStartup('LOCATOR_ACL'); return; }
            }
            ready = true;
            resolveStartup({ state: 'OBSERVED', confirmedClaims: 0, counts: () => index.counts(),
              observations: () => index.observations(),
              renders: () => index.renders(),
              browserLaunch: () => browserLaunches.read(),
              close: async ({ stopChildren = false } = {}) => {
                if (closed) return; closed = true; allStopped();
                await new Promise(done => { if (child.exitCode !== null) return done();
                  child.once('exit', done); child.stdin.end(stopChildren ? 'STOP_CHILDREN\n' : 'CLOSE\n'); });
              } });
          } else if (ready && e.kind === 'REGISTER') {
            if (e.sessionId !== registry.sessionId || !/^[a-f0-9-]{36}$/u.test(e.processInstanceId) || !['WEB', 'API'].includes(e.role)) throw Error();
            if (!browserLaunches.register(e)) throw Error();
            registry.processes.add(e.processInstanceId); index.register(e.processInstanceId, e.role);
            if (locatorPath) {
              writeWitnessStatus(locatorPath, {
                protocol: 1, role: e.role, status: 'CONNECTED', receiverPid: child.pid,
                receiverTicks: e.startTimeUtcTicks, processInstanceId: e.processInstanceId, code: 'PASS'
              });
            }
          } else if (ready && e.kind === 'METADATA') {
            if (!registry.processes.has(e.processInstanceId) || !Number.isSafeInteger(e.metadataToken) || e.metadataToken <= 0 ||
                !/^[a-f0-9-]{36}$/u.test(e.mvid)) throw Error();
            registry.metadata.add(`${e.mvid}:${e.metadataToken}`); if (e.routeId) registry.routes.add(e.routeId);
          } else if (ready && e.kind === 'STOP') {
            browserLaunches.stop(e.processInstanceId);
            if (registry.processes.has(e.processInstanceId)) index.stop(e.processInstanceId, 'CHANNEL_LOST');
            if (locatorPath) {
              for (const r of ['WEB', 'API']) {
                writeWitnessStatus(locatorPath, {
                  protocol: 1, role: r, status: 'STOPPED', receiverPid: child.pid,
                  processInstanceId: e.processInstanceId, code: e.code || 'TRACE_STOPPED_RW_S1_HANDSHAKE_REQUIRED'
                });
              }
            }
          } else if (ready && ['REQUEST', 'ACTION', 'PAGE', 'HTTP_OUT'].includes(e.kind)) {
            index.ingest(e.processInstanceId, line); index.drain(e.processInstanceId);
          } else if (e.kind !== 'STATUS') throw Error();
        } catch { allStopped(); child.stdin.end('STOP_CHILDREN\n'); }
      }
    });
  });
  return await startup;
}
