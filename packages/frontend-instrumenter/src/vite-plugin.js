import { resolve, posix, dirname } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
import {
  instrumentSource,
  computeFileSha256,
  normalizeRelativePath,
  detectCollisions
} from './index.js';

function collectGitMetadata(projectRoot) {
  try {
    const commitHash = execSync('git rev-parse HEAD', { cwd: projectRoot, encoding: 'utf8' }).trim();
    const statusOutput = execSync('git status --porcelain', { cwd: projectRoot, encoding: 'utf8' }).trim();
    const isClean = statusOutput.length === 0;

    return {
      commitHash,
      isClean,
      evidenceLevel: isClean ? 'CONFIRMED' : 'UNVERIFIED'
    };
  } catch {
    return {
      commitHash: null,
      isClean: false,
      evidenceLevel: 'UNKNOWN'
    };
  }
}

function generateBuildId(requestedBuildId) {
  return /^[a-f0-9]{64}$/u.test(requestedBuildId || '')
    ? requestedBuildId
    : randomBytes(32).toString('hex');
}

function collectSortedEvidence(moduleEvidence) {
  return Array.from(moduleEvidence.values())
    .flat()
    .sort((left, right) => {
      const leftKey = JSON.stringify(left);
      const rightKey = JSON.stringify(right);
      if (leftKey < rightKey) return -1;
      if (leftKey > rightKey) return 1;
      return 0;
    });
}

export function traceInstrumenterPlugin(options = {}) {
  const isEnabled = process.env.TRACE_ENABLED === 'true';
  const provenanceRequired = process.env.TRACE_PROVENANCE_REQUIRED === 'true';
  const expectedCommit = process.env.TRACE_EXPECTED_GIT_COMMIT;
  const expectedJavaIndexSha256 = process.env.TRACE_JAVA_INDEX_SHA256;
  const buildId = generateBuildId(process.env.TRACE_BUILD_ID);
  const generatedAt = new Date().toISOString();
  let expectedTokenBuffer = null;

  if (isEnabled) {
    const token = process.env.TRACE_ACCESS_TOKEN;
    if (!token || !/^[a-f0-9]{64}$/.test(token)) {
      throw new Error("TRACE_ENABLED=true requires a valid 64-char lowercase hex TRACE_ACCESS_TOKEN");
    }
    expectedTokenBuffer = Buffer.from(token, 'utf8');
  }

  const moduleMappings = new Map();
  const moduleEdges = new Map();
  let projectRoot = '';
  let configRoot = '';
  let manifestDir = '';
  let manifestPath = null;
  let javaIndexPath = null;
  let outputRoot = '';
  const requestedManifestDir = process.env.TRACE_MANIFEST_DIR || process.env.TRACE_ARTIFACTS_DIR;
  const requestedManifestPath = process.env.TRACE_MANIFEST_PATH;
  const requestedJavaIndexPath = process.env.TRACE_JAVA_INDEX_PATH;
  const requestedBuildVariantPath = process.env.TRACE_BUILD_VARIANT_PATH;

  let tsProgram = null;
  let typeChecker = null;

  return {
    name: 'trace-instrumenter',
    enforce: 'pre',

    configResolved(config) {
      configRoot = config.root;
      projectRoot = options.projectRoot || config.root;
      outputRoot = resolve(config.root, config.build?.outDir || 'dist');
      if (requestedManifestDir) {
        manifestDir = resolve(projectRoot, requestedManifestDir);
      } else {
        manifestDir = resolve(config.root, 'public', '__trace');
      }
      if (requestedJavaIndexPath) {
        javaIndexPath = resolve(projectRoot, requestedJavaIndexPath);
      }
      if (requestedManifestPath) {
        manifestPath = resolve(projectRoot, requestedManifestPath);
      }
    },

    buildStart() {
      moduleMappings.clear();
      moduleEdges.clear();

      if (!isEnabled) {
        const manifestFile = resolve(manifestDir, 'manifest.json');
        if (existsSync(manifestFile)) rmSync(manifestFile);
        return;
      }

      // Initialize TypeScript Program for cross-file AST/symbol resolution
      const configPath = ts.findConfigFile(configRoot, ts.sys.fileExists, 'tsconfig.json') || ts.findConfigFile(projectRoot, ts.sys.fileExists, 'tsconfig.json');
      if (configPath) {
        const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
        const parsedCommandLine = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(configPath));
        tsProgram = ts.createProgram(parsedCommandLine.fileNames, parsedCommandLine.options);
        typeChecker = tsProgram.getTypeChecker();
      }
    },

    transform(code, id) {
      if (!isEnabled) return null;
      if (!id.endsWith('.tsx') && !id.endsWith('.jsx') && !id.endsWith('.ts') && !id.endsWith('.js')) return null;
      if (id.includes('node_modules')) return null;

      const relPath = normalizeRelativePath(id, projectRoot);

      // If we have a TS Program, get the SourceFile
      const sourceFile = tsProgram ? tsProgram.getSourceFile(id) : null;

      const { code: instrumentedCode, mappings, edges } = instrumentSource(code, relPath, typeChecker, sourceFile, projectRoot, tsProgram);

      const newMappings = [];
      if (mappings.length > 0) {
        const fileSha256 = computeFileSha256(id);
        for (const m of mappings) {
          newMappings.push({
            traceId: m.traceId,
            file: relPath,
            line: m.line,
            column: m.column,
            tag: m.tag,
            fileSha256
          });
        }
      }
      moduleMappings.set(relPath, newMappings);
      moduleEdges.set(relPath, edges || []);

      return (mappings.length > 0 || edges.length > 0) ? { code: instrumentedCode, map: null } : null;
    },

    transformIndexHtml(html) {
      if (!isEnabled) return html;
      return [
        {
          tag: 'script',
          attrs: { id: '__trace-build-identity', type: 'application/json' },
          injectTo: 'head-prepend',
          children: 'null'
        },
        {
          tag: 'script',
          injectTo: 'head',
          children: `
            (function() {
              let identity = null;
              try {
                identity = JSON.parse(document.getElementById('__trace-build-identity').textContent);
              } catch (e) {}
              function deepFreeze(value) {
                if (value && typeof value === 'object') {
                  Object.values(value).forEach(deepFreeze);
                  Object.freeze(value);
                }
                return value;
              }
              Object.defineProperty(window, '__traceBuildIdentity', {
                value: identity === null ? null : deepFreeze(identity),
                writable: false,
                configurable: false
              });
            })();
            window.__traceRuntimeEvidence = window.__traceRuntimeEvidence || [];
            window.__traceStaticHttp = function(callSiteId, method, pathname, originalCall, receiver) {
              window.__traceRuntimeEvidence.push({ callSiteId, method, pathname });
              return receiver === null ? originalCall : originalCall.bind(receiver);
            };
            window.__traceFetch = function(callSiteId, originalFetch) {
              return function(input, init) {
                const method = (init && init.method) ? init.method.toUpperCase() : 'GET';
                let path = typeof input === 'string' ? input : (input && input.url ? input.url : '');
                try {
                  const url = new URL(path, window.location.origin);
                  path = url.pathname;
                } catch(e) {}

                window.__traceRuntimeEvidence.push({
                  callSiteId,
                  method,
                  pathname: path
                });

                return originalFetch(input, init);
              };
            };
          `
        }
      ];
    },

    generateBundle() {
      if (!isEnabled) return;
      const collisions = detectCollisions(Array.from(moduleMappings.values()).flat());
      if (collisions.length > 0) {
        const details = collisions.map(c =>
          `  ID ${c.traceId.substring(0, 16)}... used by:\n${c.entries.map(e => `    - ${e.file}:${e.line}:${e.column} <${e.tag}>`).join('\n')}`
        ).join('\n');
        this.error(`TRACE: Collision detected! ${collisions.length} trace ID collision(s) found:\n${details}`);
      }
    },

    configureServer(server) {
      if (!isEnabled) return;

      function isAuthorized(req) {
        if (req.method !== 'GET') return false;
        const token = req.headers['x-trace-token'];
        if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
        const actualBuffer = Buffer.from(token, 'utf8');
        return timingSafeEqual(expectedTokenBuffer, actualBuffer);
      }

      server.middlewares.use('/__trace/manifest.json', (req, res, next) => {
        if (req.url !== '/' && req.url !== '') return next();
        if (!isAuthorized(req)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        const git = collectGitMetadata(projectRoot);
        const manifest = {
          version: 1,
          buildId,
          git: {
            commitHash: git.commitHash,
            isClean: git.isClean,
            evidenceLevel: git.evidenceLevel
          },
          generatedAt,
          mappings: collectSortedEvidence(moduleMappings),
          edges: collectSortedEvidence(moduleEdges)
        };
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(JSON.stringify(manifest, null, 2));
      });

      server.middlewares.use('/__trace/java-index.json', (req, res, next) => {
        if (req.url !== '/' && req.url !== '') return next();
        if (!isAuthorized(req)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        if (javaIndexPath && existsSync(javaIndexPath)) {
          const indexData = readFileSync(javaIndexPath, 'utf8');
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(indexData);
        } else {
          res.statusCode = 404;
          res.end(JSON.stringify([]));
        }
      });
    },

    configurePreviewServer(server) {
      if (!isEnabled) return;

      function isAuthorized(req) {
        if (req.method !== 'GET') return false;
        const token = req.headers['x-trace-token'];
        if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return false;
        return timingSafeEqual(expectedTokenBuffer, Buffer.from(token, 'utf8'));
      }

      function register(pathname, artifactPath) {
        server.middlewares.use(pathname, (req, res, next) => {
          if (req.url !== '/' && req.url !== '') return next();
          if (!isAuthorized(req) || !artifactPath || !existsSync(artifactPath)) {
            res.statusCode = 404;
            res.end();
            return;
          }
          const bytes = readFileSync(artifactPath);
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.end(bytes);
        });
      }

      register('/__trace/manifest.json', manifestPath);
      register('/__trace/java-index.json', javaIndexPath);
    },

    closeBundle() {
      if (!isEnabled) return;
      const flatMappings = collectSortedEvidence(moduleMappings);
      if (flatMappings.length === 0) return;

      const git = collectGitMetadata(projectRoot);
      if (provenanceRequired && (
        !/^[a-f0-9]{40}$/u.test(expectedCommit || '')
        || !/^[a-f0-9]{64}$/u.test(expectedJavaIndexSha256 || '')
        || git.commitHash !== expectedCommit
        || git.isClean !== true
        || git.evidenceLevel !== 'CONFIRMED'
      )) {
        throw new Error('TRACE runtime provenance requires an exact clean generation identity.');
      }
      const requestedWorkspacePath = process.env.TRACE_FRONTEND_WORKSPACE_PATH;
      let workspace = null;
      if (requestedWorkspacePath && existsSync(requestedWorkspacePath)) {
        try {
          workspace = JSON.parse(readFileSync(requestedWorkspacePath, 'utf8'));
        } catch {}
      }

      const requestedTopologyPath = process.env.TRACE_PROJECT_TOPOLOGY_PATH;
      let topology = null;
      if (requestedTopologyPath && existsSync(requestedTopologyPath)) {
        try {
          topology = JSON.parse(readFileSync(requestedTopologyPath, 'utf8'));
        } catch {}
      }

      let variant = null;
      if (requestedBuildVariantPath && existsSync(requestedBuildVariantPath)) {
        let resolvedVariant;
        try {
          resolvedVariant = JSON.parse(readFileSync(requestedBuildVariantPath, 'utf8'));
        } catch {
          throw new Error('TRACE resolved build variant is malformed JSON.');
        }
        const fields = ['targetId', 'topologyNodeId', 'variantId', 'variantKind', 'variantName', 'effectiveConfigurationSha256'];
        if (!resolvedVariant || typeof resolvedVariant !== 'object'
            || fields.some(field => typeof resolvedVariant[field] !== 'string')
            || !/^[a-f0-9]{64}$/u.test(resolvedVariant.effectiveConfigurationSha256)) {
          throw new Error('TRACE resolved build variant binding is invalid.');
        }
        variant = Object.fromEntries(fields.map(field => [field, resolvedVariant[field]]));
      } else if (requestedBuildVariantPath) {
        throw new Error('TRACE resolved build variant file is missing.');
      }

      const manifest = {
        version: 1,
        buildId,
        git: {
          commitHash: git.commitHash,
          isClean: git.isClean,
          evidenceLevel: git.evidenceLevel
        },
        generatedAt,
        mappings: flatMappings,
        edges: collectSortedEvidence(moduleEdges)
      };

      if (workspace) {
        manifest.workspace = workspace;
      }

      if (topology) {
        manifest.topology = topology;
      }

      if (variant) {
        manifest.variant = variant;
      }

      if (provenanceRequired) {
        const entryHtml = normalizeRelativePath(resolve(outputRoot, 'index.html'), projectRoot);
        if (entryHtml.startsWith('../') || entryHtml === '..') {
          throw new Error('TRACE runtime entry is outside the repository.');
        }
        manifest.provenance = { version: 1, javaIndexSha256: expectedJavaIndexSha256 };
        manifest.runtime = { version: 1, entryHtml };
      }

      if (!existsSync(manifestDir)) {
        mkdirSync(manifestDir, { recursive: true });
      }
      const manifestText = JSON.stringify(manifest, null, 2);
      writeFileSync(resolve(manifestDir, 'manifest.json'), manifestText, 'utf8');

      if (provenanceRequired) {
        const htmlPath = resolve(outputRoot, 'index.html');
        if (!existsSync(htmlPath)) {
          throw new Error('TRACE runtime provenance requires generated index.html.');
        }
        const marker = '<script id="__trace-build-identity" type="application/json">null</script>';
        const html = readFileSync(htmlPath, 'utf8');
        if (html.split(marker).length !== 2) {
          throw new Error('TRACE runtime build identity marker missing or ambiguous.');
        }
        const runtimeIdentity = {
          version: 1,
          buildId,
          git: manifest.git,
          manifestSha256: createHash('sha256').update(manifestText, 'utf8').digest('hex')
        };
        writeFileSync(
          htmlPath,
          html.replace(marker, `<script id="__trace-build-identity" type="application/json">${JSON.stringify(runtimeIdentity)}</script>`),
          'utf8'
        );
      }
    }
  };
}




