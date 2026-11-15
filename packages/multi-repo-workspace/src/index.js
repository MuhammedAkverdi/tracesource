export { PILOT_ERROR_CODES, PilotWorkspaceError } from './errors.js';
export { canonicalJson, sha256, scanPortableEvidence, safeRelativePath, canonicalPhysicalPath, canonicalPhysicalKey } from './canonical.js';
export { proveRepositoryAuthority, assertRepositoryUnchanged, assertAllRepositoriesUnchanged, validateRepositoriesNoOverlap } from './git-authority.js';
export {
  PILOT_WORKSPACE_VERSION,
  PILOT_ROLES,
  validateWorkspaceConfig,
  loadWorkspaceConfig,
  preflightWorkspace,
  analyzeMultiRepoWorkspace,
  verifyMultiRepoWorkspaceResult,
  runMultiRepoWorkspaceContract
} from './workspace.js';
export { analyzeDotnetPilotEvidence, verifyDotnetPilotEvidence } from './dotnet-evidence.js';
export { analyzeJavaScriptHttpEvidence, verifyJavaScriptHttpEvidence, verifyTraceIdProvenance } from './javascript-http-evidence.js';
export { runCrossRepoOpenApiBridge, verifyCompletePilotEnvelope } from './contract-bridge.js';
export { disposeSharedPilotCsharpWorker } from '../pilot-csharp/worker.js';
export { createLocalWorktreeSnapshot, assertLocalWorktreeSnapshot, resolveLocalSource } from './local-worktree-snapshot.js';
export { loadLocalWorkspaceConfig, validateLocalWorkspaceConfig } from './local-worktree-config.js';
export { CHILD_FAILURE_CODES, normalizeChildFailure, sanitizeDiagnosticText } from './child-failure.js';
export { getLocalSnapshotTraversalCount } from './local-worktree-snapshot.js';
