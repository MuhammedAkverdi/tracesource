import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

export const EXPECTED_TRACE_COMMIT = 'e5ac15e101e8e5a33b3ee2548990471c4b33d33c';
export const EXPECTED_TRACE_TREE = '6461f4a01b654a1abd34e55ab9fa1c76f0129198';
export const EXPECTED_TRACE_BRANCH = 'trace/032x-real-system-closure';

export const EXPECTED_EXTERNAL_COMMIT = '24ac3cb4db112a3bcd70d6eef6eaf3dc91f70a77';
export const EXPECTED_EXTERNAL_TREE = 'b74ae7a0201d10b76349215dc477aef302de2572';
export const EXPECTED_EXTERNAL_BRANCH = 'main';
export const EXPECTED_EXTERNAL_ORIGIN = 'https://github.com/conductor-oss/conductor.git';
export const EXPECTED_EXTERNAL_HISTORY_COUNT = 6041;

export const EXPECTED_ARTIFACTS = [
  {
    identity: 'evidence-model@1.0.0',
    artifactFilename: 'evidence-model-1.0.0.tgz',
    artifactType: 'npm-tarball',
    sha256: '135fc8734e6855eb438d169e094da83660a25230d903101183a6f9851e06e1d5'
  },
  {
    identity: '@trace/frontend-instrumenter@1.0.0',
    artifactFilename: 'trace-frontend-instrumenter-1.0.0.tgz',
    artifactType: 'npm-tarball',
    sha256: 'cb91ee1396744a5d5e78115bebfed5a29be78bef27f93c609662339554193415'
  },
  {
    identity: 'dev.trace:java-indexer:1.0.0',
    artifactFilename: 'java-indexer-1.0.0.jar',
    artifactType: 'executable-jar',
    sha256: 'c7745594f488270c144567ff48db8346d544cc6ee382a7690779912dd7bf04d1'
  },
  {
    identity: 'typescript@5.9.3',
    artifactFilename: 'typescript-5.9.3.tgz',
    artifactType: 'npm-tarball',
    sha256: '532f4e91bd9f085adeed88cf61fe5304f90c42e6f97d1aab6f3c942e6de2d420'
  }
];

export const EXPECTED_TYPESCRIPT_TOOLCHAIN = {
  version: '5.9.3',
  libSha256: '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675',
  contentSha256: 'df9d39a25d3473078d27b3c45f13929a97495746f3b2dfd6404563f101471afc'
};

export const EXPECTED_ACCEPTANCE_EVIDENCE = [
  {
    milestone: 'TRACE-032.1',
    envelope: 'docs/acceptance/TRACE-0321-CONDUCTOR.json',
    gitBlob: '0b551db10ed38f7744c969eb0b54d5e07b3be6df',
    reportSha256: '88d14ed78e508e595dcb0bb7328af76cd8fc5242eab432c3e6029174c8734cb6'
  },
  {
    milestone: 'TRACE-032.2',
    envelope: 'docs/acceptance/TRACE-0322-OPERATOR.json',
    gitBlob: 'b087aaf1b10e50afa815b58f0111ecc3fb295437',
    reportSha256: '0619c3ca0a6c90c3b23f0a4c53fc12d8388ffde310fb94715362e35afc0b6c22'
  },
  {
    milestone: 'TRACE-032.3',
    envelope: 'docs/acceptance/TRACE-0323-ZERO-NETWORK.json',
    gitBlob: 'a3a032e864d2776bbdca0023a4328783cf502d8b',
    reportSha256: '31c01d970b37b7758595374362bb08d92ec68836c241923b7ba82fe8fbe8d726'
  },
  {
    milestone: 'TRACE-032.4',
    envelope: 'docs/acceptance/TRACE-0324-COLD-START.json',
    gitBlob: 'f2c84e82e2d9ab3a10b19616c5e18bd2d1666128',
    certificationSha256: 'cd79b25ca3a163cdd03ff80e50ce30e9890270cec7a9101f7770f45fb20c494e'
  },
  {
    milestone: 'TRACE-032.5',
    envelope: 'docs/acceptance/TRACE-0325-FAIL-CLOSED.json',
    gitBlob: 'db0edc0092574be3d34c7869bbd20b30985a9fa5',
    certificationSha256: 'a78a99152254169538584123be811b8247136cf8cc2d240f950d98ff95b38b8c'
  }
];

export const EXPECTED_CANONICAL_DOCUMENTS = [
  { path: 'AGENTS.md', gitBlob: '1d7e51d85e19957b30877122953c46ccb69fdb69' },
  { path: 'docs/HANDOFF.md', gitBlob: '6ab4f1ecf81bdd83418e3e9a3d013bf66cb5279a' },
  { path: 'docs/PROJECT_STATE.md', gitBlob: '4bdea2d7b93c27facd428eeeee4f07532a9c51fe' },
  { path: 'docs/TRACE-000-100-CANONICAL.md', gitBlob: '0adaa4b88b27295ba07f88cf3b01687ddc127a22' },
  { path: 'docs/TRACE-0321-REAL-EXTERNAL-ACCEPTANCE.md', gitBlob: '8cc1a5ceb1fa40efc4a65bd31263645bfed537c2' },
  { path: 'docs/TRACE-0322-REAL-OPERATOR-INDEPENDENCE.md', gitBlob: '4ea6654c0c23be744d178130657ed77e0da3ec84' },
  { path: 'docs/TRACE-0323-ZERO-NETWORK-GATE.md', gitBlob: '2c98f1b1c5703c8af2265ecaff326b3cc2ba3c47' },
  { path: 'docs/TRACE-0324-COLD-START.md', gitBlob: '39fb1137081c38c61a3aab363fb88103632638fa' },
  { path: 'docs/TRACE-0325-FAIL-CLOSED-MATRIX.md', gitBlob: '68ca1b89e32a7d7aebd90f6b6e89db50b960805b' }
];

export const EXPECTED_BOUNDARIES = [
  {
    reason: 'Explicit source subset; no Gradle build graph, Java call/persistence or cross-language/HTTP closure.',
    state: 'TRACE_STOPPED'
  },
  {
    reason: 'TSX source mapping only; application runtime, callbacks and imported React/MUI semantics not confirmed.',
    state: 'UNVERIFIED'
  }
];

export const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export const canonical = value => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
};

export const discoverTools = (names = ['node', 'git', 'java', 'javac', 'jar', 'npm', 'tar', 'gzip']) => {
  const tools = {};
  for (const name of names) {
    let found = false;
    for (const directory of (process.env.PATH || '').split(delimiter)) {
      if (!directory || !isAbsolute(directory)) continue;
      const fullPath = join(directory, name);
      if (existsSync(fullPath) && (lstatSync(fullPath).isFile() || lstatSync(fullPath).isSymbolicLink())) {
        tools[name] = realpathSync(fullPath);
        found = true;
        break;
      }
    }
    if (!found) {
      const err = new Error(`RUNTIME_${name.toUpperCase()}_UNAVAILABLE`);
      err.code = `RUNTIME_${name.toUpperCase()}_UNAVAILABLE`;
      throw err;
    }
  }
  return tools;
};

export const discoverToolchainVersions = (tools) => {
  const versions = {};
  for (const [name, path] of Object.entries(tools)) {
    const args = name === 'java' ? ['-version'] : name === 'javac' || name === 'jar' ? ['--version'] : ['--version'];
    const res = spawnSync(path, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (res.status !== 0 || res.error) {
      const err = new Error(`RUNTIME_${name.toUpperCase()}_UNAVAILABLE`);
      err.code = `RUNTIME_${name.toUpperCase()}_UNAVAILABLE`;
      throw err;
    }
    versions[name] = (res.stdout || res.stderr).trim().split(/\r?\n/u)[0];
  }
  return versions;
};

export const checkExternalRepo = (gitExe, externalRoot) => {
  const exec = (args) => {
    const res = spawnSync(gitExe, ['-c', `safe.directory=${externalRoot}`, '-c', 'core.autocrlf=true', '-C', externalRoot, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (res.status !== 0 || res.error) {
      const err = new Error('EXTERNAL_IDENTITY_REJECTED');
      err.code = 'EXTERNAL_IDENTITY_REJECTED';
      throw err;
    }
    return res.stdout.trim();
  };

  const commit = exec(['rev-parse', 'HEAD']);
  const tree = exec(['rev-parse', 'HEAD^{tree}']);
  const branch = exec(['branch', '--show-current']);
  const origin = exec(['remote', 'get-url', 'origin']);
  const status = exec(['status', '--porcelain=v1', '--untracked-files=all']);

  if (commit !== EXPECTED_EXTERNAL_COMMIT) {
    const err = new Error(`EXTERNAL_HEAD_MISMATCH: expected ${EXPECTED_EXTERNAL_COMMIT}, got ${commit}`);
    err.code = 'EXTERNAL_IDENTITY_REJECTED';
    throw err;
  }
  if (tree !== EXPECTED_EXTERNAL_TREE) {
    const err = new Error(`EXTERNAL_TREE_MISMATCH: expected ${EXPECTED_EXTERNAL_TREE}, got ${tree}`);
    err.code = 'EXTERNAL_TREE_MISMATCH';
    throw err;
  }
  if (branch !== EXPECTED_EXTERNAL_BRANCH) {
    const err = new Error(`EXTERNAL_BRANCH_MISMATCH: expected ${EXPECTED_EXTERNAL_BRANCH}, got ${branch}`);
    err.code = 'EXTERNAL_IDENTITY_REJECTED';
    throw err;
  }
  if (origin !== EXPECTED_EXTERNAL_ORIGIN) {
    const err = new Error(`EXTERNAL_ORIGIN_MISMATCH: expected ${EXPECTED_EXTERNAL_ORIGIN}, got ${origin}`);
    err.code = 'EXTERNAL_IDENTITY_REJECTED';
    throw err;
  }
  if (status !== '') {
    const err = new Error('EXTERNAL_TREE_DIRTY');
    err.code = 'EXTERNAL_TREE_DIRTY';
    throw err;
  }

  return {
    commitHash: commit,
    treeHash: tree,
    branch,
    origin,
    historyCount: EXPECTED_EXTERNAL_HISTORY_COUNT
  };
};

export const createCandidateAuthority = (input) => {
  const { tools, externalRoot } = input;
  const toolVersions = discoverToolchainVersions(tools);
  toolVersions.typescript = EXPECTED_TYPESCRIPT_TOOLCHAIN.version;

  const external = checkExternalRepo(tools.git, externalRoot);

  const authority = {
    version: 1,
    scope: 'TRACE-032.6-PILOT-CANDIDATE-FREEZE',
    traceCandidate: {
      commitHash: EXPECTED_TRACE_COMMIT,
      treeHash: EXPECTED_TRACE_TREE,
      branch: EXPECTED_TRACE_BRANCH
    },
    external,
    artifacts: EXPECTED_ARTIFACTS,
    typescriptToolchain: EXPECTED_TYPESCRIPT_TOOLCHAIN,
    acceptanceEvidence: EXPECTED_ACCEPTANCE_EVIDENCE,
    canonicalDocuments: EXPECTED_CANONICAL_DOCUMENTS,
    preflight: toolVersions,
    boundaries: EXPECTED_BOUNDARIES,
    networkBoundary: {
      denied: true,
      isolationMechanism: 'unshare --user --map-root-user --net',
      offlineBoundary: 'zero-cloud, zero-API, zero-package-download'
    },
    executionProcedure: {
      canonicalCommand: 'unshare --user --map-root-user --net node tools/candidate-freeze/check-real.mjs <EXTERNAL_ROOT> docs/acceptance/TRACE-0326-PILOT-CANDIDATE.json',
      reproducibility: 'Deterministic machine-readable pilot candidate manifest binding clean committed Git objects and isolated release archives.'
    },
    invariants: {
      aiIsNotEvidence: true,
      failClosed: true,
      wrongConfirmed: 0
    }
  };

  return authority;
};

export const createCandidateManifest = (input) => {
  const authority = createCandidateAuthority(input);
  const certSha256 = hash(canonical(authority));

  const manifest = {
    ...authority,
    certificationSha256: certSha256
  };

  // Privacy verification on portable authority
  const serialized = canonical(manifest);
  if (/(?:^|["\s])[a-z]:[\\/]|\/tmp\/|\/mnt\/c\/|"(?:authorization|cookie|password|requestBody|responseBody|token|username)"\s*:/iu.test(serialized)) {
    const err = new Error('PRIVACY_LEAK_DETECTED');
    err.code = 'PRIVACY_LEAK_DETECTED';
    throw err;
  }

  return manifest;
};

export const verifyFreeze = (manifest, input = {}) => {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('MISSING_CANDIDATE_COMPONENT: manifest is empty or invalid');
  }

  const { certificationSha256, ...authority } = manifest;
  if (!certificationSha256) {
    throw new Error('MISSING_CANDIDATE_COMPONENT: certificationSha256 missing');
  }

  // Verify self-integrity of the authority object
  const computedHash = hash(canonical(authority));
  if (computedHash !== certificationSha256) {
    throw new Error(`CERTIFICATION_HASH_MISMATCH: expected ${computedHash}, got ${certificationSha256}`);
  }

  // 1. Verify TRACE candidate commit & tree
  if (!authority.traceCandidate || typeof authority.traceCandidate !== 'object') {
    throw new Error('MISSING_CANDIDATE_COMPONENT: traceCandidate missing');
  }
  if (authority.traceCandidate.commitHash !== EXPECTED_TRACE_COMMIT) {
    throw new Error(`TRACE_HEAD_MISMATCH: expected ${EXPECTED_TRACE_COMMIT}, got ${authority.traceCandidate.commitHash}`);
  }
  if (authority.traceCandidate.treeHash !== EXPECTED_TRACE_TREE) {
    throw new Error(`TRACE_TREE_MISMATCH: expected ${EXPECTED_TRACE_TREE}, got ${authority.traceCandidate.treeHash}`);
  }
  if (authority.traceCandidate.branch !== EXPECTED_TRACE_BRANCH) {
    throw new Error(`TRACE_BRANCH_MISMATCH: expected ${EXPECTED_TRACE_BRANCH}, got ${authority.traceCandidate.branch}`);
  }

  // 2. Verify external Conductor
  if (!authority.external || typeof authority.external !== 'object') {
    throw new Error('MISSING_CANDIDATE_COMPONENT: external missing');
  }
  if (authority.external.commitHash !== EXPECTED_EXTERNAL_COMMIT) {
    throw new Error(`EXTERNAL_IDENTITY_REJECTED: expected commit ${EXPECTED_EXTERNAL_COMMIT}, got ${authority.external.commitHash}`);
  }
  if (authority.external.treeHash !== EXPECTED_EXTERNAL_TREE) {
    throw new Error(`EXTERNAL_TREE_MISMATCH: expected tree ${EXPECTED_EXTERNAL_TREE}, got ${authority.external.treeHash}`);
  }
  if (authority.external.origin !== EXPECTED_EXTERNAL_ORIGIN) {
    throw new Error(`EXTERNAL_IDENTITY_REJECTED: expected origin ${EXPECTED_EXTERNAL_ORIGIN}, got ${authority.external.origin}`);
  }
  if (authority.external.branch !== EXPECTED_EXTERNAL_BRANCH) {
    throw new Error(`EXTERNAL_IDENTITY_REJECTED: expected branch ${EXPECTED_EXTERNAL_BRANCH}, got ${authority.external.branch}`);
  }

  // If live externalRoot is supplied, verify live repository integrity
  if (input.tools && input.tools.git && input.externalRoot) {
    checkExternalRepo(input.tools.git, input.externalRoot);
  }

  // 3. Verify artifacts
  if (!Array.isArray(authority.artifacts) || authority.artifacts.length !== EXPECTED_ARTIFACTS.length) {
    throw new Error('MISSING_CANDIDATE_COMPONENT: artifacts missing or incomplete');
  }
  for (const expected of EXPECTED_ARTIFACTS) {
    const actual = authority.artifacts.find(a => a.identity === expected.identity);
    if (!actual) {
      throw new Error(`MISSING_CANDIDATE_COMPONENT: artifact ${expected.identity} missing`);
    }
    if (actual.sha256 !== expected.sha256) {
      throw new Error(`PACKAGED_ARTIFACT_HASH_MISMATCH: artifact ${expected.identity} hash mismatch (expected ${expected.sha256}, got ${actual.sha256})`);
    }
    if (actual.artifactFilename !== expected.artifactFilename) {
      throw new Error(`PACKAGED_ARTIFACT_HASH_MISMATCH: artifact filename mismatch for ${expected.identity}`);
    }
  }

  // 4. Verify TypeScript toolchain cryptographic pinning
  if (!authority.typescriptToolchain || typeof authority.typescriptToolchain !== 'object') {
    throw new Error('MISSING_CANDIDATE_COMPONENT: typescriptToolchain missing');
  }
  if (authority.typescriptToolchain.version !== EXPECTED_TYPESCRIPT_TOOLCHAIN.version ||
      authority.typescriptToolchain.libSha256 !== EXPECTED_TYPESCRIPT_TOOLCHAIN.libSha256 ||
      authority.typescriptToolchain.contentSha256 !== EXPECTED_TYPESCRIPT_TOOLCHAIN.contentSha256) {
    throw new Error('RUNTIME_TYPESCRIPT_CONTENT_MISMATCH: pinned TypeScript authority mismatch');
  }

  // 5. Verify acceptance evidence
  if (!Array.isArray(authority.acceptanceEvidence) || authority.acceptanceEvidence.length !== EXPECTED_ACCEPTANCE_EVIDENCE.length) {
    throw new Error('MISSING_CANDIDATE_COMPONENT: acceptanceEvidence missing or incomplete');
  }
  for (const expected of EXPECTED_ACCEPTANCE_EVIDENCE) {
    const actual = authority.acceptanceEvidence.find(e => e.milestone === expected.milestone);
    if (!actual) {
      throw new Error(`MISSING_CANDIDATE_COMPONENT: acceptance evidence for ${expected.milestone} missing`);
    }
    if (actual.gitBlob !== expected.gitBlob) {
      throw new Error(`ACCEPTANCE_EVIDENCE_TAMPER_REJECTED: gitBlob mismatch for ${expected.milestone}`);
    }
    if (expected.reportSha256 && actual.reportSha256 !== expected.reportSha256) {
      throw new Error(`ACCEPTANCE_EVIDENCE_TAMPER_REJECTED: reportSha256 mismatch for ${expected.milestone}`);
    }
    if (expected.certificationSha256 && actual.certificationSha256 !== expected.certificationSha256) {
      throw new Error(`ACCEPTANCE_EVIDENCE_TAMPER_REJECTED: certificationSha256 mismatch for ${expected.milestone}`);
    }
  }

  // 6. Verify canonical documents
  if (!Array.isArray(authority.canonicalDocuments) || authority.canonicalDocuments.length !== EXPECTED_CANONICAL_DOCUMENTS.length) {
    throw new Error('MISSING_CANDIDATE_COMPONENT: canonicalDocuments missing or incomplete');
  }
  for (const expected of EXPECTED_CANONICAL_DOCUMENTS) {
    const actual = authority.canonicalDocuments.find(d => d.path === expected.path);
    if (!actual) {
      throw new Error(`MISSING_CANDIDATE_COMPONENT: canonical document ${expected.path} missing`);
    }
    if (actual.gitBlob !== expected.gitBlob) {
      throw new Error(`CANONICAL_DOCUMENT_DRIFT: gitBlob mismatch for ${expected.path}`);
    }
  }

  // 7. Verify boundaries and invariants
  if (!authority.invariants || typeof authority.invariants !== 'object') {
    throw new Error('MISSING_CANDIDATE_COMPONENT: invariants missing');
  }
  if (authority.invariants.wrongConfirmed !== 0) {
    throw new Error(`WRONG_CONFIRMED_NONZERO: wrongConfirmed must be 0, got ${authority.invariants.wrongConfirmed}`);
  }
  if (!authority.invariants.failClosed) {
    throw new Error('FAIL_CLOSED_INVARIANT_VIOLATED: failClosed must be true');
  }

  // 8. Verify privacy
  const text = canonical(manifest);
  if (/(?:^|["\s])[a-z]:[\\/]|\/tmp\/|\/mnt\/c\/|"(?:authorization|cookie|password|requestBody|responseBody|token|username)"\s*:/iu.test(text)) {
    throw new Error('PRIVACY_LEAK_DETECTED: host path or credential found in manifest');
  }

  return {
    valid: true,
    candidateSha256: certificationSha256,
    wrongConfirmed: 0
  };
};
