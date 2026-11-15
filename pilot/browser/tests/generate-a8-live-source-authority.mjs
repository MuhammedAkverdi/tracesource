// V12.7-A8: every set the synthetic self-test server serves for the A8 fixture
// repositories, built by the PRODUCTION analyzers and projections over one synthetic
// LOCAL_WORKTREE_SNAPSHOT manifest:
//   - the A8 served-source set (live-source-authority.js, from the manifest + bytes),
//   - the A6 direct-fetch set, the A3 template set and the A5 callsite set (the
//     predecessor claims A8 checks).
// Two repositories: bank-web (fixtures/v127-a8/src) and bank-admin (fixtures/v127-a8/admin).
// Text is normalized to LF, then the served transforms are applied: js/a8-crlf.js with
// CRLF and js/a8-bom.js with a UTF-8 BOM. js/a8-latin1.js (invalid UTF-8) and 70
// performance scripts are generated. The TRACE Browser's synthetic server serves the
// same bytes. The manifest records the working-tree state A8 must honour:
// js/a8-bank.js TRACKED_MODIFIED (HEAD holds older bytes), js/a8-staged.js
// TRACKED_STAGED, js/a8-untracked.js UNTRACKED. `--check` fails when a committed set is stale.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../../../packages/multi-repo-workspace/src/canonical.js';
import { analyzeJavaScriptHttpEvidence } from '../../../packages/multi-repo-workspace/src/javascript-http-evidence.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildDynamicDomOriginIndex, mergeDynamicDomOriginIndexes } from '../../../packages/multi-repo-workspace/src/dynamic-dom-origin-index.js';
import { buildNetworkCausalityIndex, mergeNetworkCausalityIndexes } from '../../../packages/multi-repo-workspace/src/network-causality-index.js';
import { buildLiveSourceAuthoritySet, liveSourceAuthorityResponse } from '../../../packages/multi-repo-workspace/src/live-source-authority.js';
import {
  buildDynamicDomOriginServedIndex, buildNetworkCausalityServedIndex, buildTemplateOriginServedIndex, dynamicDomOriginsResponse,
  networkCausalityResponse, templateOriginsResponse
} from '../../../pilot/runtime/pilot-interaction-index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures', 'v127-a8');
export const A8_REPOSITORIES = Object.freeze([{ id: 'bank-web', directory: 'src' }, { id: 'bank-admin', directory: 'admin' }]);
export const A8_OUTPUTS = Object.freeze({ live: 'a8-live-source-authority.json', network: 'a8-network-causality.json',
  template: 'a8-template-origins.json', dynamic: 'a8-dynamic-dom-origins.json' });
export const A8_PERF_FILES = 70;
const lf = text => text.replace(/\r\n?/gu, '\n');
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The exact bytes the synthetic server serves for a repo-relative fixture path.
export function a8ServedBytes(path, text) {
  const normalized = lf(text);
  if (path === 'Web/wwwroot/js/a8-crlf.js') return Buffer.from(normalized.replace(/\n/gu, '\r\n'), 'utf8');
  if (path === 'Web/wwwroot/js/a8-bom.js') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(normalized, 'utf8')]);
  return Buffer.from(normalized, 'utf8');
}

// Generated fixture files (identical text in SyntheticTraceServer / LiveSourceAuthoritySelfTest).
export const a8PerfPath = index => `Web/wwwroot/js/perf/a8-perf-${String(index).padStart(2, '0')}.js`;
export const a8PerfText = index => {
  const name = 'a8Perf' + String(index).padStart(2, '0');
  return `// V12.7-A8 performance fixture ${String(index).padStart(2, '0')}\nfunction ${name}() {\n  fetch('/api/perf');\n}\n`;
};
export const A8_LATIN1_PATH = 'Web/wwwroot/js/a8-latin1.js';
export const a8Latin1Bytes = () => Buffer.concat([
  Buffer.from('// V12.7-A8: stored in Latin-1, not UTF-8 (caf', 'latin1'), Buffer.from([0xe9]),
  Buffer.from(").\nfunction a8Latin() {\n  fetch('/api/latin');\n}\n", 'latin1')]);
// HEAD of js/a8-bank.js: the older text the working tree has modified.
export const a8BankHeadText = text => lf(text).replace('İşlem Geçmişini Göster', 'Islem Gecmisini Goster');

export const a8FixtureText = (directory, file) => readFileSync(join(fixtures, directory, file), 'utf8');

export function a8FixtureSources(read = a8FixtureText) {
  const repositories = new Map();
  for (const { id, directory } of A8_REPOSITORIES) {
    const files = new Map();
    const root = join(fixtures, directory);
    const walk = current => {
      for (const name of readdirSync(current).sort()) {
        const path = join(current, name);
        if (statSync(path).isDirectory()) walk(path);
        else {
          const file = relative(root, path).split('\\').join('/');
          files.set(file, a8ServedBytes(file, read(directory, file)));
        }
      }
    };
    walk(root);
    if (id === 'bank-web') {
      files.set(A8_LATIN1_PATH, a8Latin1Bytes());
      for (let index = 0; index < A8_PERF_FILES; index++) files.set(a8PerfPath(index), Buffer.from(a8PerfText(index), 'utf8'));
    }
    repositories.set(id, new Map([...files].sort(([a], [b]) => byText(a, b))));
  }
  return repositories;
}

const gitBlob = bytes => createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');

function fixtureSnapshot(repositories) {
  const status = (repo, path) => repo !== 'bank-web' ? 'TRACKED_CLEAN'
    : path === 'Web/wwwroot/js/a8-bank.js' ? 'TRACKED_MODIFIED'
      : path === 'Web/wwwroot/js/a8-staged.js' ? 'TRACKED_STAGED'
        : path === 'Web/wwwroot/js/a8-untracked.js' ? 'UNTRACKED' : 'TRACKED_CLEAN';
  const payload = { schemaVersion: 'trace.pilot.local-worktree-snapshot/1', authorityKind: 'LOCAL_WORKTREE_SNAPSHOT',
    repositories: [...repositories].map(([repositoryId, files]) => ({
      repositoryId, repositoryRootIdentity: sha256('v127-a8-fixture:' + repositoryId), headCommit: sha256('a8-head:' + repositoryId).slice(0, 40),
      headTree: sha256('a8-tree:' + repositoryId).slice(0, 40), branch: 'main', detached: false, isClean: repositoryId !== 'bank-web',
      statusSha256: sha256('a8-status:' + repositoryId), indexSha256: sha256('a8-index:' + repositoryId),
      files: [...files].map(([relativePath, bytes]) => {
        const gitStatus = status(repositoryId, relativePath);
        const head = gitStatus === 'UNTRACKED' ? null
          : gitStatus === 'TRACKED_MODIFIED' ? gitBlob(Buffer.from(a8BankHeadText(bytes.toString('utf8')), 'utf8'))
            : gitBlob(bytes);
        return { relativePath, gitStatus, contentSha256: sha256(bytes), size: bytes.length, headBlobSha: head };
      })
    })) };
  return { ...payload, snapshotSha256: sha256(canonicalJson(payload)) };
}

export function a8FixtureBodies(repositories = a8FixtureSources()) {
  const snapshot = fixtureSnapshot(repositories);
  const authority = { schemaVersion: 'trace.pilot.local-worktree-authority/1', authorityKind: 'LOCAL_WORKTREE_SNAPSHOT',
    snapshotSha256: snapshot.snapshotSha256, repositories: snapshot.repositories };
  const templates = [], dynamics = [], networks = [];
  for (const [repoId, sources] of repositories) {
    const frontend = new Map([...sources].filter(([file]) => /\.(?:js|jsx|ts|tsx|cshtml|html?)$/iu.test(file)));
    const locators = analyzeJavaScriptHttpEvidence({ repoId, commitHash: null, sourceFiles: frontend, localSnapshot: snapshot });
    templates.push(buildTemplateOriginIndex({ repoId, sources, localSnapshot: snapshot,
      staticLocatorIds: new Set(locators.staticLocators.locators.map(item => item.locatorId)) }));
    dynamics.push(buildDynamicDomOriginIndex({ repoId, sources, localSnapshot: snapshot }));
    networks.push(buildNetworkCausalityIndex({ repoId, sources, localSnapshot: snapshot }));
  }
  const evidence = { schemaVersion: 'trace.real-bank-pilot/1', workspace: { authority,
    templateOriginIndex: mergeTemplateOriginIndexes(templates), dynamicDomOriginIndex: mergeDynamicDomOriginIndexes(dynamics),
    networkCausalityIndex: mergeNetworkCausalityIndexes(networks) } };
  const template = buildTemplateOriginServedIndex(evidence, (repoId,file)=>repositories.get(repoId).get(file));
  const dynamic = buildDynamicDomOriginServedIndex(evidence);
  const network = buildNetworkCausalityServedIndex(evidence);
  for (const [name, served] of [['template', template], ['dynamic', dynamic], ['network', network]])
    if (served.state !== 'READY') throw new Error(`A8 fixture ${name} set rejected: ${served.reason}`);
  const live = buildLiveSourceAuthoritySet(snapshot, (repoId, file) => repositories.get(repoId).get(file));
  if (live.state !== 'READY') throw new Error('A8 fixture live source set rejected: ' + live.reason);
  return { live: liveSourceAuthorityResponse(live).body, network: networkCausalityResponse(network).body,
    template: templateOriginsResponse(template).body, dynamic: dynamicDomOriginsResponse(dynamic).body };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const bodies = a8FixtureBodies();
  if (process.argv.includes('--check')) {
    const stale = Object.entries(A8_OUTPUTS).filter(([key, file]) => lf(readFileSync(join(fixtures, file), 'utf8')) !== bodies[key] + '\n');
    if (stale.length) { console.error('A8_FIXTURE_SET_STALE ' + stale.map(([key]) => key).join(',')); process.exit(1); }
    console.log('A8_FIXTURE_SET_CURRENT');
  } else {
    for (const [key, file] of Object.entries(A8_OUTPUTS)) writeFileSync(join(fixtures, file), bodies[key] + '\n', 'utf8');
    console.log('A8_FIXTURE_SET_WRITTEN');
  }
}
