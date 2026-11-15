// V12.7-A6: the direct-fetch callsite set the synthetic self-test server serves for
// the A6 fixture repository. Sources are normalized to LF, exactly the bytes the
// TRACE Browser's synthetic server serves (SyntheticTraceServer.A6Served): a checkout
// with core.autocrlf materializes CRLF, which must not change the analyzed or served
// identity. `--check` fails when the committed file is stale.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildNetworkCausalityIndex } from '../../../packages/multi-repo-workspace/src/network-causality-index.js';
import { buildNetworkCausalityServedIndex, networkCausalityResponse } from '../../../pilot/runtime/pilot-interaction-index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, 'fixtures', 'v127-a6');
const sourceRoot = join(root, 'src');
const output = join(root, 'a6-network-causality.json');
const sha = value => createHash('sha256').update(value).digest('hex');

// The exact bytes the synthetic server serves for a fixture file.
export const a6ServedBytes = text => Buffer.from(text.replace(/\r\n?/gu, '\n'), 'utf8');

export const a6FixtureText = file => readFileSync(join(sourceRoot, file), 'utf8');

export function a6FixtureSources(read = a6FixtureText) {
  return new Map(readdirSync(sourceRoot, { recursive: true }).filter(file => file.endsWith('.js')).sort()
    .map(file => [file.replaceAll('\\', '/'), a6ServedBytes(read(file))]));
}

export function buildA6NetworkCausalityFixture(sources = a6FixtureSources()) {
  const snapshotSha256 = sha('A6 fixture snapshot v1');
  const networkCausalityIndex = buildNetworkCausalityIndex({ repoId: 'bank-web', sources,
    localSnapshot: { snapshotSha256 } });
  const authority = { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256,
    repositories: [{ repositoryId: 'bank-web', files: [...sources].map(([path, bytes]) => ({ relativePath: path, contentSha256: sha(bytes) })) }] };
  const served = buildNetworkCausalityServedIndex({ workspace: { authority, networkCausalityIndex } });
  if (served.state !== 'READY') throw new Error(served.reason);
  return networkCausalityResponse(served).body + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const body = buildA6NetworkCausalityFixture();
  if (process.argv.includes('--check')) {
    const committed = readFileSync(output, 'utf8').replace(/\r\n?/gu, '\n');
    if (committed !== body) { console.error('A6_FIXTURE_SET_STALE'); process.exit(1); }
    console.log('A6_FIXTURE_SET_CURRENT');
  } else writeFileSync(output, body);
}
