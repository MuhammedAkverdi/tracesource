import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

export const MAVEN_GRAPH_ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'ERR_MAVEN_GRAPH_INVALID_ARGUMENT',
  POM_MISSING: 'ERR_MAVEN_POM_MISSING',
  POM_MALFORMED: 'ERR_MAVEN_POM_MALFORMED',
  MODULE_MISSING: 'ERR_MAVEN_MODULE_MISSING',
  MODULE_PATH_ESCAPE: 'ERR_MAVEN_MODULE_PATH_ESCAPE',
  MODULE_DUPLICATE_PATH: 'ERR_MAVEN_MODULE_DUPLICATE_PATH',
  MODULE_IDENTITY_AMBIGUOUS: 'ERR_MAVEN_MODULE_IDENTITY_AMBIGUOUS',
  DEPENDENCY_TARGET_AMBIGUOUS: 'ERR_MAVEN_DEPENDENCY_TARGET_AMBIGUOUS',
  DEPENDENCY_TARGET_UNRESOLVED: 'ERR_MAVEN_DEPENDENCY_TARGET_UNRESOLVED',
  DEPENDENCY_EDGE_DUPLICATE: 'ERR_MAVEN_DEPENDENCY_EDGE_DUPLICATE',
  PROPERTY_UNRESOLVED: 'ERR_MAVEN_PROPERTY_UNRESOLVED',
  GIT_IDENTITY: 'ERR_MAVEN_GRAPH_GIT_IDENTITY',
  REPOSITORY_DIRTY: 'ERR_MAVEN_GRAPH_REPOSITORY_DIRTY',
  HEAD_CHANGED: 'ERR_MAVEN_GRAPH_HEAD_CHANGED',
  GRAPH_INVALID: 'ERR_MAVEN_GRAPH_INVALID',
  CHECKSUM_MISMATCH: 'ERR_MAVEN_GRAPH_CHECKSUM_MISMATCH'
});

export class MavenBuildGraphError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MavenBuildGraphError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new MavenBuildGraphError(code, message);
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

function containedRelativePath(repositoryRoot, candidate, code) {
  const rel = relative(repositoryRoot, candidate);
  if (rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))) {
    return normalizeRelativePath(rel || '.');
  }
  fail(code, 'Maven module path escapes the repository root.');
}

function readGitIdentity(repositoryRoot) {
  const run = args => {
    const result = spawnSync('git', ['-C', repositoryRoot, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (result.error || result.status !== 0) {
      fail(MAVEN_GRAPH_ERROR_CODES.GIT_IDENTITY, 'Maven graph Git identity cannot be established.');
    }
    return result.stdout.trim();
  };
  const commitHash = run(['rev-parse', 'HEAD']);
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(MAVEN_GRAPH_ERROR_CODES.GIT_IDENTITY, 'Maven graph requires an exact lowercase Git commit identity.');
  }
  if (run(['status', '--porcelain', '--untracked-files=all']) !== '') {
    fail(MAVEN_GRAPH_ERROR_CODES.REPOSITORY_DIRTY, 'Confirmed Maven graph evidence requires a clean repository.');
  }
  return commitHash;
}

function decodeXmlText(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/gu, (_, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    const numeric = entity.startsWith('#x')
      ? Number.parseInt(entity.slice(2), 16)
      : Number.parseInt(entity.slice(1), 10);
    if (!Number.isSafeInteger(numeric) || numeric < 0 || numeric > 0x10ffff) {
      fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, 'Maven POM contains an invalid XML character reference.');
    }
    return String.fromCodePoint(numeric);
  });
}

function parseXml(xml) {
  if (/<!DOCTYPE|<!ENTITY/iu.test(xml)) {
    fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, 'Maven POM external declarations are not supported.');
  }
  const root = { name: '#document', children: [], text: '', start: 0 };
  const stack = [root];
  const tokenPattern = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/gu;
  let consumed = 0;
  for (const match of xml.matchAll(tokenPattern)) {
    if (match.index !== consumed) fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, 'Maven POM contains malformed XML.');
    const token = match[0];
    consumed += token.length;
    if (token.startsWith('<!--') || token.startsWith('<?')) continue;
    if (token.startsWith('<![CDATA[')) {
      stack.at(-1).text += token.slice(9, -3);
      continue;
    }
    if (!token.startsWith('<')) {
      stack.at(-1).text += decodeXmlText(token);
      continue;
    }
    if (token.startsWith('</')) {
      const name = token.slice(2, -1).trim().split(':').at(-1);
      if (stack.length === 1 || stack.at(-1).name !== name) {
        fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, 'Maven POM contains mismatched XML elements.');
      }
      stack.pop();
      continue;
    }
    if (token.startsWith('<!')) fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, 'Maven POM contains an unsupported XML declaration.');
    const selfClosing = /\/\s*>$/u.test(token);
    const nameMatch = token.match(/^<\s*([^\s/>]+)/u);
    if (!nameMatch) fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, 'Maven POM contains an invalid XML element.');
    const name = nameMatch[1].split(':').at(-1);
    const node = { name, children: [], text: '', start: match.index };
    stack.at(-1).children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (consumed !== xml.length || stack.length !== 1 || root.children.length !== 1 || root.children[0].name !== 'project') {
    fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, 'Maven POM must contain one complete project element.');
  }
  return root.children[0];
}

function child(node, name) {
  return node.children.find(item => item.name === name) || null;
}

function children(node, name) {
  return node ? node.children.filter(item => item.name === name) : [];
}

function text(node, name, required = false) {
  const selected = child(node, name);
  const value = selected?.text.trim() || '';
  if (required && !value) fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, `Maven POM is missing ${name}.`);
  return value || null;
}

function location(xml, offset) {
  const prefix = xml.slice(0, offset);
  const lastNewline = prefix.lastIndexOf('\n');
  return {
    line: prefix.split('\n').length,
    column: offset - lastNewline
  };
}

function resolveValue(value, properties, seen = new Set()) {
  if (value == null) return null;
  return value.replace(/\$\{([^}]+)\}/gu, (_, key) => {
    if (seen.has(key) || properties[key] == null) {
      fail(MAVEN_GRAPH_ERROR_CODES.PROPERTY_UNRESOLVED, 'Maven coordinate contains an unresolved property.');
    }
    const nextSeen = new Set(seen);
    nextSeen.add(key);
    return resolveValue(properties[key], properties, nextSeen);
  }).trim();
}

function readPom(pomPath, inheritedProperties = {}) {
  let xml;
  try {
    xml = readFileSync(pomPath, 'utf8').replace(/^\uFEFF/u, '');
  } catch {
    fail(MAVEN_GRAPH_ERROR_CODES.POM_MISSING, 'Required Maven POM is missing or unreadable.');
  }
  const project = parseXml(xml);
  const parent = child(project, 'parent');
  const rawGroupId = text(project, 'groupId') || (parent && text(parent, 'groupId'));
  const rawArtifactId = text(project, 'artifactId', true);
  const rawVersion = text(project, 'version') || (parent && text(parent, 'version'));
  if (!rawGroupId || !rawVersion) {
    fail(MAVEN_GRAPH_ERROR_CODES.POM_MALFORMED, 'Maven module coordinates must resolve groupId, artifactId, and version.');
  }
  const properties = { ...inheritedProperties };
  const propertiesNode = child(project, 'properties');
  for (const property of propertiesNode?.children || []) properties[property.name] = property.text.trim();
  let groupId = resolveValue(rawGroupId, properties);
  let artifactId = resolveValue(rawArtifactId, properties);
  let version = resolveValue(rawVersion, properties);
  Object.assign(properties, {
    'project.groupId': groupId,
    'pom.groupId': groupId,
    'project.artifactId': artifactId,
    'pom.artifactId': artifactId,
    'project.version': version,
    'pom.version': version
  });
  groupId = resolveValue(rawGroupId, properties);
  artifactId = resolveValue(rawArtifactId, properties);
  version = resolveValue(rawVersion, properties);
  const modulesNode = child(project, 'modules');
  const dependenciesNode = child(project, 'dependencies');
  return {
    xml,
    project,
    properties,
    coordinates: { groupId, artifactId, version },
    packaging: resolveValue(text(project, 'packaging') || 'jar', properties),
    modules: children(modulesNode, 'module').map(node => ({ value: resolveValue(node.text.trim(), properties), node })),
    dependencies: children(dependenciesNode, 'dependency').map(node => ({
      groupId: resolveValue(text(node, 'groupId', true), properties),
      artifactId: resolveValue(text(node, 'artifactId', true), properties),
      version: resolveValue(text(node, 'version'), properties),
      node
    }))
  };
}

function moduleIdFor(module) {
  return `maven-module:${sha256(canonicalJson({
    coordinates: module.coordinates,
    modulePath: module.modulePath,
    sourceRoot: module.sourceRoot
  }))}`;
}

function edgeIdFor(edge) {
  return `maven-dependency:${sha256(canonicalJson({
    fromModuleId: edge.fromModuleId,
    pomPath: edge.evidence.pomPath,
    toModuleId: edge.toModuleId
  }))}`;
}

export function verifyMavenBuildGraph(graph, { expectedHead } = {}) {
  if (!graph || graph.schemaVersion !== '1.0.0' || graph.strategy !== 'maven'
      || !Array.isArray(graph.modules) || !Array.isArray(graph.dependencies)) {
    fail(MAVEN_GRAPH_ERROR_CODES.GRAPH_INVALID, 'Maven build graph structure is invalid.');
  }
  if (!graph.git || graph.git.isClean !== true || !/^[a-f0-9]{40}$/u.test(graph.git.commitHash)
      || (expectedHead && graph.git.commitHash !== expectedHead)) {
    fail(MAVEN_GRAPH_ERROR_CODES.GRAPH_INVALID, 'Maven build graph Git provenance is invalid.');
  }
  const moduleIds = new Set();
  let priorModuleId = null;
  for (const module of graph.modules) {
    if (!module || module.moduleId !== moduleIdFor(module) || moduleIds.has(module.moduleId)
        || (priorModuleId !== null && priorModuleId.localeCompare(module.moduleId) > 0)) {
      fail(MAVEN_GRAPH_ERROR_CODES.GRAPH_INVALID, 'Maven build graph module identity or ordering is invalid.');
    }
    moduleIds.add(module.moduleId);
    priorModuleId = module.moduleId;
  }
  let priorEdgeId = null;
  for (const edge of graph.dependencies) {
    if (!edge || edge.edgeId !== edgeIdFor(edge) || !moduleIds.has(edge.fromModuleId)
        || !moduleIds.has(edge.toModuleId)
        || (priorEdgeId !== null && priorEdgeId.localeCompare(edge.edgeId) > 0)) {
      fail(MAVEN_GRAPH_ERROR_CODES.GRAPH_INVALID, 'Maven build graph dependency identity or ordering is invalid.');
    }
    priorEdgeId = edge.edgeId;
  }
  const { graphSha256, ...body } = graph;
  if (graphSha256 !== sha256(canonicalJson(body))) {
    fail(MAVEN_GRAPH_ERROR_CODES.CHECKSUM_MISMATCH, 'Maven build graph checksum does not match canonical content.');
  }
  return true;
}

export function discoverMavenBuildGraph({ repositoryRoot, reactorRoot } = {}) {
  if (typeof repositoryRoot !== 'string' || typeof reactorRoot !== 'string') {
    fail(MAVEN_GRAPH_ERROR_CODES.INVALID_ARGUMENT, 'repositoryRoot and reactorRoot are required.');
  }
  const canonicalRepositoryRoot = realpathSync(resolve(repositoryRoot));
  const lexicalReactorRoot = resolve(canonicalRepositoryRoot, reactorRoot);
  containedRelativePath(canonicalRepositoryRoot, lexicalReactorRoot, MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE);
  if (!existsSync(lexicalReactorRoot)) fail(MAVEN_GRAPH_ERROR_CODES.POM_MISSING, 'Maven reactor root is missing.');
  const canonicalReactorRoot = realpathSync(lexicalReactorRoot);
  containedRelativePath(canonicalRepositoryRoot, canonicalReactorRoot, MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE);
  const initialHead = readGitIdentity(canonicalRepositoryRoot);
  const rootPomPath = join(canonicalReactorRoot, 'pom.xml');
  if (!existsSync(rootPomPath)) fail(MAVEN_GRAPH_ERROR_CODES.POM_MISSING, 'Maven reactor POM is missing.');

  const descriptors = [];
  const visitedPomPaths = new Set();
  const rootModel = readPom(rootPomPath);

  const visit = (pomPath, inheritedProperties, include) => {
    let canonicalPom;
    try {
      canonicalPom = realpathSync(pomPath);
    } catch {
      fail(MAVEN_GRAPH_ERROR_CODES.MODULE_MISSING, 'Declared Maven reactor module does not contain a readable POM.');
    }
    containedRelativePath(canonicalRepositoryRoot, canonicalPom, MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE);
    if (visitedPomPaths.has(canonicalPom)) {
      fail(MAVEN_GRAPH_ERROR_CODES.MODULE_DUPLICATE_PATH, 'Maven reactor declares the same module path more than once.');
    }
    visitedPomPaths.add(canonicalPom);
    const model = pomPath === rootPomPath ? rootModel : readPom(canonicalPom, inheritedProperties);
    const moduleDirectory = dirname(canonicalPom);
    const modulePath = containedRelativePath(canonicalRepositoryRoot, moduleDirectory, MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE);
    const pomRelativePath = containedRelativePath(canonicalRepositoryRoot, canonicalPom, MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE);
    const sourceRoot = normalizeRelativePath(join(modulePath === '.' ? '' : modulePath, 'src', 'main', 'java'));
    if (include) {
      const artifactNode = child(model.project, 'artifactId');
      const artifactLocation = location(model.xml, artifactNode.start);
      const module = {
        coordinates: model.coordinates,
        modulePath,
        sourceRoot,
        moduleId: null,
        evidence: {
          pomPath: pomRelativePath,
          line: artifactLocation.line,
          column: artifactLocation.column,
          fileSha256: sha256(model.xml)
        }
      };
      module.moduleId = moduleIdFor(module);
      descriptors.push({ module, model });
    }
    for (const declaration of model.modules) {
      if (!declaration.value || isAbsolute(declaration.value)) {
        fail(MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE, 'Maven module path must be a non-empty repository-relative path.');
      }
      const lexicalModule = resolve(moduleDirectory, declaration.value);
      containedRelativePath(canonicalRepositoryRoot, lexicalModule, MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE);
      if (!existsSync(lexicalModule)) {
        fail(MAVEN_GRAPH_ERROR_CODES.MODULE_MISSING, 'Declared Maven reactor module is missing.');
      }
      const canonicalModule = realpathSync(lexicalModule);
      containedRelativePath(canonicalRepositoryRoot, canonicalModule, MAVEN_GRAPH_ERROR_CODES.MODULE_PATH_ESCAPE);
      const childPom = canonicalModule.endsWith('.xml') ? canonicalModule : join(canonicalModule, 'pom.xml');
      visit(childPom, model.properties, true);
    }
  };

  visit(rootPomPath, {}, rootModel.modules.length === 0);

  const byCoordinate = new Map();
  const byGa = new Map();
  const byModuleId = new Map();
  for (const descriptor of descriptors) {
    const coordinateKey = canonicalJson(descriptor.module.coordinates);
    if (byCoordinate.has(coordinateKey) || byModuleId.has(descriptor.module.moduleId)) {
      fail(MAVEN_GRAPH_ERROR_CODES.MODULE_IDENTITY_AMBIGUOUS, 'Maven reactor contains duplicate or ambiguous module identity.');
    }
    byCoordinate.set(coordinateKey, descriptor);
    byModuleId.set(descriptor.module.moduleId, descriptor);
    const ga = `${descriptor.module.coordinates.groupId}:${descriptor.module.coordinates.artifactId}`;
    const candidates = byGa.get(ga) || [];
    candidates.push(descriptor);
    byGa.set(ga, candidates);
  }

  const dependencies = [];
  const edgeKeys = new Set();
  for (const descriptor of descriptors) {
    for (const dependency of descriptor.model.dependencies) {
      const ga = `${dependency.groupId}:${dependency.artifactId}`;
      const candidates = byGa.get(ga) || [];
      if (candidates.length === 0) continue;
      if (candidates.length > 1) {
        fail(MAVEN_GRAPH_ERROR_CODES.DEPENDENCY_TARGET_AMBIGUOUS, 'Maven dependency matches multiple reactor modules.');
      }
      if (!dependency.version || dependency.version !== candidates[0].module.coordinates.version) {
        fail(MAVEN_GRAPH_ERROR_CODES.DEPENDENCY_TARGET_UNRESOLVED, 'Maven dependency does not resolve exactly to a reactor module.');
      }
      const evidenceLocation = location(descriptor.model.xml, dependency.node.start);
      const edge = {
        fromModuleId: descriptor.module.moduleId,
        toModuleId: candidates[0].module.moduleId,
        evidence: {
          pomPath: descriptor.module.evidence.pomPath,
          line: evidenceLocation.line,
          column: evidenceLocation.column,
          fileSha256: descriptor.module.evidence.fileSha256
        },
        edgeId: null
      };
      edge.edgeId = edgeIdFor(edge);
      const edgeKey = `${edge.fromModuleId}\0${edge.toModuleId}`;
      if (!edgeKeys.add(edgeKey)) {
        fail(MAVEN_GRAPH_ERROR_CODES.DEPENDENCY_EDGE_DUPLICATE, 'Maven reactor contains a duplicate internal dependency edge.');
      }
      dependencies.push(edge);
    }
  }

  const finalHead = readGitIdentity(canonicalRepositoryRoot);
  if (finalHead !== initialHead) {
    fail(MAVEN_GRAPH_ERROR_CODES.HEAD_CHANGED, 'Repository HEAD changed during Maven graph discovery.');
  }
  const modules = descriptors.map(item => item.module).sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  dependencies.sort((a, b) => a.edgeId.localeCompare(b.edgeId));
  const graph = {
    schemaVersion: '1.0.0',
    strategy: 'maven',
    git: { commitHash: initialHead, isClean: true },
    modules,
    dependencies
  };
  const finalized = { ...graph, graphSha256: sha256(canonicalJson(graph)) };
  verifyMavenBuildGraph(finalized, { expectedHead: initialHead });
  return finalized;
}
