import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  verifyProjectTopology,
  ProjectTopologyError
} from './project-topology.js';
import {
  verifyTargetPlan,
  MultiTargetError
} from './multi-target.js';

export const BUILD_VARIANT_ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'ERR_BUILD_VARIANT_INVALID_ARGUMENT',
  PLAN_INVALID: 'ERR_BUILD_VARIANT_PLAN_INVALID',
  CONFIG_MALFORMED: 'ERR_BUILD_VARIANT_CONFIG_MALFORMED',
  UNSUPPORTED_SCHEMA: 'ERR_BUILD_VARIANT_UNSUPPORTED_SCHEMA',
  UNSUPPORTED_SYNTAX: 'ERR_BUILD_VARIANT_UNSUPPORTED_SYNTAX',
  VARIANT_DUPLICATE_ID: 'ERR_BUILD_VARIANT_DUPLICATE_ID',
  OVERLAY_DUPLICATE_ID: 'ERR_BUILD_VARIANT_OVERLAY_DUPLICATE_ID',
  VARIANT_UNKNOWN: 'ERR_BUILD_VARIANT_UNKNOWN',
  SELECTION_MISSING: 'ERR_BUILD_VARIANT_SELECTION_MISSING',
  SELECTION_AMBIGUOUS: 'ERR_BUILD_VARIANT_SELECTION_AMBIGUOUS',
  SELECTION_NONDETERMINISTIC: 'ERR_BUILD_VARIANT_SELECTION_NONDETERMINISTIC',
  OVERLAY_MISSING: 'ERR_BUILD_VARIANT_OVERLAY_MISSING',
  OVERLAY_CYCLE: 'ERR_BUILD_VARIANT_OVERLAY_CYCLE',
  OVERLAY_CONFLICT: 'ERR_BUILD_VARIANT_OVERLAY_CONFLICT',
  OVERLAY_RELATION_UNSUPPORTED: 'ERR_BUILD_VARIANT_OVERLAY_RELATION_UNSUPPORTED',
  TARGET_MISMATCH: 'ERR_BUILD_VARIANT_TARGET_MISMATCH',
  TOPOLOGY_NODE_MISMATCH: 'ERR_BUILD_VARIANT_TOPOLOGY_NODE_MISMATCH',
  TARGET_PLAN_MISMATCH: 'ERR_BUILD_VARIANT_TARGET_PLAN_MISMATCH',
  TOPOLOGY_MISMATCH: 'ERR_BUILD_VARIANT_TOPOLOGY_MISMATCH',
  GIT_IDENTITY: 'ERR_BUILD_VARIANT_GIT_IDENTITY',
  COMMIT_MISMATCH: 'ERR_BUILD_VARIANT_COMMIT_MISMATCH',
  REPOSITORY_DIRTY: 'ERR_BUILD_VARIANT_REPOSITORY_DIRTY',
  ABSOLUTE_PATH_FORBIDDEN: 'ERR_BUILD_VARIANT_ABSOLUTE_PATH_FORBIDDEN',
  PATH_ESCAPE: 'ERR_BUILD_VARIANT_PATH_ESCAPE',
  SOURCE_MISSING: 'ERR_BUILD_VARIANT_SOURCE_MISSING',
  SOURCE_UNTRACKED: 'ERR_BUILD_VARIANT_SOURCE_UNTRACKED',
  SOURCE_COMMIT_MISMATCH: 'ERR_BUILD_VARIANT_SOURCE_COMMIT_MISMATCH',
  SOURCE_CHECKSUM_MISMATCH: 'ERR_BUILD_VARIANT_SOURCE_CHECKSUM_MISMATCH',
  EFFECTIVE_CHECKSUM_MISMATCH: 'ERR_BUILD_VARIANT_EFFECTIVE_CHECKSUM_MISMATCH',
  PLAN_CHECKSUM_MISMATCH: 'ERR_BUILD_VARIANT_PLAN_CHECKSUM_MISMATCH'
});

export class BuildVariantError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BuildVariantError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new BuildVariantError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort(compareText).map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value, allowed, code = BUILD_VARIANT_ERROR_CODES.CONFIG_MALFORMED) {
  if (!object(value)) fail(code, 'Build variant configuration must contain JSON objects at declared object positions.');
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(code, `Unsupported build variant field: ${key}`);
  }
}

function parseJsonStrict(text, code = BUILD_VARIANT_ERROR_CODES.UNSUPPORTED_SYNTAX) {
  let cursor = 0;
  const whitespace = () => {
    while (cursor < text.length && /\s/u.test(text[cursor])) cursor++;
  };
  const malformed = () => fail(code, 'Configuration source is not supported strict JSON.');
  const string = () => {
    const start = cursor++;
    let escaped = false;
    while (cursor < text.length) {
      const char = text[cursor++];
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        try { return JSON.parse(text.slice(start, cursor)); } catch { malformed(); }
      } else if (char.charCodeAt(0) < 0x20) {
        malformed();
      }
    }
    malformed();
  };
  const value = () => {
    whitespace();
    const char = text[cursor];
    if (char === '"') return string();
    if (char === '{') {
      cursor++;
      const result = Object.create(null);
      const seen = new Set();
      whitespace();
      if (text[cursor] === '}') { cursor++; return result; }
      while (cursor < text.length) {
        whitespace();
        if (text[cursor] !== '"') malformed();
        const key = string();
        if (seen.has(key) || key === '__proto__' || key === 'prototype' || key === 'constructor') {
          fail(code, 'Configuration source contains a duplicate or unsafe JSON key.');
        }
        seen.add(key);
        whitespace();
        if (text[cursor++] !== ':') malformed();
        result[key] = value();
        whitespace();
        if (text[cursor] === '}') { cursor++; return result; }
        if (text[cursor++] !== ',') malformed();
      }
      malformed();
    }
    if (char === '[') {
      cursor++;
      const result = [];
      whitespace();
      if (text[cursor] === ']') { cursor++; return result; }
      while (cursor < text.length) {
        result.push(value());
        whitespace();
        if (text[cursor] === ']') { cursor++; return result; }
        if (text[cursor++] !== ',') malformed();
      }
      malformed();
    }
    const rest = text.slice(cursor);
    const literal = /^(?:true|false|null)/u.exec(rest);
    if (literal) {
      cursor += literal[0].length;
      return literal[0] === 'true' ? true : literal[0] === 'false' ? false : null;
    }
    const number = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/u.exec(rest);
    if (number) {
      cursor += number[0].length;
      const parsed = Number(number[0]);
      if (!Number.isFinite(parsed)) malformed();
      return parsed;
    }
    malformed();
  };
  const parsed = value();
  whitespace();
  if (cursor !== text.length) malformed();
  return parsed;
}

function runGit(repositoryRoot, args, code = BUILD_VARIANT_ERROR_CODES.GIT_IDENTITY) {
  const result = spawnSync('git', ['-C', repositoryRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) fail(code, 'Build variant Git provenance cannot be established.');
  return result.stdout.trim();
}

function readGitIdentity(repositoryRoot) {
  const commitHash = runGit(repositoryRoot, ['rev-parse', 'HEAD']);
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) fail(BUILD_VARIANT_ERROR_CODES.GIT_IDENTITY, 'Build variants require an exact lowercase Git commit.');
  if (runGit(repositoryRoot, ['status', '--porcelain', '--untracked-files=all']) !== '') {
    fail(BUILD_VARIANT_ERROR_CODES.REPOSITORY_DIRTY, 'Build variant resolution requires a clean repository.');
  }
  return commitHash;
}

function safeRelativeFile(repositoryRoot, requestedPath) {
  if (typeof requestedPath !== 'string' || !requestedPath || requestedPath.includes('\\') || requestedPath.includes(':') || isAbsolute(requestedPath)) {
    fail(BUILD_VARIANT_ERROR_CODES.ABSOLUTE_PATH_FORBIDDEN, 'Build variant configuration sources must use repository-relative POSIX paths.');
  }
  const parts = requestedPath.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    fail(BUILD_VARIANT_ERROR_CODES.PATH_ESCAPE, 'Build variant configuration source escapes the repository.');
  }
  const candidate = resolve(repositoryRoot, ...parts);
  if (!existsSync(candidate) || (!lstatSync(candidate).isFile() && !lstatSync(candidate).isSymbolicLink())) {
    fail(BUILD_VARIANT_ERROR_CODES.SOURCE_MISSING, 'A required build variant overlay source is missing.');
  }
  const canonical = realpathSync(candidate);
  const rel = relative(repositoryRoot, canonical);
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) {
    fail(BUILD_VARIANT_ERROR_CODES.PATH_ESCAPE, 'Build variant configuration source resolves outside the repository.');
  }
  return candidate;
}

function readTrackedSource(repositoryRoot, requestedPath, commitHash, parse = true) {
  const path = safeRelativeFile(repositoryRoot, requestedPath);
  const tracked = runGit(repositoryRoot, ['ls-files', '--error-unmatch', '--', requestedPath], BUILD_VARIANT_ERROR_CODES.SOURCE_UNTRACKED);
  if (!tracked) fail(BUILD_VARIANT_ERROR_CODES.SOURCE_UNTRACKED, 'Build variant configuration sources must be tracked by Git.');
  const committedBlob = runGit(repositoryRoot, ['rev-parse', `${commitHash}:${requestedPath}`], BUILD_VARIANT_ERROR_CODES.SOURCE_COMMIT_MISMATCH);
  const workingBlob = runGit(repositoryRoot, ['hash-object', `--path=${requestedPath}`, '--', requestedPath], BUILD_VARIANT_ERROR_CODES.SOURCE_COMMIT_MISMATCH);
  if (committedBlob !== workingBlob) {
    fail(BUILD_VARIANT_ERROR_CODES.SOURCE_COMMIT_MISMATCH, 'Build variant configuration source bytes do not match the selected commit.');
  }
  const bytes = readFileSync(path);
  return {
    path: requestedPath,
    sourceSha256: sha256(bytes),
    value: parse ? parseJsonStrict(bytes.toString('utf8')) : null
  };
}

function identifier(value, kind) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/u.test(value)) {
    fail(BUILD_VARIANT_ERROR_CODES.CONFIG_MALFORMED, `${kind} must be an explicit stable identifier.`);
  }
  return value;
}

function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort(compareText).map(key => [key, clone(value[key])]));
  return value;
}

function leafPaths(value, prefix = '') {
  if (object(value) && Object.keys(value).length > 0) {
    return Object.keys(value).sort(compareText).flatMap(key => leafPaths(value[key], prefix ? `${prefix}.${key}` : key));
  }
  return [prefix];
}

function mergeSettings(base, overlay, overlayId, origins, prefix = '') {
  for (const key of Object.keys(overlay).sort(compareText)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const next = overlay[key];
    if (object(next) && object(base[key])) {
      mergeSettings(base[key], next, overlayId, origins, path);
      continue;
    }
    for (const existing of [...origins.keys()]) {
      if (existing === path || existing.startsWith(`${path}.`)) origins.delete(existing);
    }
    base[key] = clone(next);
    for (const leaf of leafPaths(next, path)) origins.set(leaf, overlayId);
  }
}

function sensitiveSegment(segment) {
  const normalized = segment.toLowerCase().replace(/[^a-z0-9]/gu, '');
  return [
    'authorization', 'cookie', 'cookies', 'credential', 'credentials', 'password', 'passwd',
    'secret', 'secrets', 'token', 'accesstoken', 'refreshtoken', 'apikey', 'privatekey',
    'clientsecret', 'connectionstring', 'databasepassword', 'databaseurl', 'dbpassword'
  ].some(name => normalized === name || normalized.endsWith(name));
}

function sanitizeSettings(value, origins, protectedSettings, prefix = '') {
  if (Array.isArray(value)) return value.map(item => sanitizeSettings(item, origins, protectedSettings, prefix));
  if (!object(value)) return value;
  const result = {};
  for (const key of Object.keys(value).sort(compareText)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (sensitiveSegment(key)) {
      const source = origins.get(path) || [...origins].find(([candidate]) => candidate.startsWith(`${path}.`))?.[1] || null;
      result[key] = { protection: 'OMITTED_SENSITIVE_VALUE' };
      protectedSettings.push({ path, overlayId: source, protection: 'OMITTED_SENSITIVE_VALUE' });
    } else {
      result[key] = sanitizeSettings(value[key], origins, protectedSettings, path);
    }
  }
  return result;
}

function targetDeclarationHash(targetId, selection, variant, overlayChain) {
  return sha256(canonicalJson({
    targetId,
    selection,
    variant,
    overlays: overlayChain.map(overlay => overlay.definition)
  }));
}

function buildPlan({ repositoryRoot, topology, targetPlan, configurationPath = 'trace.config.json' }) {
  if (!repositoryRoot || typeof repositoryRoot !== 'string' || !object(topology) || !object(targetPlan)) {
    fail(BUILD_VARIANT_ERROR_CODES.INVALID_ARGUMENT, 'repositoryRoot, topology, and targetPlan are required.');
  }
  const root = realpathSync(resolve(repositoryRoot));
  const commitHash = readGitIdentity(root);
  if (topology.git?.commitHash !== commitHash) fail(BUILD_VARIANT_ERROR_CODES.COMMIT_MISMATCH, 'Topology commit does not match repository HEAD.');
  if (targetPlan.git?.commitHash !== commitHash) fail(BUILD_VARIANT_ERROR_CODES.COMMIT_MISMATCH, 'Target plan commit does not match repository HEAD.');
  try {
    verifyProjectTopology(topology, { expectedHead: commitHash });
  } catch (error) {
    if (error instanceof ProjectTopologyError) fail(BUILD_VARIANT_ERROR_CODES.TOPOLOGY_MISMATCH, 'Project topology verification failed for build variants.');
    throw error;
  }
  try {
    verifyTargetPlan(targetPlan, { expectedHead: commitHash, expectedTopologyHash: topology.topologySha256, topology });
  } catch (error) {
    if (error instanceof MultiTargetError) fail(BUILD_VARIANT_ERROR_CODES.TARGET_PLAN_MISMATCH, 'TRACE-020 target plan verification failed for build variants.');
    throw error;
  }

  const configSource = readTrackedSource(root, configurationPath, commitHash);
  const rawConfig = configSource.value;
  if (!object(rawConfig)) fail(BUILD_VARIANT_ERROR_CODES.CONFIG_MALFORMED, 'trace.config.json must be an object.');
  if (!Object.hasOwn(rawConfig, 'buildVariants')) return null;
  const declaration = rawConfig.buildVariants;
  exactKeys(declaration, ['version', 'overlays', 'variants', 'selections']);
  if (declaration.version !== '1.0.0') fail(BUILD_VARIANT_ERROR_CODES.UNSUPPORTED_SCHEMA, 'Unsupported buildVariants schema version.');
  if (!Array.isArray(declaration.overlays) || !Array.isArray(declaration.variants) || !Array.isArray(declaration.selections)) {
    fail(BUILD_VARIANT_ERROR_CODES.CONFIG_MALFORMED, 'buildVariants overlays, variants, and selections must be arrays.');
  }

  const plannedTargets = new Map(targetPlan.targets.map(target => [target.targetId, target]));
  const overlayMap = new Map();
  const sourceOwners = new Map();
  const sourceCache = new Map();
  for (const definition of declaration.overlays) {
    exactKeys(definition, ['overlayId', 'targetId', 'source', 'relation']);
    const overlayId = identifier(definition.overlayId, 'overlayId');
    const targetId = identifier(definition.targetId, 'overlay targetId');
    if (overlayMap.has(overlayId)) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_DUPLICATE_ID, 'Duplicate overlayId definition.');
    if (!plannedTargets.has(targetId)) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Overlay references a target outside the TRACE-020 plan.');
    if (definition.relation !== undefined) {
      exactKeys(definition.relation, ['kind', 'overlayId']);
      if (definition.relation.kind !== 'extends') {
        fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_RELATION_UNSUPPORTED, 'Only the explicit extends overlay relation is supported.');
      }
      identifier(definition.relation.overlayId, 'extended overlayId');
    }
    if (typeof definition.source !== 'string') fail(BUILD_VARIANT_ERROR_CODES.CONFIG_MALFORMED, 'Overlay source must be a repository-relative path.');
    const priorOwner = sourceOwners.get(definition.source);
    if (priorOwner) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_CONFLICT, 'Each overlay source must have exactly one target-scoped definition.');
    sourceOwners.set(definition.source, { targetId, overlayId });
    if (!sourceCache.has(definition.source)) {
      const source = readTrackedSource(root, definition.source, commitHash);
      exactKeys(source.value, ['version', 'settings']);
      if (source.value.version !== '1.0.0') fail(BUILD_VARIANT_ERROR_CODES.UNSUPPORTED_SCHEMA, 'Unsupported overlay source schema version.');
      if (!object(source.value.settings)) fail(BUILD_VARIANT_ERROR_CODES.CONFIG_MALFORMED, 'Overlay settings must be a JSON object.');
      sourceCache.set(definition.source, source);
    }
    overlayMap.set(overlayId, { definition: clone(definition), source: sourceCache.get(definition.source) });
  }
  const checkedRelations = new Set();
  const validateRelation = (overlayId, stack = []) => {
    if (checkedRelations.has(overlayId)) return;
    const overlay = overlayMap.get(overlayId);
    if (!overlay) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_MISSING, 'Overlay extends relation references a missing overlay.');
    if (stack.includes(overlayId)) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_CYCLE, 'Overlay extends relation contains a cycle.');
    if (overlay.definition.relation) {
      const parent = overlayMap.get(overlay.definition.relation.overlayId);
      if (!parent) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_MISSING, 'Overlay extends relation references a missing overlay.');
      if (parent.definition.targetId !== overlay.definition.targetId) {
        fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Overlay extends relation crosses target boundaries.');
      }
      validateRelation(parent.definition.overlayId, [...stack, overlayId]);
    }
    checkedRelations.add(overlayId);
  };
  for (const overlayId of overlayMap.keys()) validateRelation(overlayId);

  const variantMap = new Map();
  const variantsByTarget = new Map();
  for (const variant of declaration.variants) {
    exactKeys(variant, ['variantId', 'targetId', 'kind', 'name', 'overlays']);
    const variantId = identifier(variant.variantId, 'variantId');
    const targetId = identifier(variant.targetId, 'variant targetId');
    if (variantMap.has(variantId)) fail(BUILD_VARIANT_ERROR_CODES.VARIANT_DUPLICATE_ID, 'Duplicate variantId definition.');
    if (!plannedTargets.has(targetId)) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Variant references a target outside the TRACE-020 plan.');
    if (typeof variant.kind !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/u.test(variant.kind) || typeof variant.name !== 'string' || !variant.name.trim()) {
      fail(BUILD_VARIANT_ERROR_CODES.CONFIG_MALFORMED, 'Variant kind and name must be explicit deterministic strings.');
    }
    if (!Array.isArray(variant.overlays) || variant.overlays.some(item => typeof item !== 'string')) {
      fail(BUILD_VARIANT_ERROR_CODES.CONFIG_MALFORMED, 'Variant overlays must be an explicit ordered array of overlay IDs.');
    }
    const directOverlayIds = new Set();
    for (const overlayId of variant.overlays) {
      identifier(overlayId, 'variant overlayId');
      if (directOverlayIds.has(overlayId)) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_CONFLICT, 'Variant repeats an overlay definition.');
      directOverlayIds.add(overlayId);
      const overlay = overlayMap.get(overlayId);
      if (!overlay) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_MISSING, 'Variant references a missing required overlay.');
      if (overlay.definition.targetId !== targetId) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Variant references an overlay for another target.');
    }
    const copy = clone(variant);
    variantMap.set(variantId, copy);
    if (!variantsByTarget.has(targetId)) variantsByTarget.set(targetId, []);
    variantsByTarget.get(targetId).push(copy);
  }

  const selectionMap = new Map();
  for (const selection of declaration.selections) {
    if (object(selection) && Object.keys(selection).some(key => ['environment', 'env', 'fromEnvironment', 'machine', 'shell'].includes(key))) {
      fail(BUILD_VARIANT_ERROR_CODES.SELECTION_NONDETERMINISTIC, 'Machine or environment-dependent variant selection is forbidden.');
    }
    exactKeys(selection, ['targetId', 'variantId']);
    const targetId = identifier(selection.targetId, 'selection targetId');
    const variantId = identifier(selection.variantId, 'selected variantId');
    if (!plannedTargets.has(targetId)) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Selection references a target outside the TRACE-020 plan.');
    if (selectionMap.has(targetId)) fail(BUILD_VARIANT_ERROR_CODES.SELECTION_AMBIGUOUS, 'A target has multiple authoritative variant selections.');
    selectionMap.set(targetId, { targetId, variantId });
  }

  const resolvedTargets = [];
  for (const target of [...targetPlan.targets].sort((a, b) => compareText(a.targetId, b.targetId))) {
    const selection = selectionMap.get(target.targetId);
    if (!selection) {
      const count = variantsByTarget.get(target.targetId)?.length || 0;
      fail(count > 1 ? BUILD_VARIANT_ERROR_CODES.SELECTION_AMBIGUOUS : BUILD_VARIANT_ERROR_CODES.SELECTION_MISSING, 'Every TRACE-020 target requires one explicit variant selection.');
    }
    const variant = variantMap.get(selection.variantId);
    if (!variant) fail(BUILD_VARIANT_ERROR_CODES.VARIANT_UNKNOWN, 'Selected variantId is not declared.');
    if (variant.targetId !== target.targetId) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Selected variant belongs to a different target.');
    if (target.topologyNodeId !== topology.nodes.find(node => node.nodeId === target.topologyNodeId)?.nodeId) {
      fail(BUILD_VARIANT_ERROR_CODES.TOPOLOGY_NODE_MISMATCH, 'Target topologyNodeId is not present in the verified topology.');
    }

    const chain = [];
    const applied = new Set();
    const visit = (overlayId, stack = []) => {
      const overlay = overlayMap.get(overlayId);
      if (!overlay) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_MISSING, 'Variant references a missing required overlay.');
      if (overlay.definition.targetId !== target.targetId) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Overlay cannot be applied to a different target.');
      if (stack.includes(overlayId)) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_CYCLE, 'Overlay extends relation contains a cycle.');
      if (overlay.definition.relation) visit(overlay.definition.relation.overlayId, [...stack, overlayId]);
      if (applied.has(overlayId)) fail(BUILD_VARIANT_ERROR_CODES.OVERLAY_CONFLICT, 'Overlay chain applies the same definition more than once.');
      applied.add(overlayId);
      chain.push(overlay);
    };
    for (const overlayId of variant.overlays) visit(overlayId);

    const merged = {};
    const origins = new Map();
    for (const overlay of chain) mergeSettings(merged, overlay.source.value.settings, overlay.definition.overlayId, origins);
    const protectedSettings = [];
    const safeSettings = sanitizeSettings(merged, origins, protectedSettings);
    protectedSettings.sort((a, b) => compareText(a.path, b.path));
    const settingSources = [...origins].sort(([left], [right]) => compareText(left, right)).map(([path, overlayId]) => ({ path, overlayId }));
    const overlayChain = chain.map((overlay, precedence) => ({
      precedence,
      overlayId: overlay.definition.overlayId,
      source: overlay.definition.source,
      sourceSha256: overlay.source.sourceSha256
    }));
    const effectiveConfiguration = {
      variant: { variantId: variant.variantId, kind: variant.kind, name: variant.name },
      overlaySources: overlayChain.map(({ precedence, overlayId, sourceSha256 }) => ({ precedence, overlayId, sourceSha256 })),
      settings: safeSettings,
      settingSources,
      protectedSettings
    };
    const declarationSha256 = targetDeclarationHash(target.targetId, selection, variant, chain);
    resolvedTargets.push({
      targetId: target.targetId,
      topologyNodeId: target.topologyNodeId,
      variantId: variant.variantId,
      variantKind: variant.kind,
      variantName: variant.name,
      configurationSources: [
        { path: configurationPath, sourceKind: 'target-declaration', sourceSha256: declarationSha256 },
        ...overlayChain.map(item => ({ path: item.source, sourceKind: 'json-overlay', sourceSha256: item.sourceSha256 }))
      ],
      overlayChain,
      gitCommit: commitHash,
      topologySha256: topology.topologySha256,
      targetPlanSha256: targetPlan.targetPlanSha256,
      effectiveConfiguration,
      effectiveConfigurationSha256: sha256(canonicalJson(effectiveConfiguration))
    });
  }
  if (selectionMap.size !== targetPlan.targets.length) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Variant selection set does not exactly match the TRACE-020 target set.');

  const planWithoutDigest = {
    schemaVersion: '1.0.0',
    strategy: 'build-variant-plan',
    git: { commitHash, isClean: true },
    configuration: { path: configurationPath, sourceSha256: configSource.sourceSha256 },
    topologySha256: topology.topologySha256,
    targetPlanSha256: targetPlan.targetPlanSha256,
    targetCount: resolvedTargets.length,
    targets: resolvedTargets
  };
  return { ...planWithoutDigest, variantPlanSha256: sha256(canonicalJson(planWithoutDigest)) };
}

function verifyStructure(plan, options = {}) {
  if (!object(plan) || plan.schemaVersion !== '1.0.0' || plan.strategy !== 'build-variant-plan') {
    fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Build variant plan schema or strategy is invalid.');
  }
  if (!object(plan.git) || !/^[a-f0-9]{40}$/u.test(plan.git.commitHash || '') || plan.git.isClean !== true) {
    fail(BUILD_VARIANT_ERROR_CODES.GIT_IDENTITY, 'Build variant plan Git provenance is invalid.');
  }
  const validPath = value => typeof value === 'string'
    && value.length > 0
    && !value.includes('\\')
    && !value.includes(':')
    && !isAbsolute(value)
    && value.split('/').every(part => part && part !== '.' && part !== '..');
  if (!object(plan.configuration)
      || !validPath(plan.configuration.path)
      || !/^[a-f0-9]{64}$/u.test(plan.configuration.sourceSha256 || '')) {
    fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Build variant configuration source provenance is invalid.');
  }
  if (!/^[a-f0-9]{64}$/u.test(plan.topologySha256 || '')) {
    fail(BUILD_VARIANT_ERROR_CODES.TOPOLOGY_MISMATCH, 'Build variant plan topology hash is invalid.');
  }
  if (!/^[a-f0-9]{64}$/u.test(plan.targetPlanSha256 || '')) {
    fail(BUILD_VARIANT_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Build variant target-plan hash is invalid.');
  }
  if (options.expectedHead && plan.git.commitHash !== options.expectedHead) fail(BUILD_VARIANT_ERROR_CODES.COMMIT_MISMATCH, 'Build variant plan commit does not match expected HEAD.');
  if (options.expectedTopologyHash && plan.topologySha256 !== options.expectedTopologyHash) fail(BUILD_VARIANT_ERROR_CODES.TOPOLOGY_MISMATCH, 'Build variant plan topology hash mismatch.');
  if (options.expectedTargetPlanHash && plan.targetPlanSha256 !== options.expectedTargetPlanHash) fail(BUILD_VARIANT_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Build variant plan target-plan hash mismatch.');
  if (!Array.isArray(plan.targets) || plan.targetCount !== plan.targets.length) fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Build variant target count is invalid.');
  let previous = null;
  for (const target of plan.targets) {
    if (!object(target) || typeof target.targetId !== 'string' || (previous !== null && compareText(previous, target.targetId) >= 0)) {
      fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Build variant targets are malformed, duplicated, or unsorted.');
    }
    previous = target.targetId;
    if ([target.topologyNodeId, target.variantId, target.variantKind, target.variantName]
      .some(value => typeof value !== 'string' || !value)) {
      fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Resolved target variant identity is malformed.');
    }
    if (target.gitCommit !== plan.git.commitHash) fail(BUILD_VARIANT_ERROR_CODES.COMMIT_MISMATCH, 'Resolved target commit mismatch.');
    if (target.topologySha256 !== plan.topologySha256) fail(BUILD_VARIANT_ERROR_CODES.TOPOLOGY_MISMATCH, 'Resolved target topology hash mismatch.');
    if (target.targetPlanSha256 !== plan.targetPlanSha256) fail(BUILD_VARIANT_ERROR_CODES.TARGET_PLAN_MISMATCH, 'Resolved target plan hash mismatch.');
    if (!Array.isArray(target.overlayChain) || target.overlayChain.some((item, index) => !object(item) || item.precedence !== index || !/^[a-f0-9]{64}$/u.test(item.sourceSha256 || ''))) {
      fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Resolved target overlay chain is malformed or unordered.');
    }
    if (target.overlayChain.some(item => !validPath(item.source) || typeof item.overlayId !== 'string' || !item.overlayId)) {
      fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Resolved target overlay source is invalid.');
    }
    if (!Array.isArray(target.configurationSources)
        || target.configurationSources.some(source => !object(source)
          || !validPath(source.path)
          || !['target-declaration', 'json-overlay'].includes(source.sourceKind)
          || !/^[a-f0-9]{64}$/u.test(source.sourceSha256 || ''))) {
      fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Resolved target configuration-source provenance is invalid.');
    }
    if (!object(target.effectiveConfiguration) || target.effectiveConfigurationSha256 !== sha256(canonicalJson(target.effectiveConfiguration))) {
      fail(BUILD_VARIANT_ERROR_CODES.EFFECTIVE_CHECKSUM_MISMATCH, 'Effective target configuration checksum mismatch.');
    }
    const serialized = canonicalJson(target.effectiveConfiguration);
    if (/bearer\s+[a-z0-9._~-]|"(?:password|token|authorization|cookie|privatekey)"\s*:\s*"(?!OMITTED)/iu.test(serialized)) {
      fail(BUILD_VARIANT_ERROR_CODES.PLAN_INVALID, 'Effective target configuration contains forbidden sensitive values.');
    }
  }
  const { variantPlanSha256, ...withoutDigest } = plan;
  if (!/^[a-f0-9]{64}$/u.test(variantPlanSha256 || '') || variantPlanSha256 !== sha256(canonicalJson(withoutDigest))) {
    fail(BUILD_VARIANT_ERROR_CODES.PLAN_CHECKSUM_MISMATCH, 'Build variant plan checksum mismatch.');
  }
  return true;
}

function variantBinding(target) {
  return {
    targetId: target.targetId,
    topologyNodeId: target.topologyNodeId,
    variantId: target.variantId,
    variantKind: target.variantKind,
    variantName: target.variantName,
    effectiveConfigurationSha256: target.effectiveConfigurationSha256
  };
}

function verifyGeneratedArtifacts(plan, options) {
  if (!options.artifactsRoot || !options.targetPlan) return;
  const artifactRoot = realpathSync(resolve(options.artifactsRoot));
  const targetMap = new Map(options.targetPlan.targets.map(target => [target.targetId, target]));
  const multiTargetLayout = existsSync(resolve(artifactRoot, 'targets'));
  for (const target of plan.targets) {
    const plannedTarget = targetMap.get(target.targetId);
    if (!plannedTarget || plannedTarget.topologyNodeId !== target.topologyNodeId) {
      fail(BUILD_VARIANT_ERROR_CODES.TOPOLOGY_NODE_MISMATCH, 'Resolved variant target identity does not match TRACE-020.');
    }
    const requestedTargetRoot = multiTargetLayout ? resolve(artifactRoot, plannedTarget.artifactSubdir) : artifactRoot;
    if (!existsSync(requestedTargetRoot)) fail(BUILD_VARIANT_ERROR_CODES.SOURCE_MISSING, 'Resolved target artifact directory is missing.');
    const targetRoot = realpathSync(requestedTargetRoot);
    const relTargetRoot = relative(artifactRoot, targetRoot);
    if (relTargetRoot.startsWith('..') || isAbsolute(relTargetRoot)) {
      fail(BUILD_VARIANT_ERROR_CODES.PATH_ESCAPE, 'Resolved target artifact directory escapes the artifact root.');
    }
    const containedArtifact = (name, missingMessage) => {
      const candidate = resolve(targetRoot, name);
      if (!existsSync(candidate)) fail(BUILD_VARIANT_ERROR_CODES.SOURCE_MISSING, missingMessage);
      const canonical = realpathSync(candidate);
      const rel = relative(artifactRoot, canonical);
      if (rel.startsWith('..') || isAbsolute(rel)) fail(BUILD_VARIANT_ERROR_CODES.PATH_ESCAPE, 'Resolved target artifact file escapes the artifact root.');
      return canonical;
    };
    const resolvedPath = containedArtifact('resolved-configuration.json', 'Resolved target configuration artifact is missing.');
    const resolvedBytes = readFileSync(resolvedPath);
    let resolvedArtifact;
    try { resolvedArtifact = parseJsonStrict(resolvedBytes.toString('utf8'), BUILD_VARIANT_ERROR_CODES.PLAN_INVALID); } catch (error) { throw error; }
    if (canonicalJson(resolvedArtifact) !== canonicalJson(target)) {
      fail(BUILD_VARIANT_ERROR_CODES.EFFECTIVE_CHECKSUM_MISMATCH, 'Resolved target configuration artifact was tampered.');
    }

    const expectedBinding = variantBinding(target);
    if (multiTargetLayout) {
      const targetManifestPath = containedArtifact('target-manifest.json', 'Variant-bound target manifest is missing.');
      const targetManifest = parseJsonStrict(readFileSync(targetManifestPath, 'utf8'), BUILD_VARIANT_ERROR_CODES.PLAN_INVALID);
      if (canonicalJson(targetManifest.variant) !== canonicalJson(expectedBinding)
          || targetManifest.configurationFile !== 'resolved-configuration.json'
          || targetManifest.configurationSha256 !== sha256(resolvedBytes)) {
        fail(BUILD_VARIANT_ERROR_CODES.EFFECTIVE_CHECKSUM_MISMATCH, 'Target manifest variant binding is invalid.');
      }
      if (typeof targetManifest.evidenceFile !== 'string' || targetManifest.evidenceFile.includes('/') || targetManifest.evidenceFile.includes('\\')) {
        fail(BUILD_VARIANT_ERROR_CODES.PATH_ESCAPE, 'Variant-bound evidence path is not a contained filename.');
      }
      const evidencePath = containedArtifact(targetManifest.evidenceFile, 'Variant-bound target evidence is missing.');
      const evidence = parseJsonStrict(readFileSync(evidencePath, 'utf8'), BUILD_VARIANT_ERROR_CODES.PLAN_INVALID);
      if (canonicalJson(evidence.variant) !== canonicalJson(expectedBinding)) {
        fail(BUILD_VARIANT_ERROR_CODES.EFFECTIVE_CHECKSUM_MISMATCH, 'Generated evidence does not carry the exact resolved variant binding.');
      }
    }
  }
}

export function resolveBuildVariants(options = {}) {
  const plan = buildPlan(options);
  if (plan === null) return null;
  verifyStructure(plan, {
    expectedHead: plan.git.commitHash,
    expectedTopologyHash: options.topology.topologySha256,
    expectedTargetPlanHash: options.targetPlan.targetPlanSha256
  });
  return plan;
}

export function verifyBuildVariantPlan(plan, options = {}) {
  verifyStructure(plan, options);
  if (options.targetPlan) {
    const planned = new Map(options.targetPlan.targets.map(target => [target.targetId, target]));
    if (planned.size !== plan.targets.length) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Build variant targets do not exactly match TRACE-020 targets.');
    for (const target of plan.targets) {
      const expected = planned.get(target.targetId);
      if (!expected) fail(BUILD_VARIANT_ERROR_CODES.TARGET_MISMATCH, 'Build variant contains a target outside TRACE-020.');
      if (expected.topologyNodeId !== target.topologyNodeId) fail(BUILD_VARIANT_ERROR_CODES.TOPOLOGY_NODE_MISMATCH, 'Build variant topologyNodeId mismatch.');
    }
  }
  if (options.repositoryRoot && options.topology && options.targetPlan) {
    const rebuilt = buildPlan({
      repositoryRoot: options.repositoryRoot,
      topology: options.topology,
      targetPlan: options.targetPlan,
      configurationPath: plan.configuration?.path
    });
    if (rebuilt === null || canonicalJson(rebuilt) !== canonicalJson(plan)) {
      fail(BUILD_VARIANT_ERROR_CODES.SOURCE_CHECKSUM_MISMATCH, 'Build variant plan does not match authoritative committed configuration sources.');
    }
  }
  verifyGeneratedArtifacts(plan, options);
  return true;
}
