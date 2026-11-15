import { isAbsolute, relative, resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { ExecutionRole } from './execution-contract.mjs';

const FORBIDDEN_COMMAND_PATTERNS = [
  /\bpush\b/iu,
  /\breset\s+--hard\b/iu,
  /\bclean\s+-[a-z]*f/iu,
  /\bbranch\s+-[a-z]*D/iu,
  /\b(gemini|google|anthropic|openai)_api_key\b/iu
];

export function assertWorkspaceContainment(targetPath, repositoryRoot) {
  const absoluteTarget = isAbsolute(targetPath) ? resolve(targetPath) : resolve(repositoryRoot, targetPath);
  const rel = relative(repositoryRoot, absoluteTarget);
  if (rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(rel)) {
    throw new AutopilotError('ERR_AUTOPILOT_PERMISSION_DENIED', `Path escapes repository boundary: ${targetPath}`);
  }
  return absoluteTarget;
}

export function assertCommandSafe(commandStringOrArgs) {
  const text = Array.isArray(commandStringOrArgs) ? commandStringOrArgs.join(' ') : String(commandStringOrArgs);
  for (const pattern of FORBIDDEN_COMMAND_PATTERNS) {
    if (pattern.test(text)) {
      throw new AutopilotError('ERR_AUTOPILOT_PERMISSION_DENIED', `Disallowed command pattern detected: ${pattern}`);
    }
  }
  return true;
}

export function getOperationPolicy(role, overrides = {}) {
  switch (role) {
    case ExecutionRole.IMPLEMENTER:
    case ExecutionRole.REPAIRER:
      return Object.freeze({
        sandboxMode: 'workspace-write',
        allowsFileMutation: true,
        requiresReview: true,
        ...overrides
      });
    case ExecutionRole.REVIEWER:
      return Object.freeze({
        sandboxMode: 'read-only',
        allowsFileMutation: false,
        requiresReview: false,
        ...overrides
      });
    case ExecutionRole.ESCALATION:
      return Object.freeze({
        sandboxMode: overrides.allowsFileMutation ? 'workspace-write' : 'read-only',
        allowsFileMutation: Boolean(overrides.allowsFileMutation),
        requiresReview: false,
        ...overrides
      });
    default:
      throw new AutopilotError('ERR_AUTOPILOT_PERMISSION_DENIED', `Unknown role for operation policy: ${role}`);
  }
}
