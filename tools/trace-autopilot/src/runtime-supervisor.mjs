import { AutopilotError } from './errors.mjs';
import { RunState } from './run-to-engine.mjs';
import { WorkspaceState } from './workspace-manager.mjs';

export const RecoveryDisposition = Object.freeze({
  SAFE_TO_RESUME: 'SAFE_TO_RESUME',
  MANUAL_PAUSE: 'MANUAL_PAUSE',
  PROVIDER_PAUSE: 'PROVIDER_PAUSE',
  FAILED_SAFE: 'FAILED_SAFE',
  CANCELLED: 'CANCELLED',
  TARGET_REACHED: 'TARGET_REACHED',
  IDLE: 'IDLE'
});

const ACTIVE_STATES = new Set([
  RunState.STARTING, RunState.PLANNING, RunState.PLAN_READY, RunState.IMPLEMENTING,
  RunState.VERIFYING, RunState.REPAIRING, RunState.REVIEWING, RunState.ACCEPTING,
  RunState.CHECKPOINTING, RunState.ADVANCING
]);
const TERMINAL_OR_PAUSED = new Set([
  RunState.PAUSED_PROVIDER_CAPACITY, RunState.PAUSED_MANUAL, RunState.PAUSED_FAILURE,
  RunState.TARGET_REACHED, RunState.FAILED_SAFE, RunState.CANCELLED
]);

export function classifyRunRecovery(status) {
  switch (status?.runState) {
    case RunState.PAUSED_MANUAL: return RecoveryDisposition.MANUAL_PAUSE;
    case RunState.PAUSED_PROVIDER_CAPACITY: return RecoveryDisposition.PROVIDER_PAUSE;
    case RunState.PAUSED_FAILURE:
    case RunState.FAILED_SAFE: return RecoveryDisposition.FAILED_SAFE;
    case RunState.CANCELLED: return RecoveryDisposition.CANCELLED;
    case RunState.TARGET_REACHED: return RecoveryDisposition.TARGET_REACHED;
    case RunState.IDLE: return RecoveryDisposition.IDLE;
    default: return ACTIVE_STATES.has(status?.runState) ? RecoveryDisposition.SAFE_TO_RESUME : RecoveryDisposition.FAILED_SAFE;
  }
}

export class RuntimeSupervisor {
  constructor({ runToEngine, workspaceManager = null, safeAutoResume = false, providerRecovery = () => false } = {}) {
    if (!runToEngine) throw new AutopilotError('ERR_AUTOPILOT_SUPERVISOR', 'runToEngine is required.');
    this.runToEngine = runToEngine;
    this.workspaceManager = workspaceManager || runToEngine.workspaceManager || null;
    this.safeAutoResume = safeAutoResume === true;
    this.providerRecovery = providerRecovery;
    this.acceptingMutations = false;
    this.stopping = false;
    this.pumpPromise = null;
  }

  start() {
    this.acceptingMutations = true;
    this.stopping = false;
    return this.getStatus();
  }

  assertAccepting() {
    if (!this.acceptingMutations || this.stopping) {
      throw new AutopilotError('ERR_AUTOPILOT_DAEMON_STOPPING', 'Runtime supervisor is not accepting mutation commands.');
    }
  }

  async recover() {
    const status = this.runToEngine.getRunStatus();
    const disposition = classifyRunRecovery(status);
    const workspaces = [];
    if (this.workspaceManager?.listOwnedWorkspaces) {
      for (const workspace of this.workspaceManager.listOwnedWorkspaces()) {
        if ([WorkspaceState.CREATING, WorkspaceState.READY, WorkspaceState.ACTIVE].includes(workspace.state)) {
          workspaces.push(await this.workspaceManager.recoverWorkspace(workspace.workingDirectory || workspace.workspaceId));
        }
      }
    }
    let resumed = false;
    if (disposition === RecoveryDisposition.SAFE_TO_RESUME && this.safeAutoResume) {
      resumed = true;
      this._schedulePump();
    } else if (disposition === RecoveryDisposition.PROVIDER_PAUSE && this.safeAutoResume && this.providerRecovery(status.providerCapacity) === true) {
      this.runToEngine.resumeRun();
      resumed = true;
      this._schedulePump();
    }
    return { disposition, resumed, workspaces, status: this.runToEngine.getRunStatus() };
  }

  async runTo(target) {
    this.assertAccepting();
    const current = this.runToEngine.getRunStatus();
    if (current.runId && !TERMINAL_OR_PAUSED.has(current.runState) && current.target !== target) {
      throw new AutopilotError('ERR_AUTOPILOT_RUN_ACTIVE', 'A different run_to operation is already active.');
    }
    const result = current.runId && current.target === target && ![RunState.IDLE, RunState.CANCELLED, RunState.TARGET_REACHED, RunState.FAILED_SAFE].includes(current.runState)
      ? current
      : this.runToEngine.startRunTo(target);
    this._schedulePump();
    return result;
  }

  pause() {
    this.assertAccepting();
    return this.runToEngine.pauseRun('CONTROL_PLANE');
  }

  resume() {
    this.assertAccepting();
    const status = this.runToEngine.getRunStatus();
    if (status.runState === RunState.PAUSED_PROVIDER_CAPACITY && this.providerRecovery(status.providerCapacity) !== true) {
      throw new AutopilotError('ERR_AUTOPILOT_PROVIDER_NOT_RECOVERED', 'Provider capacity recovery has not been established by trusted state.');
    }
    const result = this.runToEngine.resumeRun();
    this._schedulePump();
    return result;
  }

  cancel() {
    this.assertAccepting();
    return this.runToEngine.cancelRun('CONTROL_PLANE');
  }

  _schedulePump() {
    if (this.pumpPromise || this.stopping) return;
    this.pumpPromise = Promise.resolve().then(async () => {
      while (!this.stopping && this.acceptingMutations) {
        const before = this.runToEngine.getRunStatus();
        if (TERMINAL_OR_PAUSED.has(before.runState) || before.runState === RunState.IDLE) break;
        await this.runToEngine.executeNextStep();
        const after = this.runToEngine.getRunStatus();
        if (after.runState === before.runState && after.totalOperations === before.totalOperations) break;
        await new Promise((resolve) => setImmediate(resolve));
      }
    }).finally(() => { this.pumpPromise = null; });
  }

  async shutdownGracefully() {
    this.stopping = true;
    this.acceptingMutations = false;
    if (this.pumpPromise) await this.pumpPromise;
    if (typeof this.runToEngine.saveState === 'function') this.runToEngine.saveState();
    return this.getStatus();
  }

  getStatus() {
    return {
      acceptingMutations: this.acceptingMutations,
      stopping: this.stopping,
      runningOperation: this.pumpPromise !== null,
      run: this.runToEngine.getRunStatus()
    };
  }
}
