// V12.7-A5: the template origin set and the dynamic DOM callsite set the synthetic
// self-test server serves for the A5 fixture repository.
//
// Built from fixtures/v127-a5/src (plus the jQuery fixture at a library path) with
// the PRODUCTION analyzers (template-origin-index.js, dynamic-dom-origin-index.js,
// V12.6 locators for the A3 cross-reference) and the PRODUCTION server projections
// (pilot-interaction-index.mjs), over a synthetic snapshot manifest. Line endings are
// normalized to LF, except the two files whose served form is the point of the test:
// js/a5-crlf.js is served with CRLF and js/a5-bom.js with a UTF-8 BOM (the TRACE
// Browser's synthetic server applies the same two transforms). `--check` fails when a
// committed file is stale.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../../../packages/multi-repo-workspace/src/canonical.js';
import { analyzeJavaScriptHttpEvidence } from '../../../packages/multi-repo-workspace/src/javascript-http-evidence.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildDynamicDomOriginIndex, mergeDynamicDomOriginIndexes } from '../../../packages/multi-repo-workspace/src/dynamic-dom-origin-index.js';
import {
  buildDynamicDomOriginServedIndex, buildTemplateOriginServedIndex, dynamicDomOriginsResponse, templateOriginsResponse
} from '../../../pilot/runtime/pilot-interaction-index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, 'fixtures', 'v127-a5', 'src');
const templateOutput = join(here, 'fixtures', 'v127-a5', 'a5-template-origins.json');
const dynamicOutput = join(here, 'fixtures', 'v127-a5', 'a5-dynamic-dom-origins.json');
export const A5_FIXTURE_REPOSITORY = 'bank-web';
export const A5_JQUERY_PATH = 'Web/wwwroot/lib/jquery/jquery-3.7.1.min.js';

const lf = text => text.replace(/\r\n?/gu, '\n');

// The exact bytes the synthetic server serves for a repo-relative fixture path.
export function a5ServedBytes(path, text) {
  const normalized = lf(text);
  if (path.endsWith('/js/a5-crlf.js')) return Buffer.from(normalized.replace(/\n/gu, '\r\n'), 'utf8');
  if (path.endsWith('/js/a5-bom.js')) return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(normalized, 'utf8')]);
  return Buffer.from(normalized, 'utf8');
}

export function a5FixtureSources() {
  const files = new Map();
  const walk = directory => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else {
        const file = relative(source, path).split('\\').join('/');
        files.set(file, a5ServedBytes(file, readFileSync(path, 'utf8')));
      }
    }
  };
  walk(source);
  files.set(A5_JQUERY_PATH, a5ServedBytes(A5_JQUERY_PATH, readFileSync(join(here, 'fixtures', 'jquery-3.7.1.min.js'), 'utf8')));
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function fixtureSnapshot(sources) {
  const payload = { schemaVersion: 'trace.pilot.local-worktree-snapshot/1', authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', repositories: [{
    repositoryId: A5_FIXTURE_REPOSITORY, repositoryRootIdentity: sha256('v127-a5-fixture'), headCommit: null, headTree: null, branch: null,
    detached: true, isClean: true, statusSha256: sha256(''), indexSha256: sha256(''),
    files: [...sources].map(([relativePath, bytes]) => ({ relativePath, gitStatus: 'TRACKED_CLEAN', contentSha256: sha256(bytes), size: bytes.length, headBlobSha: null }))
  }] };
  return { ...payload, snapshotSha256: sha256(canonicalJson(payload)) };
}

export function a5FixtureEvidence() {
  const sources = a5FixtureSources();
  const snapshot = fixtureSnapshot(sources);
  const frontend = new Map([...sources].filter(([file]) => /\.(?:js|jsx|ts|tsx|cshtml|html?)$/iu.test(file)));
  const locators = analyzeJavaScriptHttpEvidence({ repoId: A5_FIXTURE_REPOSITORY, commitHash: null, sourceFiles: frontend, localSnapshot: snapshot });
  const templateIndex = buildTemplateOriginIndex({ repoId: A5_FIXTURE_REPOSITORY, sources, localSnapshot: snapshot,
    staticLocatorIds: new Set(locators.staticLocators.locators.map(item => item.locatorId)) });
  return { schemaVersion: 'trace.real-bank-pilot/1', workspace: { authority: { schemaVersion: 'trace.pilot.local-worktree-authority/1',
    authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: snapshot.snapshotSha256, repositories: snapshot.repositories },
  templateOriginIndex: mergeTemplateOriginIndexes([templateIndex]),
  dynamicDomOriginIndex: mergeDynamicDomOriginIndexes([buildDynamicDomOriginIndex({ repoId: A5_FIXTURE_REPOSITORY, sources, localSnapshot: snapshot })]) } };
}

export function a5FixtureBodies() {
  const evidence = a5FixtureEvidence();
  const templates = buildTemplateOriginServedIndex(evidence, (repoId,file)=>a5FixtureSources().get(file));
  if (templates.state !== 'READY') throw new Error('fixture template origin index was rejected: ' + templates.reason);
  const dynamic = buildDynamicDomOriginServedIndex(evidence);
  if (dynamic.state !== 'READY') throw new Error('fixture dynamic DOM origin index was rejected: ' + dynamic.reason);
  return { template: templateOriginsResponse(templates).body, dynamic: dynamicDomOriginsResponse(dynamic).body };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { template, dynamic } = a5FixtureBodies();
  if (process.argv.includes('--check')) {
    const stale = [[templateOutput, template], [dynamicOutput, dynamic]]
      .some(([path, body]) => readFileSync(path, 'utf8').replace(/\r\n?/gu, '\n') !== body + '\n');
    if (stale) { console.error('A5_FIXTURE_SET_STALE'); process.exit(1); }
    console.log('A5_FIXTURE_SET_CURRENT');
  } else {
    writeFileSync(templateOutput, template + '\n', 'utf8');
    writeFileSync(dynamicOutput, dynamic + '\n', 'utf8');
    console.log('A5_FIXTURE_SET_WRITTEN');
  }
}
