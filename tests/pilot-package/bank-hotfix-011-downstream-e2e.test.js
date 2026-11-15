import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { createHotfix011AspNetMvcBankFixture, resolveDotnet } from './fixtures/hotfix010-aspnet-mvc.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const productRoot = process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE || root;
const dotnet = resolveDotnet();
const temporary = mkdtempSync(join(tmpdir(), 'trace-hotfix011-chain-'));
test.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 5 }));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function treeDigest(directory) {
  const entries = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else entries.push(`${relative(directory, full)}:${statSync(full).size}:${sha(readFileSync(full))}`);
    }
  };
  visit(directory);
  return sha(entries.sort().join('\n'));
}

function analyse(repo, head, cache) {
  const workspace = mkdtempSync(join(temporary, 'workspace-'));
  const configPath = join(workspace, 'trace-pilot.workspace.json');
  execFileSync(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(configPath)}, JSON.stringify({ version: 1, repositories: [{ repoId: 'bank', role: 'api', root: ${JSON.stringify(repo)}, expectedCommit: ${JSON.stringify(head)}, languages: ['csharp', 'javascript'] }], contracts: [] }))`]);
  const output = execFileSync(process.execPath, [join(productRoot, 'pilot/runtime/pilot-cli.mjs'), '--config', configPath, '--output', join(workspace, 'pilot-evidence.json')],
    { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, TRACE_ANALYSIS_CACHE_DIR: cache } });
  return { workspace, output, evidence: readFileSync(join(workspace, 'pilot-evidence.json')) };
}

function get(port, path) {
  return new Promise((resolveResponse, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolveResponse({ status: response.statusCode, body: Buffer.concat(chunks) }));
    });
    request.on('error', reject);
    request.setTimeout(10000, () => request.destroy(new Error('timeout')));
  });
}

async function waitFor(check, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const value = await check().catch(() => null);
    if (value) return value;
    await new Promise(resolveWait => setTimeout(resolveWait, 250));
  }
  return null;
}

test('HOTFIX011 ASP.NET MVC E2E: four-project exact DI chain stops before ENTITY/TABLE on object construction and cache reuses it',
  { skip: !dotnet || process.platform !== 'win32', timeout: 900000 }, async () => {
    const fixture = createHotfix011AspNetMvcBankFixture(join(temporary, 'bank'));
    const before = treeDigest(fixture.root);
    const cache = join(temporary, 'cache');
    const first = analyse(fixture.root, fixture.head, cache);
    assert.match(first.output, /ANALYSIS_CACHE_MISS\s+reason: NO_PREVIOUS_ANALYSIS/u);
    const envelope = JSON.parse(first.evidence.toString('utf8'));
    const graph = envelope.bridge.interactionGraphs.find(item => item.nodes[2].pathname === '/api/accounts/history');
    assert.ok(graph);
    // V12-PREBANK-001: the fixture repository only constructs `new AccountTransaction()`.
    // Object construction is not data access, so the exact DI chain stops fail-closed
    // after the repository call and never displays ENTITY/TABLE.
    assert.equal(graph.level, 'TRACE_STOPPED', JSON.stringify({ graph, unverified: envelope.workspace.children.find(item => item.languageId === 'csharp')?.result?.unverifiedCandidates }, null, 2));
    assert.equal(graph.stopReason, 'REPOSITORY_ENTITY_UNRESOLVED');
    assert.deepEqual(graph.nodes.map(node => node.type),
      ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
    assert.ok(graph.nodes.every(node => node.verificationState === 'CONFIRMED'));
    assert.equal(graph.nodes.some(node => node.type === 'ENTITY' || node.type === 'TABLE'), false);
    assert.deepEqual(graph.edges.slice(3).map(edge => edge.type), ['CALLS', 'CALLS']);
    assert.equal(graph.edges.some(edge => edge.type === 'READS'), false);
    assert.equal(JSON.stringify(envelope).includes('AST_OBJECT_CREATION_ENTITY'), false);
    assert.ok(graph.edges.every(edge => edge.verificationState === 'CONFIRMED'));

    const second = analyse(fixture.root, fixture.head, cache);
    assert.match(second.output, /ANALYSIS_CACHE_HIT/u);
    assert.equal(sha(second.evidence), sha(first.evidence));

    const build = join(temporary, 'app-build');
    mkdirSync(join(build, 'empty-feed'), { recursive: true });
    // B2-F03: In a multi-project reference graph, passing BaseIntermediateOutputPath globally via CLI
    // shares a single obj/ directory across all projects. This causes simultaneous writes to
    // project.assets.json and MSBuild cache files, resulting in intermittent MSB4006 circular target
    // dependencies on ResolveProjectReferences. Isolating BaseIntermediateOutputPath and BaseOutputPath
    // per project via Directory.Build.props guarantees independent obj/bin structures outside the repo.
    const propsPath = join(build, 'Directory.Build.props');
    writeFileSync(propsPath, `<Project>
  <PropertyGroup>
    <BaseIntermediateOutputPath>${join(build, 'obj')}\\$(MSBuildProjectName)\\</BaseIntermediateOutputPath>
    <BaseOutputPath>${join(build, 'bin')}\\$(MSBuildProjectName)\\</BaseOutputPath>
  </PropertyGroup>
</Project>`);
    try {
      execFileSync(dotnet, ['publish', fixture.project, '-c', 'Release', '-o', join(build, 'out'),
        `-p:DirectoryBuildPropsPath=${propsPath}`,
        `-p:RestoreSources=${join(build, 'empty-feed')}`, '-v', 'q', '-nologo'],
      { env: fixture.env, windowsHide: true, stdio: 'pipe' });
    } catch (err) {
      const stdout = err.stdout ? err.stdout.toString('utf8') : '';
      const stderr = err.stderr ? err.stderr.toString('utf8') : '';
      throw new Error(`dotnet publish failed (status ${err.status}):\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`, { cause: err });
    }
    const appPort = 19020 + Math.floor(Math.random() * 50);
    const app = spawn(dotnet, [join(build, 'out', 'Bank.Presentation.dll'), '--urls', `http://127.0.0.1:${appPort}`],
      { cwd: join(build, 'out'), env: { ...fixture.env, ASPNETCORE_ENVIRONMENT: 'Production' }, windowsHide: true, stdio: 'pipe' });
    try {
      const page = await waitFor(async () => { const response = await get(appPort, '/'); return response.status === 200 ? response.body.toString('utf8') : null; });
      assert.match(page || '', /id="btnHistory" type="button"/u);
      const response = await get(appPort, '/api/accounts/history');
      assert.equal(response.status, 200);
    } finally {
      app.kill();
    }
    assert.equal(treeDigest(fixture.root), before, 'fixture/customer repository remains byte-for-byte unchanged');
  });

test('B2-F03: multi-project ASP.NET MVC synthetic application publishes deterministically without MSB4006 circular dependency',
  { skip: !dotnet || process.platform !== 'win32', timeout: 900000 }, async () => {
    const regTemp = mkdtempSync(join(tmpdir(), 'trace-b2-f03-reg-'));
    try {
      const fixture = createHotfix011AspNetMvcBankFixture(join(regTemp, 'bank'));
      const build = join(regTemp, 'app-build');
      mkdirSync(join(build, 'empty-feed'), { recursive: true });
      const propsPath = join(build, 'Directory.Build.props');
      writeFileSync(propsPath, `<Project>
  <PropertyGroup>
    <BaseIntermediateOutputPath>${join(build, 'obj')}\\$(MSBuildProjectName)\\</BaseIntermediateOutputPath>
    <BaseOutputPath>${join(build, 'bin')}\\$(MSBuildProjectName)\\</BaseOutputPath>
  </PropertyGroup>
</Project>`);
      try {
        execFileSync(dotnet, ['publish', fixture.project, '-c', 'Release', '-o', join(build, 'out'),
          `-p:DirectoryBuildPropsPath=${propsPath}`,
          `-p:RestoreSources=${join(build, 'empty-feed')}`, '-v', 'q', '-nologo'],
        { env: fixture.env, windowsHide: true, stdio: 'pipe' });
      } catch (err) {
        const stdout = err.stdout ? err.stdout.toString('utf8') : '';
        const stderr = err.stderr ? err.stderr.toString('utf8') : '';
        throw new Error(`dotnet publish failed (status ${err.status}):\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`, { cause: err });
      }
      assert.ok(statSync(join(build, 'out', 'Bank.Presentation.dll')).isFile());
      assert.ok(statSync(join(build, 'out', 'Bank.App.dll')).isFile());
      assert.ok(statSync(join(build, 'out', 'Bank.DataAccess.dll')).isFile());
      assert.ok(statSync(join(build, 'out', 'Bank.Entities.dll')).isFile());
    } finally {
      rmSync(regTemp, { recursive: true, force: true, maxRetries: 5 });
    }
  });
