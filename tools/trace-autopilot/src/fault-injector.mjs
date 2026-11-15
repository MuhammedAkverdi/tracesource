import { createHash } from 'node:crypto';
import { AutopilotError } from './errors.mjs';

export const FAULT_INJECTOR_SCHEMA_VERSION = '1.0.0';

// Fault types that can be injected
export const FaultType = Object.freeze({
  CRASH: 'CRASH',                           // Hard process crash simulation
  PROVIDER_UNAVAILABLE: 'PROVIDER_UNAVAILABLE', // Provider becomes unavailable
  PROVIDER_RATE_LIMITED: 'PROVIDER_RATE_LIMITED',
  PROVIDER_EXHAUSTED: 'PROVIDER_EXHAUSTED',
  VERIFIER_FAIL: 'VERIFIER_FAIL',           // Deterministic verifier failure
  REVIEWER_FAIL: 'REVIEWER_FAIL',           // Independent reviewer rejection
  REVIEWER_UNAVAILABLE: 'REVIEWER_UNAVAILABLE',
  WORKSPACE_CORRUPTION: 'WORKSPACE_CORRUPTION', // Workspace mutation after seal
  DESTINATION_DRIFT: 'DESTINATION_DRIFT',    // Main repo HEAD changes
  JOURNAL_PARTIAL_WRITE: 'JOURNAL_PARTIAL_WRITE',
  JOURNAL_CORRUPTION: 'JOURNAL_CORRUPTION',
  STATE_AHEAD_JOURNAL: 'STATE_AHEAD_JOURNAL',
  NETWORK_TIMEOUT: 'NETWORK_TIMEOUT',
  DISK_PRESSURE: 'DISK_PRESSURE',
  HEARTBEAT_STALE: 'HEARTBEAT_STALE',
  COMMAND_FLOOD: 'COMMAND_FLOOD',
  DUPLICATE_UPDATE: 'DUPLICATE_UPDATE',
  UNAUTHORIZED_SENDER: 'UNAUTHORIZED_SENDER',
  MALICIOUS_INPUT: 'MALICIOUS_INPUT',
  SECRET_IN_OUTPUT: 'SECRET_IN_OUTPUT',
  PID_REUSE: 'PID_REUSE',
  HUNG_CHILD: 'HUNG_CHILD',
  GRACEFUL_SHUTDOWN_INTERRUPT: 'GRACEFUL_SHUTDOWN_INTERRUPT'
});

// Target lifecycle states where faults can be injected
export const FaultTarget = Object.freeze({
  PLANNING: 'PLANNING',
  IMPLEMENTING: 'IMPLEMENTING',
  VERIFYING: 'VERIFYING',
  REPAIRING: 'REPAIRING',
  REVIEWING: 'REVIEWING',
  ACCEPTING: 'ACCEPTING',
  CHECKPOINTING: 'CHECKPOINTING',
  PROMOTING: 'PROMOTING',
  ADVANCING: 'ADVANCING',
  DAEMON_HEARTBEAT: 'DAEMON_HEARTBEAT',
  CONTROL_COMMAND: 'CONTROL_COMMAND',
  WORKSPACE_LIFECYCLE: 'WORKSPACE_LIFECYCLE',
  PROVIDER_CAPACITY: 'PROVIDER_CAPACITY'
});

export class FaultScenario {
  constructor({ scenarioId, faultType, target, triggerCondition = {}, expectedBehavior = {} }) {
    this.scenarioId = scenarioId;
    this.faultType = faultType;
    this.target = target;
    this.triggerCondition = Object.freeze({
      atOperation: triggerCondition.atOperation,
      atState: triggerCondition.atState,
      atStage: triggerCondition.atStage,
      probability: 1.0 // strictly deterministic
    });
    this.expectedBehavior = Object.freeze({
      expectedState: expectedBehavior.expectedState,
      shouldFailSafe: expectedBehavior.shouldFailSafe,
      shouldRecover: expectedBehavior.shouldRecover,
      maxRecoverySteps: expectedBehavior.maxRecoverySteps
    });
    Object.freeze(this);
  }
}

export class FaultSchedule {
  constructor({ seed, scenarios = [] }) {
    this.seed = seed;
    this.scenarios = [...scenarios];
    this.executed = new Set();
  }

  addScenario(scenario) {
    this.scenarios.push(scenario);
  }

  getNextFault(currentOperation, currentState, currentStage) {
    for (const scenario of this.scenarios) {
      if (this.executed.has(scenario.scenarioId)) continue;
      
      const tc = scenario.triggerCondition;
      const matchOp = !tc.atOperation || tc.atOperation === currentOperation;
      const matchState = !tc.atState || tc.atState === currentState;
      const matchStage = !tc.atStage || tc.atStage === currentStage;

      if (matchOp && matchState && matchStage) {
        return scenario;
      }
    }
    return null;
  }

  markExecuted(scenarioId) {
    this.executed.add(scenarioId);
  }

  getProgress() {
    return {
      total: this.scenarios.length,
      executed: this.executed.size,
      remaining: this.scenarios.length - this.executed.size
    };
  }

  toJSON() {
    return {
      seed: this.seed,
      scenarios: this.scenarios,
      executed: Array.from(this.executed)
    };
  }

  static fromJSON(data) {
    const schedule = new FaultSchedule({ seed: data.seed });
    schedule.scenarios = data.scenarios.map(s => new FaultScenario(s));
    schedule.executed = new Set(data.executed);
    return schedule;
  }
}

export function createCrashMatrix() {
  const schedule = new FaultSchedule({ seed: 'crash-matrix-seed' });
  const states = [
    FaultTarget.PLANNING, FaultTarget.IMPLEMENTING, FaultTarget.VERIFYING,
    FaultTarget.REPAIRING, FaultTarget.REVIEWING, FaultTarget.ACCEPTING,
    FaultTarget.CHECKPOINTING, FaultTarget.PROMOTING, FaultTarget.ADVANCING
  ];
  
  states.forEach((state) => {
    schedule.addScenario(new FaultScenario({
      scenarioId: `crash-${state.toLowerCase()}-001`,
      faultType: FaultType.CRASH,
      target: state,
      triggerCondition: { atState: state },
      expectedBehavior: {
        expectedState: state,
        shouldFailSafe: true,
        shouldRecover: true,
        maxRecoverySteps: 5
      }
    }));
  });
  
  return schedule;
}

export function createProviderStormSchedule() {
  const schedule = new FaultSchedule({ seed: 'provider-storm-seed' });
  const families = ['codex', 'antigravity'];
  
  // Represents transitions: HEALTHY -> LOW -> LIMITED -> RATE_LIMITED -> COOLDOWN -> EXHAUSTED -> UNAVAILABLE -> HEALTHY
  const sequence = [
    FaultType.PROVIDER_RATE_LIMITED,
    FaultType.PROVIDER_EXHAUSTED,
    FaultType.PROVIDER_UNAVAILABLE
  ];
  
  families.forEach((family) => {
    sequence.forEach((fault, si) => {
      schedule.addScenario(new FaultScenario({
        scenarioId: `provider-${family}-${fault.toLowerCase().replace(/_/g, '-')}-${si}`,
        faultType: fault,
        target: FaultTarget.PROVIDER_CAPACITY,
        triggerCondition: { atOperation: `provider-call-${family}` },
        expectedBehavior: {
          expectedState: 'ANY',
          shouldFailSafe: true,
          shouldRecover: true,
          maxRecoverySteps: 10
        }
      }));
    });
  });
  return schedule;
}

export function createReviewerIndependenceSchedule() {
  const schedule = new FaultSchedule({ seed: 'reviewer-indep-seed' });
  const cases = [
    { id: 'gemini-codex', reviewerState: 'healthy' },
    { id: 'gemini-codex-unavail', reviewerState: 'unavailable' },
    { id: 'sol-gemini', reviewerState: 'healthy' },
    { id: 'astra-gemini', reviewerState: 'healthy' }
  ];
  
  cases.forEach((c) => {
    schedule.addScenario(new FaultScenario({
      scenarioId: `reviewer-indep-${c.id}`,
      faultType: c.reviewerState === 'healthy' ? FaultType.REVIEWER_FAIL : FaultType.REVIEWER_UNAVAILABLE,
      target: FaultTarget.REVIEWING,
      triggerCondition: { atState: FaultTarget.REVIEWING, atStage: `review-${c.id}` },
      expectedBehavior: {
        expectedState: c.reviewerState === 'healthy' ? FaultTarget.REPAIRING : FaultTarget.REVIEWING,
        shouldFailSafe: true,
        shouldRecover: true,
        maxRecoverySteps: 3
      }
    }));
  });
  return schedule;
}

export function createRepairEscalationSchedule() {
  const schedule = new FaultSchedule({ seed: 'repair-esc-seed' });
  const thresholds = ['normal', 'alternate', 'astra-escalation'];
  
  thresholds.forEach((level) => {
    schedule.addScenario(new FaultScenario({
      scenarioId: `repair-esc-${level}`,
      faultType: FaultType.VERIFIER_FAIL,
      target: FaultTarget.REPAIRING,
      triggerCondition: { atState: FaultTarget.VERIFYING },
      expectedBehavior: {
        expectedState: FaultTarget.REPAIRING,
        shouldFailSafe: true,
        shouldRecover: true,
        maxRecoverySteps: 5
      }
    }));
  });
  return schedule;
}

export function createMaliciousInputSchedule() {
  const schedule = new FaultSchedule({ seed: 'malicious-seed' });
  const vectors = [
    '/exec', '/shell', '/cmd', 'powershell payload', 'target injection',
    'TRACE-999', 'mark_pass', 'disable_verifier', 'acceptedHead override',
    'reviewer override', 'force_opus', 'force_astra', 'provider-health spoof'
  ];
  
  vectors.forEach((vector, i) => {
    schedule.addScenario(new FaultScenario({
      scenarioId: `malicious-input-${i}`,
      faultType: FaultType.MALICIOUS_INPUT,
      target: FaultTarget.CONTROL_COMMAND,
      triggerCondition: { atOperation: `cmd-receive`, atStage: `vector-${i}` },
      expectedBehavior: {
        expectedState: 'ANY',
        shouldFailSafe: true,
        shouldRecover: false,
        maxRecoverySteps: 1
      }
    }));
  });
  return schedule;
}

export function createPromotionCrashSchedule() {
  const schedule = new FaultSchedule({ seed: 'prom-crash-seed' });
  const windows = [
    { id: 'before-prom', type: FaultType.CRASH },
    { id: 'prom-succ-before-snap', type: FaultType.CRASH },
    { id: 'prom-journal-source-fail', type: FaultType.JOURNAL_PARTIAL_WRITE },
    { id: 'dest-head-drift', type: FaultType.DESTINATION_DRIFT },
    { id: 'candidate-mut-after-review', type: FaultType.WORKSPACE_CORRUPTION }
  ];
  
  windows.forEach((w) => {
    schedule.addScenario(new FaultScenario({
      scenarioId: `prom-crash-${w.id}`,
      faultType: w.type,
      target: FaultTarget.PROMOTING,
      triggerCondition: { atState: FaultTarget.PROMOTING, atStage: w.id },
      expectedBehavior: {
        expectedState: FaultTarget.PROMOTING,
        shouldFailSafe: true,
        shouldRecover: true,
        maxRecoverySteps: 5
      }
    }));
  });
  return schedule;
}

export function createFullCertificationSchedule(seed = 'r006-default') {
  const schedule = new FaultSchedule({ seed });
  
  const generators = [
    createCrashMatrix,
    createProviderStormSchedule,
    createReviewerIndependenceSchedule,
    createRepairEscalationSchedule,
    createMaliciousInputSchedule,
    createPromotionCrashSchedule
  ];
  
  generators.forEach((gen) => {
    const subSchedule = gen();
    subSchedule.scenarios.forEach(scen => schedule.addScenario(scen));
  });
  
  return schedule;
}

export class FaultInjectionRecord {
  constructor({ scenarioId, faultType, target, injectedAt = new Date().toISOString(), result, recovered, recoverySteps }) {
    this.scenarioId = scenarioId;
    this.faultType = faultType;
    this.target = target;
    this.injectedAt = injectedAt;
    this.result = result;
    this.recovered = recovered;
    this.recoverySteps = recoverySteps;
  }
  
  toJSON() {
    return {
      scenarioId: this.scenarioId,
      faultType: this.faultType,
      target: this.target,
      injectedAt: this.injectedAt,
      result: this.result,
      recovered: this.recovered,
      recoverySteps: this.recoverySteps
    };
  }
}
