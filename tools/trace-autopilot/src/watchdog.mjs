import { spawnSync } from 'node:child_process';
import { computeRepoIdentity } from './workspace-manager.mjs';
import { ProcessIdentityInspector } from './daemon-lease.mjs';
import { AutopilotError } from './errors.mjs';
import { EventTypes } from './event-journal.mjs';
import { validateControlState } from './control-plane.mjs';

export class ExactProcessTerminator {
  terminate(pid) {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) throw new AutopilotError('ERR_AUTOPILOT_WATCHDOG_PID', 'Refusing unsafe child PID.');
    if (process.platform === 'win32') {
      const result = spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, shell: false, encoding: 'utf8' });
      return result.status === 0;
    }
    try { process.kill(pid, 'SIGTERM'); return true; } catch { return false; }
  }
}

export class OwnershipWatchdog {
  constructor({ repositoryRoot, memoryKernel, processInspector = new ProcessIdentityInspector(), terminator = new ExactProcessTerminator(), eventJournal = null, now = () => new Date() } = {}) {
    if (!repositoryRoot || !memoryKernel) throw new AutopilotError('ERR_AUTOPILOT_WATCHDOG', 'repositoryRoot and memoryKernel are required.');
    this.repositoryIdentity = computeRepoIdentity(repositoryRoot);
    this.memoryKernel = memoryKernel; this.processInspector = processInspector; this.terminator = terminator; this.eventJournal = eventJournal || memoryKernel; this.now = now;
  }

  _load() {
    const state = this.memoryKernel.loadState({ initialize: true });
    const control = validateControlState(state.controlPlane || { schemaVersion: '1.0.0', commands: [] }, 1000);
    const ownedProcesses = Array.isArray(control.ownedProcesses) ? control.ownedProcesses : [];
    return { state, control, ownedProcesses };
  }

  _save(state, control, ownedProcesses) {
    this.memoryKernel.persistState({ ...state, controlPlane: { ...control, ownedProcesses: ownedProcesses.slice(-32) } });
  }

  register({ pid, workspaceId, operationId, timeoutAt }) {
    const processIdentity = this.processInspector.getIdentity(pid);
    if (!processIdentity || typeof workspaceId !== 'string' || typeof operationId !== 'string' || Number.isNaN(Date.parse(timeoutAt))) throw new AutopilotError('ERR_AUTOPILOT_WATCHDOG_METADATA', 'Owned child metadata is invalid.');
    const { state, control, ownedProcesses } = this._load();
    const record = { pid, processIdentity, repositoryIdentity: this.repositoryIdentity, workspaceId, operationId, startedAt: this.now().toISOString(), lastProgressAt: this.now().toISOString(), timeoutAt, status: 'ACTIVE' };
    this._save(state, control, [...ownedProcesses.filter((item) => item.operationId !== operationId), record]);
    return record;
  }

  progress(operationId) {
    const { state, control, ownedProcesses } = this._load();
    const record = ownedProcesses.find((item) => item.operationId === operationId);
    if (!record || record.status !== 'ACTIVE') throw new AutopilotError('ERR_AUTOPILOT_WATCHDOG_METADATA', 'Owned operation is not active.');
    record.lastProgressAt = this.now().toISOString();
    this._save(state, control, ownedProcesses);
    return record;
  }

  complete(operationId) {
    const { state, control, ownedProcesses } = this._load();
    const record = ownedProcesses.find((item) => item.operationId === operationId);
    if (record) record.status = 'COMPLETED';
    this._save(state, control, ownedProcesses);
    return record || null;
  }

  check() {
    const { state, control, ownedProcesses } = this._load();
    const actions = [];
    for (const record of ownedProcesses) {
      if (record.status !== 'ACTIVE' || Date.parse(record.timeoutAt) > this.now().getTime()) continue;
      const identity = this.processInspector.getIdentity(record.pid);
      const owned = record.repositoryIdentity === this.repositoryIdentity && identity !== null && identity === record.processIdentity;
      this.eventJournal.appendEvent({ eventType: EventTypes.WATCHDOG_TIMEOUT, operationId: record.operationId, reason: owned ? 'OWNED_CHILD_TIMEOUT' : 'OWNERSHIP_NOT_PROVEN' });
      if (owned) {
        const terminated = this.terminator.terminate(record.pid);
        record.status = terminated ? 'TERMINATED' : 'TERMINATION_FAILED';
        actions.push({ operationId: record.operationId, pid: record.pid, action: record.status });
        this.eventJournal.appendEvent({ eventType: EventTypes.WATCHDOG_RECOVERY, operationId: record.operationId, reason: record.status });
      } else {
        record.status = 'UNOWNED_PRESERVED';
        actions.push({ operationId: record.operationId, pid: record.pid, action: record.status });
      }
    }
    this._save(state, control, ownedProcesses);
    return actions;
  }

  recover() { return this.check(); }
}
