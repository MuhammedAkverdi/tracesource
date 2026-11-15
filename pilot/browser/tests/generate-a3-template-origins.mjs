// V12.7-A3: the template origin set the synthetic self-test server serves.
//
// Built from the fixture repository under fixtures/v127-a3/src with the PRODUCTION
// analyzer (template-origin-index.js, V12.6 locators for the cross-reference) and
// the PRODUCTION server projection (pilot-interaction-index.mjs), over a synthetic
// snapshot manifest. Line endings are normalized so a CRLF checkout produces the
// same bytes. `--check` fails when the committed file is stale.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../../../packages/multi-repo-workspace/src/canonical.js';
import { analyzeJavaScriptHttpEvidence } from '../../../packages/multi-repo-workspace/src/javascript-http-evidence.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTemplateOriginServedIndex, templateOriginsResponse } from '../../../pilot/runtime/pilot-interaction-index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, 'fixtures', 'v127-a3', 'src');
const output = join(here, 'fixtures', 'v127-a3', 'a3-template-origins.json');
export const A3_FIXTURE_REPOSITORY = 'bank-web';

export function a3FixtureSources() {
  const files = new Map();
  const walk = directory => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.set(relative(source, path).split('\\').join('/'), Buffer.from(readFileSync(path, 'utf8').replace(/\r\n?/gu, '\n'), 'utf8'));
    }
  };
  walk(source);
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function a3FixtureSnapshot(sources) {
  const payload = { schemaVersion: 'trace.pilot.local-worktree-snapshot/1', authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', repositories: [{
    repositoryId: A3_FIXTURE_REPOSITORY, repositoryRootIdentity: sha256('v127-a3-fixture'), headCommit: null, headTree: null, branch: null,
    detached: true, isClean: true, statusSha256: sha256(''), indexSha256: sha256(''),
    files: [...sources].map(([relativePath, bytes]) => ({ relativePath, gitStatus: 'TRACKED_CLEAN', contentSha256: sha256(bytes), size: bytes.length, headBlobSha: null }))
  }] };
  return { ...payload, snapshotSha256: sha256(canonicalJson(payload)) };
}

export function a3FixtureEvidence() {
  const sources = a3FixtureSources();
  const snapshot = a3FixtureSnapshot(sources);
  const frontend = new Map([...sources].filter(([file]) => /\.(?:js|jsx|ts|tsx|cshtml|html?)$/iu.test(file)));
  const locators = analyzeJavaScriptHttpEvidence({ repoId: A3_FIXTURE_REPOSITORY, commitHash: null, sourceFiles: frontend, localSnapshot: snapshot });
  const index = mergeTemplateOriginIndexes([buildTemplateOriginIndex({ repoId: A3_FIXTURE_REPOSITORY, sources, localSnapshot: snapshot,
    staticLocatorIds: new Set(locators.staticLocators.locators.map(item => item.locatorId)) })]);
  return { schemaVersion: 'trace.real-bank-pilot/1', workspace: { authority: { schemaVersion: 'trace.pilot.local-worktree-authority/1',
    authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: snapshot.snapshotSha256, repositories: snapshot.repositories }, templateOriginIndex: index } };
}

export function a3FixtureBody() {
  const served = buildTemplateOriginServedIndex(a3FixtureEvidence(), (repoId,file)=>a3FixtureSources().get(file));
  if (served.state !== 'READY') throw new Error('fixture template origin index was rejected: ' + served.reason);
  return templateOriginsResponse(served).body;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const body = a3FixtureBody() + '\n';
  if (process.argv.includes('--check')) {
    const current = readFileSync(output, 'utf8').replace(/\r\n?/gu, '\n');
    if (current !== body) { console.error('A3_FIXTURE_SET_STALE'); process.exit(1); }
    console.log('A3_FIXTURE_SET_CURRENT');
  } else {
    writeFileSync(output, body, 'utf8');
    console.log('A3_FIXTURE_SET_WRITTEN ' + sha256(body));
  }
}
