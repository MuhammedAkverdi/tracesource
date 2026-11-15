import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Normalizes error text by stripping variable elements (timestamps, durations, paths, UUIDs, hashes, PIDs).
 */
export function normalizeFailureText(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText
    // Remove Windows and Unix absolute paths
    .replace(/[A-Za-z]:\\[^ \r\n\t"']+/gu, '<PATH>')
    .replace(/(?:\/[a-zA-Z0-9_.-]+){2,}/gu, '<PATH>')
    // Remove ISO timestamps
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/gu, '<TIMESTAMP>')
    // Remove durations like (123.45ms) or duration_ms 123
    .replace(/\(?\b\d+(?:\.\d+)?ms\b\)?/gu, '<DURATION>')
    .replace(/duration_ms\s+\d+(?:\.\d+)?/gu, 'duration_ms <DURATION>')
    // Remove Git SHA hashes (40 or 7-8 char hex strings)
    .replace(/\b[0-9a-f]{40}\b/gu, '<HASH>')
    // Remove temporary directory suffixes (e.g. jiv-XXXXXX, test-XXXX)
    .replace(/\b(?:jiv|fixture|temp|tmp)-[a-zA-Z0-9_-]+\b/giu, '<TEMP_DIR>')
    // Remove PIDs and port numbers
    .replace(/\bPID\s+\d+\b/giu, 'PID <PID>')
    .replace(/\b(?:127\.0\.0\.1|localhost):\d{4,5}\b/gu, '<HOST:PORT>')
    // Collapse excess whitespace
    .replace(/[ \t]+/gu, ' ')
    .trim();
}

/**
 * Extracts normalized failure components from verifier stdout and stderr.
 */
export function extractFailureComponents(stdout = '', stderr = '') {
  const combined = `${stdout}\n${stderr}`;

  // 1. Extract failing step from powershell run-all-tests.ps1 output
  let failingStep = 'UNKNOWN_STEP';
  const stepMatch = stderr.match(/Run-Step\s*:\s*Step failed with exit code \d+:\s*([^\r\n]+)/iu)
    || stdout.match(/Run-Step\s*:\s*Step failed with exit code \d+:\s*([^\r\n]+)/iu);
  if (stepMatch) {
    failingStep = stepMatch[1].trim();
  } else {
    // Fallback: look for the last "Running: <step>" line
    const runningMatches = [...stdout.matchAll(/Running:\s*([^\r\n]+)/giu)];
    if (runningMatches.length > 0) {
      failingStep = runningMatches[runningMatches.length - 1][1].trim();
    }
  }

  // 2. Extract canonical error code
  let errorCode = null;
  if (/NO_INSPECTOR_VIEW/u.test(combined)) {
    errorCode = 'ERR_NO_INSPECTOR_VIEW';
  } else if (/Expected exactly one registered TRACE panel/u.test(combined)) {
    errorCode = 'ERR_NATIVE_DEVTOOLS_PANEL_KEY';
  } else if (/Repository is dirty\. Cannot generate CONFIRMED Java index/iu.test(combined)) {
    errorCode = 'ERR_JAVA_INDEX_DIRTY';
  } else {
    const traceCodeMatch = combined.match(/\[(ERR_TRACE_[A-Z0-9_]+)\]/u)
      || combined.match(/\b(ERR_TRACE_[A-Z0-9_]+)\b/u);
    if (traceCodeMatch) {
      errorCode = traceCodeMatch[1];
    } else {
      const genericCodeMatch = combined.match(/\b(ERR_[A-Z0-9_]+)\b/u);
      if (genericCodeMatch) {
        errorCode = genericCodeMatch[1];
      } else if (/Process from config\.webServer was not able to start/iu.test(combined)) {
        errorCode = 'ERR_PLAYWRIGHT_WEBSERVER_START';
      } else if (/System\.UnauthorizedAccessException/iu.test(combined)) {
        errorCode = 'ERR_UNAUTHORIZED_ACCESS';
      }
    }
  }

  // 3. Extract root error message and deepest detail
  let rootError = '';
  if (/NO_INSPECTOR_VIEW/u.test(combined)) {
    rootError = 'Expected exactly one registered TRACE panel. Observed: NO_INSPECTOR_VIEW';
  } else if (/Repository is dirty\. Cannot generate CONFIRMED Java index/iu.test(combined)) {
    rootError = 'Repository is dirty. Cannot generate CONFIRMED Java index.';
  } else if (/\[ERR_TRACE_REPOSITORY_DIRTY\] TRACE artifact generation failed closed/iu.test(combined)) {
    rootError = '[ERR_TRACE_REPOSITORY_DIRTY] TRACE artifact generation failed closed.';
  } else {
    const candidateLines = combined
      .split(/\r?\n/u)
      .map((l) => l.trim())
      .filter((l) => l &&
        !l.startsWith('At ') &&
        !l.startsWith('+ ') &&
        !l.startsWith('CategoryInfo') &&
        !l.startsWith('FullyQualifiedErrorId') &&
        !l.startsWith('Run-Step :') &&
        !l.startsWith('✔') &&
        !l.startsWith('ℹ') &&
        !l.startsWith('Running:') &&
        !l.startsWith('OpenJDK') &&
        !l.startsWith('WARNING:')
      )
      .filter((l) => /\b(?:Error|Exception)\b|\[ERR_/iu.test(l));
    rootError = candidateLines.length > 0 ? candidateLines[candidateLines.length - 1] : '';
  }

  return {
    failingStep,
    errorCode: errorCode || 'UNKNOWN_ERROR',
    deepestError: normalizeFailureText(rootError)
  };
}

/**
 * Computes a normalized deterministic failure fingerprint from verifier evidence.
 */
export function computeFailureFingerprint(verifierEvidence) {
  if (!verifierEvidence || verifierEvidence.status === 'PASS') {
    return null;
  }

  let stdout = '';
  let stderr = '';

  if (verifierEvidence.stdoutPath && existsSync(verifierEvidence.stdoutPath)) {
    try {
      stdout = readFileSync(verifierEvidence.stdoutPath, 'utf8');
    } catch {
      // Ignore read errors
    }
  } else if (verifierEvidence.stdout) {
    stdout = verifierEvidence.stdout;
  }

  if (verifierEvidence.stderrPath && existsSync(verifierEvidence.stderrPath)) {
    try {
      stderr = readFileSync(verifierEvidence.stderrPath, 'utf8');
    } catch {
      // Ignore read errors
    }
  } else if (verifierEvidence.stderr) {
    stderr = verifierEvidence.stderr;
  }

  const exitCode = typeof verifierEvidence.exitCode === 'number' ? verifierEvidence.exitCode : 1;
  const { failingStep, errorCode, deepestError } = extractFailureComponents(stdout, stderr);

  const canonicalString = [
    `step:${failingStep}`,
    `code:${errorCode}`,
    `exit:${exitCode}`,
    `detail:${deepestError}`
  ].join('||');

  const fingerprint = createHash('sha256').update(canonicalString, 'utf8').digest('hex');
  const summary = `${failingStep} [${errorCode}] (exit ${exitCode})`;

  return {
    fingerprint,
    summary,
    failingStep,
    errorCode,
    exitCode,
    deepestError,
    canonicalString
  };
}
