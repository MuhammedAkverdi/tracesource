import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileMemoryKernel } from '../src/memory-kernel.mjs';
import { EventJournal, EventTypes, JOURNAL_SCHEMA_VERSION, redactSensitiveData } from '../src/event-journal.mjs';
import { AutopilotState, createInitialState, validateState, migrateState, recordProviderCooldown, startOperation, transitionState } from '../src/state-machine.mjs';
import { ErrorClassification } from '../src/classification.mjs';
import { loadConfig } from '../src/config.mjs';
import { selectProfileForRole } from '../src/router-policy.mjs';
import { ExecutionRole } from '../src/execution-contract.mjs';

function createTempDir(prefix = 'trace-mem-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('M1 — fresh install with no memory creates valid initial state', () => {
  const dir = createTempDir('m1-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    const state = kernel.loadState({ initialize: true });
    assert.equal(state.schemaVersion, 2);
    assert.equal(state.status, AutopilotState.IDLE);
    assert.equal(state.lastAppliedEventSequence, 0);
    assert.equal(state.attempt, 0);
    assert.equal(state.currentMilestone, null);
    assert.equal(state.acceptedHead, null);
    assert.equal(state.activeTask, null);
    assert.ok(existsSync(join(dir, 'state.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M2 — state survives process recreation', () => {
  const dir = createTempDir('m2-');
  try {
    // Process A
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let stateA = kernelA.loadState({ initialize: true });
    stateA = {
      ...stateA,
      currentMilestone: 'TRACE-016B',
      status: AutopilotState.PRECHECK,
      selectedExecutionProfile: 'codex-primary',
      selectedProviderHost: 'codex',
      selectedProvider: 'codex'
    };
    kernelA.persistState(stateA);

    // Process B (new instance)
    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const stateB = kernelB.loadState();
    assert.equal(stateB.currentMilestone, 'TRACE-016B');
    assert.equal(stateB.status, AutopilotState.PRECHECK);
    assert.equal(stateB.selectedExecutionProfile, 'codex-primary');
    assert.equal(stateB.selectedProviderHost, 'codex');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M3 — event sequence monotonically increases', () => {
  const dir = createTempDir('m3-');
  try {
    const journal = new EventJournal(join(dir, 'journal.jsonl'));
    const ev1 = journal.append({ eventType: EventTypes.AUTOPILOT_STARTED });
    const ev2 = journal.append({ eventType: EventTypes.MILESTONE_SELECTED, milestone: 'TRACE-016A' });
    const ev3 = journal.append({ eventType: EventTypes.TASK_STARTED, role: 'implementer' });

    assert.equal(ev1.sequence, 1);
    assert.equal(ev2.sequence, 2);
    assert.equal(ev3.sequence, 3);
    assert.equal(journal.getLastSequence(), 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M4 — journal order survives restart', () => {
  const dir = createTempDir('m4-');
  try {
    const journalPath = join(dir, 'journal.jsonl');
    const journalA = new EventJournal(journalPath);
    journalA.append({ eventType: EventTypes.AUTOPILOT_STARTED });
    journalA.append({ eventType: EventTypes.ROUTING_DECIDED, executionProfile: 'codex-primary' });

    // Process B
    const journalB = new EventJournal(journalPath);
    const events = journalB.readEvents();
    assert.equal(events.length, 2);
    assert.equal(events[0].sequence, 1);
    assert.equal(events[0].eventType, EventTypes.AUTOPILOT_STARTED);
    assert.equal(events[1].sequence, 2);
    assert.equal(events[1].eventType, EventTypes.ROUTING_DECIDED);
    assert.equal(events[1].executionProfile, 'codex-primary');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M5 — state lastAppliedEventSequence matches journal', () => {
  const dir = createTempDir('m5-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernel.loadState({ initialize: true });

    // Commit event via persistState
    state = kernel.persistState(state, {
      event: { eventType: EventTypes.AUTOPILOT_STARTED, milestone: 'TRACE-016A' }
    });
    assert.equal(state.lastAppliedEventSequence, 1);
    assert.equal(kernel.journal.getLastSequence(), 1);

    state = kernel.persistState(state, {
      event: { eventType: EventTypes.ROUTING_DECIDED, executionProfile: 'codex-primary' }
    });
    assert.equal(state.lastAppliedEventSequence, 2);
    assert.equal(kernel.journal.getLastSequence(), 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M6 — crash after event append but before state update can recover deterministically', async () => {
  const dir = createTempDir('m6-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernel.loadState({ initialize: true });

    // Persist event 1 normally
    state = kernel.persistState(state, {
      event: { eventType: EventTypes.AUTOPILOT_STARTED }
    });
    assert.equal(state.lastAppliedEventSequence, 1);

    // Simulate crash window: event 2 appended to journal directly, but state snapshot was NOT updated!
    kernel.appendEvent({
      eventType: EventTypes.ROUTING_DECIDED,
      executionProfile: 'codex-astra',
      runtimeId: 'codex-acp',
      providerHost: 'codex',
      stateAfter: { selectedExecutionProfile: 'codex-astra', selectedRuntime: 'codex-acp', selectedProviderHost: 'codex', selectedProvider: 'codex' }
    });
    assert.equal(kernel.journal.getLastSequence(), 2);

    // Verify state still points to sequence 1 before recovery
    const unrecoveredState = kernel.loadState();
    assert.equal(unrecoveredState.lastAppliedEventSequence, 1);

    // Run recovery
    const recoveryResult = await kernel.recover({
      runner: async (cmd) => ({ ok: true, stdout: '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n', stderr: '', exitCode: 0 })
    });

    assert.equal(recoveryResult.state.lastAppliedEventSequence, 2);
    assert.equal(recoveryResult.state.selectedExecutionProfile, 'codex-astra');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M7 — state referencing missing event fails closed', async () => {
  const dir = createTempDir('m7-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernel.loadState({ initialize: true });
    state = { ...state, lastAppliedEventSequence: 99 };
    kernel.persistState(state);

    // Recover should fail closed with ERR_AUTOPILOT_JOURNAL_DIVERGENCE
    await assert.rejects(async () => {
      await kernel.recover();
    }, { code: 'ERR_AUTOPILOT_JOURNAL_DIVERGENCE' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M8 — duplicate sequence fails closed', () => {
  const dir = createTempDir('m8-');
  try {
    const journalPath = join(dir, 'journal.jsonl');
    const line1 = JSON.stringify({ schemaVersion: 1, sequence: 1, eventType: 'TEST', timestamp: new Date().toISOString() });
    const line2 = JSON.stringify({ schemaVersion: 1, sequence: 1, eventType: 'DUPLICATE', timestamp: new Date().toISOString() });
    writeFileSync(journalPath, `${line1}\n${line2}\n`, 'utf8');

    const journal = new EventJournal(journalPath);
    assert.throws(() => {
      journal.readEvents();
    }, { code: 'ERR_AUTOPILOT_JOURNAL_SEQUENCE' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M9 — invalid JSON interior journal event fails closed', () => {
  const dir = createTempDir('m9-');
  try {
    const journalPath = join(dir, 'journal.jsonl');
    const line1 = JSON.stringify({ schemaVersion: 1, sequence: 1, eventType: 'TEST1', timestamp: new Date().toISOString() });
    const line2 = '{ bad interior json }';
    const line3 = JSON.stringify({ schemaVersion: 1, sequence: 3, eventType: 'TEST3', timestamp: new Date().toISOString() });
    writeFileSync(journalPath, `${line1}\n${line2}\n${line3}\n`, 'utf8');

    const journal = new EventJournal(journalPath);
    assert.throws(() => {
      journal.readEvents();
    }, { code: 'ERR_AUTOPILOT_JOURNAL_CORRUPT' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M10 — trailing partial final append handled according to explicit deterministic policy', () => {
  const dir = createTempDir('m10-');
  try {
    const journalPath = join(dir, 'journal.jsonl');
    const line1 = JSON.stringify({ schemaVersion: 1, sequence: 1, eventType: 'TEST1', timestamp: new Date().toISOString() });
    const partialTrailingLine = '{"schemaVersion": 1, "sequence": 2, "eventType": "INCOM';
    writeFileSync(journalPath, `${line1}\n${partialTrailingLine}`, 'utf8');

    const journal = new EventJournal(journalPath, { recoveryDirectory: join(dir, 'recovery') });
    const events = journal.readEvents();

    // Policy: quarantine partial trailing line, valid preceding events preserved
    assert.equal(events.length, 1);
    assert.equal(events[0].sequence, 1);
    assert.equal(journal.getLastSequence(), 1);

    // Journal file is clean and can be appended to normally
    const ev2 = journal.append({ eventType: 'TEST2' });
    assert.equal(ev2.sequence, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M11 — unknown journal schema fails closed', () => {
  const dir = createTempDir('m11-');
  try {
    const journalPath = join(dir, 'journal.jsonl');
    const invalidSchemaLine = JSON.stringify({ schemaVersion: 999, sequence: 1, eventType: 'TEST', timestamp: new Date().toISOString() });
    writeFileSync(journalPath, `${invalidSchemaLine}\n`, 'utf8');

    const journal = new EventJournal(journalPath);
    assert.throws(() => {
      journal.readEvents();
    }, { code: 'ERR_AUTOPILOT_JOURNAL_SCHEMA' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M12 — unknown state schema fails closed', () => {
  const dir = createTempDir('m12-');
  try {
    const statePath = join(dir, 'state.json');
    writeFileSync(statePath, JSON.stringify({ schemaVersion: 999 }), 'utf8');

    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    assert.throws(() => {
      kernel.loadState();
    }, { code: 'ERR_AUTOPILOT_STATE_SCHEMA' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M13 — old supported state schema migrates deterministically', () => {
  const dir = createTempDir('m13-');
  try {
    const legacyState = {
      schemaVersion: 1,
      phase: 'PHASE_0_1',
      status: AutopilotState.IDLE,
      currentProvider: 'codex',
      currentMilestone: 'TRACE-001',
      attempt: 1,
      timestamps: {
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastTransitionAt: '2026-01-01T00:00:00.000Z'
      }
    };
    writeFileSync(join(dir, 'state.json'), JSON.stringify(legacyState), 'utf8');

    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    const migrated = kernel.loadState();

    assert.equal(migrated.schemaVersion, 2);
    assert.equal(migrated.selectedProviderHost, 'codex');
    assert.equal(migrated.selectedExecutionProfile, 'codex-primary');
    assert.equal(migrated.currentMilestone, 'TRACE-001');
    assert.equal(migrated.lastAppliedEventSequence, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M14 — active task after crash becomes INTERRUPTED, never automatic PASS', async () => {
  const dir = createTempDir('m14-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernel.loadState({ initialize: true });
    state = startOperation(state, 'IMPLEMENTING');
    kernel.persistState(state);

    // Simulate crash recovery
    const result = await kernel.recover({
      runner: async () => ({ ok: true, stdout: '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n', stderr: '', exitCode: 0 })
    });

    assert.equal(result.state.status, AutopilotState.PAUSED_MANUAL);
    assert.equal(result.state.lastFailureClassification, ErrorClassification.INTERRUPTED);
    assert.equal(result.state.activeOperation, null);
    assert.equal(result.summary.interruptedTask.role, 'IMPLEMENTING');
    assert.equal(result.summary.resumeEligibility.eligible, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M15 — verifier PASS survives restart', () => {
  const dir = createTempDir('m15-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    state = {
      ...state,
      lastVerifierResult: { outcome: 'PASS', exitCode: 0, timestamp: new Date().toISOString() }
    };
    kernelA.persistState(state);

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.equal(loaded.lastVerifierResult.outcome, 'PASS');
    assert.equal(loaded.lastVerifierResult.exitCode, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M16 — verifier FAIL survives restart', () => {
  const dir = createTempDir('m16-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    state = {
      ...state,
      lastVerifierResult: { outcome: 'FAIL', exitCode: 1, timestamp: new Date().toISOString() }
    };
    kernelA.persistState(state);

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.equal(loaded.lastVerifierResult.outcome, 'FAIL');
    assert.equal(loaded.lastVerifierResult.exitCode, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M17 — reviewer PASS cannot replace missing verifier PASS', async () => {
  const dir = createTempDir('m17-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernel.loadState({ initialize: true });
    state = {
      ...state,
      status: AutopilotState.CHECKPOINTING,
      lastReviewerResult: { outcome: 'PASS', verdict: 'PASS' },
      lastVerifierResult: null // Missing verifier PASS!
    };
    kernel.persistState(state);

    const recovery = await kernel.recover({
      runner: async () => ({ ok: true, stdout: '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n', stderr: '', exitCode: 0 })
    });

    assert.equal(recovery.state.status, AutopilotState.PAUSED_MANUAL);
    assert.match(recovery.state.pauseReason, /Reviewer PASS cannot replace/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M18 — failure fingerprint survives restart', () => {
  const dir = createTempDir('m18-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    state = {
      ...state,
      lastFailureFingerprint: 'FP_692c8163f412',
      pendingFailureFingerprint: 'FP_692c8163f412'
    };
    kernelA.persistState(state);

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.equal(loaded.lastFailureFingerprint, 'FP_692c8163f412');
    assert.equal(loaded.pendingFailureFingerprint, 'FP_692c8163f412');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M19 — attempt count survives restart', () => {
  const dir = createTempDir('m19-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    state = {
      ...state,
      attempt: 4,
      runAttempts: { implementation: 1, repair: 2, review: 1, escalation: 0, targetedRepair: 0 },
      lifetimeAttempts: { implementation: 5, repair: 8, review: 3, escalation: 2, targetedRepair: 1 }
    };
    kernelA.persistState(state);

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.equal(loaded.attempt, 4);
    assert.equal(loaded.runAttempts.repair, 2);
    assert.equal(loaded.lifetimeAttempts.repair, 8);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M20 — Astra cooldown survives restart', () => {
  const dir = createTempDir('m20-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    const future = new Date(Date.now() + 600000).toISOString();
    state = recordProviderCooldown(state, 'codex-astra', future);
    kernelA.persistState(state);

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.ok(loaded.providerCooldowns['codex-astra']);
    assert.equal(loaded.providerCooldowns['codex-astra'].until, future);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M21 — Gemini cooldown survives restart', () => {
  const dir = createTempDir('m21-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    const future = new Date(Date.now() + 300000).toISOString();
    state = recordProviderCooldown(state, 'antigravity-gemini-3.8-flash-high', future);
    kernelA.persistState(state);

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.ok(loaded.providerCooldowns['antigravity-gemini-3.8-flash-high']);
    assert.equal(loaded.providerCooldowns['antigravity-gemini-3.8-flash-high'].until, future);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M22 — accepted checkpoint survives restart', () => {
  const dir = createTempDir('m22-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    const commit = '3442cd939994db63967c699f7a89f5a7b2e7bef5';
    state = {
      ...state,
      lastSuccessfulCheckpoint: commit,
      acceptedHead: commit
    };
    kernelA.persistState(state);
    kernelA.recordCheckpoint({
      milestone: 'TRACE-016A',
      acceptedHead: commit,
      sequence: 12
    });

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.equal(loaded.lastSuccessfulCheckpoint, commit);
    assert.equal(loaded.acceptedHead, commit);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M23 — unexpected Git HEAD change causes SAFE_PAUSED / FAILED_SAFE', async () => {
  const dir = createTempDir('m23-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernel.loadState({ initialize: true });
    state = {
      ...state,
      acceptedHead: '1111111111111111111111111111111111111111'
    };
    kernel.persistState(state);

    // Mock runner returning a different Git HEAD
    const recovery = await kernel.recover({
      runner: async (cmd) => {
        if (cmd.args?.includes('HEAD')) {
          return { ok: true, stdout: '2222222222222222222222222222222222222222\n', stderr: '', exitCode: 0 };
        }
        return { ok: true, stdout: '', stderr: '', exitCode: 0 };
      }
    });

    assert.equal(recovery.state.status, AutopilotState.PAUSED_MANUAL);
    assert.match(recovery.summary.blockingReason, /Git HEAD mismatch/u);
    assert.equal(recovery.summary.resumeEligibility.eligible, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M24 — dirty unexpected repository causes SAFE_PAUSED / FAILED_SAFE', async () => {
  const dir = createTempDir('m24-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernel.loadState({ initialize: true });
    kernel.persistState(state);

    // Mock runner returning dirty git status with unowned files
    const recovery = await kernel.recover({
      allowDirty: false,
      runner: async (cmd) => {
        if (cmd.args?.includes('status')) {
          return { ok: true, stdout: ' M src/unowned-mutation.js\n', stderr: '', exitCode: 0 };
        }
        if (cmd.args?.includes('HEAD')) {
          return { ok: true, stdout: '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n', stderr: '', exitCode: 0 };
        }
        return { ok: true, stdout: '', stderr: '', exitCode: 0 };
      }
    });

    assert.equal(recovery.state.status, AutopilotState.PAUSED_MANUAL);
    assert.match(recovery.summary.blockingReason, /unexpected dirty paths/u);
    assert.equal(recovery.summary.resumeEligibility.eligible, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M25 — routing decision survives restart', () => {
  const dir = createTempDir('m25-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    state = {
      ...state,
      selectedExecutionProfile: 'codex-astra',
      selectedRuntime: 'codex-acp',
      selectedProviderHost: 'codex',
      selectedProvider: 'codex'
    };
    kernelA.persistState(state);

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.equal(loaded.selectedExecutionProfile, 'codex-astra');
    assert.equal(loaded.selectedRuntime, 'codex-acp');
    assert.equal(loaded.selectedProviderHost, 'codex');
    assert.equal(loaded.selectedProvider, 'codex');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M26 — journal/state contain no PII/auth secrets', () => {
  const dir = createTempDir('m26-');
  try {
    const journalPath = join(dir, 'journal.jsonl');
    const journal = new EventJournal(journalPath);
    journal.append({
      eventType: 'AUTH_TEST',
      reason: 'User test@example.com logged in with sk-1234567890abcdef1234567890 and ghp_abcdefghijklmnopqr123456',
      details: {
        apiKey: 'secret_value',
        email: 'dev@corp.com',
        token: 'bearer token_val'
      }
    });

    const content = readFileSync(journalPath, 'utf8');
    assert.equal(content.includes('test@example.com'), false);
    assert.equal(content.includes('dev@corp.com'), false);
    assert.equal(content.includes('sk-1234567890abcdef1234567890'), false);
    assert.equal(content.includes('ghp_abcdefghijklmnopqr123456'), false);
    assert.equal(content.includes('secret_value'), false);
    assert.ok(content.includes('[REDACTED]'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M27 — abort state survives restart', () => {
  const dir = createTempDir('m27-');
  try {
    const kernelA = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernelA.loadState({ initialize: true });
    state = {
      ...state,
      status: AutopilotState.PAUSED_MANUAL,
      pauseReason: 'User requested abort'
    };
    kernelA.persistState(state);

    const kernelB = new FileMemoryKernel({ memoryDirectory: dir });
    const loaded = kernelB.loadState();
    assert.equal(loaded.status, AutopilotState.PAUSED_MANUAL);
    assert.equal(loaded.pauseReason, 'User requested abort');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('M28 — recovery is deterministic when run twice against identical storage', async () => {
  const dir = createTempDir('m28-');
  try {
    const kernel = new FileMemoryKernel({ memoryDirectory: dir });
    let state = kernel.loadState({ initialize: true });
    state = kernel.persistState(state, {
      event: { eventType: EventTypes.AUTOPILOT_STARTED }
    });

    const mockRunner = async () => ({ ok: true, stdout: '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n', stderr: '', exitCode: 0 });

    const run1 = await kernel.recover({ runner: mockRunner });
    const run2 = await kernel.recover({ runner: mockRunner });

    assert.equal(run1.decision, run2.decision);
    assert.equal(run1.summary.currentMilestone, run2.summary.currentMilestone);
    assert.equal(run1.summary.status, run2.summary.status);
    assert.equal(run1.summary.repoHead, run2.summary.repoHead);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function getMockProviders(overrides = {}) {
  return {
    profiles: {
      'codex-primary': {
        profile: 'codex-primary',
        host: 'codex',
        available: true,
        model: 'gpt-5.6-sol',
        ...(overrides['codex-primary'] || {})
      },
      'codex-astra': {
        profile: 'codex-astra',
        host: 'codex',
        available: true,
        model: 'gpt-6-astra',
        ...(overrides['codex-astra'] || {})
      },
      'antigravity-gemini-3.8-flash-high': {
        profile: 'antigravity-gemini-3.8-flash-high',
        host: 'antigravity',
        available: true,
        model: 'gemini-3.8-flash-high',
        ...(overrides['antigravity-gemini-3.8-flash-high'] || {})
      },
      'antigravity-opus': {
        profile: 'antigravity-opus',
        host: 'antigravity',
        available: true,
        model: 'claude-opus',
        ...(overrides['antigravity-opus'] || {})
      }
    }
  };
}

test('M29 — RUNTIME-004 Sol routing remains unchanged', () => {
  const providers = getMockProviders();
  const decision = selectProfileForRole({
    role: ExecutionRole.IMPLEMENTER,
    providers,
    state: createInitialState(),
    taskComplexity: 'normal'
  });
  assert.equal(decision.profile, 'codex-primary');
  assert.equal(decision.host, 'codex');
});

test('M30 — RUNTIME-004A Astra routing remains unchanged', () => {
  const providers = getMockProviders();
  let state = createInitialState();
  const future = new Date(Date.now() + 300000).toISOString();
  state = recordProviderCooldown(state, 'codex-primary', future);

  const decision = selectProfileForRole({
    role: ExecutionRole.REPAIRER,
    providers,
    state,
    solRepairFailed: true
  });
  assert.equal(decision.profile, 'codex-astra');
  assert.equal(decision.host, 'codex');
});

test('M31 — Gemini reviewer routing remains unchanged', () => {
  const providers = getMockProviders();
  const decision = selectProfileForRole({
    role: ExecutionRole.REVIEWER,
    providers,
    state: createInitialState()
  });
  assert.equal(decision.profile, 'antigravity-gemini-3.8-flash-high');
  assert.equal(decision.host, 'antigravity');
});

test('M32 — Opus remains last-resort and no inference occurs', () => {
  const config = loadConfig();
  const profile = config.executionProfiles['antigravity-opus'];
  assert.ok(profile);
  assert.equal(profile.escalationOnly, true);
  assert.equal(profile.host, 'antigravity');
});

test('M33 — canonical TRACE roadmap remains untouched', () => {
  const canonicalPath = join(process.cwd(), 'docs', 'TRACE-000-100-CANONICAL.md');
  assert.ok(existsSync(canonicalPath));
  const content = readFileSync(canonicalPath, 'utf8');
  assert.ok(content.includes('TRACE-016A'));
  assert.ok(content.includes('TRACE-016B'));
  assert.ok(content.includes('TRACE-100'));
});

test('M34 — TRACE-016B remains NOT IMPLEMENTED', () => {
  const canonicalPath = join(process.cwd(), 'docs', 'TRACE-000-100-CANONICAL.md');
  const content = readFileSync(canonicalPath, 'utf8');
  assert.ok(content.includes('**TRACE-016B:** `DESIGNED` (Not Implemented)'));
});

test('M35 — all memory paths stay inside ignored Autopilot runtime storage', () => {
  const kernel = new FileMemoryKernel({ repositoryRoot: process.cwd() });
  const memoryDir = kernel.memoryDirectory.replaceAll('\\', '/');
  assert.ok(memoryDir.includes('.trace-autopilot/memory'));
  assert.ok(kernel.statePath.replaceAll('\\', '/').includes('.trace-autopilot/memory/state.json'));
  assert.ok(kernel.journalPath.replaceAll('\\', '/').includes('.trace-autopilot/memory/journal.jsonl'));
  assert.ok(kernel.checkpointsDirectory.replaceAll('\\', '/').includes('.trace-autopilot/memory/checkpoints'));
  assert.ok(kernel.recoveryDirectory.replaceAll('\\', '/').includes('.trace-autopilot/memory/recovery'));
});
