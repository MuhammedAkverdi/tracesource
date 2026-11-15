import { AutopilotError } from './errors.mjs';

export function extractStructuredResult(rawOutput) {
  if (!rawOutput || typeof rawOutput !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Raw output must be a non-empty string.');
  }
  const trimmed = rawOutput.trim();

  // 1. Direct JSON parse attempt
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through to regex extraction
    }
  }

  // 2. Extract from ```json ... ``` block
  const codeBlockMatch = /```(?:json)?\s*([\s\S]*?)\s*```/iu.exec(trimmed);
  if (codeBlockMatch) {
    try {
      return JSON.parse(codeBlockMatch[1].trim());
    } catch {
      // Fall through
    }
  }

  // 3. Extract outermost balanced curly braces
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    } catch {
      // Fall through
    }
  }

  throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Failed to extract valid JSON structured result from agent output.');
}

export function validateImplementerResult(data) {
  if (!data || typeof data !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Implementer result must be an object.');
  }
  if (!['COMPLETED', 'BLOCKED', 'FAILED'].includes(data.status)) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', `Implementer status invalid: ${data.status}`);
  }
  if (typeof data.summary !== 'string' || data.summary.trim() === '') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Implementer summary must be a non-empty string.');
  }
  if (!Array.isArray(data.filesChanged) || data.filesChanged.some((f) => typeof f !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Implementer filesChanged must be an array of strings.');
  }
  if (!Array.isArray(data.claimedAcceptanceCriteria) || data.claimedAcceptanceCriteria.some((c) => typeof c !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Implementer claimedAcceptanceCriteria must be an array of strings.');
  }
  if (typeof data.needsReview !== 'boolean') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Implementer needsReview must be a boolean.');
  }
  if (data.testsRun !== undefined && (!Array.isArray(data.testsRun) || data.testsRun.some((t) => typeof t !== 'string'))) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Implementer testsRun must be an array of strings.');
  }
  if (data.blockers !== undefined && (!Array.isArray(data.blockers) || data.blockers.some((b) => typeof b !== 'string'))) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Implementer blockers must be an array of strings.');
  }
  return data;
}

export function validateReviewerResult(data) {
  if (!data || typeof data !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Reviewer result must be an object.');
  }
  if (!['PASS', 'REPAIR_REQUIRED', 'BLOCKED'].includes(data.verdict)) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', `Reviewer verdict invalid: ${data.verdict}`);
  }
  if (!Array.isArray(data.findings) || data.findings.some((f) => typeof f !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Reviewer findings must be an array of strings.');
  }
  if (!Array.isArray(data.acceptanceCriteriaAssessment)) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Reviewer acceptanceCriteriaAssessment must be an array.');
  }
  for (const item of data.acceptanceCriteriaAssessment) {
    if (!item || typeof item !== 'object' || typeof item.criterion !== 'string' || typeof item.satisfied !== 'boolean') {
      throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Each acceptanceCriteriaAssessment entry must have criterion (string) and satisfied (boolean).');
    }
    if (item.evidence !== undefined && item.evidence !== null && typeof item.evidence !== 'string') {
      throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'acceptanceCriteriaAssessment evidence must be a string or null.');
    }
  }
  if (!Array.isArray(data.unsafeChanges) || data.unsafeChanges.some((u) => typeof u !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Reviewer unsafeChanges must be an array of strings.');
  }
  if (!Array.isArray(data.recommendedRepairs) || data.recommendedRepairs.some((r) => typeof r !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Reviewer recommendedRepairs must be an array of strings.');
  }
  return data;
}

export function validateOpusDiagnosisResult(data) {
  if (!data || typeof data !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'Opus diagnosis result must be an object.');
  }
  const validClassifications = [
    'IMPLEMENTATION_DEFECT',
    'INFRASTRUCTURE_CONFLICT',
    'ENVIRONMENTAL_BLOCKER',
    'SCOPE_CREEP',
    'TEST_DEFECT',
    'OTHER'
  ];
  if (!validClassifications.includes(data.rootCauseClassification)) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', `Invalid rootCauseClassification: ${data.rootCauseClassification}`);
  }
  if (typeof data.rootCause !== 'string' || data.rootCause.trim().length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'rootCause must be a non-empty string.');
  }
  if (!Array.isArray(data.evidence) || data.evidence.some((e) => typeof e !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'evidence must be an array of strings.');
  }
  if (!Array.isArray(data.recommendedRepairPaths) || data.recommendedRepairPaths.some((p) => typeof p !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'recommendedRepairPaths must be an array of strings.');
  }
  if (!Array.isArray(data.pathsToProtect) || data.pathsToProtect.some((p) => typeof p !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'pathsToProtect must be an array of strings.');
  }
  if (typeof data.repairStrategy !== 'string' || data.repairStrategy.trim().length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'repairStrategy must be a non-empty string.');
  }
  if (typeof data.confidence !== 'number' || Number.isNaN(data.confidence) || data.confidence < 0 || data.confidence > 1) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'confidence must be a number between 0 and 1.');
  }
  if (typeof data.requiresHuman !== 'boolean') {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_AGENT_OUTPUT', 'requiresHuman must be a boolean.');
  }
  return data;
}
