// OWNER's offline/no-build acceptance boundary. Import through NODE_OPTIONS
// so descendant Node test/CLI processes inherit the same guard.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
for (const name of ['execFileSync', 'execFile', 'spawn', 'spawnSync', 'exec', 'execSync']) {
  const original = childProcess[name];
  childProcess[name] = function (command, args, ...rest) {
    if (/^(?:exec|execSync)$/u.test(name)) throw Error('PKG_A3_SHELL_EXEC_FORBIDDEN');
    if (/(?:^|[/\\])(?:csc|msbuild)(?:\.exe)?$/iu.test(command) ||
        /dotnet(?:\.exe)?$/iu.test(command) && args?.some(arg => /^(?:restore|build|publish)$/iu.test(arg) || /(?:^|[/\\])(?:csc|msbuild)\.dll$/iu.test(arg))) {
      throw Error('PKG_A3_BUILD_RESTORE_FORBIDDEN');
    }
    return original.call(this, command, args, ...rest);
  };
}
syncBuiltinESMExports();
