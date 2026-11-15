// BANK HOTFIX 005: synthetic large-repository path (no customer code).
// Proves exclusions, bounded traversal counts, phase timing/heartbeat, and that
// removing redundant re-analysis leaves the evidence result unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createLanguageAdapterRegistry, createLanguageVerifierRegistry } from '../../packages/language-adapter-sdk/src/index.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { createJavaScriptAdapter, createJavaScriptVerifier } from '../../packages/javascript-typescript-adapter/src/index.js';
import { disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { createLocalWorktreeSnapshot, analyzeMultiRepoWorkspace, runMultiRepoWorkspaceContract, verifyMultiRepoWorkspaceResult,
  runCrossRepoOpenApiBridge, getLocalSnapshotTraversalCount, disposeSharedPilotCsharpWorker, canonicalJson } from '../../packages/multi-repo-workspace/src/index.js';
import { createPilotProgressReporter, snapshotSummary } from '../../pilot/runtime/progress-reporter.mjs';

const PROJECTS = 8;

test('HOTFIX005 synthetic large repository: exclusions, scan counts, progress, unchanged evidence', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'trace-hotfix005-large-'));
  const repo = join(temp, 'repo');
  const workspace = join(temp, 'workspace');
  mkdirSync(repo); mkdirSync(workspace);
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const put = (file, content) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), content); };
  try {
    git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
    put('.gitignore', 'bin/\nobj/\nnode_modules/\ndist/\nbuild/\n*.generated.cs\npackages/\n');
    for (let i = 0; i < PROJECTS; i++) {
      const p = `src/Project${i}`;
      // SDK defaults still compile scanner-excluded .cs files. The fixture must
      // exclude its synthetic noise from the actual compiler input as well.
      put(`${p}/Project${i}.csproj`, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><Compile Remove="bin/**;obj/**;node_modules/**;dist/**;build/**;**/*.generated.cs" /></ItemGroup></Project>');
      put(`${p}/Controllers/Orders${i}Controller.cs`, `using Microsoft.AspNetCore.Mvc;\nnamespace P${i} { [Route("api/orders${i}")] public class Orders${i}Controller : ControllerBase { readonly OrderService${i} service = new OrderService${i}(); [HttpGet] public object Get(){ return service.Load(); } } }`);
      put(`${p}/Services/OrderService${i}.cs`, `namespace P${i} { public class OrderService${i} { readonly OrderRepository${i} repository = new OrderRepository${i}(); public object Load(){ return repository.Read(); } } }`);
      put(`${p}/Data/OrderRepository${i}.cs`, `namespace P${i} { public class OrderRepository${i} { public object Read(){ return new object(); } } }`);
      put(`${p}/Models/Order${i}.cs`, `namespace P${i} { public class Order${i} { public long Id { get; set; } public string Name { get; set; } } }`);
      // Generated, build output, dependency and binary noise that must never be analyzed.
      for (const dir of ['bin/Debug', 'obj', 'node_modules/pkg', 'dist', 'build']) put(`${p}/${dir}/Noise${i}.cs`, 'public class Noise { }');
      put(`${p}/Models/Order${i}.generated.cs`, 'public class Generated { }');
      put(`${p}/bin/Debug/Project${i}.dll`, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0xff, 0x00]));
      put(`${p}/assets/logo${i}.png`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    }
    put('packages/Vendor/Vendor.cs', 'public class Vendor { }');
    put('web/src/App.jsx', Array.from({ length: PROJECTS }, (_, i) => `export function Load${i}(){ return fetch("/api/orders${i}", {method: "GET"}); }`).join('\n'));
    git('add', '.'); git('commit', '-q', '-m', 'synthetic large baseline');

    const config = { version: 1, repositories: [{ repoId: 'bank', role: 'api', root: repo, expectedCommit: git('rev-parse', 'HEAD').trim(), languages: ['csharp', 'javascript'] }], contracts: [] };
    const statusBefore = git('status', '--porcelain=v1', '--untracked-files=all');
    const localSnapshot = createLocalWorktreeSnapshot(config, join(workspace, 'snapshot.json'));
    const files = localSnapshot.repositories[0].files.map(file => file.relativePath);
    const summary = snapshotSummary(localSnapshot);

    await t.test('ignored/generated/vendor/binary files excluded; only eligible source captured', () => {
      assert.equal(files.some(file => /(?:^|\/)(?:bin|obj|node_modules|dist|build|packages)\//u.test(file)), false);
      assert.equal(files.some(file => /\.generated\.cs$|\.dll$|\.png$/u.test(file)), false);
      assert.deepEqual({ ...summary }, { repositories: 1, eligibleFiles: PROJECTS * 5 + 1, csharpFiles: PROJECTS * 4, csharpProjects: PROJECTS, frontendFiles: 1 });
    });

    await t.test('independent SDK Compile oracle excludes noise and preserves every real source', () => {
      const evaluated = JSON.parse(execFileSync('dotnet', ['msbuild', join(repo, 'src/Project0/Project0.csproj'),
        '-nologo', '-getItem:Compile'], { encoding: 'utf8', windowsHide: true,
        env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' } }));
      assert.deepEqual(evaluated.Items.Compile.map(item => item.Identity.replace(/\\/gu, '/')).sort(),
        ['Controllers/Orders0Controller.cs', 'Data/OrderRepository0.cs', 'Models/Order0.cs', 'Services/OrderService0.cs']);
    });

    const adapterRegistry = createLanguageAdapterRegistry([createCsharpAdapter(), createJavaScriptAdapter()]);
    const verifierRegistry = createLanguageVerifierRegistry([createCsharpVerifier(), createJavaScriptVerifier()]);
    const events = [];
    const lines = [];
    const reporter = createPilotProgressReporter({ write: line => lines.push(line), heartbeatMs: 10 });
    reporter.start();
    const progress = event => { events.push(event); reporter.onEvent(event); };
    let delayed = false;
    const slowVerifierRegistry = createLanguageVerifierRegistry([createJavaScriptVerifier(), (() => {
      const real = createCsharpVerifier();
      // Delay one verification long enough for a heartbeat; verdicts are untouched.
      return { descriptor: real.descriptor, async verifyClaim(request, context) {
        if (!delayed) { delayed = true; await new Promise(resolve => setTimeout(resolve, 120)); }
        return real.verifyClaim(request, context);
      } };
    })()]);

    const baseTraversals = getLocalSnapshotTraversalCount();
    const workspaceResult = await runMultiRepoWorkspaceContract({ config, adapterRegistry, verifierRegistry: slowVerifierRegistry, localSnapshot, progress });
    const afterContract = getLocalSnapshotTraversalCount();
    const bridgeInput = { workspaceResult, config, adapterRegistry, verifierRegistry: slowVerifierRegistry, localSnapshot };
    const bridge = await runCrossRepoOpenApiBridge(bridgeInput);
    const afterBridge = getLocalSnapshotTraversalCount();
    reporter.stop();

    await t.test('full recursive traversals bounded: 2 analyses x 2 barriers + 2 bridge barriers (was 4 x 2 + 2)', () => {
      assert.equal(afterContract - baseTraversals, 4);
      assert.equal(afterBridge - afterContract, 2);
      assert.equal(events.filter(event => event.type === 'phase' && event.phase === 'CSHARP_ANALYSIS').length, 2, 'whole-repo analysis runs twice (determinism), not four times');
    });

    await t.test('phase timing and heartbeat emitted without file names', () => {
      assert.ok(lines.some(line => /^\[5\.2\] C# proje analizi \(Roslyn\) \(tur 1\/2\)/u.test(line)));
      assert.ok(lines.some(line => /^\[5\.3\] C# semantik dogrulama \(tur 2\/2\) - dogrulanan 0\/\d+$/u.test(line)));
      assert.ok(lines.some(line => /devam ediyor\.\.\. Gecen sure: \d\d:\d\d/u.test(line)), 'heartbeat during delayed analysis');
      const verification = events.filter(event => event.phase === 'CSHARP_VERIFICATION' && event.type === 'counter');
      const last = verification.at(-1).counters;
      assert.equal(last.verifiedClaims, last.totalClaims);
      assert.ok(reporter.timings().every(timing => Number.isInteger(timing.elapsedMs) && timing.elapsedMs >= 0));
      assert.doesNotMatch(lines.join('\n') + JSON.stringify(events), /Orders\d|OrderService|Controllers\/|\.cs\b|App\.jsx/u);
    });

    await t.test('evidence result unchanged versus independent full rebuild; copies and tampering still rebuilt', async () => {
      const independent = await analyzeMultiRepoWorkspace({ config, adapterRegistry, verifierRegistry, localSnapshot });
      assert.equal(canonicalJson(independent), canonicalJson(workspaceResult));
      assert.equal(bridge.bindings.length, PROJECTS);
      assert.ok(bridge.bindings.every(binding => binding.verificationState === 'CONFIRMED'));
      const before = getLocalSnapshotTraversalCount();
      const copy = JSON.parse(JSON.stringify(workspaceResult));
      assert.equal(await verifyMultiRepoWorkspaceResult(copy, { config, adapterRegistry, verifierRegistry, localSnapshot }), true);
      assert.equal(getLocalSnapshotTraversalCount() - before, 2, 'a non-identical object is fully rebuilt');
      copy.children[0].result.ir.nodes[0].name = 'forged';
      await assert.rejects(verifyMultiRepoWorkspaceResult(copy, { config, adapterRegistry, verifierRegistry, localSnapshot }), { code: 'PILOT_FORGED_AUTHORITY' });
    });

    await t.test('customer repository unchanged', () => {
      assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), statusBefore);
    });
  } finally {
    disposeSharedWorker();
    disposeSharedPilotCsharpWorker();
    rmSync(temp, { recursive: true, force: true });
  }
});
