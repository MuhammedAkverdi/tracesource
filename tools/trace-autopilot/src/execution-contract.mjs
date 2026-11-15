import { AutopilotError } from './errors.mjs';

export const ExecutionRole = Object.freeze({
  PLANNER: 'PLANNER',
  IMPLEMENTER: 'IMPLEMENTER',
  REVIEWER: 'REVIEWER',
  REPAIRER: 'REPAIRER',
  ESCALATION: 'ESCALATION'
});

export const TerminalStatus = Object.freeze({
  SUCCESS: 'SUCCESS',
  FAILURE: 'FAILURE',
  ERROR: 'ERROR',
  TIMED_OUT: 'TIMED_OUT',
  REJECTED: 'REJECTED'
});

export function validateExecutionRequest(request) {
  if (!request || typeof request !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', 'Execution request must be an object.');
  }
  const requiredStrings = ['runId', 'milestone', 'providerHost', 'executionProfile', 'workingDirectory', 'prompt'];
  for (const field of requiredStrings) {
    if (typeof request[field] !== 'string' || request[field].trim() === '') {
      throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', `Execution request field ${field} must be a non-empty string.`);
    }
  }
  if (!Object.values(ExecutionRole).includes(request.role)) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', `Invalid execution role: ${request.role}`);
  }
  if (!['codex', 'antigravity'].includes(request.providerHost)) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', `Unknown provider host: ${request.providerHost}`);
  }
  if (!Number.isInteger(request.timeoutMs) || request.timeoutMs <= 0) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', 'timeoutMs must be a positive integer.');
  }
  if (!Number.isInteger(request.attempt) || request.attempt < 0) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', 'attempt must be a non-negative integer.');
  }
  if (!request.operationPolicy || typeof request.operationPolicy !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', 'operationPolicy must be an object.');
  }
  if (typeof request.operationPolicy.allowsFileMutation !== 'boolean') {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', 'operationPolicy.allowsFileMutation must be boolean.');
  }
  if (request.role === ExecutionRole.REVIEWER && (request.operationPolicy.allowsFileMutation !== false || (request.operationPolicy.sandboxMode !== undefined && request.operationPolicy.sandboxMode !== 'read-only'))) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', 'Reviewer operations require strict read-only policy.');
  }
  if (request.role === ExecutionRole.PLANNER && (request.operationPolicy.allowsFileMutation !== false || request.operationPolicy.sandboxMode !== 'read-only')) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_REQUEST', 'Planner operations require strict read-only policy.');
  }
  return request;
}

export function validateExecutionResponse(response) {
  if (!response || typeof response !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_RESPONSE', 'Execution response must be an object.');
  }
  if (typeof response.runId !== 'string' || response.runId.trim() === '') {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_RESPONSE', 'runId must be a non-empty string.');
  }
  if (!Object.values(TerminalStatus).includes(response.terminalStatus)) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_RESPONSE', `Invalid terminal status: ${response.terminalStatus}`);
  }
  if (response.exitCode !== null && !Number.isInteger(response.exitCode)) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_RESPONSE', 'exitCode must be an integer or null.');
  }
  if (typeof response.durationMs !== 'number' || response.durationMs < 0) {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_RESPONSE', 'durationMs must be a non-negative number.');
  }
  if (typeof response.fileMutationExpected !== 'boolean') {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_RESPONSE', 'fileMutationExpected must be boolean.');
  }
  if (typeof response.inferenceInvoked !== 'boolean') {
    throw new AutopilotError('ERR_AUTOPILOT_EXECUTION_RESPONSE', 'inferenceInvoked must be boolean.');
  }
  return response;
}
