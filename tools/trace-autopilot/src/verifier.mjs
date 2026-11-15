import { existsSync } from 'node:fs';
import { appendRunEvent, createRunLayout } from './logger.mjs';
import { classifyProcessFailure } from './classification.mjs';
import { AutopilotError } from './errors.mjs';
import { runProcess } from './process-runner.mjs';
import { runIsolatedCandidateVerification } from './isolated-verifier.mjs';
import { computeFailureFingerprint } from './failure-fingerprint.mjs';

export class DeterministicVerifier {
  constructor(config, { runner = runProcess, createLayout = createRunLayout } = {}) {
    this.config = config;
    this.runner = runner;
    this.createLayout = createLayout;
  }

  async verify(options = {}) {
    if (!existsSync(this.config.paths.verifierEntrypoint)) {
      throw new AutopilotError('ERR_AUTOPILOT_VERIFIER_MISSING', 'Canonical verifier entrypoint does not exist.');
    }

    const {
      baselineHead,
      candidateFiles = [],
      runId = 'direct',
      isolated = this.config.verification?.isolatedWorktree ?? true
    } = options;

    if (isolated && baselineHead && candidateFiles.length > 0) {
      return runIsolatedCandidateVerification({
        config: this.config,
        baselineHead,
        candidateFiles,
        runId,
        runner: this.runner,
        createLayout: this.createLayout
      });
    }

    const layout = this.createLayout(this.config.paths.stateDirectory, 'verification');
    appendRunEvent(layout, 'INFO', 'verification.started', {
      executable: this.config.verifier.executable,
      args: this.config.verifier.args
    });
    const result = await this.runner({
      executable: this.config.verifier.executable,
      args: this.config.verifier.args,
      cwd: this.config.repositoryRoot,
      timeoutMs: this.config.verifier.timeoutMs,
      stdoutPath: layout.stdoutPath,
      stderrPath: layout.stderrPath
    });
    const classification = result.ok ? null : classifyProcessFailure(result, { verification: true });
    const evidence = {
      runId: layout.runId,
      command: { executable: result.executable, args: result.args },
      startedAt: result.startedAt,
      endedAt: result.endedAt,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      stdoutPath: layout.stdoutPath,
      stderrPath: layout.stderrPath,
      status: result.ok ? 'PASS' : 'FAIL',
      classification
    };

    if (!result.ok) {
      evidence.failureFingerprint = computeFailureFingerprint(evidence);
    }

    appendRunEvent(layout, result.ok ? 'INFO' : 'ERROR', 'verification.completed', evidence);
    return evidence;
  }
}
