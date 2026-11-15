export class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CliError';
    this.code = code;
  }
}

export { traceInit } from './init.js';
export { traceValidate } from './validate.js';
export { traceGenerate } from './generate.js';
export { traceAnalyze } from './analyze.js';
export {
  tracePilot,
  runOfflinePreflight,
  verifyEnterprisePilotEvaluation,
  buildEnterprisePilotEvaluation,
  EnterprisePilotEvaluationError,
  ENTERPRISE_PILOT_EVALUATION_ERROR_CODES
} from './pilot.js';
