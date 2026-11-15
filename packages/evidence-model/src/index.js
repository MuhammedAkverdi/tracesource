import { verifyRuntimeProvenance } from './provenance.js';
export { composeRuntimeWitness, composeBackgroundWitness, assertObservedOnly, exportRuntimeWitnessCounts } from './runtime-witness.js';

export { verifyRuntimeProvenance } from './provenance.js';
export {
  LANGUAGE_NEUTRAL_IR_ERROR_CODES,
  LANGUAGE_NEUTRAL_IR_FORMAT_VERSION,
  LANGUAGE_NEUTRAL_IR_LANGUAGES,
  LANGUAGE_NEUTRAL_IR_NODE_KINDS,
  LANGUAGE_NEUTRAL_IR_RELATION_KINDS,
  LANGUAGE_NEUTRAL_IR_VERIFICATION_STATES,
  LanguageNeutralIRError,
  bridgeFrontendManifestToIR,
  bridgeJavaIndexToIR,
  bridgeTraceEvidenceToIR,
  buildLanguageNeutralIR,
  createCanonicalEdgeId,
  createCanonicalNodeId,
  findEdges,
  findNodes,
  tracePathInIR,
  verifyLanguageNeutralIR
} from './language-neutral-ir.js';

export function resolveTrace({
  selectedTraceId,
  frontendManifest,
  frontendRuntimeIdentity,
  frontendRuntimeEvidence,
  backendRuntimeEvidence,
  javaIndex,
  artifactIntegrity
}) {
  const result = {
    level: "UNVERIFIED",
    nodes: [],
    edges: [],
    stopReason: null
  };

  const addNode = (node) => result.nodes.push(node);
  const addEdge = (edge) => result.edges.push(edge);
  const stop = (reason, level = "TRACE_STOPPED") => {
    result.level = level;
    result.stopReason = reason;
    return result;
  };

  // Absolute path safety check
  const isRepositoryRelativePath = (p) => {
    if (!p || typeof p !== 'string') return false;
    if (p.includes(':\\')) return false; // Windows absolute
    if (p.includes(':/')) return false; // Windows absolute forward
    if (p.startsWith('/')) return false; // Unix absolute
    if (p.startsWith('\\\\') || p.startsWith('//')) return false; // UNC paths
    if (p.includes('../') || p.includes('..\\')) return false; // Path traversal
    return true;
  };

  if (selectedTraceId === null || selectedTraceId === undefined) {
    return stop("NO_TRACE_ID");
  }

  if (typeof selectedTraceId !== 'string' || !/^[a-f0-9]{64}$/.test(selectedTraceId)) {
    return stop("INVALID_TRACE_ID");
  }

  // Mandatory Git checks
  const fGit = frontendManifest?.git;
  const jGit = javaIndex?.git;
  const bGit = backendRuntimeEvidence?.git;
  
  if (!fGit || !jGit || !bGit) return stop("MISSING_BUILD_IDENTITY");
  
  const fCommit = fGit.commitHash;
  const jCommit = jGit.commitHash;
  const bCommit = bGit.commitHash;
  
  if (!fCommit || !jCommit || !bCommit) return stop("MISSING_BUILD_IDENTITY");
  
  const isCommitValid = (c) => typeof c === 'string' && /^[a-f0-9]{40}$/.test(c);
  if (!isCommitValid(fCommit) || !isCommitValid(jCommit) || !isCommitValid(bCommit)) {
    return stop("INVALID_BUILD_IDENTITY");
  }

  if (fCommit !== jCommit || fCommit !== bCommit || jCommit !== bCommit) {
    return stop("CROSS_COMMIT_MISMATCH");
  }

  if (fGit.isClean !== true || jGit.isClean !== true || bGit.isClean !== true) {
    return stop("DIRTY_WORKSPACE");
  }

  const provenance = verifyRuntimeProvenance({
    frontendRuntimeIdentity,
    frontendManifest,
    javaIndex,
    artifactIntegrity
  });
  if (provenance.level !== 'CONFIRMED') return stop(provenance.stopReason);

  const findExactlyOneEdge = (type, matchFn) => {
    const matches = frontendManifest?.edges?.filter(e => e.type === type && matchFn(e)) || [];
    if (matches.length === 0) return { found: false, count: 0 };
    if (matches.length > 1) return { found: true, count: matches.length, multiple: true };
    return { found: true, count: 1, edge: matches[0] };
  };

  const matchingMappings = frontendManifest?.mappings?.filter(m => m.traceId === selectedTraceId) || [];
  if (matchingMappings.length === 0) return stop("NO_TRACE_ID_MAPPING");
  if (matchingMappings.length > 1) return stop("AMBIGUOUS_MAPPING");
  const mapping = matchingMappings[0];
  if (!isRepositoryRelativePath(mapping.file)) return stop("ABSOLUTE_PATH_DETECTED");

  addNode({ type: "UI_ELEMENT", traceId: selectedTraceId });
  addNode({ type: "UI_SOURCE", file: mapping.file, line: mapping.line, column: mapping.column, fileSha256: mapping.fileSha256 });
  addEdge({ from: "UI_ELEMENT", to: "UI_SOURCE", type: "MAPPED_TO" });

  let currentId = selectedTraceId;
  
  const jsxRes = findExactlyOneEdge("JSX_TO_EXPRESSION", e => e.from.traceId === currentId);
  if (jsxRes.multiple) return stop("AMBIGUOUS_JSX_EDGE");
  if (!jsxRes.found) return stop("NO_JSX_EDGE");
  addNode({ type: "EXPRESSION", id: jsxRes.edge.to.id, name: jsxRes.edge.to.name });
  addEdge({ from: "UI_SOURCE", to: "EXPRESSION", type: "JSX_TO_EXPRESSION" });
  currentId = jsxRes.edge.to.id;

  const identRes = findExactlyOneEdge("EXPRESSION_TO_IDENTIFIER", e => e.from.id === currentId);
  if (identRes.multiple) return stop("AMBIGUOUS_IDENTIFIER_EDGE");
  if (!identRes.found) return stop("NO_IDENTIFIER_EDGE");
  currentId = identRes.edge.to.id;

  const bindRes = findExactlyOneEdge("LEXICAL_BINDING", e => e.from.id === currentId);
  if (bindRes.multiple) return stop("AMBIGUOUS_BINDING_EDGE");
  if (!bindRes.found) return stop("NO_BINDING_EDGE");
  currentId = bindRes.edge.to.id;

  const callRes = findExactlyOneEdge("VARIABLE_TO_CALL", e => e.from.id === currentId);
  if (callRes.multiple) return stop("AMBIGUOUS_CALL_EDGE");
  if (!callRes.found) return stop("NO_CALL_EDGE");
  currentId = callRes.edge.to.id;

  const declRes = findExactlyOneEdge("CALL_TO_DECLARATION", e => e.from.id === currentId);
  if (declRes.multiple) return stop("AMBIGUOUS_DECLARATION_EDGE");
  if (!declRes.found) return stop("NO_DECLARATION_EDGE");
  addNode({ type: "HOOK", id: declRes.edge.to.id, name: declRes.edge.to.name });
  addEdge({ from: "EXPRESSION", to: "HOOK", type: "LEXICAL_BINDING" });
  currentId = declRes.edge.to.id;

  const visitedNetworkFunctions = new Set();
  for (let depth = 0; depth < 32; depth++) {
    if (visitedNetworkFunctions.has(currentId)) return stop("CYCLIC_NETWORK_WRAPPER");
    visitedNetworkFunctions.add(currentId);

    const callsiteRes = findExactlyOneEdge("FUNCTION_CONTAINS_HTTP_CALL", e => e.from.id === currentId);
    const delegationMatches = frontendManifest?.edges?.filter(edge =>
      (edge.type === "FUNCTION_CALLS_FUNCTION" || edge.type === "FUNCTION_USES_QUERY_HANDLER")
      && edge.from.id === currentId
    ) || [];

    if (callsiteRes.multiple || delegationMatches.length > 1 || (callsiteRes.found && delegationMatches.length > 0)) {
      return stop("AMBIGUOUS_HTTP_CALLSITE");
    }
    if (callsiteRes.found) {
      currentId = callsiteRes.edge.to.id;
      break;
    }
    if (delegationMatches.length === 0) return stop("NO_HTTP_CALLSITE");

    const delegation = delegationMatches[0];
    addNode({
      type: delegation.to.type === 'QUERY_HANDLER' ? 'QUERY_HANDLER' : 'NETWORK_WRAPPER',
      id: delegation.to.id,
      name: delegation.to.name,
      file: delegation.evidence?.file,
      line: delegation.evidence?.line,
      column: delegation.evidence?.column
    });
    addEdge({ from: currentId, to: delegation.to.id, type: delegation.type });
    currentId = delegation.to.id;

    if (depth === 31) return stop("NETWORK_WRAPPER_DEPTH_EXCEEDED");
  }

  const endpointRes = findExactlyOneEdge("HTTP_CALL_TARGETS_ENDPOINT", e => e.from.id === currentId);
  if (endpointRes.multiple) return stop("AMBIGUOUS_HTTP_ENDPOINT");
  if (!endpointRes.found) return stop("NO_HTTP_ENDPOINT");
  
  if (!frontendRuntimeEvidence || !Array.isArray(frontendRuntimeEvidence)) return stop("NO_FRONTEND_RUNTIME");
  
  const allowedMethods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD'];
  for (const ev of frontendRuntimeEvidence) {
    const keys = Object.keys(ev);
    if (keys.length !== 3) return stop("MALFORMED_RUNTIME_EVIDENCE");
    if (!ev.callSiteId || typeof ev.callSiteId !== 'string' || !/^[a-f0-9]{64}$/.test(ev.callSiteId)) return stop("MALFORMED_RUNTIME_EVIDENCE");
    if (!ev.method || typeof ev.method !== 'string' || !allowedMethods.includes(ev.method.toUpperCase())) return stop("MALFORMED_RUNTIME_EVIDENCE");
    if (!ev.pathname || typeof ev.pathname !== 'string' || !ev.pathname.startsWith('/') || ev.pathname.startsWith('//')) return stop("MALFORMED_RUNTIME_EVIDENCE");
  }

  const runtimeMatches = frontendRuntimeEvidence.filter(ev => ev.callSiteId === currentId);
  if (runtimeMatches.length === 0) return stop("NO_FRONTEND_RUNTIME_MATCH");
  
  const distinctFrontendEvidences = Array.from(new Set(runtimeMatches.map(e => JSON.stringify({ method: e.method, pathname: e.pathname }))));
  if (distinctFrontendEvidences.length > 1) return stop("AMBIGUOUS_RUNTIME_EVIDENCE");
  
  const method = runtimeMatches[0].method;
  const pathname = runtimeMatches[0].pathname;

  addNode({ type: "HTTP", method, pathname });
  addEdge({ from: "HOOK", to: "HTTP", type: "HTTP_CALL" });

  const backendEvArray = (backendRuntimeEvidence && backendRuntimeEvidence.evidence && Array.isArray(backendRuntimeEvidence.evidence)) 
    ? backendRuntimeEvidence.evidence 
    : (Array.isArray(backendRuntimeEvidence) ? backendRuntimeEvidence : null);

  if (!backendEvArray) return stop("NO_BACKEND_RUNTIME");
  
  for (const ev of backendEvArray) {
    if (!ev.httpMethod || !ev.pathname || !ev.canonicalHandlerIdentity || !ev.correlationId) return stop("MALFORMED_BACKEND_EVIDENCE");
    if (!allowedMethods.includes(ev.httpMethod.toUpperCase())) return stop("MALFORMED_BACKEND_EVIDENCE");
    if (!ev.pathname.startsWith('/') || ev.pathname.startsWith('//')) return stop("MALFORMED_BACKEND_EVIDENCE");
  }

  const backendMatches = backendEvArray.filter(e => e.pathname === pathname && e.httpMethod === method);
  if (backendMatches.length === 0) return stop("NO_BACKEND_RUNTIME_MATCH");
  
  const distinctBackendEvidences = Array.from(new Set(backendMatches.map(e => JSON.stringify({ identity: e.canonicalHandlerIdentity }))));
  if (distinctBackendEvidences.length > 1) return stop("AMBIGUOUS_BACKEND_RUNTIME_MATCH");
  
  const backendMatch = backendMatches[0];
  const handlerIdentity = backendMatch.canonicalHandlerIdentity;
  
  const javaRecords = (javaIndex && !Array.isArray(javaIndex) && javaIndex.records) ? javaIndex.records : (Array.isArray(javaIndex) ? javaIndex : []);
  const staticMatches = javaRecords.filter(r => r.canonicalIdentity === handlerIdentity);
  if (staticMatches.length === 0) return stop("NO_STATIC_CONTROLLER_MATCH");
  if (staticMatches.length > 1) return stop("AMBIGUOUS_STATIC_CONTROLLER_MATCH");
  
  const staticMatch = staticMatches[0];
  if (!isRepositoryRelativePath(staticMatch.relativeFile)) return stop("ABSOLUTE_PATH_DETECTED");

  addNode({ type: "CONTROLLER", file: staticMatch.relativeFile, line: staticMatch.line, column: staticMatch.column, identity: handlerIdentity, fileSha256: staticMatch.fileSha256 });
  addEdge({ from: "HTTP", to: "CONTROLLER", type: "SPRING_RUNTIME_RESOLVES_TO" });

  if (!backendMatch.serviceEvidences || backendMatch.serviceEvidences.length === 0) return stop("NO_SERVICE_EVIDENCE");
  
  const allServiceIdentities = [];
  for (const match of backendMatches) {
    const se = match.serviceEvidences || [];
    for (const ev of se) {
      if (ev.correlationId === match.correlationId) {
        allServiceIdentities.push(ev.canonicalServiceIdentity);
      }
    }
  }
  
  const distinctServiceIdentities = Array.from(new Set(allServiceIdentities));
  if (distinctServiceIdentities.length === 0) return stop("NO_MATCHING_CORRELATION");
  if (distinctServiceIdentities.length > 1) return stop("AMBIGUOUS_SERVICE_EXECUTION");
  
  const serviceIdentity = distinctServiceIdentities[0];

  const serviceStaticMatches = javaRecords.filter(r => r.canonicalIdentity === serviceIdentity);
  if (serviceStaticMatches.length === 0) return stop("NO_STATIC_SERVICE_MATCH");
  if (serviceStaticMatches.length > 1) return stop("AMBIGUOUS_STATIC_SERVICE_MATCH");
  
  const serviceStaticMatch = serviceStaticMatches[0];
  if (!isRepositoryRelativePath(serviceStaticMatch.relativeFile)) return stop("ABSOLUTE_PATH_DETECTED");

  const callsites = staticMatch.callsites || [];
  const callsiteMatches = callsites.filter(c => c.targetCanonicalIdentity === serviceIdentity);
  if (callsiteMatches.length === 0) return stop("NO_STATIC_CALLSITE_MATCH");
  if (callsiteMatches.length > 1) return stop("AMBIGUOUS_STATIC_CALLSITE_MATCH");

  addNode({ type: "SERVICE", file: serviceStaticMatch.relativeFile, line: serviceStaticMatch.line, column: serviceStaticMatch.column, identity: serviceIdentity, fileSha256: serviceStaticMatch.fileSha256 });
  addEdge({ from: "CONTROLLER", to: "SERVICE", type: "JAVA_INVOCATION_RESOLVES_TO" });

  // Persistence evidence resolution (TRACE-013C)
  const isRepositoryRecord = (r) => {
    if (!r || typeof r !== 'object') return false;
    return ('entityClass' in r) || ('inheritedFrom' in r) || ('inheritedSynthetic' in r) || ('tableName' in r);
  };

  const isLikelyRepoCallsite = (c) => {
    if (!c || !c.targetCanonicalIdentity) return false;
    const target = javaRecords.find(r => r.canonicalIdentity === c.targetCanonicalIdentity);
    if (target && isRepositoryRecord(target)) return true;
    if (typeof c.targetCanonicalIdentity === 'string' && /Repository#/i.test(c.targetCanonicalIdentity)) return true;
    return false;
  };

  const isUnsupportedPersistence = (target) => {
    if (!target) return false;
    const targetStr = typeof target === 'string' ? target : (target.targetCanonicalIdentity || target.canonicalRepositoryIdentity || target.canonicalIdentity || '');
    if (/JdbcTemplate|EntityManager|QueryDSL|CriteriaBuilder|java\.sql\.|javax\.sql\./i.test(targetStr)) return true;
    if (typeof target === 'object' && (target.unsupportedPersistencePattern || target.unsupported)) return true;
    return false;
  };

  const serviceCallsites = serviceStaticMatch.callsites || [];

  if (serviceCallsites.some(isUnsupportedPersistence)) {
    return stop("UNSUPPORTED_PERSISTENCE_PATTERN");
  }

  const allRepositoryIdentities = [];
  let hasMultipleReposInSingleMatch = false;
  for (const match of backendMatches) {
    const repos = Array.isArray(match.repositoryEvidences) ? match.repositoryEvidences : [];
    const reposForMatch = [];
    for (const ev of repos) {
      if (!ev || typeof ev !== 'object') return stop("MALFORMED_BACKEND_EVIDENCE");
      if (!ev.canonicalRepositoryIdentity || typeof ev.canonicalRepositoryIdentity !== 'string') {
        return stop("MALFORMED_BACKEND_EVIDENCE");
      }
      if (isUnsupportedPersistence(ev)) {
        return stop("UNSUPPORTED_PERSISTENCE_PATTERN");
      }
      if (ev.correlationId === match.correlationId) {
        allRepositoryIdentities.push(ev.canonicalRepositoryIdentity);
        reposForMatch.push(ev);
      }
    }
    if (reposForMatch.length > 1) {
      hasMultipleReposInSingleMatch = true;
    }
  }

  const hasRepoCallsite = serviceCallsites.some(isLikelyRepoCallsite);
  const hasExplicitEmptyRepoEvidences = backendMatches.some(m => Array.isArray(m.repositoryEvidences) && m.repositoryEvidences.length === 0);

  if (hasRepoCallsite || allRepositoryIdentities.length > 0 || hasExplicitEmptyRepoEvidences) {
    if (allRepositoryIdentities.length === 0) {
      return stop("NO_REPOSITORY_EVIDENCE");
    }

    const distinctRepoIdentities = Array.from(new Set(allRepositoryIdentities));
    if (distinctRepoIdentities.length > 1 || hasMultipleReposInSingleMatch) {
      return stop("AMBIGUOUS_REPOSITORY_EXECUTION");
    }

    const repoIdentity = distinctRepoIdentities[0];

    const repoStaticMatches = javaRecords.filter(r => r.canonicalIdentity === repoIdentity && isRepositoryRecord(r));
    if (repoStaticMatches.length === 0) return stop("NO_STATIC_REPOSITORY_MATCH");
    if (repoStaticMatches.length > 1) return stop("AMBIGUOUS_STATIC_REPOSITORY_MATCH");

    const repoStaticMatch = repoStaticMatches[0];

    if (repoStaticMatch.className) {
      const expectedInterface = repoIdentity.split('#')[0];
      if (repoStaticMatch.className !== expectedInterface) {
        return stop("NO_STATIC_REPOSITORY_MATCH");
      }
    }

    const repoCallsiteMatches = serviceCallsites.filter(c => c.targetCanonicalIdentity === repoIdentity);
    if (repoCallsiteMatches.length === 0) return stop("NO_STATIC_REPOSITORY_CALLSITE");
    if (repoCallsiteMatches.length > 1) return stop("AMBIGUOUS_STATIC_REPOSITORY_MATCH");

    if (serviceCallsites.filter(isLikelyRepoCallsite).length > 1) {
      return stop("AMBIGUOUS_REPOSITORY_EXECUTION");
    }

    if (repoStaticMatch.relativeFile && !isRepositoryRelativePath(repoStaticMatch.relativeFile)) {
      return stop("ABSOLUTE_PATH_DETECTED");
    }

    addNode({
      type: "REPOSITORY",
      identity: repoIdentity,
      file: repoStaticMatch.relativeFile || null,
      line: repoStaticMatch.line ?? null,
      column: repoStaticMatch.column ?? null,
      fileSha256: repoStaticMatch.fileSha256 || null
    });
    addEdge({ from: "SERVICE", to: "REPOSITORY", type: "SERVICE_CALLS_REPOSITORY" });

    if (repoStaticMatch.ambiguousEntityMapping) {
      return stop("AMBIGUOUS_ENTITY_MAPPING");
    }

    const entityClass = repoStaticMatch.entityClass;
    if (!entityClass || typeof entityClass !== 'string' || entityClass.trim() === '') {
      return stop("UNRESOLVED_REPOSITORY_ENTITY");
    }

    const entityStaticMatch = javaRecords.find(r => r.className === entityClass || r.canonicalIdentity === entityClass);
    const entityFile = entityStaticMatch?.relativeFile || repoStaticMatch.entityFile || null;
    if (entityFile && !isRepositoryRelativePath(entityFile)) {
      return stop("ABSOLUTE_PATH_DETECTED");
    }

    addNode({
      type: "ENTITY",
      className: entityClass,
      file: entityFile,
      line: entityStaticMatch?.line ?? repoStaticMatch.entityLine ?? null,
      column: entityStaticMatch?.column ?? repoStaticMatch.entityColumn ?? null,
      fileSha256: entityStaticMatch?.fileSha256 ?? repoStaticMatch.entityFileSha256 ?? null
    });
    addEdge({ from: "REPOSITORY", to: "ENTITY", type: "REPOSITORY_MANAGES_ENTITY" });

    if (repoStaticMatch.ambiguousTableMapping) {
      return stop("AMBIGUOUS_ENTITY_MAPPING");
    }

    const tableName = repoStaticMatch.tableName;
    if (!tableName || typeof tableName !== 'string' || tableName.trim() === '') {
      return stop("UNRESOLVED_TABLE_MAPPING");
    }

    addNode({
      type: "TABLE",
      tableName: tableName,
      schema: repoStaticMatch.tableSchema || null,
      catalog: repoStaticMatch.tableCatalog || null
    });
    addEdge({ from: "ENTITY", to: "TABLE", type: "ENTITY_MAPS_TO_TABLE" });
  }

  result.level = "CONFIRMED";
  return result;
}
