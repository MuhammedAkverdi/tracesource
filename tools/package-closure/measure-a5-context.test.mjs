import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import * as api from '../../packages/csharp-dotnet-adapter/src/index.js';
import { projectContextForFile } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';

test('measure-a5: local NuGet cache exists and contains essential packages', () => {
  const nugetCache = resolve(process.env.USERPROFILE || process.env.HOME || '', '.nuget/packages');
  assert.ok(existsSync(nugetCache), `NuGet cache must exist at ${nugetCache}`);

  const requiredPackages = [
    'autofac',
    'fluentvalidation'
  ];
  const installed = new Set(readdirSync(nugetCache).map(d => d.toLowerCase()));
  for (const pkg of requiredPackages) {
    assert.ok(installed.has(pkg), `Required package ${pkg} must exist in local cache`);
  }
});

test('measure-a5: assets count before restore in external trees (34 projects)', () => {
  const sourceRoot = resolve(process.env.USERPROFILE || process.env.HOME || '', 'Desktop/trace-external/nopCommerce-4.90.8-source');
  const runtimeRoot = resolve(process.env.USERPROFILE || process.env.HOME || '', 'Desktop/trace-external/nopCommerce-4.90.8-runtime');

  const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  assert.equal(git(sourceRoot, ['rev-parse', 'HEAD']), '918444773367deb734b93d3ad80e17325d6c147a');
  assert.equal(git(runtimeRoot, ['rev-parse', 'HEAD']), '918444773367deb734b93d3ad80e17325d6c147a');

  const sourcePaths = git(sourceRoot, ['ls-files']).split(/\r?\n/u).filter(p => p.endsWith('.csproj'));
  assert.equal(sourcePaths.length, 34, 'nopCommerce has exactly 34 csproj projects');

  let sourceAssetsCount = 0;
  let runtimeAssetsCount = 0;
  for (const relProj of sourcePaths) {
    const projDir = relProj.replace(/[^/]+$/u, '');
    if (existsSync(join(sourceRoot, projDir, 'obj/project.assets.json'))) sourceAssetsCount++;
    if (existsSync(join(runtimeRoot, projDir, 'obj/project.assets.json'))) runtimeAssetsCount++;
  }

  assert.equal(sourceAssetsCount, 0, 'Source tree must have 0 project.assets.json files');
  assert.equal(runtimeAssetsCount, 5, 'Runtime tree has exactly 5 project.assets.json files');
});

test('measure-a5: focused offline restore on Nop.Core and a plugin in scratch produces valid assets', () => {
  const sourceRoot = resolve(process.env.USERPROFILE || process.env.HOME || '', 'Desktop/trace-external/nopCommerce-4.90.8-source');
  const nugetCache = resolve(process.env.USERPROFILE || process.env.HOME || '', '.nuget/packages');
  const scratch = mkdtempSync(join(tmpdir(), 'test-nop-focus-'));

  try {
    const git = (cwd, args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
    const paths = git(sourceRoot, ['ls-files', '-z']).split('\0').filter(p => /\.(?:cs|csproj|props|targets|json)$/iu.test(p));
    for (const rel of paths) {
      const srcFile = join(sourceRoot, rel);
      if (!existsSync(srcFile)) continue;
      const dest = join(scratch, rel);
      mkdirSync(join(dest, '..'), { recursive: true });
      writeFileSync(dest, readFileSync(srcFile));
    }

    const solDir = join(scratch, 'src') + sep;
    const coreRel = 'src/Libraries/Nop.Core/Nop.Core.csproj';
    const dataRel = 'src/Libraries/Nop.Data/Nop.Data.csproj';
    const servicesRel = 'src/Libraries/Nop.Services/Nop.Services.csproj';
    const pluginRel = 'src/Plugins/Nop.Plugin.ExchangeRate.EcbExchange/Nop.Plugin.ExchangeRate.EcbExchange.csproj';

    const coreProj = join(scratch, coreRel);
    const dataProj = join(scratch, dataRel);
    const servicesProj = join(scratch, servicesRel);
    const pluginProj = join(scratch, pluginRel);

    const restoreEnv = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' };
    execFileSync('dotnet', ['restore', coreProj, '--source', nugetCache, '-p:NuGetAudit=false', `-p:SolutionDir=${solDir}`], { windowsHide: true, env: restoreEnv });
    execFileSync('dotnet', ['restore', dataProj, '--source', nugetCache, '-p:NuGetAudit=false', `-p:SolutionDir=${solDir}`], { windowsHide: true, env: restoreEnv });
    execFileSync('dotnet', ['restore', servicesProj, '--source', nugetCache, '-p:NuGetAudit=false', `-p:SolutionDir=${solDir}`], { windowsHide: true, env: restoreEnv });
    execFileSync('dotnet', ['restore', pluginProj, '--source', nugetCache, '-p:NuGetAudit=false', `-p:SolutionDir=${solDir}`], { windowsHide: true, env: restoreEnv });

    const coreAssets = join(scratch, 'src/Libraries/Nop.Core/obj/project.assets.json');
    const pluginAssets = join(scratch, 'src/Plugins/Nop.Plugin.ExchangeRate.EcbExchange/obj/project.assets.json');
    assert.ok(existsSync(coreAssets), 'Nop.Core obj/project.assets.json must exist after offline restore');
    assert.ok(existsSync(pluginAssets), 'EcbExchange plugin obj/project.assets.json must exist after offline restore');

    const projects = new Map([
      [coreRel, readFileSync(coreProj)],
      [dataRel, readFileSync(dataProj)],
      [servicesRel, readFileSync(servicesProj)],
      [pluginRel, readFileSync(pluginProj)]
    ]);

    const closure = api.buildPackageClosure(scratch, projects);
    const corePlan = closure.plans.find(p => p.project === coreRel);
    assert.ok(corePlan, 'Nop.Core plan must exist');
    assert.equal(corePlan.status, 'VERIFIED', 'Nop.Core status must be VERIFIED');
    assert.ok(corePlan.sourceMembership, 'Nop.Core sourceMembership must be proven');

    const coreProof = projectContextForFile(closure, 'src/Libraries/Nop.Core/BaseEntity.cs');
    assert.equal(coreProof.verified, true, 'Nop.Core file context must be VERIFIED');
  } finally {
    api.disposeSharedWorker();
    rmSync(scratch, { recursive: true, force: true });
  }
});
