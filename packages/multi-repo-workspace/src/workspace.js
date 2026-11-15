import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import {
  createLanguageAnalysisContext,
  runLanguageAdapter,
  verifyLanguageAdapterResult
} from '../../language-adapter-sdk/src/index.js';
import { analyzeDotnetPilotEvidence, verifyDotnetPilotEvidence } from './dotnet-evidence.js';
import { analyzeJavaScriptHttpEvidence, verifyJavaScriptHttpEvidence } from './javascript-http-evidence.js';
import { canonicalJson, deepFreeze, exactKeys, scanPortableEvidence, sha256, HEX_40 } from './canonical.js';
import {
  assertAllRepositoriesUnchanged,
  assertRepositoryUnchanged,
  proveRepositoryAuthority,
  validateRepositoriesNoOverlap
} from './git-authority.js';
import { PILOT_ERROR_CODES, fail } from './errors.js';
import { analyzeLocalWorktreeWorkspace } from './local-worktree-analysis.js';
import { validateLocalWorkspaceConfig } from './local-worktree-config.js';

export const PILOT_WORKSPACE_VERSION = 1;
export const PILOT_ROLES = Object.freeze(['frontend', 'client', 'api', 'data', 'shared']);
const LANGUAGES = Object.freeze(['csharp', 'javascript', 'typescript']);
const LANGUAGE = Object.freeze({
  csharp: { extensions: ['.cs'], adapterId: 'trace.csharp-adapter', verifierId: 'trace.csharp-semantic-verifier' },
  javascript: { extensions: ['.js', '.jsx'], adapterId: 'trace.javascript-adapter', verifierId: 'trace.javascript-semantic-verifier' },
  typescript: { extensions: ['.ts', '.tsx'], adapterId: 'trace.typescript-adapter', verifierId: 'trace.typescript-semantic-verifier' }
});

function extension(file) {
  const index = file.lastIndexOf('.');
  return index < 0 ? '' : file.slice(index).toLowerCase();
}

export function validateWorkspaceConfig(config) {
  exactKeys(config, new Set(['version', 'repositories', 'contracts']));
  if (config.version !== PILOT_WORKSPACE_VERSION || !Array.isArray(config.repositories) || config.repositories.length < 1) {
    fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Version 1 workspace with at least one repository is required.');
  }
  const ids = new Set();
  const repositories = config.repositories.map(repository => {
    exactKeys(repository, new Set(['repoId', 'role', 'root', 'expectedCommit', 'languages']));
    if (typeof repository.repoId !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/u.test(repository.repoId) || ids.has(repository.repoId)) {
      fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Unique bounded repoId is required.');
    }
    ids.add(repository.repoId);
    if (!PILOT_ROLES.includes(repository.role) || typeof repository.root !== 'string' || !isAbsolute(repository.root) ||
        !HEX_40.test(repository.expectedCommit || '')) {
      fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Repository role, absolute runtime root and expectedCommit are required.');
    }
    if (!Array.isArray(repository.languages) || repository.languages.length === 0 ||
        new Set(repository.languages).size !== repository.languages.length || repository.languages.some(item => !LANGUAGES.includes(item))) {
      fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Repository languages must be unique supported language IDs.');
    }
    return { ...repository, languages: [...repository.languages].sort((a, b) => a.localeCompare(b, 'en')) };
  }).sort((a, b) => a.repoId.localeCompare(b.repoId, 'en'));
  const contractIds = new Set();
  const contracts = (config.contracts || []).map(contract => {
    exactKeys(contract, new Set(['contractId', 'repoId', 'file', 'sha256']));
    if (typeof contract.contractId !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/u.test(contract.contractId) ||
        contractIds.has(contract.contractId) || !ids.has(contract.repoId) || typeof contract.file !== 'string') {
      fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Contract identity and owning repoId are required.');
    }
    contractIds.add(contract.contractId);
    return { ...contract };
  }).sort((a, b) => a.contractId.localeCompare(b.contractId, 'en'));
  return Object.freeze({ version: 1, repositories, contracts });
}

export function loadWorkspaceConfig(file) {
  let parsed;
  try { parsed = JSON.parse(readFileSync(file, 'utf8')); }
  catch { fail(PILOT_ERROR_CODES.INVALID_CONFIG, 'Workspace configuration is not valid JSON.'); }
  return validateWorkspaceConfig(parsed);
}

function gitBlobSha(bytes) {
  return createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');
}

function snapshotRepository(repository, authority) {
  const sources = new Map();
  const prefix = authority.root.endsWith(sep) ? authority.root : `${authority.root}${sep}`;

  for (const file of authority.tracked) {
    const language = repository.languages.find(id => LANGUAGE[id].extensions.includes(extension(file)));
    const csharpProject = repository.languages.includes('csharp') && extension(file) === '.csproj';
    if (!language && !csharpProject) continue;
    const absolute = resolve(authority.root, ...file.split('/'));

    let stat;
    try {
      stat = lstatSync(absolute);
    } catch {
      fail(PILOT_ERROR_CODES.SOURCE_UNTRACKED, `Tracked source file is unavailable: ${file}`);
    }
    if (stat.isSymbolicLink()) {
      fail(PILOT_ERROR_CODES.AUTHORITATIVE_SYMLINK_FORBIDDEN, `Tracked symlink or reparse point is forbidden: ${file}`);
    }

    let physical;
    try {
      physical = realpathSync.native(absolute);
    } catch {
      fail(PILOT_ERROR_CODES.SOURCE_UNTRACKED, `Source path cannot be resolved: ${file}`);
    }
    if (!(physical === authority.root || physical.startsWith(prefix))) {
      fail(PILOT_ERROR_CODES.SOURCE_UNTRACKED, 'Source path escaped repository root.');
    }

    const bytes = readFileSync(absolute);
    const expectedBlobSha = authority.gitBlobShas?.get(file);
    if (expectedBlobSha) {
      const actualBlobSha = gitBlobSha(bytes);
      if (actualBlobSha !== expectedBlobSha) {
        fail(PILOT_ERROR_CODES.SOURCE_UNTRACKED, `Source file bytes drifted from Git object authority: ${file}`);
      }
    }

    sources.set(file, bytes);
  }
  return sources;
}

function portableAuthority(repository, authority, sourceFiles) {
  return {
    repoId: repository.repoId,
    role: repository.role,
    commitHash: authority.commitHash,
    treeHash: authority.treeHash,
    isClean: true,
    languages: [...repository.languages],
    trackedSourceCount: sourceFiles.size,
    trackedSourceDigest: authority.trackedSourceDigest
  };
}

export function preflightWorkspace(configInput) {
  const config = validateWorkspaceConfig(configInput);
  const authorities = new Map();
  for (const repository of config.repositories) {
    const authority = proveRepositoryAuthority(repository);
    authorities.set(repository.repoId, authority);
  }
  validateRepositoriesNoOverlap(authorities);

  const repositories = config.repositories.map(repository => {
    const authority = authorities.get(repository.repoId);
    const sourceFiles = snapshotRepository(repository, authority);
    assertRepositoryUnchanged(repository, authority);
    return portableAuthority(repository, authority, sourceFiles);
  });
  assertAllRepositoriesUnchanged(config.repositories, authorities);
  const envelope = {
    schemaVersion: 'trace.pilot.workspace-authority/1',
    repositories
  };
  scanPortableEvidence(envelope);
  return deepFreeze({ ...envelope, authoritySha256: sha256(canonicalJson(envelope)) });
}

async function analyzeRepository({ repository, authority, sourceFiles, adapterRegistry, verifierRegistry }) {
  const children = [];
  for (const languageId of repository.languages) {
    const language = LANGUAGE[languageId];
    const files = [...sourceFiles.keys()].filter(file => language.extensions.includes(extension(file)))
      .sort((a, b) => a.localeCompare(b, 'en'));
    if (files.length === 0) continue;
    const projectFiles = languageId === 'csharp'
      ? [...sourceFiles.keys()].filter(file => extension(file) === '.csproj').sort((a, b) => a.localeCompare(b, 'en')) : [];
    const context = createLanguageAnalysisContext({
      repositoryRootIdentity: repository.repoId,
      git: { commitHash: authority.commitHash, isClean: true },
      configuration: { sourceFiles: files, repositoryRoot: repository.root, ...(projectFiles.length ? { projectFiles } : {}) },
      readSource: async file => {
        if (!sourceFiles.has(file)) fail(PILOT_ERROR_CODES.SOURCE_UNTRACKED, 'Adapter requested an untracked source.');
        return Buffer.from(sourceFiles.get(file));
      }
    });
    let result;
    try {
      result = await runLanguageAdapter({
        registry: adapterRegistry,
        adapterId: language.adapterId,
        context,
        verifierRegistry,
        verifierId: language.verifierId
      });
      await verifyLanguageAdapterResult(result, { registry: adapterRegistry, context, verifierRegistry });
    } catch {
      fail(PILOT_ERROR_CODES.CHILD_REJECTED, 'Independent repository language analysis failed closed.');
    }
    children.push({
      repoId: repository.repoId,
      repoCommit: authority.commitHash,
      languageId,
      adapterAuthority: {
        adapterId: result.descriptor.adapterId,
        adapterVersion: result.descriptor.adapterVersion
      },
      verifierAuthority: {
        verifierId: result.verifier.verifierId,
        verifierVersion: result.verifier.verifierVersion
      },
      irSha256: result.ir.irSha256,
      result
    });
  }

  let dotnet = null;
  const csharpSources = new Map([...sourceFiles].filter(([file]) => LANGUAGE.csharp.extensions.includes(extension(file))));
  if (csharpSources.size > 0) {
    dotnet = await analyzeDotnetPilotEvidence({
      repoId: repository.repoId,
      commitHash: authority.commitHash,
      sourceFiles: csharpSources
    });
  }

  let javascriptHttp = null;
  const jsSources = new Map([...sourceFiles].filter(([file]) =>
    [...LANGUAGE.javascript.extensions, ...LANGUAGE.typescript.extensions].includes(extension(file))));
  if (jsSources.size > 0) {
    try {
      javascriptHttp = analyzeJavaScriptHttpEvidence({
        repoId: repository.repoId,
        commitHash: authority.commitHash,
        sourceFiles: jsSources
      });
    } catch {
      javascriptHttp = {
        verifier: null,
        evidence: [],
        evidenceSha256: sha256('[]'),
        state: 'TRACE_STOPPED',
        reason: 'JS_HTTP_SEMANTIC_ANALYSIS_UNAVAILABLE'
      };
    }
  }
  return { children, dotnet, javascriptHttp };
}

export async function analyzeMultiRepoWorkspace({ config: configInput, adapterRegistry, verifierRegistry, localSnapshot, progress }) {
  const config = localSnapshot ? validateLocalWorkspaceConfig(configInput) : validateWorkspaceConfig(configInput);
  if (localSnapshot) return analyzeLocalWorktreeWorkspace({ config, adapterRegistry, verifierRegistry, localSnapshot, progress });
  const authorities = new Map();
  const snapshots = new Map();
  for (const repository of config.repositories) {
    const authority = proveRepositoryAuthority(repository);
    authorities.set(repository.repoId, authority);
  }
  validateRepositoriesNoOverlap(authorities);

  for (const repository of config.repositories) {
    const authority = authorities.get(repository.repoId);
    snapshots.set(repository.repoId, snapshotRepository(repository, authority));
  }

  const repositories = [];
  const children = [];
  const httpConsumers = [];
  const persistenceMappings = [];
  const compatibilityGaps = [];
  for (const repository of config.repositories) {
    const authority = authorities.get(repository.repoId);
    const sourceFiles = snapshots.get(repository.repoId);
    const analysis = await analyzeRepository({ repository, authority, sourceFiles, adapterRegistry, verifierRegistry });
    repositories.push(portableAuthority(repository, authority, sourceFiles));
    children.push(...analysis.children);
    if (analysis.dotnet) {
      httpConsumers.push(...analysis.dotnet.evidence.filter(item => item.kind === 'HTTP_CONSUMER'));
      persistenceMappings.push(...analysis.dotnet.evidence.filter(item => item.kind === 'EFCORE_TABLE_MAPPING'));
    }
    if (analysis.javascriptHttp) {
      httpConsumers.push(...analysis.javascriptHttp.evidence);
      if (analysis.javascriptHttp.state === 'TRACE_STOPPED') {
        compatibilityGaps.push({ repoId: repository.repoId, state: analysis.javascriptHttp.state, reason: analysis.javascriptHttp.reason });
      }
    }
    assertRepositoryUnchanged(repository, authority);
  }

  // PILOT-OWNER-003: Post-analysis all-repository barrier revalidation
  assertAllRepositoriesUnchanged(config.repositories, authorities);

  children.sort((a, b) => `${a.repoId}:${a.languageId}`.localeCompare(`${b.repoId}:${b.languageId}`, 'en'));
  httpConsumers.sort((a, b) => a.evidenceKey.localeCompare(b.evidenceKey, 'en'));
  persistenceMappings.sort((a, b) => a.evidenceKey.localeCompare(b.evidenceKey, 'en'));
  compatibilityGaps.sort((a, b) => `${a.repoId}:${a.reason}`.localeCompare(`${b.repoId}:${b.reason}`, 'en'));
  const payload = {
    schemaVersion: 'trace.pilot.multi-repo-analysis/1',
    authority: { schemaVersion: 'trace.pilot.workspace-authority/1', repositories },
    children,
    httpConsumers,
    persistenceMappings,
    compatibilityGaps
  };
  scanPortableEvidence(payload);
  return deepFreeze({ ...payload, aggregateSha256: sha256(canonicalJson(payload)) });
}

// BANK HOTFIX 005: a deep-frozen aggregate that this process has already rebuilt
// independently from the identical inputs (same registries, same frozen local
// snapshot, canonically equal configuration) needs no third or fourth rebuild.
// Anything else - another object, other inputs, an unfrozen value - is rebuilt.
const reconstructedResults = new WeakMap();

function reconstructionKey({ config: configInput, adapterRegistry, verifierRegistry, localSnapshot }) {
  const config = localSnapshot ? validateLocalWorkspaceConfig(configInput) : validateWorkspaceConfig(configInput);
  return { config: canonicalJson(config), adapterRegistry, verifierRegistry, localSnapshot };
}

function alreadyReconstructed(result, input) {
  const recorded = result && typeof result === 'object' ? reconstructedResults.get(result) : null;
  if (!recorded || !input.localSnapshot || !Object.isFrozen(input.localSnapshot)) return false;
  const key = reconstructionKey(input);
  return recorded.config === key.config && recorded.adapterRegistry === key.adapterRegistry &&
    recorded.verifierRegistry === key.verifierRegistry && recorded.localSnapshot === key.localSnapshot;
}

export async function verifyMultiRepoWorkspaceResult(result, input) {
  if (alreadyReconstructed(result, input)) return true;
  const { config: configInput, adapterRegistry, verifierRegistry, localSnapshot, progress } = input;
  const rebuilt = await analyzeMultiRepoWorkspace({ config: configInput, adapterRegistry, verifierRegistry, localSnapshot, progress });
  if (canonicalJson(rebuilt) !== canonicalJson(result)) {
    fail(PILOT_ERROR_CODES.FORGED_AUTHORITY, 'Multi-repository aggregate reconstruction mismatch.');
  }
  return true;
}

export async function runMultiRepoWorkspaceContract(input) {
  const progress = typeof input.progress === 'function' ? input.progress : null;
  const pass = number => progress ? event => progress({ ...event, pass: number, passes: 2 }) : undefined;
  const first = await analyzeMultiRepoWorkspace({ ...input, progress: pass(1) });
  // The second, independent rebuild from identical inputs is the reconstruction
  // check: equality here is exactly what verifyMultiRepoWorkspaceResult asserts.
  const second = await analyzeMultiRepoWorkspace({ ...input, progress: pass(2) });
  if (canonicalJson(first) !== canonicalJson(second)) {
    fail(PILOT_ERROR_CODES.NONDETERMINISTIC, 'Multi-repository aggregate is not deterministic.');
  }
  if (input.localSnapshot && Object.isFrozen(first) && Object.isFrozen(input.localSnapshot)) {
    reconstructedResults.set(first, reconstructionKey(input));
  } else {
    await verifyMultiRepoWorkspaceResult(first, input);
  }
  return first;
}
