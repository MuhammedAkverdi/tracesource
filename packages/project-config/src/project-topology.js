import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  discoverMavenBuildGraph,
  verifyMavenBuildGraph,
  MavenBuildGraphError,
  MAVEN_GRAPH_ERROR_CODES
} from './maven-build-graph.js';
import {
  discoverFrontendWorkspace,
  verifyFrontendWorkspace,
  FrontendWorkspaceError,
  FRONTEND_WORKSPACE_ERROR_CODES
} from './frontend-workspace.js';
import { loadConfig } from './index.js';

export const PROJECT_TOPOLOGY_ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'ERR_PROJECT_TOPOLOGY_INVALID_ARGUMENT',
  TOPOLOGY_INVALID: 'ERR_PROJECT_TOPOLOGY_INVALID',
  GIT_IDENTITY: 'ERR_PROJECT_TOPOLOGY_GIT_IDENTITY',
  REPOSITORY_DIRTY: 'ERR_PROJECT_TOPOLOGY_REPOSITORY_DIRTY',
  HEAD_CHANGED: 'ERR_PROJECT_TOPOLOGY_HEAD_CHANGED',
  COMMIT_MISMATCH: 'ERR_PROJECT_TOPOLOGY_COMMIT_MISMATCH',
  NODE_DUPLICATE: 'ERR_PROJECT_TOPOLOGY_NODE_DUPLICATE',
  NODE_MALFORMED: 'ERR_PROJECT_TOPOLOGY_NODE_MALFORMED',
  NODE_PATH_ESCAPE: 'ERR_PROJECT_TOPOLOGY_NODE_PATH_ESCAPE',
  EDGE_DUPLICATE: 'ERR_PROJECT_TOPOLOGY_EDGE_DUPLICATE',
  EDGE_CONFLICT: 'ERR_PROJECT_TOPOLOGY_EDGE_CONFLICT',
  EDGE_MALFORMED: 'ERR_PROJECT_TOPOLOGY_EDGE_MALFORMED',
  EDGE_DANGLING: 'ERR_PROJECT_TOPOLOGY_EDGE_DANGLING',
  UNSUPPORTED_RELATIONSHIP: 'ERR_PROJECT_TOPOLOGY_UNSUPPORTED_RELATIONSHIP',
  AMBIGUOUS_RELATIONSHIP: 'ERR_PROJECT_TOPOLOGY_AMBIGUOUS_RELATIONSHIP',
  ABSOLUTE_PATH_FORBIDDEN: 'ERR_PROJECT_TOPOLOGY_ABSOLUTE_PATH_FORBIDDEN',
  BUILD_GRAPH_MISMATCH: 'ERR_PROJECT_TOPOLOGY_BUILD_GRAPH_MISMATCH',
  WORKSPACE_MISMATCH: 'ERR_PROJECT_TOPOLOGY_WORKSPACE_MISMATCH',
  CHECKSUM_MISMATCH: 'ERR_PROJECT_TOPOLOGY_CHECKSUM_MISMATCH'
});

export class ProjectTopologyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProjectTopologyError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new ProjectTopologyError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeRelativePath(value) {
  return value.split(sep).join('/');
}

function isMachineAbsolutePath(val) {
  if (typeof val !== 'string') return false;
  return isAbsolute(val) || /^[a-zA-Z]:[\\/]/u.test(val) || /^\\\\[^\\/]/u.test(val) || val.startsWith('/') || val.startsWith('\\');
}

function escapesRepository(relPath) {
  if (typeof relPath !== 'string') return true;
  const normalized = normalizeRelativePath(relPath);
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../') || normalized.endsWith('/..')) {
    return true;
  }
  return false;
}

function containedRelativePath(repositoryRoot, candidate, code = PROJECT_TOPOLOGY_ERROR_CODES.NODE_PATH_ESCAPE) {
  if (isMachineAbsolutePath(candidate)) {
    const rel = relative(repositoryRoot, candidate);
    if (rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))) {
      return normalizeRelativePath(rel || '.');
    }
    fail(code, 'Path escapes repository root in project topology.');
  }
  if (escapesRepository(candidate)) {
    fail(code, 'Path escapes repository root in project topology.');
  }
  return normalizeRelativePath(candidate);
}

function readGitIdentity(repositoryRoot) {
  const run = args => {
    const result = spawnSync('git', ['-C', repositoryRoot, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (result.error || result.status !== 0) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.GIT_IDENTITY, 'Topology Git identity cannot be established.');
    }
    return result.stdout.trim();
  };
  const commitHash = run(['rev-parse', 'HEAD']);
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.GIT_IDENTITY, 'Topology requires an exact lowercase Git commit identity.');
  }
  if (run(['status', '--porcelain', '--untracked-files=all']) !== '') {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.REPOSITORY_DIRTY, 'Confirmed topology evidence requires a clean repository.');
  }
  return commitHash;
}

function edgeIdFor(type, fromNodeId, toNodeId, evidence) {
  return `topology-edge:${sha256(canonicalJson({
    type,
    fromNodeId,
    toNodeId,
    evidence
  }))}`;
}

const ALLOWED_NODE_KINDS = new Set([
  'repository',
  'backend_reactor',
  'maven_module',
  'frontend_workspace',
  'frontend_package'
]);

const ALLOWED_EDGE_TRANSITIONS = new Set([
  // Containment
  'contains\0repository\0backend_reactor',
  'contains\0repository\0frontend_workspace',
  'contains\0backend_reactor\0maven_module',
  'contains\0frontend_workspace\0frontend_package',
  // Dependencies
  'depends_on\0maven_module\0maven_module',
  'depends_on\0frontend_package\0frontend_package'
]);

export function verifyProjectTopology(topology, options = {}) {
  if (!topology || typeof topology !== 'object' || Array.isArray(topology)) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, 'Topology must be a non-null object.');
  }
  if (topology.schemaVersion !== '1.0.0') {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, 'Unsupported topology schemaVersion.');
  }
  if (topology.strategy !== 'enterprise-project-topology') {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, 'Unsupported topology strategy.');
  }

  // 1. Git identity verification
  if (!topology.git || typeof topology.git !== 'object' || Array.isArray(topology.git)) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.GIT_IDENTITY, 'Topology missing Git identity.');
  }
  const commitHash = topology.git.commitHash;
  if (!commitHash || typeof commitHash !== 'string' || !/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.GIT_IDENTITY, 'Topology commitHash must be a 40-character lowercase hex string.');
  }
  if (topology.git.isClean !== true) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.REPOSITORY_DIRTY, 'Topology requires a clean repository provenance.');
  }
  if (options.expectedHead && commitHash !== options.expectedHead) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.COMMIT_MISMATCH, `Topology commit ${commitHash} does not match expected HEAD ${options.expectedHead}.`);
  }

  // 2. Sources verification
  if (!topology.sources || typeof topology.sources !== 'object' || Array.isArray(topology.sources)) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, 'Topology sources must be an object.');
  }
  const { buildGraphSha256, workspaceSha256 } = topology.sources;
  if (buildGraphSha256 !== null && buildGraphSha256 !== undefined) {
    if (typeof buildGraphSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(buildGraphSha256)) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.BUILD_GRAPH_MISMATCH, 'Invalid buildGraphSha256 digest format.');
    }
  }
  if (workspaceSha256 !== null && workspaceSha256 !== undefined) {
    if (typeof workspaceSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(workspaceSha256)) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.WORKSPACE_MISMATCH, 'Invalid workspaceSha256 digest format.');
    }
  }

  if (options.expectedBuildGraphHash) {
    if (buildGraphSha256 !== options.expectedBuildGraphHash) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.BUILD_GRAPH_MISMATCH, 'Topology buildGraphSha256 does not match expected build graph hash.');
    }
  }
  if (options.expectedWorkspaceHash) {
    if (workspaceSha256 !== options.expectedWorkspaceHash) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.WORKSPACE_MISMATCH, 'Topology workspaceSha256 does not match expected workspace hash.');
    }
  }

  // 3. Nodes and edges arrays
  if (!Array.isArray(topology.nodes)) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, 'Topology nodes must be an array.');
  }
  if (!Array.isArray(topology.edges)) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, 'Topology edges must be an array.');
  }

  // 4. SHA-256 digest verification
  const { topologySha256, ...modelWithoutDigest } = topology;
  if (!topologySha256 || typeof topologySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(topologySha256)) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.CHECKSUM_MISMATCH, 'Topology missing valid SHA-256 digest.');
  }
  const expectedHash = sha256(canonicalJson(modelWithoutDigest));
  if (topologySha256 !== expectedHash) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.CHECKSUM_MISMATCH, 'Topology checksum does not match canonical content.');
  }
  if (options.expectedTopologyHash && topologySha256 !== options.expectedTopologyHash) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.CHECKSUM_MISMATCH, 'Topology checksum does not match expected hash.');
  }

  // 5. Node validation
  const nodeMap = new Map();
  let prevNodeId = null;

  for (const node of topology.nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_MALFORMED, 'Malformed node in project topology.');
    }
    const { nodeId, kind, relativeRoot, evidence } = node;
    if (!nodeId || typeof nodeId !== 'string' || !nodeId.trim()) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_MALFORMED, 'Topology node must have a non-empty nodeId.');
    }
    if (prevNodeId !== null) {
      const cmp = nodeId.localeCompare(prevNodeId);
      if (cmp === 0) {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_DUPLICATE, `Duplicate nodeId detected: ${nodeId}`);
      }
      if (cmp < 0) {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, 'Topology nodes are not deterministically sorted by nodeId.');
      }
    }
    prevNodeId = nodeId;

    if (!ALLOWED_NODE_KINDS.has(kind)) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.UNSUPPORTED_RELATIONSHIP, `Unsupported node kind: ${kind}`);
    }

    if (typeof relativeRoot !== 'string') {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_MALFORMED, `Node ${nodeId} missing relativeRoot string.`);
    }
    if (isMachineAbsolutePath(relativeRoot)) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN, `Node ${nodeId} relativeRoot cannot be an absolute path: ${relativeRoot}`);
    }
    if (escapesRepository(relativeRoot)) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_PATH_ESCAPE, `Node ${nodeId} relativeRoot escapes repository root: ${relativeRoot}`);
    }

    if (node.sourceRoot !== undefined && node.sourceRoot !== null) {
      if (typeof node.sourceRoot !== 'string') {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_MALFORMED, `Node ${nodeId} sourceRoot must be a string.`);
      }
      if (isMachineAbsolutePath(node.sourceRoot)) {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN, `Node ${nodeId} sourceRoot cannot be an absolute path.`);
      }
      if (escapesRepository(node.sourceRoot)) {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_PATH_ESCAPE, `Node ${nodeId} sourceRoot escapes repository root.`);
      }
    }

    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || Object.keys(evidence).length === 0) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_MALFORMED, `Node ${nodeId} must have non-empty evidence.`);
    }

    // Check paths within evidence
    for (const [key, val] of Object.entries(evidence)) {
      if (typeof val === 'string' && (key.endsWith('Path') || key.endsWith('Dir') || key.endsWith('Root'))) {
        if (isMachineAbsolutePath(val)) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN, `Node ${nodeId} evidence.${key} cannot be an absolute path.`);
        }
        if (escapesRepository(val)) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_PATH_ESCAPE, `Node ${nodeId} evidence.${key} escapes repository root.`);
        }
      }
    }

    nodeMap.set(nodeId, node);
  }

  // 6. Edge validation
  const seenEdgeIds = new Set();
  const seenTransitions = new Map();
  let prevEdgeId = null;

  for (const edge of topology.edges) {
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_MALFORMED, 'Malformed edge in project topology.');
    }
    const { edgeId, type, fromNodeId, toNodeId, evidence } = edge;
    if (!edgeId || typeof edgeId !== 'string') {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_MALFORMED, 'Edge must have a non-empty edgeId.');
    }
    if (prevEdgeId !== null) {
      const cmp = edgeId.localeCompare(prevEdgeId);
      if (cmp === 0) {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_DUPLICATE, `Duplicate edgeId detected: ${edgeId}`);
      }
      if (cmp < 0) {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, 'Topology edges are not deterministically sorted by edgeId.');
      }
    }
    prevEdgeId = edgeId;

    if (seenEdgeIds.has(edgeId)) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_DUPLICATE, `Duplicate edgeId: ${edgeId}`);
    }
    seenEdgeIds.add(edgeId);

    if (type !== 'contains' && type !== 'depends_on') {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.UNSUPPORTED_RELATIONSHIP, `Unsupported edge type: ${type}`);
    }

    if (!fromNodeId || typeof fromNodeId !== 'string') {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_MALFORMED, 'Edge missing fromNodeId.');
    }
    if (!toNodeId || typeof toNodeId !== 'string') {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_MALFORMED, 'Edge missing toNodeId.');
    }

    if (fromNodeId === toNodeId) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.UNSUPPORTED_RELATIONSHIP, 'Self-referencing edges are not allowed.');
    }

    const fromNode = nodeMap.get(fromNodeId);
    if (!fromNode) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_DANGLING, `Edge references non-existent source node: ${fromNodeId}`);
    }
    const toNode = nodeMap.get(toNodeId);
    if (!toNode) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_DANGLING, `Edge references non-existent target node: ${toNodeId}`);
    }

    // Assert strictly supported transition pairs (preventing cross-stack frontend<->backend edges)
    const transitionKey = `${type}\0${fromNode.kind}\0${toNode.kind}`;
    if (!ALLOWED_EDGE_TRANSITIONS.has(transitionKey)) {
      fail(
        PROJECT_TOPOLOGY_ERROR_CODES.UNSUPPORTED_RELATIONSHIP,
        `Unsupported topology relationship: ${fromNode.kind} --(${type})--> ${toNode.kind}`
      );
    }

    // Check duplicate or conflicting transitions between same pair of nodes
    const nodePairKey = `${type}\0${fromNodeId}\0${toNodeId}`;
    const evidenceJson = canonicalJson(evidence);
    if (seenTransitions.has(nodePairKey)) {
      const existingEvidenceJson = seenTransitions.get(nodePairKey);
      if (existingEvidenceJson === evidenceJson) {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_DUPLICATE, `Duplicate edge between ${fromNodeId} and ${toNodeId}`);
      } else {
        fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_CONFLICT, `Conflicting edge definitions between ${fromNodeId} and ${toNodeId}`);
      }
    }
    seenTransitions.set(nodePairKey, evidenceJson);

    // Assert canonical edgeId matches content
    const expectedEdgeId = edgeIdFor(type, fromNodeId, toNodeId, evidence);
    if (edgeId !== expectedEdgeId) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_MALFORMED, `EdgeId does not match canonical identity: ${edgeId}`);
    }

    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || Object.keys(evidence).length === 0) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.EDGE_MALFORMED, `Edge ${edgeId} must carry non-empty evidence.`);
    }

    // Check paths within edge evidence
    for (const [key, val] of Object.entries(evidence)) {
      if (typeof val === 'string' && (key.endsWith('Path') || key.endsWith('Dir') || key.endsWith('Root') || key === 'target')) {
        if (isMachineAbsolutePath(val)) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN, `Edge ${edgeId} evidence.${key} cannot be an absolute path.`);
        }
        if (escapesRepository(val)) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.NODE_PATH_ESCAPE, `Edge ${edgeId} evidence.${key} escapes repository root.`);
        }
      }
    }
  }

  return true;
}

function findCommonAncestorDir(paths) {
  if (!paths || paths.length === 0) return '.';
  const splitPaths = paths.map(p => normalizeRelativePath(p).split('/').filter(Boolean));
  if (splitPaths.length === 1) {
    if (splitPaths[0].length <= 1) return '.';
    return splitPaths[0].slice(0, -1).join('/');
  }
  const common = [];
  const first = splitPaths[0];
  for (let i = 0; i < first.length - 1; i++) {
    const part = first[i];
    if (splitPaths.every(sp => sp[i] === part)) {
      common.push(part);
    } else {
      break;
    }
  }
  return common.length > 0 ? common.join('/') : '.';
}

export function buildProjectTopology({
  repositoryRoot,
  buildGraph = null,
  frontendWorkspace = null,
  reactorRoot = null,
  workspaceRoot = null,
  config = null,
  git = null
} = {}) {
  if (!repositoryRoot || typeof repositoryRoot !== 'string') {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.INVALID_ARGUMENT, 'repositoryRoot is required.');
  }
  if (!buildGraph && !frontendWorkspace) {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.INVALID_ARGUMENT, 'At least one verified subsystem (buildGraph or frontendWorkspace) is required.');
  }

  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));

  // 1. Establish Git provenance
  let initialHead;
  try {
    initialHead = readGitIdentity(canonicalRepositoryRoot);
    if (git && git.commitHash && git.commitHash !== initialHead) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.COMMIT_MISMATCH, 'Provided git commitHash does not match repository HEAD.');
    }
  } catch (err) {
    if (git && git.commitHash && /^[a-f0-9]{40}$/u.test(git.commitHash) && git.isClean === true) {
      initialHead = git.commitHash;
    } else {
      throw err;
    }
  }

  // 2. Validate inputs against initialHead
  if (buildGraph) {
    try {
      verifyMavenBuildGraph(buildGraph, { expectedHead: initialHead });
    } catch (err) {
      if (err instanceof MavenBuildGraphError) {
        if (err.code === MAVEN_GRAPH_ERROR_CODES.CHECKSUM_MISMATCH) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.BUILD_GRAPH_MISMATCH, 'Maven build graph checksum mismatch.');
        }
        if (err.code === MAVEN_GRAPH_ERROR_CODES.GIT_IDENTITY || err.code === MAVEN_GRAPH_ERROR_CODES.HEAD_CHANGED) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.COMMIT_MISMATCH, 'Maven build graph commit does not match repository HEAD.');
        }
        if (err.code === MAVEN_GRAPH_ERROR_CODES.REPOSITORY_DIRTY) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.REPOSITORY_DIRTY, 'Maven build graph repository is dirty.');
        }
        fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, `Maven build graph is invalid: ${err.message}`);
      }
      throw err;
    }
  }

  if (frontendWorkspace) {
    try {
      verifyFrontendWorkspace(frontendWorkspace, { expectedHead: initialHead });
    } catch (err) {
      if (err instanceof FrontendWorkspaceError) {
        if (err.code === FRONTEND_WORKSPACE_ERROR_CODES.CHECKSUM_MISMATCH) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.WORKSPACE_MISMATCH, 'Frontend workspace checksum mismatch.');
        }
        if (err.code === FRONTEND_WORKSPACE_ERROR_CODES.GIT_IDENTITY || err.code === FRONTEND_WORKSPACE_ERROR_CODES.HEAD_CHANGED) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.COMMIT_MISMATCH, 'Frontend workspace commit does not match repository HEAD.');
        }
        if (err.code === FRONTEND_WORKSPACE_ERROR_CODES.REPOSITORY_DIRTY) {
          fail(PROJECT_TOPOLOGY_ERROR_CODES.REPOSITORY_DIRTY, 'Frontend workspace repository is dirty.');
        }
        fail(PROJECT_TOPOLOGY_ERROR_CODES.TOPOLOGY_INVALID, `Frontend workspace is invalid: ${err.message}`);
      }
      throw err;
    }
  }

  const nodes = [];
  const edges = [];

  // Root repository node
  nodes.push({
    nodeId: 'repo',
    kind: 'repository',
    relativeRoot: '.',
    evidence: {
      source: 'git'
    }
  });

  // 3. Assemble backend Maven subsystem
  if (buildGraph) {
    let relReactorRoot = null;
    if (reactorRoot) {
      relReactorRoot = containedRelativePath(canonicalRepositoryRoot, resolve(canonicalRepositoryRoot, reactorRoot));
    } else if (config?.backend?.root) {
      relReactorRoot = containedRelativePath(canonicalRepositoryRoot, resolve(canonicalRepositoryRoot, config.backend.root));
    } else if (existsSync(join(canonicalRepositoryRoot, 'pom.xml'))) {
      relReactorRoot = '.';
    } else {
      const modulePaths = buildGraph.modules.map(m => m.modulePath);
      relReactorRoot = findCommonAncestorDir(modulePaths);
      if (!existsSync(join(canonicalRepositoryRoot, relReactorRoot, 'pom.xml')) && existsSync(join(canonicalRepositoryRoot, 'pom.xml'))) {
        relReactorRoot = '.';
      }
    }

    const reactorNodeId = 'backend:reactor';
    nodes.push({
      nodeId: reactorNodeId,
      kind: 'backend_reactor',
      relativeRoot: relReactorRoot,
      evidence: {
        graphSha256: buildGraph.graphSha256,
        strategy: buildGraph.strategy || 'maven'
      }
    });

    const repoToReactorEvidence = {
      source: 'project_structure',
      target: relReactorRoot
    };
    edges.push({
      edgeId: edgeIdFor('contains', 'repo', reactorNodeId, repoToReactorEvidence),
      type: 'contains',
      fromNodeId: 'repo',
      toNodeId: reactorNodeId,
      evidence: repoToReactorEvidence
    });

    for (const mod of buildGraph.modules) {
      containedRelativePath(canonicalRepositoryRoot, mod.modulePath);
      containedRelativePath(canonicalRepositoryRoot, mod.sourceRoot);
      containedRelativePath(canonicalRepositoryRoot, mod.evidence.pomPath);

      nodes.push({
        nodeId: mod.moduleId,
        kind: 'maven_module',
        relativeRoot: normalizeRelativePath(mod.modulePath),
        sourceRoot: normalizeRelativePath(mod.sourceRoot),
        coordinates: {
          groupId: mod.coordinates.groupId,
          artifactId: mod.coordinates.artifactId,
          version: mod.coordinates.version
        },
        evidence: {
          pomPath: normalizeRelativePath(mod.evidence.pomPath),
          fileSha256: mod.evidence.fileSha256
        }
      });

      const reactorToModEvidence = {
        pomPath: normalizeRelativePath(mod.evidence.pomPath),
        fileSha256: mod.evidence.fileSha256
      };
      edges.push({
        edgeId: edgeIdFor('contains', reactorNodeId, mod.moduleId, reactorToModEvidence),
        type: 'contains',
        fromNodeId: reactorNodeId,
        toNodeId: mod.moduleId,
        evidence: reactorToModEvidence
      });
    }

    for (const dep of buildGraph.dependencies) {
      const depEvidence = {
        pomPath: normalizeRelativePath(dep.evidence.pomPath),
        line: dep.evidence.line,
        column: dep.evidence.column,
        fileSha256: dep.evidence.fileSha256,
        sourceEdgeId: dep.edgeId
      };
      edges.push({
        edgeId: edgeIdFor('depends_on', dep.fromModuleId, dep.toModuleId, depEvidence),
        type: 'depends_on',
        fromNodeId: dep.fromModuleId,
        toNodeId: dep.toModuleId,
        evidence: depEvidence
      });
    }
  }

  // 4. Assemble frontend workspace subsystem
  if (frontendWorkspace) {
    let relWorkspaceRoot = null;
    if (workspaceRoot) {
      relWorkspaceRoot = containedRelativePath(canonicalRepositoryRoot, resolve(canonicalRepositoryRoot, workspaceRoot));
    } else if (config?.frontend?.root) {
      relWorkspaceRoot = containedRelativePath(canonicalRepositoryRoot, resolve(canonicalRepositoryRoot, config.frontend.root));
    } else if (existsSync(join(canonicalRepositoryRoot, 'package.json'))) {
      relWorkspaceRoot = '.';
    } else {
      const pkgPaths = frontendWorkspace.packages.map(p => p.relativeRoot);
      relWorkspaceRoot = findCommonAncestorDir(pkgPaths);
      if (!existsSync(join(canonicalRepositoryRoot, relWorkspaceRoot, 'package.json')) && existsSync(join(canonicalRepositoryRoot, 'package.json'))) {
        relWorkspaceRoot = '.';
      }
    }

    const workspaceNodeId = 'frontend:workspace';
    nodes.push({
      nodeId: workspaceNodeId,
      kind: 'frontend_workspace',
      relativeRoot: relWorkspaceRoot,
      evidence: {
        workspaceSha256: frontendWorkspace.workspaceSha256,
        strategy: frontendWorkspace.strategy || 'frontend-workspace'
      }
    });

    const repoToWorkspaceEvidence = {
      source: 'project_structure',
      target: relWorkspaceRoot
    };
    edges.push({
      edgeId: edgeIdFor('contains', 'repo', workspaceNodeId, repoToWorkspaceEvidence),
      type: 'contains',
      fromNodeId: 'repo',
      toNodeId: workspaceNodeId,
      evidence: repoToWorkspaceEvidence
    });

    for (const pkg of frontendWorkspace.packages) {
      containedRelativePath(canonicalRepositoryRoot, pkg.relativeRoot);
      containedRelativePath(canonicalRepositoryRoot, pkg.sourceRoot);
      containedRelativePath(canonicalRepositoryRoot, pkg.evidence.packageJsonPath);

      nodes.push({
        nodeId: pkg.packageId,
        kind: 'frontend_package',
        name: pkg.name,
        version: pkg.version,
        relativeRoot: normalizeRelativePath(pkg.relativeRoot),
        sourceRoot: normalizeRelativePath(pkg.sourceRoot),
        main: pkg.main ? normalizeRelativePath(pkg.main) : null,
        evidence: {
          packageJsonPath: normalizeRelativePath(pkg.evidence.packageJsonPath),
          fileSha256: pkg.evidence.fileSha256
        }
      });

      const workspaceToPkgEvidence = {
        packageJsonPath: normalizeRelativePath(pkg.evidence.packageJsonPath),
        fileSha256: pkg.evidence.fileSha256
      };
      edges.push({
        edgeId: edgeIdFor('contains', workspaceNodeId, pkg.packageId, workspaceToPkgEvidence),
        type: 'contains',
        fromNodeId: workspaceNodeId,
        toNodeId: pkg.packageId,
        evidence: workspaceToPkgEvidence
      });
    }

    for (const dep of frontendWorkspace.dependencies) {
      const depEvidence = {
        packageJsonPath: normalizeRelativePath(dep.evidence.packageJsonPath),
        dependencyName: dep.evidence.dependencyName,
        declaredVersion: dep.evidence.declaredVersion,
        fileSha256: dep.evidence.fileSha256,
        sourceEdgeId: dep.edgeId
      };
      edges.push({
        edgeId: edgeIdFor('depends_on', dep.fromPackageId, dep.toPackageId, depEvidence),
        type: 'depends_on',
        fromNodeId: dep.fromPackageId,
        toNodeId: dep.toPackageId,
        evidence: depEvidence
      });
    }
  }

  // Assert git identity did not change during assembly
  try {
    const finalHead = readGitIdentity(canonicalRepositoryRoot);
    if (finalHead !== initialHead) {
      fail(PROJECT_TOPOLOGY_ERROR_CODES.HEAD_CHANGED, 'Repository HEAD changed during topology discovery.');
    }
  } catch (err) {
    if (err instanceof ProjectTopologyError && err.code === PROJECT_TOPOLOGY_ERROR_CODES.HEAD_CHANGED) {
      throw err;
    }
    // In-memory or non-git tests: initialHead already established
  }

  // 5. Deterministic sorting
  nodes.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  edges.sort((a, b) => a.edgeId.localeCompare(b.edgeId));

  const topology = {
    schemaVersion: '1.0.0',
    strategy: 'enterprise-project-topology',
    git: {
      commitHash: initialHead,
      isClean: true
    },
    sources: {
      buildGraphSha256: buildGraph ? buildGraph.graphSha256 : null,
      workspaceSha256: frontendWorkspace ? frontendWorkspace.workspaceSha256 : null
    },
    nodes,
    edges
  };

  const topologySha256 = sha256(canonicalJson(topology));
  const finalized = {
    ...topology,
    topologySha256
  };

  verifyProjectTopology(finalized, {
    expectedHead: initialHead,
    expectedBuildGraphHash: buildGraph?.graphSha256,
    expectedWorkspaceHash: frontendWorkspace?.workspaceSha256
  });

  return finalized;
}

export function discoverProjectTopology(options = {}) {
  const {
    repositoryRoot,
    buildGraph,
    frontendWorkspace,
    config,
    reactorRoot,
    workspaceRoot
  } = options;
  if (!repositoryRoot || typeof repositoryRoot !== 'string') {
    fail(PROJECT_TOPOLOGY_ERROR_CODES.INVALID_ARGUMENT, 'repositoryRoot is required.');
  }
  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));

  let resolvedBuildGraph = buildGraph;
  let resolvedFrontendWorkspace = frontendWorkspace;

  let loadedConfig = config;
  if (!loadedConfig && existsSync(join(canonicalRepositoryRoot, 'trace.config.json'))) {
    try {
      loadedConfig = loadConfig(canonicalRepositoryRoot);
    } catch {
      // Allow explicit discovery if config is unavailable or not yet configured
    }
  }

  if (!resolvedBuildGraph) {
    const candidateReactorRoot = reactorRoot || loadedConfig?.backend?.root;
    if (candidateReactorRoot && existsSync(resolve(canonicalRepositoryRoot, candidateReactorRoot, 'pom.xml'))) {
      resolvedBuildGraph = discoverMavenBuildGraph({
        repositoryRoot: canonicalRepositoryRoot,
        reactorRoot: resolve(canonicalRepositoryRoot, candidateReactorRoot)
      });
    } else if (existsSync(join(canonicalRepositoryRoot, 'pom.xml'))) {
      resolvedBuildGraph = discoverMavenBuildGraph({
        repositoryRoot: canonicalRepositoryRoot,
        reactorRoot: canonicalRepositoryRoot
      });
    }
  }

  if (!resolvedFrontendWorkspace) {
    const candidateWorkspaceRoot = workspaceRoot || loadedConfig?.frontend?.root;
    if (candidateWorkspaceRoot && existsSync(resolve(canonicalRepositoryRoot, candidateWorkspaceRoot, 'package.json'))) {
      resolvedFrontendWorkspace = discoverFrontendWorkspace({
        repositoryRoot: canonicalRepositoryRoot,
        workspaceRoot: resolve(canonicalRepositoryRoot, candidateWorkspaceRoot),
        config: loadedConfig
      });
    } else if (existsSync(join(canonicalRepositoryRoot, 'package.json'))) {
      resolvedFrontendWorkspace = discoverFrontendWorkspace({
        repositoryRoot: canonicalRepositoryRoot,
        workspaceRoot: canonicalRepositoryRoot,
        config: loadedConfig
      });
    }
  }

  return buildProjectTopology({
    repositoryRoot: canonicalRepositoryRoot,
    buildGraph: resolvedBuildGraph,
    frontendWorkspace: resolvedFrontendWorkspace,
    reactorRoot,
    workspaceRoot,
    config: loadedConfig
  });
}
