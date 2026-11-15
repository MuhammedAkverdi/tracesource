import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AutopilotError } from './errors.mjs';
import { computeRepoIdentity } from './workspace-manager.mjs';

export const DAEMON_LEASE_SCHEMA_VERSION = '1.0.0';

const WINDOWS_PROCESS_IDENTITY_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '$rawPid = [Environment]::GetEnvironmentVariable("TRACE_AUTOPILOT_INSPECT_PID", "Process")',
  '$targetPid = 0',
  'if (-not [int]::TryParse($rawPid, [ref]$targetPid) -or $targetPid -le 0) { exit 2 }',
  '$p = Get-Process -Id $targetPid -ErrorAction Stop',
  '$p.StartTime.ToUniversalTime().ToString("o", [Globalization.CultureInfo]::InvariantCulture)'
].join('; ');

function atomicWrite(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    const fd = openSync(temporary, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function validateDaemonLease(lease) {
  if (!lease || lease.schemaVersion !== DAEMON_LEASE_SCHEMA_VERSION
    || typeof lease.daemonId !== 'string' || !Number.isInteger(lease.pid) || lease.pid <= 0
    || typeof lease.repositoryIdentity !== 'string' || !/^[a-f0-9]{64}$/u.test(lease.repositoryIdentity)
    || typeof lease.processIdentity !== 'string' || lease.processIdentity.length < 8
    || !Number.isInteger(lease.leaseVersion) || lease.leaseVersion < 1
    || Number.isNaN(Date.parse(lease.startedAt)) || Number.isNaN(Date.parse(lease.lastHeartbeat))) {
    throw new AutopilotError('ERR_AUTOPILOT_DAEMON_LEASE', 'Daemon lease is malformed.');
  }
  return lease;
}

export class ProcessIdentityInspector {
  constructor({ spawn = spawnSync, platform = process.platform, environment = process.env } = {}) {
    this.spawn = spawn;
    this.platform = platform;
    this.environment = environment;
  }

  getIdentity(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    if (this.platform === 'win32') {
      const result = this.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESS_IDENTITY_SCRIPT], {
        encoding: 'utf8', windowsHide: true, timeout: 5000, shell: false,
        env: { ...this.environment, TRACE_AUTOPILOT_INSPECT_PID: String(pid) }
      });
      return result.status === 0 && result.stdout?.trim() ? result.stdout.trim() : null;
    }
    try {
      process.kill(pid, 0);
      const result = this.spawn('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000, shell: false });
      return result.status === 0 && result.stdout?.trim() ? result.stdout.trim() : null;
    } catch { return null; }
  }
}

export class DaemonLeaseManager {
  constructor({ repositoryRoot, stateDirectory, processInspector = new ProcessIdentityInspector(), heartbeatTimeoutMs = 30_000, now = () => new Date() } = {}) {
    if (!repositoryRoot) throw new AutopilotError('ERR_AUTOPILOT_DAEMON_LEASE', 'repositoryRoot is required.');
    this.repositoryRoot = resolve(repositoryRoot);
    this.repositoryIdentity = computeRepoIdentity(this.repositoryRoot);
    this.stateDirectory = resolve(stateDirectory || join(this.repositoryRoot, '.trace-autopilot'));
    this.leasePath = join(this.stateDirectory, 'control', 'daemon-lease.json');
    this.recoveryDirectory = join(this.stateDirectory, 'control', 'lease-history');
    this.processInspector = processInspector;
    this.heartbeatTimeoutMs = heartbeatTimeoutMs;
    this.now = now;
    this.ownedLease = null;
  }

  read() {
    if (!existsSync(this.leasePath)) return null;
    try { return validateDaemonLease(JSON.parse(readFileSync(this.leasePath, 'utf8'))); }
    catch (error) {
      if (error instanceof AutopilotError) throw error;
      throw new AutopilotError('ERR_AUTOPILOT_DAEMON_LEASE', 'Daemon lease is unreadable.');
    }
  }

  inspect(lease = this.read()) {
    if (!lease) return { status: 'ABSENT', healthy: false, stale: false, lease: null };
    const actualIdentity = this.processInspector.getIdentity(lease.pid);
    const repositoryMatches = lease.repositoryIdentity === this.repositoryIdentity;
    const processMatches = actualIdentity !== null && actualIdentity === lease.processIdentity;
    const heartbeatAge = this.now().getTime() - Date.parse(lease.lastHeartbeat);
    const heartbeatFresh = heartbeatAge >= -5000 && heartbeatAge <= this.heartbeatTimeoutMs;
    const healthy = repositoryMatches && processMatches && heartbeatFresh;
    return {
      status: healthy ? 'HEALTHY' : 'STALE', healthy, stale: !healthy, lease,
      reasons: {
        repositoryMatches,
        processExists: actualIdentity !== null,
        processIdentityMatches: processMatches,
        heartbeatFresh
      }
    };
  }

  acquire({ daemonId = randomUUID(), pid = process.pid, processIdentity = null } = {}) {
    const existing = this.read();
    if (existing) {
      const inspection = this.inspect(existing);
      if (inspection.healthy) {
        throw new AutopilotError('DAEMON_ALREADY_RUNNING', 'A healthy TRACE Autopilot daemon already owns this repository.', { daemonId: existing.daemonId, pid: existing.pid });
      }
      mkdirSync(this.recoveryDirectory, { recursive: true });
      const archived = join(this.recoveryDirectory, `${String(existing.leaseVersion).padStart(8, '0')}-${existing.daemonId}.json`);
      if (existsSync(archived)) {
        throw new AutopilotError('ERR_AUTOPILOT_DAEMON_LEASE', 'Stale lease archive already exists; recovery is ambiguous.');
      }
      renameSync(this.leasePath, archived);
    }
    const identity = processIdentity || this.processInspector.getIdentity(pid);
    if (!identity) throw new AutopilotError('ERR_AUTOPILOT_PROCESS_IDENTITY', 'Cannot establish daemon process identity.');
    const timestamp = this.now().toISOString();
    const lease = validateDaemonLease({
      schemaVersion: DAEMON_LEASE_SCHEMA_VERSION,
      daemonId,
      pid,
      processIdentity: identity,
      repositoryIdentity: this.repositoryIdentity,
      startedAt: timestamp,
      lastHeartbeat: timestamp,
      leaseVersion: (existing?.leaseVersion || 0) + 1
    });
    mkdirSync(dirname(this.leasePath), { recursive: true });
    try {
      const fd = openSync(this.leasePath, 'wx', 0o600);
      try { writeFileSync(fd, `${JSON.stringify(lease, null, 2)}\n`, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); }
    }
    catch (error) { throw new AutopilotError('DAEMON_ALREADY_RUNNING', 'Daemon lease acquisition raced with another owner.', { cause: error.code }); }
    this.ownedLease = lease;
    return lease;
  }

  heartbeat() {
    if (!this.ownedLease) throw new AutopilotError('ERR_AUTOPILOT_DAEMON_NOT_OWNER', 'Daemon does not own a lease.');
    const current = this.read();
    if (!current || current.daemonId !== this.ownedLease.daemonId || current.processIdentity !== this.ownedLease.processIdentity || current.leaseVersion !== this.ownedLease.leaseVersion) {
      throw new AutopilotError('ERR_AUTOPILOT_DAEMON_NOT_OWNER', 'Daemon lease ownership changed.');
    }
    const updated = validateDaemonLease({ ...current, lastHeartbeat: this.now().toISOString() });
    atomicWrite(this.leasePath, updated);
    this.ownedLease = updated;
    return updated;
  }

  release() {
    if (!this.ownedLease) return false;
    const current = this.read();
    if (!current || current.daemonId !== this.ownedLease.daemonId || current.pid !== this.ownedLease.pid || current.processIdentity !== this.ownedLease.processIdentity || current.leaseVersion !== this.ownedLease.leaseVersion) {
      throw new AutopilotError('ERR_AUTOPILOT_DAEMON_NOT_OWNER', 'Only the legitimate lease owner may release it.');
    }
    unlinkSync(this.leasePath);
    this.ownedLease = null;
    return true;
  }
}
