import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { resolve, join, isAbsolute, relative, dirname } from 'node:path';
import { execSync } from 'node:child_process';

export {
    discoverMavenBuildGraph,
    verifyMavenBuildGraph,
    MavenBuildGraphError,
    MAVEN_GRAPH_ERROR_CODES
} from './maven-build-graph.js';

export {
    discoverFrontendWorkspace,
    verifyFrontendWorkspace,
    resolveFrontendAlias,
    resolveFrontendImport,
    FrontendWorkspaceError,
    FRONTEND_WORKSPACE_ERROR_CODES
} from './frontend-workspace.js';

export {
    buildProjectTopology,
    discoverProjectTopology,
    verifyProjectTopology,
    ProjectTopologyError,
    PROJECT_TOPOLOGY_ERROR_CODES
} from './project-topology.js';

export {
    planTargets,
    verifyTargetPlan,
    buildMultiTargetEvidence,
    verifyMultiTargetEvidence,
    MultiTargetError,
    MULTI_TARGET_ERROR_CODES
} from './multi-target.js';

export {
    resolveBuildVariants,
    verifyBuildVariantPlan,
    BuildVariantError,
    BUILD_VARIANT_ERROR_CODES
} from './build-variants.js';

export {
    buildEnterpriseProvenance,
    verifyEnterpriseProvenance,
    EnterpriseProvenanceError,
    ENTERPRISE_PROVENANCE_ERROR_CODES
} from './enterprise-provenance.js';

export {
    runEnterprisePilotAcceptance,
    verifyEnterprisePilotAcceptance,
    EnterprisePilotAcceptanceError,
    ENTERPRISE_PILOT_ACCEPTANCE_ERROR_CODES
} from './enterprise-pilot-acceptance.js';

export {
    buildEnterprisePilotEvaluation,
    verifyEnterprisePilotEvaluation,
    EnterprisePilotEvaluationError,
    ENTERPRISE_PILOT_EVALUATION_ERROR_CODES
} from './enterprise-pilot-evaluation.js';


export const ERROR_CODES = {
    MISSING_FILE: 'ERR_CONFIG_MISSING_FILE',
    INVALID_JSON: 'ERR_CONFIG_INVALID_JSON',
    MISSING_FIELD: 'ERR_CONFIG_MISSING_FIELD',
    INVALID_TYPE: 'ERR_CONFIG_INVALID_TYPE',
    UNSUPPORTED_VERSION: 'ERR_CONFIG_UNSUPPORTED_VERSION',
    UNSUPPORTED_STRATEGY: 'ERR_CONFIG_UNSUPPORTED_STRATEGY',
    PATH_ESCAPE: 'ERR_CONFIG_PATH_ESCAPE',
    PATH_NOT_FOUND: 'ERR_CONFIG_PATH_NOT_FOUND',
    UNKNOWN_FIELD: 'ERR_CONFIG_UNKNOWN_FIELD',
    GIT_UNAVAILABLE: 'ERR_CONFIG_GIT_UNAVAILABLE'
};

export class ConfigError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

function getGitState(repoRoot) {
    let statusOutput, headOutput;
    try {
        statusOutput = execSync('git status --porcelain', { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        headOutput = execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch (e) {
        throw new ConfigError(ERROR_CODES.GIT_UNAVAILABLE, "Git repository identity cannot be established");
    }

    if (!headOutput.match(/^[a-f0-9]{40}$/)) {
        throw new ConfigError(ERROR_CODES.GIT_UNAVAILABLE, "HEAD is not a valid 40-lowercase-hex commit identity");
    }

    return {
        commitHash: headOutput,
        isClean: statusOutput === ''
    };
}

function validatePath(repoRoot, configPath, fieldName, mustExist = true) {
    if (isAbsolute(configPath)) {
        throw new ConfigError(ERROR_CODES.PATH_ESCAPE, `Path must be relative to repository root: ${fieldName}`);
    }

    const canonicalRepoRoot = realpathSync(repoRoot);
    const resolvedPath = resolve(canonicalRepoRoot, configPath);

    let canonicalPath;
    if (existsSync(resolvedPath)) {
        canonicalPath = realpathSync(resolvedPath);
    } else {
        if (mustExist) {
            throw new ConfigError(ERROR_CODES.PATH_NOT_FOUND, `Configured path does not exist: ${fieldName}`);
        }
        let current = resolvedPath;
        let prev;
        while (!existsSync(current)) {
            prev = current;
            current = dirname(current);
            if (current === prev) break;
        }
        if (existsSync(current)) {
            const canonicalAncestor = realpathSync(current);
            const relToAncestor = relative(current, resolvedPath);
            canonicalPath = resolve(canonicalAncestor, relToAncestor);
        } else {
            canonicalPath = resolvedPath;
        }
    }

    const rel = relative(canonicalRepoRoot, canonicalPath);

    if (rel.startsWith('..') || isAbsolute(rel)) {
        throw new ConfigError(ERROR_CODES.PATH_ESCAPE, `Configured path escapes repository root: ${fieldName}`);
    }

    return resolvedPath;
}

function checkStrictKeys(obj, allowedKeys, path = "root") {
    for (const key of Object.keys(obj)) {
        if (!allowedKeys.includes(key)) {
            throw new ConfigError(ERROR_CODES.UNKNOWN_FIELD, `Unknown field at ${path}: ${key}`);
        }
    }
}

export function validateConfig(repoRoot, configObj) {
    if (!configObj || typeof configObj !== 'object' || Array.isArray(configObj)) {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Configuration must be an object");
    }

    checkStrictKeys(configObj, ['version', 'frontend', 'backend', 'artifacts', 'buildVariants'], 'root');

    if (!configObj.version) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: version");
    }
    if (typeof configObj.version !== 'number' && typeof configObj.version !== 'string') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: version must be a number or string");
    }
    const versionStr = String(configObj.version);
    if (versionStr !== '1' && versionStr !== '1.0.0') {
        throw new ConfigError(ERROR_CODES.UNSUPPORTED_VERSION, `Unsupported schema version: ${versionStr}`);
    }

    if (!configObj.frontend) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: frontend");
    }
    if (typeof configObj.frontend !== 'object') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: frontend must be an object");
    }
    checkStrictKeys(configObj.frontend, ['root', 'strategy'], 'frontend');
    if (!configObj.frontend.root) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: frontend.root");
    }
    if (typeof configObj.frontend.root !== 'string') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: frontend.root must be a string");
    }
    const frontendRoot = validatePath(repoRoot, configObj.frontend.root, "frontend.root");
    if (!configObj.frontend.strategy) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: frontend.strategy");
    }
    if (typeof configObj.frontend.strategy !== 'string') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: frontend.strategy must be a string");
    }
    if (configObj.frontend.strategy !== 'vite') {
        throw new ConfigError(ERROR_CODES.UNSUPPORTED_STRATEGY, `Unsupported frontend strategy: ${configObj.frontend.strategy}`);
    }

    if (!configObj.backend) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: backend");
    }
    if (typeof configObj.backend !== 'object') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: backend must be an object");
    }
    checkStrictKeys(configObj.backend, ['root', 'strategy'], 'backend');
    if (!configObj.backend.root) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: backend.root");
    }
    if (typeof configObj.backend.root !== 'string') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: backend.root must be a string");
    }
    const backendRoot = validatePath(repoRoot, configObj.backend.root, "backend.root");

    if (!configObj.backend.strategy) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: backend.strategy");
    }
    if (typeof configObj.backend.strategy !== 'string') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: backend.strategy must be a string");
    }
    if (configObj.backend.strategy !== 'maven') {
        throw new ConfigError(ERROR_CODES.UNSUPPORTED_STRATEGY, `Unsupported backend strategy: ${configObj.backend.strategy}`);
    }

    if (!configObj.artifacts) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: artifacts");
    }
    if (typeof configObj.artifacts !== 'object') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: artifacts must be an object");
    }
    checkStrictKeys(configObj.artifacts, ['outputDir'], 'artifacts');
    if (!configObj.artifacts.outputDir) {
        throw new ConfigError(ERROR_CODES.MISSING_FIELD, "Missing required field: artifacts.outputDir");
    }
    if (typeof configObj.artifacts.outputDir !== 'string') {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, "Invalid field type: artifacts.outputDir must be a string");
    }
    const artifactsDir = validatePath(repoRoot, configObj.artifacts.outputDir, "artifacts.outputDir", false);

    if (configObj.buildVariants !== undefined && (!configObj.buildVariants || typeof configObj.buildVariants !== 'object' || Array.isArray(configObj.buildVariants))) {
        throw new ConfigError(ERROR_CODES.INVALID_TYPE, 'Invalid field type: buildVariants must be an object');
    }

    const gitState = getGitState(repoRoot);

    return {
        version: versionStr,
        frontend: { root: frontendRoot, strategy: configObj.frontend.strategy },
        backend: { root: backendRoot, strategy: configObj.backend.strategy },
        artifacts: { outputDir: artifactsDir },
        git: gitState,
        ...(configObj.buildVariants === undefined ? {} : { buildVariants: structuredClone(configObj.buildVariants) })
    };
}

export function loadConfig(repoRoot) {
    const configPath = join(repoRoot, 'trace.config.json');
    if (!existsSync(configPath)) {
        throw new ConfigError(ERROR_CODES.MISSING_FILE, "Missing trace.config.json in repository root");
    }

    let configObj;
    try {
        configObj = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (err) {
        throw new ConfigError(ERROR_CODES.INVALID_JSON, "Failed to parse trace.config.json: " + err.message);
    }

    return validateConfig(repoRoot, configObj);
}
