import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

export const FRONTEND_WORKSPACE_ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'ERR_FRONTEND_WORKSPACE_INVALID_ARGUMENT',
  CONFIG_MISSING: 'ERR_FRONTEND_WORKSPACE_CONFIG_MISSING',
  CONFIG_MALFORMED: 'ERR_FRONTEND_WORKSPACE_CONFIG_MALFORMED',
  PACKAGE_MISSING: 'ERR_FRONTEND_WORKSPACE_PACKAGE_MISSING',
  PACKAGE_MALFORMED: 'ERR_FRONTEND_WORKSPACE_PACKAGE_MALFORMED',
  PACKAGE_PATH_ESCAPE: 'ERR_FRONTEND_WORKSPACE_PATH_ESCAPE',
  PACKAGE_DUPLICATE_PATH: 'ERR_FRONTEND_WORKSPACE_DUPLICATE_PATH',
  PACKAGE_IDENTITY_AMBIGUOUS: 'ERR_FRONTEND_WORKSPACE_IDENTITY_AMBIGUOUS',
  ALIAS_TARGET_MISSING: 'ERR_FRONTEND_ALIAS_TARGET_MISSING',
  ALIAS_TARGET_AMBIGUOUS: 'ERR_FRONTEND_ALIAS_TARGET_AMBIGUOUS',
  ALIAS_TARGET_ESCAPE: 'ERR_FRONTEND_ALIAS_TARGET_ESCAPE',
  ALIAS_CONFLICT: 'ERR_FRONTEND_ALIAS_CONFLICT',
  ALIAS_MALFORMED: 'ERR_FRONTEND_ALIAS_MALFORMED',
  IMPORT_UNRESOLVED: 'ERR_FRONTEND_IMPORT_UNRESOLVED',
  IMPORT_AMBIGUOUS: 'ERR_FRONTEND_IMPORT_AMBIGUOUS',
  DEPENDENCY_TARGET_UNRESOLVED: 'ERR_FRONTEND_DEPENDENCY_TARGET_UNRESOLVED',
  DEPENDENCY_TARGET_AMBIGUOUS: 'ERR_FRONTEND_DEPENDENCY_TARGET_AMBIGUOUS',
  DEPENDENCY_EDGE_DUPLICATE: 'ERR_FRONTEND_DEPENDENCY_EDGE_DUPLICATE',
  GIT_IDENTITY: 'ERR_FRONTEND_WORKSPACE_GIT_IDENTITY',
  REPOSITORY_DIRTY: 'ERR_FRONTEND_WORKSPACE_REPOSITORY_DIRTY',
  HEAD_CHANGED: 'ERR_FRONTEND_WORKSPACE_HEAD_CHANGED',
  WORKSPACE_INVALID: 'ERR_FRONTEND_WORKSPACE_INVALID',
  CHECKSUM_MISMATCH: 'ERR_FRONTEND_WORKSPACE_CHECKSUM_MISMATCH'
});

export class FrontendWorkspaceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FrontendWorkspaceError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new FrontendWorkspaceError(code, message);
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
  fail(code, 'Frontend workspace path escapes the repository root.');
}

function readGitIdentity(repositoryRoot) {
  const run = args => {
    const result = spawnSync('git', ['-C', repositoryRoot, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    if (result.error || result.status !== 0) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.GIT_IDENTITY, 'Frontend workspace Git identity cannot be established.');
    }
    return result.stdout.trim();
  };
  const commitHash = run(['rev-parse', 'HEAD']);
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.GIT_IDENTITY, 'Frontend workspace requires an exact lowercase Git commit identity.');
  }
  if (run(['status', '--porcelain', '--untracked-files=all']) !== '') {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.REPOSITORY_DIRTY, 'Confirmed frontend workspace evidence requires a clean repository.');
  }
  return commitHash;
}

function stripJsonComments(text) {
  // Strip single-line and multi-line comments and trailing commas safely
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\/|([^:]|^)\/\/.*$/gm, '$1');
  const withoutTrailingCommas = withoutComments.replace(/,(\s*[}\]])/g, '$1');
  return withoutTrailingCommas;
}

function safeParseJson(raw, errorCode, errorMessage) {
  try {
    return JSON.parse(raw);
  } catch {
    try {
      return JSON.parse(stripJsonComments(raw));
    } catch {
      fail(errorCode, errorMessage);
    }
  }
}

const SUPPORTED_EXTENSIONS = Object.freeze(['.ts', '.tsx', '.js', '.jsx']);
const INDEX_CANDIDATES = Object.freeze([
  'src/index.ts',
  'src/index.tsx',
  'src/index.js',
  'src/index.jsx',
  'index.ts',
  'index.tsx',
  'index.js',
  'index.jsx'
]);

function findExistingCandidate(basePath) {
  const candidates = [];
  if (existsSync(basePath) && !lstatSync(basePath).isDirectory()) {
    candidates.push(basePath);
  }
  for (const ext of SUPPORTED_EXTENSIONS) {
    const candidate = basePath + ext;
    if (existsSync(candidate) && !lstatSync(candidate).isDirectory()) {
      candidates.push(candidate);
    }
  }
  for (const idx of ['/index.ts', '/index.tsx', '/index.js', '/index.jsx']) {
    const candidate = basePath + idx;
    if (existsSync(candidate) && !lstatSync(candidate).isDirectory()) {
      candidates.push(candidate);
    }
  }
  const unique = Array.from(new Set(candidates));
  return unique;
}

export function discoverFrontendWorkspace(options = {}) {
  if (!options || typeof options !== 'object') {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.INVALID_ARGUMENT, 'Options must be an object.');
  }
  const rawRepoRoot = options.repositoryRoot;
  if (!rawRepoRoot || typeof rawRepoRoot !== 'string' || !existsSync(rawRepoRoot)) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.INVALID_ARGUMENT, 'Valid repositoryRoot is required.');
  }
  const canonicalRepositoryRoot = realpathSync(rawRepoRoot);

  let canonicalWorkspaceRoot = canonicalRepositoryRoot;
  if (options.workspaceRoot) {
    if (typeof options.workspaceRoot !== 'string') {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.INVALID_ARGUMENT, 'workspaceRoot must be a string.');
    }
    const resolvedCandidate = resolve(canonicalRepositoryRoot, options.workspaceRoot);
    if (!existsSync(resolvedCandidate)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.CONFIG_MISSING, 'Specified workspaceRoot does not exist.');
    }
    canonicalWorkspaceRoot = realpathSync(resolvedCandidate);
    containedRelativePath(canonicalRepositoryRoot, canonicalWorkspaceRoot, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);
  }

  const initialHead = readGitIdentity(canonicalRepositoryRoot);

  // 1. Locate workspace declarations
  let rootPackageJsonPath = join(canonicalWorkspaceRoot, 'package.json');
  let declaringDir = canonicalWorkspaceRoot;
  if (!existsSync(rootPackageJsonPath) && canonicalWorkspaceRoot !== canonicalRepositoryRoot) {
    const altPath = join(canonicalRepositoryRoot, 'package.json');
    if (existsSync(altPath)) {
      rootPackageJsonPath = altPath;
      declaringDir = canonicalRepositoryRoot;
    }
  }

  let workspacePatterns = null;
  let rootPackageJson = null;

  if (existsSync(rootPackageJsonPath)) {
    const raw = readFileSync(rootPackageJsonPath, 'utf8');
    rootPackageJson = safeParseJson(raw, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MALFORMED, 'Root package.json is malformed.');
    if (!rootPackageJson || typeof rootPackageJson !== 'object' || Array.isArray(rootPackageJson)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MALFORMED, 'Root package.json must be an object.');
    }
    if (rootPackageJson.workspaces) {
      if (Array.isArray(rootPackageJson.workspaces)) {
        workspacePatterns = rootPackageJson.workspaces;
      } else if (rootPackageJson.workspaces && typeof rootPackageJson.workspaces === 'object' && Array.isArray(rootPackageJson.workspaces.packages)) {
        workspacePatterns = rootPackageJson.workspaces.packages;
      } else {
        fail(FRONTEND_WORKSPACE_ERROR_CODES.CONFIG_MALFORMED, 'package.json workspaces field must be an array or { packages: [...] }.');
      }
    }
  }

  const pnpmWorkspacePath = join(declaringDir, 'pnpm-workspace.yaml');
  if (!workspacePatterns && existsSync(pnpmWorkspacePath)) {
    const pnpmRaw = readFileSync(pnpmWorkspacePath, 'utf8');
    const lines = pnpmRaw.split(/\r?\n/u);
    const parsed = [];
    let inPackages = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === 'packages:') {
        inPackages = true;
        continue;
      }
      if (inPackages) {
        if (trimmed.startsWith('-')) {
          const item = trimmed.slice(1).trim().replace(/^['"]|['"]$/g, '');
          if (item) parsed.push(item);
        } else if (trimmed && !trimmed.startsWith('#')) {
          break;
        }
      }
    }
    if (parsed.length > 0) {
      workspacePatterns = parsed;
    }
  }

  // 2. Discover package directories
  const discoveredDirs = [];

  if (workspacePatterns) {
    if (!Array.isArray(workspacePatterns) || workspacePatterns.length === 0) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.CONFIG_MALFORMED, 'Workspace declarations must contain at least one pattern.');
    }

    for (const pattern of workspacePatterns) {
      if (typeof pattern !== 'string' || !pattern.trim()) {
        fail(FRONTEND_WORKSPACE_ERROR_CODES.CONFIG_MALFORMED, 'Workspace pattern must be a non-empty string.');
      }
      const trimmedPattern = pattern.trim();
      if (isAbsolute(trimmedPattern)) {
        fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE, 'Workspace pattern must be relative.');
      }

      const hasWildcard = trimmedPattern.includes('*');
      if (!hasWildcard) {
        const targetDir = resolve(declaringDir, trimmedPattern);
        containedRelativePath(canonicalRepositoryRoot, targetDir, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);
        if (!existsSync(targetDir)) {
          fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MISSING, `Referenced workspace package does not exist: ${trimmedPattern}`);
        }
        const realTarget = realpathSync(targetDir);
        containedRelativePath(canonicalRepositoryRoot, realTarget, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);
        const pkgJson = join(realTarget, 'package.json');
        if (!existsSync(pkgJson)) {
          fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MISSING, `Referenced workspace package lacks package.json: ${trimmedPattern}`);
        }
        discoveredDirs.push(realTarget);
      } else {
        const starIdx = trimmedPattern.indexOf('*');
        const basePart = trimmedPattern.slice(0, starIdx);
        const baseDir = resolve(declaringDir, basePart || '.');
        containedRelativePath(canonicalRepositoryRoot, baseDir, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);
        if (!existsSync(baseDir)) {
          fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MISSING, `Workspace pattern base directory does not exist: ${trimmedPattern}`);
        }
        const realBase = realpathSync(baseDir);
        containedRelativePath(canonicalRepositoryRoot, realBase, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);

        let entries;
        try {
          entries = readdirSync(realBase, { withFileTypes: true });
        } catch {
          fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MISSING, `Failed to read workspace pattern directory: ${trimmedPattern}`);
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));

        let matched = 0;
        for (const entry of entries) {
          if (entry.name.startsWith('.')) continue;
          const candidatePath = join(realBase, entry.name);
          let realCandidate;
          try {
            realCandidate = realpathSync(candidatePath);
          } catch {
            continue;
          }
          containedRelativePath(canonicalRepositoryRoot, realCandidate, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);
          if (existsSync(join(realCandidate, 'package.json'))) {
            discoveredDirs.push(realCandidate);
            matched++;
          }
        }
        if (matched === 0) {
          fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MISSING, `Workspace pattern matched no packages: ${trimmedPattern}`);
        }
      }
    }
  } else {
    // Single-project mode
    if (!existsSync(rootPackageJsonPath)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.CONFIG_MISSING, 'No package.json found for frontend workspace.');
    }
    const realDir = realpathSync(dirname(rootPackageJsonPath));
    containedRelativePath(canonicalRepositoryRoot, realDir, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_PATH_ESCAPE);
    discoveredDirs.push(realDir);
  }

  // 3. Parse and validate packages
  const packages = [];
  const byName = new Map();
  const byPath = new Set();

  for (const pkgDir of discoveredDirs) {
    const rawRelRoot = relative(canonicalRepositoryRoot, pkgDir);
    const relRoot = normalizeRelativePath(rawRelRoot || '.');
    if (byPath.has(relRoot)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_DUPLICATE_PATH, `Duplicate workspace package directory: ${relRoot}`);
    }
    byPath.add(relRoot);

    const pkgJsonPath = join(pkgDir, 'package.json');
    const raw = readFileSync(pkgJsonPath, 'utf8');
    const pkgJson = safeParseJson(raw, FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MALFORMED, `Malformed package.json in ${relRoot}`);
    if (!pkgJson || typeof pkgJson !== 'object' || Array.isArray(pkgJson)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MALFORMED, `package.json in ${relRoot} must be an object.`);
    }
    const name = pkgJson.name;
    if (!name || typeof name !== 'string' || !name.trim()) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_MALFORMED, `package.json in ${relRoot} must have a non-empty name string.`);
    }
    if (byName.has(name)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_IDENTITY_AMBIGUOUS, `Duplicate workspace package name detected: ${name}`);
    }

    const version = typeof pkgJson.version === 'string' && pkgJson.version.trim() ? pkgJson.version.trim() : '0.0.0';

    let sourceRoot = relRoot;
    const srcCandidate = join(pkgDir, 'src');
    if (existsSync(srcCandidate)) {
      const realSrc = realpathSync(srcCandidate);
      sourceRoot = normalizeRelativePath(relative(canonicalRepositoryRoot, realSrc) || '.');
    }

    let main = null;
    if (typeof pkgJson.main === 'string' && pkgJson.main.trim()) {
      main = pkgJson.main.trim().split(sep).join('/');
    } else if (typeof pkgJson.module === 'string' && pkgJson.module.trim()) {
      main = pkgJson.module.trim().split(sep).join('/');
    } else if (typeof pkgJson.source === 'string' && pkgJson.source.trim()) {
      main = pkgJson.source.trim().split(sep).join('/');
    } else if (pkgJson.exports && typeof pkgJson.exports === 'object') {
      const dot = pkgJson.exports['.'] || pkgJson.exports;
      if (typeof dot === 'string') main = dot.split(sep).join('/');
      else if (dot && typeof dot === 'object' && typeof dot.import === 'string') main = dot.import.split(sep).join('/');
    }

    if (!main) {
      for (const idx of INDEX_CANDIDATES) {
        if (existsSync(join(pkgDir, idx))) {
          main = idx;
          break;
        }
      }
    }

    const fileSha256 = sha256(raw);
    const relPkgJsonPath = normalizeRelativePath(relative(canonicalRepositoryRoot, pkgJsonPath));
    const packageId = 'frontend-package:' + sha256(canonicalJson({ name, relativeRoot: relRoot }));

    const pkgRecord = {
      packageId,
      name,
      version,
      relativeRoot: relRoot,
      sourceRoot,
      main,
      evidence: {
        packageJsonPath: relPkgJsonPath,
        fileSha256
      },
      _pkgJson: pkgJson,
      _pkgDir: pkgDir
    };
    byName.set(name, pkgRecord);
    packages.push(pkgRecord);
  }

  // 4. Resolve internal package-to-package dependencies
  const dependencies = [];
  const edgeKeys = new Set();
  for (const pkg of packages) {
    const depFields = [pkg._pkgJson.dependencies, pkg._pkgJson.devDependencies, pkg._pkgJson.peerDependencies];
    for (const depObj of depFields) {
      if (!depObj || typeof depObj !== 'object' || Array.isArray(depObj)) continue;
      for (const [depName, declaredVersion] of Object.entries(depObj)) {
        if (byName.has(depName)) {
          const targetPkg = byName.get(depName);
          const edgeId = 'frontend-dep:' + sha256(canonicalJson({
            fromPackageId: pkg.packageId,
            toPackageId: targetPkg.packageId,
            dependencyName: depName
          }));
          const edgeKey = `${pkg.packageId}\0${targetPkg.packageId}\0${depName}`;
          if (edgeKeys.has(edgeKey)) {
            fail(FRONTEND_WORKSPACE_ERROR_CODES.DEPENDENCY_EDGE_DUPLICATE, `Duplicate internal dependency edge: ${pkg.name} -> ${depName}`);
          }
          edgeKeys.add(edgeKey);
          dependencies.push({
            edgeId,
            fromPackageId: pkg.packageId,
            toPackageId: targetPkg.packageId,
            evidence: {
              packageJsonPath: pkg.evidence.packageJsonPath,
              dependencyName: depName,
              declaredVersion: typeof declaredVersion === 'string' ? declaredVersion : '*',
              fileSha256: pkg.evidence.fileSha256
            }
          });
        }
      }
    }
  }

  // 5. Discover Aliases from tsconfig.json / jsconfig.json
  const configSearchDirs = [
    canonicalRepositoryRoot,
    declaringDir,
    ...packages.map(p => p._pkgDir)
  ];
  const uniqueConfigDirs = Array.from(new Set(configSearchDirs));

  const aliasesByPattern = new Map();

  for (const dir of uniqueConfigDirs) {
    for (const configName of ['tsconfig.json', 'jsconfig.json']) {
      const configFilePath = join(dir, configName);
      if (!existsSync(configFilePath)) continue;
      const rawConfig = readFileSync(configFilePath, 'utf8');
      const parsedConfig = safeParseJson(rawConfig, FRONTEND_WORKSPACE_ERROR_CODES.CONFIG_MALFORMED, `Malformed configuration in ${normalizeRelativePath(relative(canonicalRepositoryRoot, configFilePath))}`);
      if (!parsedConfig || typeof parsedConfig !== 'object' || Array.isArray(parsedConfig)) {
        fail(FRONTEND_WORKSPACE_ERROR_CODES.CONFIG_MALFORMED, `Configuration in ${configName} must be an object.`);
      }

      let compilerOptions = parsedConfig.compilerOptions || {};

      // Handle extends
      if (parsedConfig.extends && typeof parsedConfig.extends === 'string') {
        const extendsPath = resolve(dir, parsedConfig.extends);
        containedRelativePath(canonicalRepositoryRoot, extendsPath, FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_ESCAPE);
        const resolvedExtends = findExistingCandidate(extendsPath)[0] || (existsSync(extendsPath) ? extendsPath : null);
        if (resolvedExtends && existsSync(resolvedExtends)) {
          const rawBase = readFileSync(resolvedExtends, 'utf8');
          const baseConfig = safeParseJson(rawBase, FRONTEND_WORKSPACE_ERROR_CODES.CONFIG_MALFORMED, `Malformed extended configuration: ${parsedConfig.extends}`);
          if (baseConfig && baseConfig.compilerOptions) {
            compilerOptions = {
              ...baseConfig.compilerOptions,
              ...compilerOptions,
              paths: {
                ...(baseConfig.compilerOptions.paths || {}),
                ...(compilerOptions.paths || {})
              }
            };
          }
        }
      }

      if (!compilerOptions.paths || typeof compilerOptions.paths !== 'object') continue;

      const baseUrlStr = compilerOptions.baseUrl || '.';
      if (isAbsolute(baseUrlStr)) {
        fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_ESCAPE, 'compilerOptions.baseUrl cannot be absolute.');
      }
      const resolvedBaseUrl = resolve(dir, baseUrlStr);
      containedRelativePath(canonicalRepositoryRoot, resolvedBaseUrl, FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_ESCAPE);
      if (!existsSync(resolvedBaseUrl)) {
        fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_MISSING, `compilerOptions.baseUrl directory does not exist: ${baseUrlStr}`);
      }
      const canonicalBaseUrl = realpathSync(resolvedBaseUrl);
      containedRelativePath(canonicalRepositoryRoot, canonicalBaseUrl, FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_ESCAPE);

      for (const [pattern, targetList] of Object.entries(compilerOptions.paths)) {
        if (typeof pattern !== 'string' || !pattern.trim()) {
          fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_MALFORMED, 'Alias pattern must be a non-empty string.');
        }
        if (!Array.isArray(targetList) || targetList.length === 0) {
          fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_MALFORMED, `Alias targets for ${pattern} must be a non-empty array.`);
        }

        const normalizedTargets = [];
        for (const target of targetList) {
          if (typeof target !== 'string' || !target.trim()) {
            fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_MALFORMED, `Alias target in ${pattern} must be a non-empty string.`);
          }
          if (isAbsolute(target)) {
            fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_ESCAPE, `Alias target cannot be absolute: ${target}`);
          }

          const resolvedTarget = resolve(canonicalBaseUrl, target);
          containedRelativePath(canonicalRepositoryRoot, resolvedTarget, FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_ESCAPE);

          if (target.includes('*')) {
            const starIdx = target.indexOf('*');
            const baseDirPart = target.slice(0, starIdx);
            const resolvedBase = resolve(canonicalBaseUrl, baseDirPart || '.');
            containedRelativePath(canonicalRepositoryRoot, resolvedBase, FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_ESCAPE);
            if (!existsSync(resolvedBase)) {
              fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_MISSING, `Alias wildcard target directory does not exist: ${target}`);
            }
          } else {
            const candidates = findExistingCandidate(resolvedTarget);
            if (candidates.length === 0) {
              fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_TARGET_MISSING, `Alias target path does not exist: ${target}`);
            }
          }

          const relTarget = normalizeRelativePath(relative(canonicalRepositoryRoot, resolvedTarget));
          normalizedTargets.push(relTarget);
        }

        normalizedTargets.sort();

        const existingAlias = aliasesByPattern.get(pattern);
        if (existingAlias) {
          if (canonicalJson(existingAlias.targets) !== canonicalJson(normalizedTargets)) {
            fail(FRONTEND_WORKSPACE_ERROR_CODES.ALIAS_CONFLICT, `Conflicting alias definitions found for pattern: ${pattern}`);
          }
        } else {
          const relConfigPath = normalizeRelativePath(relative(canonicalRepositoryRoot, realpathSync(configFilePath)));
          const fileSha256 = sha256(rawConfig);
          const aliasId = 'frontend-alias:' + sha256(canonicalJson({
            pattern,
            targets: normalizedTargets,
            configPath: relConfigPath
          }));
          aliasesByPattern.set(pattern, {
            aliasId,
            name: pattern,
            pattern,
            targets: normalizedTargets,
            evidence: {
              configPath: relConfigPath,
              fileSha256
            }
          });
        }
      }
    }
  }

  // 6. Assert Git provenance stability
  const finalHead = readGitIdentity(canonicalRepositoryRoot);
  if (finalHead !== initialHead) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.HEAD_CHANGED, 'Repository HEAD changed during frontend workspace discovery.');
  }

  // 7. Clean and sort model
  const cleanedPackages = packages.map(p => ({
    packageId: p.packageId,
    name: p.name,
    version: p.version,
    relativeRoot: p.relativeRoot,
    sourceRoot: p.sourceRoot,
    main: p.main,
    evidence: p.evidence
  })).sort((a, b) => a.packageId.localeCompare(b.packageId));

  const aliases = Array.from(aliasesByPattern.values()).sort((a, b) => {
    const c = a.pattern.localeCompare(b.pattern);
    return c !== 0 ? c : a.aliasId.localeCompare(b.aliasId);
  });

  dependencies.sort((a, b) => a.edgeId.localeCompare(b.edgeId));

  const workspace = {
    schemaVersion: '1.0.0',
    strategy: 'frontend-workspace',
    git: {
      commitHash: initialHead,
      isClean: true
    },
    packages: cleanedPackages,
    aliases,
    dependencies
  };

  const workspaceSha256 = sha256(canonicalJson(workspace));
  const finalized = {
    ...workspace,
    workspaceSha256
  };

  verifyFrontendWorkspace(finalized, { expectedHead: initialHead });
  return finalized;
}

export function verifyFrontendWorkspace(workspace, options = {}) {
  if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Frontend workspace must be an object.');
  }
  if (workspace.schemaVersion !== '1.0.0') {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Unsupported workspace schemaVersion.');
  }
  if (workspace.strategy !== 'frontend-workspace') {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Unsupported workspace strategy.');
  }
  if (!workspace.git || typeof workspace.git !== 'object') {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Frontend workspace missing git identity.');
  }
  const commitHash = workspace.git.commitHash;
  if (!commitHash || typeof commitHash !== 'string' || !/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.GIT_IDENTITY, 'Frontend workspace commitHash must be 40 lowercase hex.');
  }
  if (workspace.git.isClean !== true) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.REPOSITORY_DIRTY, 'Frontend workspace requires a clean git repository.');
  }
  if (options.expectedHead && commitHash !== options.expectedHead) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.HEAD_CHANGED, 'Workspace commit identity does not match expected HEAD.');
  }

  if (!Array.isArray(workspace.packages) || !Array.isArray(workspace.aliases) || !Array.isArray(workspace.dependencies)) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Workspace packages, aliases, and dependencies must be arrays.');
  }

  const { workspaceSha256, ...modelWithoutDigest } = workspace;
  if (!workspaceSha256 || typeof workspaceSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(workspaceSha256)) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Workspace missing valid SHA-256 digest.');
  }
  const expectedHash = sha256(canonicalJson(modelWithoutDigest));
  if (workspaceSha256 !== expectedHash) {
    fail(FRONTEND_WORKSPACE_ERROR_CODES.CHECKSUM_MISMATCH, 'Frontend workspace checksum mismatch.');
  }

  // Validate packages
  const packageIds = new Set();
  const packageNames = new Set();
  let prevPkgId = '';
  for (const pkg of workspace.packages) {
    if (!pkg || typeof pkg !== 'object' || !pkg.packageId || !pkg.name || !pkg.relativeRoot || !pkg.evidence) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Malformed package entry in workspace.');
    }
    if (pkg.packageId < prevPkgId) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Packages are not deterministically sorted.');
    }
    prevPkgId = pkg.packageId;
    if (packageIds.has(pkg.packageId)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_IDENTITY_AMBIGUOUS, 'Duplicate packageId in workspace.');
    }
    if (packageNames.has(pkg.name)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.PACKAGE_IDENTITY_AMBIGUOUS, 'Duplicate package name in workspace.');
    }
    packageIds.add(pkg.packageId);
    packageNames.add(pkg.name);
  }

  // Validate aliases
  let prevAliasPattern = '';
  for (const alias of workspace.aliases) {
    if (!alias || typeof alias !== 'object' || !alias.aliasId || !alias.pattern || !Array.isArray(alias.targets) || !alias.evidence) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Malformed alias entry in workspace.');
    }
    if (alias.pattern < prevAliasPattern) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Aliases are not deterministically sorted.');
    }
    prevAliasPattern = alias.pattern;
  }

  // Validate dependencies
  let prevEdgeId = '';
  for (const dep of workspace.dependencies) {
    if (!dep || typeof dep !== 'object' || !dep.edgeId || !dep.fromPackageId || !dep.toPackageId || !dep.evidence) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Malformed dependency entry in workspace.');
    }
    if (dep.edgeId < prevEdgeId) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.WORKSPACE_INVALID, 'Dependencies are not deterministically sorted.');
    }
    prevEdgeId = dep.edgeId;
    if (!packageIds.has(dep.fromPackageId) || !packageIds.has(dep.toPackageId)) {
      fail(FRONTEND_WORKSPACE_ERROR_CODES.DEPENDENCY_TARGET_UNRESOLVED, 'Dependency edge targets unknown package.');
    }
  }

  return true;
}

export function resolveFrontendAlias(options = {}) {
  const { workspace, aliasSpecifier, repositoryRoot } = options;
  if (!workspace || !aliasSpecifier || !repositoryRoot) {
    return null;
  }
  const canonicalRepositoryRoot = realpathSync(repositoryRoot);

  // 1. Exact alias pattern match
  const exact = (workspace.aliases || []).find(a => a.pattern === aliasSpecifier);
  if (exact) {
    const candidates = [];
    for (const targetPattern of exact.targets) {
      const resolvedTarget = resolve(canonicalRepositoryRoot, targetPattern);
      const found = findExistingCandidate(resolvedTarget);
      candidates.push(...found);
    }
    const unique = Array.from(new Set(candidates));
    if (unique.length === 1) {
      return {
        status: 'CONFIRMED',
        targetFile: normalizeRelativePath(relative(canonicalRepositoryRoot, unique[0])),
        alias: exact,
        resolutionType: 'ALIAS_EXACT'
      };
    }
    if (unique.length > 1) {
      return {
        status: 'UNVERIFIED',
        stopReason: 'AMBIGUOUS_ALIAS_TARGET',
        alias: exact
      };
    }
    return {
      status: 'UNVERIFIED',
      stopReason: 'MISSING_ALIAS_TARGET',
      alias: exact
    };
  }

  // 2. Wildcard pattern match
  const wildcardMatches = [];
  for (const alias of (workspace.aliases || [])) {
    if (!alias.pattern.includes('*')) continue;
    const starIdx = alias.pattern.indexOf('*');
    const prefix = alias.pattern.slice(0, starIdx);
    const suffix = alias.pattern.slice(starIdx + 1);
    if (aliasSpecifier.startsWith(prefix) && (suffix ? aliasSpecifier.endsWith(suffix) : true)) {
      wildcardMatches.push({ alias, prefix, suffix });
    }
  }

  if (wildcardMatches.length > 0) {
    wildcardMatches.sort((a, b) => b.prefix.length - a.prefix.length);
    if (wildcardMatches.length > 1 && wildcardMatches[0].prefix.length === wildcardMatches[1].prefix.length) {
      const firstTargets = canonicalJson(wildcardMatches[0].alias.targets);
      const secondTargets = canonicalJson(wildcardMatches[1].alias.targets);
      if (firstTargets !== secondTargets) {
        return {
          status: 'UNVERIFIED',
          stopReason: 'AMBIGUOUS_ALIAS'
        };
      }
    }

    const { alias, prefix, suffix } = wildcardMatches[0];
    const stem = aliasSpecifier.slice(prefix.length, aliasSpecifier.length - (suffix ? suffix.length : 0));

    const candidates = [];
    for (const targetPattern of alias.targets) {
      const substituted = targetPattern.replace('*', stem);
      const resolvedTarget = resolve(canonicalRepositoryRoot, substituted);
      const found = findExistingCandidate(resolvedTarget);
      candidates.push(...found);
    }
    const unique = Array.from(new Set(candidates));
    if (unique.length === 1) {
      return {
        status: 'CONFIRMED',
        targetFile: normalizeRelativePath(relative(canonicalRepositoryRoot, unique[0])),
        alias,
        resolutionType: 'ALIAS_WILDCARD'
      };
    }
    if (unique.length > 1) {
      return {
        status: 'UNVERIFIED',
        stopReason: 'AMBIGUOUS_ALIAS_TARGET',
        alias
      };
    }
    return {
      status: 'UNVERIFIED',
      stopReason: 'MISSING_ALIAS_TARGET',
      alias
    };
  }

  return null;
}

export function resolveFrontendImport(options = {}) {
  const { workspace, importSpecifier, fromFile, repositoryRoot } = options;
  if (!workspace || !importSpecifier || !repositoryRoot) {
    return { status: 'UNVERIFIED', stopReason: 'INVALID_ARGUMENT' };
  }
  const canonicalRepositoryRoot = realpathSync(repositoryRoot);

  // 1. Relative imports
  if (importSpecifier.startsWith('.')) {
    if (!fromFile) {
      return { status: 'UNVERIFIED', stopReason: 'MISSING_FROM_FILE' };
    }
    const fromDir = dirname(resolve(canonicalRepositoryRoot, fromFile));
    const resolvedCandidate = resolve(fromDir, importSpecifier);
    const rel = relative(canonicalRepositoryRoot, resolvedCandidate);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return { status: 'UNVERIFIED', stopReason: 'RELATIVE_IMPORT_ESCAPE' };
    }
    const candidates = findExistingCandidate(resolvedCandidate);
    if (candidates.length === 1) {
      return {
        status: 'CONFIRMED',
        targetFile: normalizeRelativePath(relative(canonicalRepositoryRoot, candidates[0])),
        resolutionType: 'RELATIVE'
      };
    }
    if (candidates.length > 1) {
      return { status: 'UNVERIFIED', stopReason: 'AMBIGUOUS_RELATIVE_IMPORT' };
    }
    return { status: 'UNVERIFIED', stopReason: 'MISSING_RELATIVE_IMPORT' };
  }

  // 2. Configured Alias
  const aliasResult = resolveFrontendAlias({ workspace, aliasSpecifier: importSpecifier, fromFile, repositoryRoot });

  // 3. Workspace Package
  let pkgResult = null;
  const matchedPkg = (workspace.packages || []).find(p => p.name === importSpecifier || importSpecifier.startsWith(p.name + '/'));
  if (matchedPkg) {
    const pkgDir = resolve(canonicalRepositoryRoot, matchedPkg.relativeRoot);
    if (matchedPkg.name === importSpecifier) {
      // Exact package import
      let targetFile = null;
      if (matchedPkg.main) {
        const candidate = resolve(pkgDir, matchedPkg.main);
        const existing = findExistingCandidate(candidate);
        if (existing.length === 1) targetFile = existing[0];
      }
      if (!targetFile) {
        for (const idx of INDEX_CANDIDATES) {
          const candidate = resolve(pkgDir, idx);
          if (existsSync(candidate) && !lstatSync(candidate).isDirectory()) {
            targetFile = candidate;
            break;
          }
        }
      }
      if (targetFile) {
        pkgResult = {
          status: 'CONFIRMED',
          targetFile: normalizeRelativePath(relative(canonicalRepositoryRoot, targetFile)),
          package: matchedPkg,
          resolutionType: 'WORKSPACE_PACKAGE'
        };
      } else {
        pkgResult = {
          status: 'UNVERIFIED',
          stopReason: 'MISSING_PACKAGE_ENTRY',
          package: matchedPkg
        };
      }
    } else {
      // Subpath package import
      const subpath = importSpecifier.slice(matchedPkg.name.length + 1);
      const candidates = [];
      for (const base of [pkgDir, resolve(canonicalRepositoryRoot, matchedPkg.sourceRoot)]) {
        const candidateBase = resolve(base, subpath);
        const existing = findExistingCandidate(candidateBase);
        candidates.push(...existing);
      }
      const unique = Array.from(new Set(candidates));
      if (unique.length === 1) {
        pkgResult = {
          status: 'CONFIRMED',
          targetFile: normalizeRelativePath(relative(canonicalRepositoryRoot, unique[0])),
          package: matchedPkg,
          resolutionType: 'WORKSPACE_PACKAGE_SUBPATH'
        };
      } else if (unique.length > 1) {
        pkgResult = {
          status: 'UNVERIFIED',
          stopReason: 'AMBIGUOUS_PACKAGE_SUBPATH',
          package: matchedPkg
        };
      } else {
        pkgResult = {
          status: 'UNVERIFIED',
          stopReason: 'MISSING_PACKAGE_SUBPATH',
          package: matchedPkg
        };
      }
    }
  }

  // 4. Combine Alias and Workspace Package resolutions
  if (aliasResult && pkgResult) {
    if (aliasResult.status === 'CONFIRMED' && pkgResult.status === 'CONFIRMED') {
      if (aliasResult.targetFile === pkgResult.targetFile) {
        return {
          ...aliasResult,
          package: pkgResult.package,
          resolutionType: 'ALIAS_WORKSPACE_CONFIRMED'
        };
      }
      return {
        status: 'UNVERIFIED',
        stopReason: 'CONFLICTING_ALIAS_WORKSPACE'
      };
    }
    if (aliasResult.status === 'CONFIRMED') return aliasResult;
    if (pkgResult.status === 'CONFIRMED') return pkgResult;
    return aliasResult;
  }

  if (aliasResult) return aliasResult;
  if (pkgResult) return pkgResult;

  return {
    status: 'UNVERIFIED',
    stopReason: 'EXTERNAL_MODULE'
  };
}
