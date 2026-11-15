// V12.7-A7: the A6-format direct-fetch callsite set the synthetic self-test server
// serves for the A7 fixture repository. A7 adds no static analysis of its own: it
// verifies A6 operations against exactly this production A6 set. Sources are
// normalized to LF, the bytes SyntheticTraceServer.A7Served serves, so a
// core.autocrlf checkout cannot change the analyzed or served identity.
// `--check` fails when the committed file is stale.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildNetworkCausalityIndex } from '../../../packages/multi-repo-workspace/src/network-causality-index.js';
import { buildNetworkCausalityServedIndex, networkCausalityResponse } from '../../../pilot/runtime/pilot-interaction-index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, 'fixtures', 'v127-a7');
const sourceRoot = join(root, 'src');
const output = join(root, 'a7-network-causality.json');
const sha = value => createHash('sha256').update(value).digest('hex');

export const a7ServedBytes = text => Buffer.from(text.replace(/\r\n?/gu, '\n'), 'utf8');

export const a7FixtureText = file => readFileSync(join(sourceRoot, file), 'utf8');

export function a7FixtureSources(read = a7FixtureText) {
  return new Map(readdirSync(sourceRoot, { recursive: true }).filter(file => file.endsWith('.js')).sort()
    .map(file => [file.replaceAll('\\', '/'), a7ServedBytes(read(file))]));
}

export function buildA7NetworkCausalityFixture(sources = a7FixtureSources()) {
  const snapshotSha256 = sha('A7 fixture snapshot v1');
  const networkCausalityIndex = buildNetworkCausalityIndex({ repoId: 'bank-web', sources,
    localSnapshot: { snapshotSha256 } });
  const authority = { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256,
    repositories: [{ repositoryId: 'bank-web', files: [...sources].map(([path, bytes]) => ({ relativePath: path, contentSha256: sha(bytes) })) }] };
  const served = buildNetworkCausalityServedIndex({ workspace: { authority, networkCausalityIndex } });
  if (served.state !== 'READY') throw new Error(served.reason);
  return networkCausalityResponse(served).body + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const body = buildA7NetworkCausalityFixture();
  if (process.argv.includes('--check')) {
    const committed = readFileSync(output, 'utf8').replace(/\r\n?/gu, '\n');
    if (committed !== body) { console.error('A7_FIXTURE_SET_STALE'); process.exit(1); }
    console.log('A7_FIXTURE_SET_CURRENT');
  } else writeFileSync(output, body);
}
