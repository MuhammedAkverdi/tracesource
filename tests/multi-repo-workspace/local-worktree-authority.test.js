import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createLanguageAdapterRegistry, createLanguageVerifierRegistry } from '../../packages/language-adapter-sdk/src/index.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { createLocalWorktreeSnapshot, assertLocalWorktreeSnapshot, resolveLocalSource, analyzeMultiRepoWorkspace,
  runCrossRepoOpenApiBridge, verifyCompletePilotEnvelope, disposeSharedPilotCsharpWorker, sha256 } from '../../packages/multi-repo-workspace/src/index.js';

test('HOTFIX003 exact local working-tree authority; no remote and no false HEAD attribution', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'trace-worktree-'));
  const repo = join(temp, 'repo'), workspace = join(temp, 'workspace');
  mkdirSync(repo); mkdirSync(workspace);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const put = (file, text) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
  const gitMetadataDigest = () => {
    const files = [];
    const visit = path => { for (const entry of readdirSync(path, { withFileTypes: true })) { const target = join(path, entry.name); if (entry.isDirectory()) visit(target); else files.push([target.slice(repo.length), sha256(readFileSync(target))]); } };
    visit(join(repo, '.git')); return sha256(JSON.stringify(files.sort()));
  };
  try {
    git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
    put('.gitignore', 'node_modules/\nbin/\nobj/\ndist/\nbuild/\n');
    put('Clean.cs', 'public class Clean {}');
    put('Controllers/Tracked.cs', 'using Microsoft.AspNetCore.Mvc; [Route("api/baseline")] public class Tracked : ControllerBase { [HttpGet] public object Get(){ return new object(); } }');
    put('src/Tracked.tsx', 'export function Tracked(){ const load = () => fetch("/api/baseline"); return <button onClick={load}>Load</button>; }');
    put('Entities/Account.cs', 'using System.ComponentModel.DataAnnotations.Schema; [Table("Accounts")] public class Account { public long Id {get;set;} }');
    git('add', '.'); git('commit', '-q', '-m', 'synthetic clean baseline');
    const config = { version: 1, repositories: [{ repoId: 'bank', role: 'frontend', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(), languages: ['csharp', 'typescript', 'javascript'] }], contracts: [] };
    const clean = createLocalWorktreeSnapshot(config, join(workspace, 'clean.json'));
    await t.test('A clean tracked source accepted', () => assert.equal(clean.repositories[0].files.find(file => file.relativePath === 'Clean.cs').gitStatus, 'TRACKED_CLEAN'));
    put('Controllers/Tracked.cs', 'using Microsoft.AspNetCore.Mvc; [Route("api/current")] public class Tracked : ControllerBase { [HttpGet] public object Get(){ return new object(); } }');
    put('src/Tracked.tsx', 'export function Tracked(){\n const load = () => fetch("/api/current", {method: "GET"});\n return <button onClick={load}>Load</button>;\n}');
    put('Controllers/Local.cs', 'using Microsoft.AspNetCore.Mvc; [Route("api/local")] public class Local : ControllerBase { readonly Service service = new Service(); [HttpGet] public object Get(){return service.Load();} }\npublic class Service { readonly Repository repository = new Repository(); public object Load(){return repository.Read();} }\npublic class Repository {public object Read(){return new Account();}}');
    put('src/Local.jsx', 'export function Local(){\n const load = () => fetch("/api/local", {method: "GET"});\n return <button onClick={load}>Local</button>;\n}');
    put('unrelated.txt', 'informational');
    for (const dir of ['node_modules', 'bin', 'obj', 'dist', 'build']) put(`${dir}/Ignored.cs`, 'public class Ignored {}');
    const before = { status: git('status', '--porcelain=v1', '--untracked-files=all'), head: git('rev-parse', 'HEAD'), index: readFileSync(join(repo, '.git/index')), metadata: gitMetadataDigest() };
    const snapshot = createLocalWorktreeSnapshot(config, join(workspace, 'snapshot.json'));
    const entry = file => snapshot.repositories[0].files.find(item => item.relativePath === file);
    await t.test('B modified C# is snapshot authority', () => assert.equal(entry('Controllers/Tracked.cs').gitStatus, 'TRACKED_MODIFIED'));
    await t.test('C modified frontend is snapshot authority', () => assert.equal(entry('src/Tracked.tsx').gitStatus, 'TRACKED_MODIFIED'));
    await t.test('D untracked C# is captured', () => assert.equal(entry('Controllers/Local.cs').gitStatus, 'UNTRACKED'));
    await t.test('E untracked JS is captured', () => assert.equal(entry('src/Local.jsx').gitStatus, 'UNTRACKED'));
    await t.test('F unrelated untracked text never blocks', () => assert.equal(entry('unrelated.txt'), undefined));
    await t.test('G ignored generated files excluded', () => assert.equal(snapshot.repositories[0].files.some(file => /Ignored\.cs$/u.test(file.relativePath)), false));
    await t.test('H outside-root and traversal source rejected', () => {
      for (const path of ['../outside.cs', join(temp, 'outside.cs'), '\\\\server\\share\\source.cs']) assert.throws(() => resolveLocalSource(repo, path), { code: 'SOURCE_OUTSIDE_REPOSITORY_AUTHORITY' });
      assert.throws(() => createLocalWorktreeSnapshot(config, join(repo, 'manifest.json')), { code: 'SOURCE_OUTSIDE_REPOSITORY_AUTHORITY' });
    });
    await t.test('I escaping junction rejected', () => {
      const outside = join(temp, 'outside'); mkdirSync(outside); writeFileSync(join(outside, 'Escape.cs'), 'public class Escape{}');
      symlinkSync(outside, join(repo, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
      assert.throws(() => resolveLocalSource(repo, 'escape/Escape.cs'), { code: 'SOURCE_OUTSIDE_REPOSITORY_AUTHORITY' });
      rmSync(join(repo, 'escape'));
    });
    const adapterRegistry = createLanguageAdapterRegistry([createCsharpAdapter()]);
    const verifierRegistry = createLanguageVerifierRegistry([createCsharpVerifier()]);
    const input = { config, localSnapshot: snapshot, adapterRegistry, verifierRegistry };
    const result = await analyzeMultiRepoWorkspace(input);
    const bridge = await runCrossRepoOpenApiBridge({ ...input, workspaceResult: result });
    await t.test('D/E deterministic modified and untracked routes confirmed without OpenAPI', () => {
      assert.equal(bridge.bindings.length, 2);
      assert.deepEqual(bridge.contracts, []);
      const local = bridge.bindings.find(item => item.consumer.path === '/api/local');
      assert.equal(local.verificationState, 'CONFIRMED');
      assert.equal(local.provider.sourceAnchor.gitStatus, 'UNTRACKED');
      assert.ok(result.persistenceMappings.some(item => item.tableName === 'Accounts'));
      const graph = bridge.interactionGraphs.find(item => item.nodes[2].pathname === '/api/local');
      // V12-PREBANK-001: object construction in the repository is not data access.
      assert.equal(graph.level, 'TRACE_STOPPED');
      assert.equal(graph.stopReason, 'REPOSITORY_ENTITY_UNRESOLVED');
      assert.deepEqual(graph.nodes.map(item => item.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
    });
    await t.test('L/M no false HEAD byte identity; all source hashes exact', () => {
      for (const binding of bridge.bindings) {
        for (const party of [binding.consumer, binding.provider]) {
          assert.equal(party.repoCommit, null);
          assert.equal(party.sourceAnchor.commitHash, null);
          assert.equal(party.sourceAnchor.authorityKind, 'LOCAL_WORKTREE_SNAPSHOT');
          assert.equal(party.sourceAnchor.snapshotSha256, snapshot.snapshotSha256);
          assert.equal(party.sourceAnchor.sourceSha256, sha256(readFileSync(join(repo, party.sourceAnchor.file))));
        }
      }
      assert.equal(bridge.bindings.find(item => item.consumer.path === '/api/local').provider.sourceAnchor.headBlobSha, null);
    });
    await t.test('N customer files, HEAD, index and status unchanged', () => {
      assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), before.status);
      assert.equal(git('rev-parse', 'HEAD'), before.head);
      assert.deepEqual(readFileSync(join(repo, '.git/index')), before.index);
      assert.equal(gitMetadataDigest(), before.metadata);
      assert.equal(git('remote', '-v'), '');
    });
    await t.test('O forged source graph rejected; unproven repository/entity edge stops', async () => {
      const graph = bridge.interactionGraphs.find(item => item.nodes[2].pathname === '/api/local');
      assert.equal(graph.level, 'TRACE_STOPPED'); assert.equal(graph.stopReason, 'REPOSITORY_ENTITY_UNRESOLVED');
      const forged = structuredClone({ workspace: result, bridge }); forged.bridge.interactionGraphs[0].nodes[3].verificationState = 'UNKNOWN';
      await assert.rejects(verifyCompletePilotEnvelope(forged, input), { code: 'PILOT_FORGED_AUTHORITY' });
    });
    await t.test('J changed-after-snapshot stops stale reconstruction', async () => {
      put('src/Local.jsx', 'export const changed = true;');
      assert.throws(() => assertLocalWorktreeSnapshot(config, snapshot), { code: 'SOURCE_CHANGED_AFTER_SNAPSHOT' });
      await assert.rejects(analyzeMultiRepoWorkspace(input), { code: 'SOURCE_CHANGED_AFTER_SNAPSHOT' });
    });
    await t.test('K missing-after-snapshot stops', () => {
      rmSync(join(repo, 'Clean.cs'));
      assert.throws(() => assertLocalWorktreeSnapshot(config, snapshot), { code: 'SOURCE_MISSING_AFTER_SNAPSHOT' });
    });
    await t.test('new session excludes source already deleted before its snapshot', () => {
      const next = createLocalWorktreeSnapshot(config, join(workspace, 'next.json'));
      assert.equal(next.repositories[0].files.some(file => file.relativePath === 'Clean.cs'), false);
      assertLocalWorktreeSnapshot(config, next);
    });
  } finally { disposeSharedWorker(); disposeSharedPilotCsharpWorker(); rmSync(temp, { recursive: true, force: true }); }
});

test('HOTFIX003 unborn HEAD and staged working-tree bytes remain local snapshot authority', () => {
  const temp = mkdtempSync(join(tmpdir(), 'trace-unborn-'));
  const repo = join(temp, 'repo'); mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { windowsHide: true, stdio: 'pipe' });
  try {
    git('init', '-q'); writeFileSync(join(repo, 'Staged.cs'), 'public class Staged {}'); git('add', 'Staged.cs');
    writeFileSync(join(repo, 'Staged.cs'), 'public class Current {}');
    const config = { version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: null, languages: ['csharp'] }], contracts: [] };
    const snapshot = createLocalWorktreeSnapshot(config, join(temp, 'snapshot.json'));
    assert.equal(snapshot.repositories[0].headCommit, null);
    assert.equal(snapshot.repositories[0].headTree, null);
    assert.equal(snapshot.repositories[0].files[0].gitStatus, 'TRACKED_STAGED');
    assert.equal(snapshot.repositories[0].files[0].headBlobSha, null);
    assert.equal(snapshot.repositories[0].files[0].contentSha256, sha256(readFileSync(join(repo, 'Staged.cs'))));
    const tampered = structuredClone(snapshot); tampered.repositories[0].files[0].contentSha256 = '0'.repeat(64);
    assert.throws(() => assertLocalWorktreeSnapshot(config, tampered), { code: 'PILOT_FORGED_AUTHORITY' });
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
