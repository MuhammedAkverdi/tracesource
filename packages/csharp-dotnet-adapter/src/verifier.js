import { createHash } from 'node:crypto';
import { CSHARP_VERIFIER_DESCRIPTOR } from './descriptors.js';
import { getSharedWorker } from './worker.js';
import { semanticClosureDecision } from './semantic-closure.js';
import { decodeSource } from './source-decoding.js';
import { normalizePath, sanitizeCandidateKey } from './adapter.js';
import { buildCsharpProjectModel, projectProvenance } from './project-model.js';
import { packageClosureForContext, compilationPlan, assertPackageClosureInputs, projectContextForFile } from './package-closure.js';

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

// V12.3: the whole-compilation file set an interface-dispatch claim needs, read
// once per analysis context instead of once per claim. Every file is still read
// through context.readSource (the snapshot authority); each claim re-reads and
// re-hashes its own anchor files, which must be byte-identical members of this set.
// Paths are normalized, deduplicated and sorted by UTF-16 code unit, and the
// engine must echo the same length-prefixed digest before it is referenced.
const compilationFileSets = new WeakMap();
// Independently reconstructed from disk/snapshot inputs; never analyzer output.
const verifierPackageClosures = new WeakMap();
const planFileSets = new WeakMap();
const verifierProjectModels = new WeakMap();
function verificationPlanFileSet(plan) {
  if (!planFileSets.has(plan)) planFileSets.set(plan, Object.freeze({ files: plan.files, sha256: verificationFileSetSha256(plan.files) }));
  return planFileSets.get(plan);
}
async function verifierPackageClosure(context) {
  if (!verifierPackageClosures.has(context)) verifierPackageClosures.set(context, packageClosureForContext(context));
  return verifierPackageClosures.get(context);
}

export function verificationFileSetSha256(files) {
  const hash = createHash('sha256');
  for (const file of files) {
    for (const part of [file.path, file.content]) {
      const bytes = Buffer.from(part, 'utf8');
      hash.update(`${bytes.length}:`, 'ascii');
      hash.update(bytes);
    }
  }
  return hash.digest('hex');
}

function compilationFileSet(context) {
  let pending = compilationFileSets.get(context);
  if (!pending) {
    pending = (async () => {
      const paths = [...new Set(context.configuration.sourceFiles.map(file => normalizePath(file)))]
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const files = [];
      const shaByPath = new Map();
      const closure = await verifierPackageClosure(context);
      for (const path of paths) {
        const bytes = Buffer.from(await context.readSource(path));
        shaByPath.set(path, sha256(bytes));
        files.push(Object.freeze({ path, content: decodeSource(bytes, path, closure) }));
      }
      return Object.freeze({ files: Object.freeze(files), shaByPath, sha256: verificationFileSetSha256(files) });
    })();
    compilationFileSets.set(context, pending);
    pending.catch(() => { if (compilationFileSets.get(context) === pending) compilationFileSets.delete(context); });
  }
  return pending;
}

export function createCsharpVerifier() {
  const descriptor = CSHARP_VERIFIER_DESCRIPTOR;

  return Object.freeze({
    descriptor,

    async verifyClaim(request, context) {
      if (!request || !request.claim) {
        return { verified: false, evidence: null };
      }

      const claim = request.claim;
      if (claim.languageId !== descriptor.languageId) {
        return { verified: false, evidence: null };
      }

      const worker = getSharedWorker();
      let packageClosure;
      try {
        packageClosure = await verifierPackageClosure(context);
        if (packageClosure && claim.metadata?.packageClosureSha256 !== packageClosure.sha256) return { verified: false, evidence: null };
      } catch { return { verified: false, evidence: null }; }

      if (claim.candidateType === 'NODE') {
        if (!descriptor.nodeKinds.includes(claim.nodeKind)) {
          return { verified: false, evidence: null };
        }

        const anchor = claim.sourceAnchor;
        if (!anchor || typeof anchor.file !== 'string') {
          return { verified: false, evidence: null };
        }

        let normFile;
        try {
          normFile = normalizePath(anchor.file);
        } catch {
          return { verified: false, evidence: null };
        }

        let bytes;
        try {
          bytes = await context.readSource(normFile);
        } catch {
          return { verified: false, evidence: null };
        }

        const actualSha = sha256(bytes);
        if (anchor.sourceSha256 && actualSha !== anchor.sourceSha256) {
          return { verified: false, evidence: null };
        }

        const contextProof = projectContextForFile(packageClosure, normFile);
        if (!contextProof.verified) return { verified: false, evidence: null };
        try { assertPackageClosureInputs(packageClosure, contextProof.dependencies); } catch { return { verified: false, evidence: null }; }

        if (claim.nodeKind === 'module') {
          if (!(anchor.line === 1 && anchor.column === 0 && claim.name === normFile && claim.canonicalSymbol === normFile &&
              claim.candidateKey === sanitizeCandidateKey(`module:${normFile}`))) return { verified: false, evidence: null };
        }

        const files = [
          {
            path: normFile,
            content: decodeSource(bytes, normFile, packageClosure)
          }
        ];

        try {
          const plan = compilationPlan(packageClosure, normFile, packageClosure ? (await compilationFileSet(context)).files : files);
          if (packageClosure && !plan) return { verified: false, evidence: null };
          const res = await worker.verifyNode(claim, plan?.files || files, plan);
          if (res?.reasonCode) return { verified: false, evidence: null, reasonCode: res.reasonCode };
          if (res && res.verified && res.evidence) {
            return {
              verified: true,
              evidence: {
                verifier: descriptor.verifierId,
                nodeKind: claim.nodeKind,
                established: claim.candidateKey
              }
            };
          }
        } catch {
          return { verified: false, evidence: null };
        }

        return { verified: false, evidence: null };
      }

      if (claim.candidateType === 'RELATION') {
        if (!descriptor.relationKinds.includes(claim.relationKind)) {
          return { verified: false, evidence: null };
        }

        const endpoints = claim.endpoints;
        if (!endpoints || !endpoints.from || !endpoints.to) {
          return { verified: false, evidence: null };
        }

        const exactEvidence = Array.isArray(claim.evidence)
          ? claim.evidence.filter((item) => item?.type === 'EXACT_RELATION')
          : [];
        if (exactEvidence.length !== 1 || !exactEvidence[0].sourceAnchor) {
          return { verified: false, evidence: null };
        }
        const relationAnchor = exactEvidence[0].sourceAnchor;

        const fromAnchor = endpoints.from.sourceAnchor;
        const toAnchor = endpoints.to.sourceAnchor;
        if (!fromAnchor || !toAnchor) {
          return { verified: false, evidence: null };
        }

        let fromFile, toFile, relationFile;
        try {
          fromFile = normalizePath(fromAnchor.file);
          toFile = normalizePath(toAnchor.file);
          relationFile = normalizePath(relationAnchor.file);
        } catch {
          return { verified: false, evidence: null };
        }

        const authorityFiles = [fromFile, toFile, relationFile,
          claim.metadata?.dispatchInterfaceFile, claim.metadata?.dispatchAuthorityFile].filter(Boolean);
        const contextProofs = authorityFiles.map(file => projectContextForFile(packageClosure, file));
        if (contextProofs.some(proof => !proof.verified)) return { verified: false, evidence: null };
        try { assertPackageClosureInputs(packageClosure, [...new Set(contextProofs.flatMap(proof => proof.dependencies))]); }
        catch { return { verified: false, evidence: null }; }

        // BANK HOTFIX 006: every file is identified by the exact snapshot bytes. The
        // decoded text is only what Roslyn reads; hashing a lossy UTF-8 round trip of
        // it (non-UTF-8 sources such as Windows-1254) rejected every relation in such
        // files although the bytes were identical to the snapshot.
        const filesMap = new Map();
        let fileSet = null;
        const readExact = async (file, anchor) => {
          if (filesMap.has(file)) return sha256(filesMap.get(file)) === anchor.sourceSha256 || !anchor.sourceSha256;
          const bytes = await context.readSource(file);
          if (anchor.sourceSha256 && sha256(bytes) !== anchor.sourceSha256) return false;
          filesMap.set(file, Buffer.from(bytes));
          return true;
        };
        try {
          if (!await readExact(fromFile, fromAnchor)) return { verified: false, evidence: null };
          if (!await readExact(toFile, toAnchor)) return { verified: false, evidence: null };
          if (!await readExact(relationFile, relationAnchor)) return { verified: false, evidence: null };
          const proof = exactEvidence[0].proof;
          if (proof === 'AST_INTERFACE_DISPATCH_UNIQUE' || proof === 'AST_INTERFACE_DISPATCH_DI') {
            const compilationFiles = context.configuration?.sourceFiles;
            if (!Array.isArray(compilationFiles) || compilationFiles.length === 0) return { verified: false, evidence: null };
            fileSet = await compilationFileSet(context);
            if ([...filesMap.keys()].some(file => !fileSet.shaByPath.has(file))) {
              // An anchor outside the configured set: exact per-claim payload.
              fileSet = null;
              for (const file of [...new Set(compilationFiles)].sort((a, b) => a.localeCompare(b, 'en'))) {
                const normalized = normalizePath(file);
                if (!filesMap.has(normalized)) filesMap.set(normalized, Buffer.from(await context.readSource(normalized)));
              }
            } else if ([...filesMap].some(([file, bytes]) => fileSet.shaByPath.get(file) !== sha256(bytes))) {
              return { verified: false, evidence: null };
            }
          }
        } catch {
          return { verified: false, evidence: null };
        }

        if (!packageClosure || !verifierProjectModels.has(context)) verifierProjectModels.set(context, buildCsharpProjectModel(context, packageClosure));
        const projectModel = await verifierProjectModels.get(context);
        if (projectModel) {
          const metadata = claim.metadata || {};
          if (!projectModel.valid) {
            if (fromFile !== toFile || metadata.projectProof !== 'SAME_FILE_FAIL_CLOSED') return { verified: false, evidence: null };
          } else {
            const decision = projectModel.decideRelation({ fromFile, toFile, metadata });
            if (!decision.confirmed) return { verified: false, evidence: null };
            const expected = decision.from ? projectProvenance(decision) : { projectProof: decision.proof };
            for (const [key, value] of Object.entries(expected)) {
              if (metadata[key] !== value) return { verified: false, evidence: null };
            }
            const projectKeys = ['projectProof', 'fromProject', 'fromProjectSha256', 'toProject', 'toProjectSha256',
              'abstractionProject', 'abstractionProjectSha256', 'authorityProject', 'authorityProjectSha256'];
            if (projectKeys.some(key => metadata[key] !== undefined && expected[key] === undefined)) return { verified: false, evidence: null };
          }
        }

        const files = fileSet ? null : Array.from(filesMap.entries()).map(([p, bytes]) => ({ path: p, content: decodeSource(bytes, p, packageClosure) }));

        try {
          let plan = null;
          // Syntax/anchor proofs also depend on the active preprocessor branch.
          // Reconstruct the owning parse context for contains as well as calls.
          if (packageClosure?.plans.some(item => item.status === 'VERIFIED' || item.globalCompilation)) {
            const all = await compilationFileSet(context);
            plan = compilationPlan(packageClosure, relationFile, all.files, { composition: claim.relationKind === 'calls' });
            if (!plan) return { verified: false, evidence: null };
            if (plan) fileSet = verificationPlanFileSet(plan);
          }
          if (claim.relationKind !== 'contains') {
            const semanticFiles = Array.isArray(context.configuration?.sourceFiles) && context.configuration.sourceFiles.length
              ? await compilationFileSet(context) : { files: files || fileSet?.files };
            const semanticDecision = await semanticClosureDecision(worker, semanticFiles.files, plan);
            if (!semanticDecision.proven) return { verified: false, evidence: null, reasonCode: semanticDecision.reasonCode };
          }
          const res = fileSet ? await worker.verifyRelationWithFileSet(claim, fileSet, plan) : await worker.verifyRelation(claim, files, plan);
          if (res?.reasonCode) return { verified: false, evidence: null, reasonCode: res.reasonCode };
          if (res && res.verified && res.evidence) {
            return {
              verified: true,
              evidence: {
                verifier: descriptor.verifierId,
                relationKind: claim.relationKind,
                established: claim.candidateKey
              }
            };
          }
        } catch {
          return { verified: false, evidence: null };
        }

        return { verified: false, evidence: null };
      }

      return { verified: false, evidence: null };
    }
  });
}
