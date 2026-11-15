import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CSHARP_ADAPTER_DESCRIPTOR } from './descriptors.js';
import { getSharedWorker } from './worker.js';
import { semanticClosureDecision } from './semantic-closure.js';
import { decodeSource } from './source-decoding.js';
import { CSHARP_ERROR_CODES, CsharpDotnetAdapterError } from './errors.js';
import { buildCsharpProjectModel, projectProvenance } from './project-model.js';
import { packageClosureForContext, compilationPlan, projectContextForFile } from './package-closure.js';

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sanitizeCandidateKey(rawKey) {
  if (typeof rawKey !== 'string') return '';
  let sanitized = rawKey.replace(/[^a-zA-Z0-9._:/#-]/gu, (c) => '_' + c.codePointAt(0).toString(16) + '_');
  if (!/^[a-zA-Z0-9]/u.test(sanitized)) {
    sanitized = 'k_' + sanitized;
  }
  if (sanitized.length > 256) {
    const hash = sha256(sanitized).slice(0, 32);
    sanitized = sanitized.slice(0, 220) + ':' + hash;
  }
  return sanitized;
}

export function normalizePath(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new CsharpDotnetAdapterError(CSHARP_ERROR_CODES.FILE_NOT_FOUND, 'Invalid file path.');
  }
  let normalized = filePath.replace(/\\+/gu, '/');
  if (normalized.startsWith('./')) normalized = normalized.slice(2);
  if (/^[a-z]:\//iu.test(normalized) || normalized.startsWith('/') || normalized.startsWith('//')) {
    throw new CsharpDotnetAdapterError(CSHARP_ERROR_CODES.CONFIG_UNSUPPORTED, 'Absolute and UNC paths forbidden: ' + filePath);
  }
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..' || s === '.')) {
    throw new CsharpDotnetAdapterError(CSHARP_ERROR_CODES.CONFIG_UNSUPPORTED, 'Path traversal forbidden: ' + filePath);
  }
  return normalized;
}

const IGNORED_DIRS = new Set([
  'node_modules', 'dist', 'build', 'bin', 'obj', 'coverage', '.git', '.trace', '.trace-autopilot', '.tmp', 'test-results'
]);

function discoverFilesOnDisk(dir, extensions, rootDir = dir) {
  const results = [];
  try {
    const entries = readdirSync(dir).sort((a, b) => a.localeCompare(b, 'en'));
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry)) continue;
      const fullPath = join(dir, entry);
      const st = statSync(fullPath);
      if (st.isDirectory()) {
        results.push(...discoverFilesOnDisk(fullPath, extensions, rootDir));
      } else if (st.isFile()) {
        const lower = entry.toLowerCase();
        if (extensions.some((ext) => lower.endsWith(ext))) {
          const rel = normalizePath(fullPath.slice(rootDir.length + (rootDir.endsWith('/') || rootDir.endsWith('\\') ? 0 : 1)));
          results.push(rel);
        }
      }
    }
  } catch {}
  return results;
}

export function createCsharpAdapter() {
  const descriptor = CSHARP_ADAPTER_DESCRIPTOR;

  return Object.freeze({
    descriptor,

    async analyze(context) {
      const extensions = descriptor.sourceExtensions;
      let sourceFiles = [];

      if (context.configuration?.sourceFiles || context.configuration?.files) {
        const configFiles = context.configuration.sourceFiles || context.configuration.files;
        for (const f of configFiles) {
          const norm = normalizePath(f);
          const lower = norm.toLowerCase();
          if (extensions.some((ext) => lower.endsWith(ext))) {
            sourceFiles.push(norm);
          }
        }
      } else {
        const root = context.repositoryRootIdentity === '.' ? process.cwd() : context.repositoryRootIdentity;
        sourceFiles = discoverFilesOnDisk(root, extensions);
      }

      sourceFiles = [...new Set(sourceFiles)].sort((a, b) => a.localeCompare(b, 'en'));
      const commitHash = context.git.commitHash;

      // Read source files and compute hashes
      const filePayloads = [];
      const fileShaMap = new Map();
      const packageClosure = await packageClosureForContext(context);

      for (const file of sourceFiles) {
        const bytes = await context.readSource(file);
        const sourceSha = sha256(bytes);
        fileShaMap.set(file, sourceSha);
        filePayloads.push({
          path: file,
          content: decodeSource(bytes, file, packageClosure)
        });
      }

      const worker = getSharedWorker();
      filePayloads.forEach(Object.freeze);
      Object.freeze(filePayloads);
      let rawResult;
      if (packageClosure) {
        // Each project's restored compile universe is isolated. Dependency source
        // declarations are available, but only the owning project's output is kept.
        const groups = new Map();
        rawResult = { nodes: [], relations: [], rejections: [] };
        for (const file of filePayloads) {
          const proof = projectContextForFile(packageClosure, file.path);
          if (!proof.verified) {
            rawResult.rejections.push({ candidateType: 'NODE', kind: 'module', reasonCode: 'PACKAGE_CONTEXT_UNVERIFIED',
              sourceAnchor: { file: file.path, line: 1, column: 0 } });
            continue;
          }
          const plan = compilationPlan(packageClosure, file.path, filePayloads, { composition: true });
          if (!plan) {
            rawResult.rejections.push({ candidateType: 'NODE', kind: 'module', reasonCode: 'PACKAGE_CONTEXT_UNVERIFIED',
              sourceAnchor: { file: file.path, line: 1, column: 0 } });
            continue;
          }
          const groupKey = plan?.project || 'LEGACY';
          if (!groups.has(groupKey)) groups.set(groupKey, { plan, owned: new Set() });
          groups.get(groupKey).owned.add(file.path);
        }
        for (const { plan, owned } of groups.values()) {
          let result;
          try { result = await worker.analyze(plan.files, plan); }
          catch (error) {
            if (error.code !== CSHARP_ERROR_CODES.PACKAGE_CLOSURE_UNVERIFIED) throw error;
            for (const path of owned) rawResult.rejections.push({ candidateType: 'NODE', kind: 'module', reasonCode: 'PACKAGE_CONTEXT_UNVERIFIED',
              sourceAnchor: { file: path, line: 1, column: 0 } });
            continue;
          }
          const semanticDecision = await semanticClosureDecision(worker, filePayloads, plan);
          if (!semanticDecision.proven) {
            if (!result.relations.some(item => item.relationKind !== 'contains')) {
              for (const path of owned) result.rejections.push({ candidateType: 'NODE', kind: 'module', reasonCode: semanticDecision.reasonCode,
                sourceAnchor: { file: path, line: 1, column: 0 } });
            }
            for (const relation of result.relations.filter(item => item.relationKind !== 'contains')) {
              result.rejections.push({ ...relation, reasonCode: semanticDecision.reasonCode });
            }
            result.relations = result.relations.filter(item => item.relationKind === 'contains');
          }
          for (const field of ['nodes', 'relations', 'rejections']) {
            rawResult[field].push(...(result[field] || []).filter(item => owned.has(item.sourceAnchor?.file)));
          }
        }
      } else {
        rawResult = await worker.analyze(filePayloads);
        const semanticDecision = await semanticClosureDecision(worker, filePayloads, null);
        if (!semanticDecision.proven) {
          for (const relation of rawResult.relations.filter(item => item.relationKind !== 'contains')) {
            rawResult.rejections.push({ ...relation, reasonCode: semanticDecision.reasonCode });
          }
          rawResult.relations = rawResult.relations.filter(item => item.relationKind === 'contains');
        }
      }
      const projectModel = await buildCsharpProjectModel(context, packageClosure);

      const candidateKeyMap = new Map();
      const rawNodeByKey = new Map((rawResult.nodes || []).map(node => [node.candidateKey, node]));
      const nodes = [];
      const relations = [];
      const projectRejections = [];

      // Process raw nodes from engine
      for (const rawNode of rawResult.nodes || []) {
        const originalKey = rawNode.candidateKey;
        const sanitizedKey = sanitizeCandidateKey(originalKey);
        candidateKeyMap.set(originalKey, sanitizedKey);

        const filePath = normalizePath(rawNode.sourceAnchor.file);
        const fileSha = fileShaMap.get(filePath) || rawNode.sourceAnchor.sourceSha256;

        const anchor = {
          file: filePath,
          line: rawNode.sourceAnchor.line,
          column: rawNode.sourceAnchor.column,
          sourceSha256: fileSha,
          commitHash
        };

        const node = {
          candidateKey: sanitizedKey,
          candidateType: 'NODE',
          languageId: descriptor.languageId,
          nodeKind: rawNode.nodeKind,
          name: rawNode.name,
          canonicalSymbol: rawNode.canonicalSymbol,
          sourceAnchor: anchor,
          verificationState: 'CONFIRMED',
          evidence: [
            {
              type: 'SOURCE_FILE_SHA256',
              verificationState: 'CONFIRMED',
              sourceAnchor: anchor
            }
          ]
        };

        const project = projectModel?.valid ? projectModel.projectForFile(filePath) : null;
        if (rawNode.metadata || project || packageClosure) {
          node.metadata = {
            ...(rawNode.metadata || {}),
            ...(packageClosure ? { packageClosureSha256: packageClosure.sha256 } : {}),
            ...(project ? { projectId: project.id, projectSha256: project.sha256 } : {})
          };
        }

        nodes.push(node);
      }

      // Process raw relations from engine
      for (const rawRel of rawResult.relations || []) {
        const rawFrom = rawNodeByKey.get(rawRel.from);
        const rawTo = rawNodeByKey.get(rawRel.to);
        if (!rawFrom || !rawTo) continue;
        let relationProjectMetadata = null;
        if (projectModel) {
          const sameFileFallback = rawFrom.sourceAnchor.file === rawTo.sourceAnchor.file;
          const decision = projectModel.valid
            ? projectModel.decideRelation({ fromFile: rawFrom.sourceAnchor.file, toFile: rawTo.sourceAnchor.file, metadata: rawRel.metadata })
            : { confirmed: sameFileFallback, proof: sameFileFallback ? 'SAME_FILE_FAIL_CLOSED' : null,
              reasonCode: projectModel.reasonCode || 'CROSS_PROJECT_REFERENCE_UNRESOLVED' };
          if (!decision.confirmed) {
            projectRejections.push({
              candidateType: 'RELATION', kind: rawRel.relationKind,
              from: candidateKeyMap.get(rawRel.from) || sanitizeCandidateKey(rawRel.from),
              reasonCode: decision.reasonCode || 'CROSS_PROJECT_REFERENCE_UNRESOLVED',
              sourceAnchor: rawRel.sourceAnchor
            });
            continue;
          }
          relationProjectMetadata = decision.from ? projectProvenance(decision) : { projectProof: decision.proof };
        }
        const fromKey = candidateKeyMap.get(rawRel.from) || sanitizeCandidateKey(rawRel.from);
        const toKey = candidateKeyMap.get(rawRel.to) || sanitizeCandidateKey(rawRel.to);
        const sanitizedRelKey = sanitizeCandidateKey(rawRel.candidateKey);

        const filePath = normalizePath(rawRel.sourceAnchor.file);
        const fileSha = fileShaMap.get(filePath) || rawRel.sourceAnchor.sourceSha256;

        const anchor = {
          file: filePath,
          line: rawRel.sourceAnchor.line,
          column: rawRel.sourceAnchor.column,
          sourceSha256: fileSha,
          commitHash
        };

        relations.push({
          candidateKey: sanitizedRelKey,
          candidateType: 'RELATION',
          languageId: descriptor.languageId,
          relationKind: rawRel.relationKind,
          from: fromKey,
          to: toKey,
          verificationState: 'CONFIRMED',
          ...((rawRel.metadata || relationProjectMetadata || packageClosure) ? { metadata: { ...(rawRel.metadata || {}), ...(relationProjectMetadata || {}),
            ...(packageClosure ? { packageClosureSha256: packageClosure.sha256 } : {}) } } : {}),
          evidence: [
            {
              type: 'EXACT_RELATION',
              verificationState: 'CONFIRMED',
              sourceAnchor: anchor,
              proof: rawRel.proof || 'AST_RELATION'
            }
          ]
        });
      }

      const rejections = [...(rawResult.rejections || []), ...projectRejections].map((raw, index) => {
        const filePath = normalizePath(raw.sourceAnchor.file);
        const fileSha = fileShaMap.get(filePath);
        if (!fileSha) {
          throw new CsharpDotnetAdapterError(CSHARP_ERROR_CODES.FILE_NOT_FOUND, 'Rejected candidate references an unknown source file.');
        }
        const from = candidateKeyMap.get(raw.from) || sanitizeCandidateKey(raw.from || '');
        const kind = raw.relationKind || raw.kind;
        const sourceAnchor = {
          file: filePath,
          line: raw.sourceAnchor.line,
          column: raw.sourceAnchor.column,
          sourceSha256: fileSha,
          commitHash
        };
        return {
          rejectionKey: sanitizeCandidateKey(`rejected:${raw.candidateType}:${kind}:${from}:${raw.reasonCode}:${index}`),
          candidateType: raw.candidateType,
          kind,
          from,
          reasonCode: raw.reasonCode,
          // BANK HOTFIX-015: an unresolved endpoint selector is still a possible provider
          // for its HTTP method; no route is carried because none is proven.
          ...(kind === 'endpoint' ? { httpMethod: typeof raw.httpMethod === 'string' ? raw.httpMethod : null } : {}),
          sourceAnchor
        };
      });

      return {
        candidates: [...nodes, ...relations],
        metadata: { rejections, ...(packageClosure ? { projectContexts: packageClosure.plans.map(plan => ({ ...projectContextForFile(packageClosure, plan.project), status: projectContextForFile(packageClosure, plan.project).verified ? 'VERIFIED' : 'UNVERIFIED' })) } : {}), ...(packageClosure ? { packageClosureSha256: packageClosure.sha256,
          globalUsingsSha256: packageClosure.globalUsings.sha256,
          globalUsingsDiagnostics: packageClosure.globalUsings.plans.map(plan => ({ project: plan.project, status: plan.status,
            ...(plan.reason ? { reasonCode: plan.status, detailCode: plan.reason } : {}),
            compilationContext: packageClosure.plans.find(item => item.project === plan.project)?.status === 'VERIFIED' ? 'PACKAGE_PROJECT_GRAPH'
              : packageClosure.plans.find(item => item.project === plan.project)?.globalCompilation ? 'LITERAL_PROJECT_GRAPH' : 'LEGACY',
            targets: plan.targets.map(target => ({ tfm: target.tfm, mode: target.mode, sha256: target.file.sha256 })) })),
          sourceGenerators: { status: 'UNSUPPORTED', reasonCode: 'CSHARP_SOURCE_GENERATORS_UNSUPPORTED' },
          compilerReferenceDiagnostics: packageClosure.plans.map(plan => ({
            status: plan.status, authority: plan.compilerReferenceIdentity?.authority || null,
            referenceCount: plan.compilerReferenceIdentity?.referenceCount || 0,
            analyzerCount: plan.compilerReferenceIdentity?.analyzers.length || 0,
            identitySha256: plan.identitySha256 || null
          })),
          packageDiagnostics: packageClosure.plans.filter(plan => plan.status !== 'VERIFIED')
            .map(plan => ({ project: plan.project, reasonCode: plan.status })) } : {}) }
      };
    }
  });
}
