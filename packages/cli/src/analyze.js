import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { resolveTrace, verifyRuntimeProvenance } from 'evidence-model';
import {
  verifyFrontendWorkspace,
  verifyProjectTopology,
  verifyTargetPlan,
  verifyMultiTargetEvidence,
  verifyBuildVariantPlan,
  verifyEnterpriseProvenance,
  verifyEnterprisePilotAcceptance
} from 'project-config';
import { CliError, traceGenerate, traceValidate } from './index.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const fail = (code = 'ERR_TRACE_MANIFEST_INVALID') => { throw new CliError(code, 'Local report evidence validation failed closed.'); };
const stable = value => Array.isArray(value) ? value.map(stable) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
const serialize = value => JSON.stringify(stable(value), null, 2) + '\n';
const escapeHtml = value => String(value).replace(/[&<>"']/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function contained(root, path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.includes(':') || path.split('/').some(p => !p || p === '.' || p === '..') || isAbsolute(path)) fail();
  const resolved = realpathSync(resolve(root, path));
  const rel = relative(root, resolved);
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) fail();
  return resolved;
}

/** Assemble only generated static evidence. No runtime observations are manufactured. */
export function assembleLocalReport(repositoryRoot, config) {
  const root = realpathSync(repositoryRoot);
  const manifestBytes = readFileSync(join(config.artifacts.outputDir, 'manifest.json'));
  const javaBytes = readFileSync(join(config.artifacts.outputDir, 'java-index.json'));
  let manifest, javaIndex;
  try { manifest = JSON.parse(manifestBytes); javaIndex = JSON.parse(javaBytes); } catch { fail('ERR_TRACE_MANIFEST_MALFORMED'); }
  if (!object(manifest) || !object(javaIndex) || !Array.isArray(manifest.mappings) || !Array.isArray(manifest.edges) || !Array.isArray(javaIndex.records)) fail();
  const html = readFileSync(contained(root, manifest.runtime?.entryHtml), 'utf8');
  const markers = [...html.matchAll(/<script id="__trace-build-identity" type="application\/json">([^<]*)<\/script>/gu)];
  if (markers.length !== 1) fail('ERR_TRACE_PROVENANCE_VERIFICATION');
  let identity;
  try { identity = JSON.parse(markers[0][1]); } catch { fail('ERR_TRACE_PROVENANCE_VERIFICATION'); }
  const artifactIntegrity = { manifestSha256: hash(manifestBytes), javaIndexSha256: hash(javaBytes) };
  const provenance = verifyRuntimeProvenance({ frontendRuntimeIdentity: identity, frontendManifest: manifest, javaIndex, artifactIntegrity });
  if (provenance.level !== 'CONFIRMED' || provenance.commitHash !== config.git.commitHash) fail('ERR_TRACE_PROVENANCE_MISMATCH');
  if (manifest.workspace) {
    try {
      verifyFrontendWorkspace(manifest.workspace, { expectedHead: provenance.commitHash });
    } catch {
      fail('ERR_TRACE_MANIFEST_INVALID');
    }
  }
  if (manifest.topology) {
    try {
      verifyProjectTopology(manifest.topology, {
        expectedHead: provenance.commitHash,
        expectedBuildGraphHash: javaIndex.buildGraph?.graphSha256,
        expectedWorkspaceHash: manifest.workspace?.workspaceSha256
      });
    } catch {
      fail('ERR_TRACE_MANIFEST_INVALID');
    }
  }
  const multiTargetEvidencePath = join(config.artifacts.outputDir, 'multi-target-evidence.json');
  if (existsSync(multiTargetEvidencePath)) {
    try {
      const multiTargetEvidence = JSON.parse(readFileSync(multiTargetEvidencePath, 'utf8'));
      verifyMultiTargetEvidence(multiTargetEvidence, {
        expectedHead: provenance.commitHash,
        expectedTopologyHash: manifest.topology?.topologySha256,
        artifactsRoot: config.artifacts.outputDir
      });
    } catch {
      fail('ERR_TRACE_MANIFEST_INVALID');
    }
  }
  const buildVariantPath = join(config.artifacts.outputDir, 'build-variants.json');
  if (existsSync(buildVariantPath)) {
    try {
      const topology = JSON.parse(readFileSync(join(config.artifacts.outputDir, 'project-topology.json'), 'utf8'));
      const targetPlan = JSON.parse(readFileSync(join(config.artifacts.outputDir, 'multi-target-plan.json'), 'utf8'));
      const buildVariantPlan = JSON.parse(readFileSync(buildVariantPath, 'utf8'));
      verifyProjectTopology(topology, { expectedHead: provenance.commitHash });
      verifyTargetPlan(targetPlan, {
        expectedHead: provenance.commitHash,
        expectedTopologyHash: topology.topologySha256,
        topology
      });
      verifyBuildVariantPlan(buildVariantPlan, {
        repositoryRoot: root,
        topology,
        targetPlan,
        expectedHead: provenance.commitHash,
        expectedTopologyHash: topology.topologySha256,
        expectedTargetPlanHash: targetPlan.targetPlanSha256,
        artifactsRoot: config.artifacts.outputDir
      });
    } catch {
      fail('ERR_TRACE_MANIFEST_INVALID');
    }
  }
  const enterpriseProvenancePath = join(config.artifacts.outputDir, 'enterprise-provenance.json');
  if (existsSync(enterpriseProvenancePath)) {
    try {
      const topology = JSON.parse(readFileSync(join(config.artifacts.outputDir, 'project-topology.json'), 'utf8'));
      const targetPlan = JSON.parse(readFileSync(join(config.artifacts.outputDir, 'multi-target-plan.json'), 'utf8'));
      const buildVariantPath = join(config.artifacts.outputDir, 'build-variants.json');
      const variantPlan = existsSync(buildVariantPath) ? JSON.parse(readFileSync(buildVariantPath, 'utf8')) : null;
      const multiTargetEvidencePath = join(config.artifacts.outputDir, 'multi-target-evidence.json');
      const multiTargetEvidence = existsSync(multiTargetEvidencePath) ? JSON.parse(readFileSync(multiTargetEvidencePath, 'utf8')) : null;
      const enterpriseProvenance = JSON.parse(readFileSync(enterpriseProvenancePath, 'utf8'));

      verifyProjectTopology(topology, { expectedHead: provenance.commitHash });
      verifyTargetPlan(targetPlan, {
        expectedHead: provenance.commitHash,
        expectedTopologyHash: topology.topologySha256,
        topology
      });
      if (multiTargetEvidence) {
        verifyMultiTargetEvidence(multiTargetEvidence, {
          expectedHead: provenance.commitHash,
          expectedTopologyHash: topology.topologySha256,
          expectedPlanHash: targetPlan.targetPlanSha256,
          artifactsRoot: config.artifacts.outputDir
        });
      }
      if (variantPlan) {
        verifyBuildVariantPlan(variantPlan, {
          repositoryRoot: root,
          topology,
          targetPlan,
          expectedHead: provenance.commitHash,
          expectedTopologyHash: topology.topologySha256,
          expectedTargetPlanHash: targetPlan.targetPlanSha256,
          artifactsRoot: config.artifacts.outputDir
        });
      }
      verifyEnterpriseProvenance(enterpriseProvenance, {
        repositoryRoot: root,
        topology,
        targetPlan,
        variantPlan,
        multiTargetEvidence,
        expectedHead: provenance.commitHash,
        expectedTopologyHash: topology.topologySha256,
        expectedTargetPlanHash: targetPlan.targetPlanSha256,
        artifactsRoot: config.artifacts.outputDir
      });
    } catch {
      fail('ERR_TRACE_MANIFEST_INVALID');
    }
  }

  const enterprisePilotAcceptancePath = join(config.artifacts.outputDir, 'enterprise-pilot-acceptance.json');
  if (existsSync(enterprisePilotAcceptancePath)) {
    try {
      const acceptance = JSON.parse(readFileSync(enterprisePilotAcceptancePath, 'utf8'));
      verifyEnterprisePilotAcceptance(acceptance, {
        repositoryRoot: root,
        artifactsRoot: config.artifacts.outputDir,
        expectedHead: provenance.commitHash
      });
    } catch {
      fail('ERR_TRACE_MANIFEST_INVALID');
    }
  }

  const source = (file, line, column, expectedHash) => {
    if (!positive(line) || !Number.isSafeInteger(column) || column < 0) fail();
    const bytes = readFileSync(contained(root, file));
    // Clean Git alone does not cover ignored sources. Require exact tracked blob bytes.
    let committed, working;
    try {
      committed = execFileSync('git', ['-C', root, 'rev-parse', `${provenance.commitHash}:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      working = execFileSync('git', ['-C', root, 'hash-object', `--path=${file}`, '--', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch { fail(); }
    if (working !== committed) fail('ERR_TRACE_ARTIFACT_COMMIT_MISMATCH');
    const fileSha256 = hash(bytes);
    if (expectedHash !== undefined && (!hex(expectedHash) || fileSha256 !== expectedHash)) fail('ERR_TRACE_PROVENANCE_MISMATCH');
    const lines = bytes.toString('utf8').split(/\r?\n/u);
    if (line > lines.length || column > lines[line - 1].length + 1) fail();
    return { file, line, column, fileSha256 };
  };
  const entries = [];
  const add = (kind, state, evidence, location = null) => {
    const entry = { kind, state, gitCommit: provenance.commitHash, location, evidence };
    entries.push({ ...entry, evidenceSha256: hash(serialize(entry)) });
  };
  const ids = new Set();
  for (const mapping of manifest.mappings) {
    if (!keys(mapping, ['traceId', 'file', 'line', 'column', 'tag', 'fileSha256']) || !hex(mapping.traceId) || ids.has(mapping.traceId) || typeof mapping.tag !== 'string' || !hex(mapping.fileSha256)) fail();
    ids.add(mapping.traceId);
    add('UI_SOURCE', 'CONFIRMED', mapping, source(mapping.file, mapping.line, mapping.column, mapping.fileSha256));
  }
  const edgeTypes = new Set(['JSX_TO_EXPRESSION', 'EXPRESSION_TO_IDENTIFIER', 'LEXICAL_BINDING', 'VARIABLE_TO_CALL', 'CALL_TO_DECLARATION', 'FUNCTION_CONTAINS_HTTP_CALL', 'HTTP_CALL_TARGETS_ENDPOINT', 'FUNCTION_CALLS_FUNCTION', 'FUNCTION_USES_QUERY_HANDLER']);
  for (const edge of manifest.edges) {
    if (!keys(edge, ['type', 'from', 'to', 'evidence']) || !edgeTypes.has(edge.type) || !keys(edge.from, ['type', 'id', 'traceId', 'name']) || !keys(edge.to, ['type', 'id', 'name']) || !hex(edge.from.id || edge.from.traceId) || !hex(edge.to.id) || !keys(edge.evidence, ['level', 'file', 'line', 'column', 'handler']) || edge.evidence.level !== 'CONFIRMED') fail();
    for (const endpoint of [edge.from, edge.to]) {
      if (typeof endpoint.type !== 'string' || !endpoint.type || (endpoint.name !== undefined && typeof endpoint.name !== 'string')) fail();
    }
    if (edge.from.traceId && !ids.has(edge.from.traceId)) fail();
    const location = source(edge.evidence.file, edge.evidence.line, edge.evidence.column);
    add('FRONTEND_STATIC_EDGE', edge.evidence.level, edge, location);
  }
  const javaIds = new Set();
  for (const record of javaIndex.records) {
    if (!keys(record, ['packageName', 'className', 'methodName', 'parameterTypes', 'canonicalIdentity', 'relativeFile', 'line', 'column', 'fileSha256', 'methodId', 'moduleId', 'entityClass', 'tableName', 'tableSchema', 'tableCatalog', 'inheritedFrom', 'inheritedSynthetic', 'callsites']) || typeof record.canonicalIdentity !== 'string' || !record.canonicalIdentity || javaIds.has(record.canonicalIdentity) || !hex(record.methodId) || !Array.isArray(record.callsites)) fail('ERR_TRACE_JAVA_INDEX_INVALID');
    for (const name of ['packageName', 'className', 'methodName', 'parameterTypes']) if (typeof record[name] !== 'string') fail('ERR_TRACE_JAVA_INDEX_INVALID');
    for (const name of ['entityClass', 'tableName', 'tableSchema', 'tableCatalog', 'inheritedFrom', 'moduleId']) if (record[name] !== undefined && record[name] !== null && typeof record[name] !== 'string') fail('ERR_TRACE_JAVA_INDEX_INVALID');
    if (record.inheritedSynthetic !== undefined && typeof record.inheritedSynthetic !== 'boolean') fail('ERR_TRACE_JAVA_INDEX_INVALID');
    javaIds.add(record.canonicalIdentity);
    for (const callsite of record.callsites) {
      if (!keys(callsite, ['targetCanonicalIdentity', 'line', 'column', 'callsiteId']) || typeof callsite.targetCanonicalIdentity !== 'string' || !callsite.targetCanonicalIdentity || !hex(callsite.callsiteId) || !positive(callsite.line) || !positive(callsite.column)) fail('ERR_TRACE_JAVA_INDEX_INVALID');
    }
    const synthetic = record.inheritedSynthetic === true;
    if (synthetic && [record.relativeFile, record.line, record.column, record.fileSha256].some(v => v !== null)) fail('ERR_TRACE_JAVA_INDEX_INVALID');
    if (!synthetic && !hex(record.fileSha256)) fail('ERR_TRACE_JAVA_INDEX_INVALID');
    const location = synthetic ? null : source(record.relativeFile, record.line, record.column, record.fileSha256);
    // An index entry is a source fact, never proof of runtime controller/service/persistence traversal.
    add('JAVA_INDEX_FACT', 'UNVERIFIED', record, location);
  }
  const stops = [...ids].sort().map(selectedTraceId => ({ selectedTraceId, ...resolveTrace({ selectedTraceId, frontendManifest: manifest, frontendRuntimeIdentity: identity, javaIndex, artifactIntegrity }) }));
  if (!stops.length) stops.push({ level: 'TRACE_STOPPED', stopReason: 'NO_TRACE_ID', nodes: [], edges: [] });
  entries.sort((a, b) => a.evidenceSha256 < b.evidenceSha256 ? -1 : a.evidenceSha256 > b.evidenceSha256 ? 1 : 0);
  return {
    version: 1, scope: 'LOCAL_SINGLE_REPOSITORY_STATIC', git: manifest.git,
    evidenceReference: 'SHA-256 of canonical entry JSON before evidenceSha256; build IDs and timestamps are excluded.',
    boundary: 'Static edges do not prove executed HTTP requests. Java index facts are not a confirmed backend chain. Runtime evidence is not collected by analyze.',
    countUnit: 'Static evidence entries; TRACE_STOPPED counts resolver boundaries. Counts are not complete chains.',
    coordinates: 'Frontend lines are 1-based and columns 0-based; Java lines and columns are 1-based.',
    counts: { CONFIRMED: entries.filter(e => e.state === 'CONFIRMED').length, UNVERIFIED: entries.filter(e => e.state === 'UNVERIFIED').length, TRACE_STOPPED: stops.length },
    entries, stops
  };
}

export function renderLocalReport(report) {
  return '<!doctype html>\n<html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><meta name="viewport" content="width=device-width"><title>TRACE local analysis</title><style>body{font:16px system-ui;max-width:1100px;margin:40px auto;padding:0 20px;color:#172b3a}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f2f5f7;padding:12px}details{border-top:1px solid #ccd5dd;padding:12px}summary{cursor:pointer}code{overflow-wrap:anywhere}</style><h1>TRACE local analysis</h1><p>Git: <code>' + escapeHtml(report.git.commitHash) + '</code></p><p>' + escapeHtml(report.boundary) + '</p><pre>' + escapeHtml(serialize(report.counts)) + '</pre><h2>Static evidence</h2>' + report.entries.map(entry => '<details><summary>' + escapeHtml(`${entry.state} — ${entry.kind} — ${entry.location?.file || entry.evidence.canonicalIdentity || ''}`) + '</summary><pre>' + escapeHtml(serialize(entry)) + '</pre></details>').join('') + '<h2>Trace boundaries</h2><pre>' + escapeHtml(serialize(report.stops)) + '</pre></html>\n';
}

export function traceAnalyze(options = {}) {
  const root = realpathSync(resolve(options.repositoryRoot || process.cwd()));
  const output = join(root, '.trace');
  // Refuse symlinks and tracked reports; never overwrite source files.
  if (existsSync(output) && (lstatSync(output).isSymbolicLink() || !lstatSync(output).isDirectory())) fail('ERR_TRACE_STAGING_PATH');
  const names = ['report.json', 'report.html', 'report.json.tmp', 'report.html.tmp'];
  for (const name of names) {
    const path = join(output, name);
    if (existsSync(path) && (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())) fail('ERR_TRACE_STAGING_PATH');
    if (execFileSync('git', ['-C', root, 'ls-files', '--', `.trace/${name}`], { encoding: 'utf8' }).trim()) fail('ERR_TRACE_STAGING_PATH');
  }
  // Remove previous reports before validation so a failed rerun cannot leave stale success.
  for (const name of names) if (existsSync(join(output, name))) unlinkSync(join(output, name));
  try {
    const { config } = traceValidate({ ...options, repositoryRoot: root });
    // Output must already be ignored, keeping exact clean Git identity on reruns.
    for (const name of names) {
      try { execFileSync('git', ['-C', root, 'check-ignore', '-q', '--', `.trace/${name}`]); } catch { fail('ERR_TRACE_REPOSITORY_DIRTY'); }
    }
    traceGenerate({ ...options, repositoryRoot: root });
    if (existsSync(output) && (lstatSync(output).isSymbolicLink() || !lstatSync(output).isDirectory())) fail('ERR_TRACE_STAGING_PATH');
    const report = assembleLocalReport(root, config);
    const current = traceValidate({ repositoryRoot: root }).config;
    if (current.git.commitHash !== report.git.commitHash) fail('ERR_TRACE_HEAD_CHANGED');
    mkdirSync(output, { recursive: true });
    writeFileSync(join(output, 'report.json.tmp'), serialize(report), { flag: 'wx' });
    writeFileSync(join(output, 'report.html.tmp'), renderLocalReport(report), { flag: 'wx' });
    renameSync(join(output, 'report.json.tmp'), join(output, 'report.json'));
    renameSync(join(output, 'report.html.tmp'), join(output, 'report.html'));
    return { report, output: `TRACE analysis complete\nGit: ${report.git.commitHash}\n\nCONFIRMED: ${report.counts.CONFIRMED}\nUNVERIFIED: ${report.counts.UNVERIFIED}\nTRACE_STOPPED: ${report.counts.TRACE_STOPPED}\n\nReport JSON: .trace/report.json\nReport HTML: .trace/report.html` };
  } catch (error) {
    if (existsSync(output) && !lstatSync(output).isSymbolicLink() && lstatSync(output).isDirectory()) {
      for (const name of names) if (existsSync(join(output, name)) && lstatSync(join(output, name)).isFile()) unlinkSync(join(output, name));
    }
    throw error;
  }
}
