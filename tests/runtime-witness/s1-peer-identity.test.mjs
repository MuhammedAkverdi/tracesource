import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const windows = process.platform === 'win32';
const project = fileURLToPath(new URL('./PeerIdentity/PeerIdentity.csproj', import.meta.url));
const dll = fileURLToPath(new URL('./PeerIdentity/bin/Release/net9.0/PeerIdentity.dll', import.meta.url));
const config = fileURLToPath(new URL('../../pilot/runtime-witness/NuGet.Config', import.meta.url));
const dotnetRoot = process.env.TRACE_DOTNET_ROOT || join(process.env.ProgramFiles ?? '', 'dotnet');
const dotnet = join(dotnetRoot, 'dotnet.exe');
const env = { ...process.env, DOTNET_ROOT: dotnetRoot, DOTNET_ROOT_X64: dotnetRoot,
  DOTNET_MULTILEVEL_LOOKUP: '0', DOTNET_CLI_TELEMETRY_OPTOUT: '1' };

test('native peer identity preserves effective token and protected user-only pipe DACL', { skip: !windows }, async t => {
  const build = spawnSync(dotnet, ['build', project, '-c', 'Release', '--configfile', config,
    '-p:UseSharedCompilation=false'], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(build.status, 0, 'PEER_IDENTITY_OFFLINE_BUILD_FAILED');
  for (const mode of ['process', 'impersonated', 'anonymous', 'pipe']) {
    await t.test(mode, () => {
      const result = spawnSync(dotnet, [dll, mode], { env, encoding: 'utf8', windowsHide: true, timeout: 10000 });
      assert.equal(result.status, 0, 'PEER_IDENTITY_' + mode.toUpperCase() + '_FAILED');
      assert.equal(result.stdout.trim(), 'PEER_IDENTITY_PASS');
    });
  }
});
