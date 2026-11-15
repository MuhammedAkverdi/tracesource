// V12.7-A4: the template origin set and the attribute origin set the synthetic
// self-test server serves for the A4 fixture repository.
//
// Built from fixtures/v127-a4/src with the PRODUCTION analyzers
// (template-origin-index.js, attribute-origin-index.js, V12.6 locators for the
// cross-reference) and the PRODUCTION server projections
// (pilot-interaction-index.mjs), over a synthetic snapshot manifest. Line endings
// are normalized so a CRLF checkout produces the same bytes. `--check` fails when
// a committed file is stale.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson, sha256 } from '../../../packages/multi-repo-workspace/src/canonical.js';
import { analyzeJavaScriptHttpEvidence } from '../../../packages/multi-repo-workspace/src/javascript-http-evidence.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildAttributeOriginIndex, mergeAttributeOriginIndexes } from '../../../packages/multi-repo-workspace/src/attribute-origin-index.js';
import {
  attributeOriginsResponse, buildAttributeOriginServedIndex, buildTemplateOriginServedIndex, templateOriginsResponse
} from '../../../pilot/runtime/pilot-interaction-index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, 'fixtures', 'v127-a4', 'src');
const templateOutput = join(here, 'fixtures', 'v127-a4', 'a4-template-origins.json');
const attributeOutput = join(here, 'fixtures', 'v127-a4', 'a4-attribute-origins.json');
export const A4_FIXTURE_REPOSITORY = 'bank-web';

export function a4FixtureSources() {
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

function fixtureSnapshot(sources) {
  const payload = { schemaVersion: 'trace.pilot.local-worktree-snapshot/1', authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', repositories: [{
    repositoryId: A4_FIXTURE_REPOSITORY, repositoryRootIdentity: sha256('v127-a4-fixture'), headCommit: null, headTree: null, branch: null,
    detached: true, isClean: true, statusSha256: sha256(''), indexSha256: sha256(''),
    files: [...sources].map(([relativePath, bytes]) => ({ relativePath, gitStatus: 'TRACKED_CLEAN', contentSha256: sha256(bytes), size: bytes.length, headBlobSha: null }))
  }] };
  return { ...payload, snapshotSha256: sha256(canonicalJson(payload)) };
}

export function a4FixtureEvidence() {
  const sources = a4FixtureSources();
  const snapshot = fixtureSnapshot(sources);
  const frontend = new Map([...sources].filter(([file]) => /\.(?:js|jsx|ts|tsx|cshtml|html?)$/iu.test(file)));
  const locators = analyzeJavaScriptHttpEvidence({ repoId: A4_FIXTURE_REPOSITORY, commitHash: null, sourceFiles: frontend, localSnapshot: snapshot });
  const templateIndex = buildTemplateOriginIndex({ repoId: A4_FIXTURE_REPOSITORY, sources, localSnapshot: snapshot,
    staticLocatorIds: new Set(locators.staticLocators.locators.map(item => item.locatorId)) });
  return { schemaVersion: 'trace.real-bank-pilot/1', workspace: { authority: { schemaVersion: 'trace.pilot.local-worktree-authority/1',
    authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: snapshot.snapshotSha256, repositories: snapshot.repositories },
  templateOriginIndex: mergeTemplateOriginIndexes([templateIndex]),
  attributeOriginIndex: mergeAttributeOriginIndexes([buildAttributeOriginIndex({ repoId: A4_FIXTURE_REPOSITORY, sources, templateIndex })]) } };
}

export function a4FixtureBodies() {
  const evidence = a4FixtureEvidence();
  const templates = buildTemplateOriginServedIndex(evidence, (repoId,file)=>a4FixtureSources().get(file));
  if (templates.state !== 'READY') throw new Error('fixture template origin index was rejected: ' + templates.reason);
  const attributes = buildAttributeOriginServedIndex(evidence, templates);
  if (attributes.state !== 'READY') throw new Error('fixture attribute origin index was rejected: ' + attributes.reason);
  return { template: templateOriginsResponse(templates).body, attribute: attributeOriginsResponse(attributes).body };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { template, attribute } = a4FixtureBodies();
  if (process.argv.includes('--check')) {
    const stale = [[templateOutput, template], [attributeOutput, attribute]]
      .some(([path, body]) => readFileSync(path, 'utf8').replace(/\r\n?/gu, '\n') !== body + '\n');
    if (stale) { console.error('A4_FIXTURE_SET_STALE'); process.exit(1); }
    console.log('A4_FIXTURE_SET_CURRENT');
  } else {
    writeFileSync(templateOutput, template + '\n', 'utf8');
    writeFileSync(attributeOutput, attribute + '\n', 'utf8');
    console.log('A4_FIXTURE_SETS_WRITTEN ' + sha256(template + '\n') + ' ' + sha256(attribute + '\n'));
  }
}
