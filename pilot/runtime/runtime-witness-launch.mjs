import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, isAbsolute } from 'node:path';
// No shell interpolation, build/restore/attach, persistent environment change, or customer repo write.
export function launchBankApp(args, { locatorPath = join(process.env.LOCALAPPDATA ?? '', 'TRACE', 'runtime-witness', 'current.json'),
  packagePin = process.env.TRACE_RW_PACKAGE_PIN, run = spawnSync } = {}) {
  const stop = code => ({ code: `TRACE_STOPPED_RW_S1_${code}`, exit: 1 });
  if (args.length < 5 || args[0] !== '--role' || !['WEB', 'API'].includes(args[1]) || args[2] !== '--') return stop('ROLE_SLOT');
  const command = args[3], dll = args[4];
  if (!/^(?:dotnet|.*[\\/]dotnet(?:\.exe)?)$/iu.test(command) || !isAbsolute(dll) || !/\.dll$/iu.test(dll)) return stop('REPO_WRITE_FORBIDDEN');
  if (!packagePin || !/^[a-f0-9]{64}$/u.test(packagePin)) return stop('PACKAGE_PIN');
  let locator;
  try {
    locator = JSON.parse(readFileSync(locatorPath, 'utf8'));
    if (locator.protocol !== 1 || locator.packagePin !== packagePin ||
        !/^trace-rw-control-[a-f0-9]{32}$/u.test(locator.controlPipe) || !Number.isSafeInteger(locator.receiverPid) ||
        !/^\d{18}$/u.test(locator.receiverTicks) || !isAbsolute(locator.receiverPath) ||
        createHash('sha256').update(readFileSync(locator.receiverPath)).digest('hex') !== locator.receiverSha256) return stop('SERVER_IDENTITY');
  } catch { return stop('SERVER_IDENTITY'); }
  const result = run(command, [locator.receiverPath, '--launch', locator.controlPipe, String(locator.receiverPid),
    locator.receiverTicks, locator.receiverSha256, args[1], dll, ...args.slice(5)],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8', timeout: 10000 });
  const code = (result.stdout ?? '').trim();
  return { code: /^(?:RW_S1_LAUNCHED|TRACE_STOPPED_RW_S1_(?:[A-Z_]+|S2_(?:ENTRY_TARGET|RUNTIME_PROFILE|EXISTING_PROFILER)))$/u.test(code)
    ? code : 'TRACE_STOPPED_RW_S1_LAUNCH_REFUSED',
    exit: result.status === 0 ? 0 : 1 };
}
if (process.argv[1]?.endsWith('runtime-witness-launch.mjs')) {
  const result = launchBankApp(process.argv.slice(2)); console.log(result.code); process.exitCode = result.exit;
}
