import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { coldRun, checkExternal } from './reconstruct.mjs';

const names = ['node', 'git', 'java', 'javac', 'jar', 'npm', 'tar', 'gzip'];
const tools = Object.fromEntries(names.map(name => [name, realpathSync(spawnSync('/usr/bin/which', [name], { encoding: 'utf8' }).stdout.trim())]));
const input = { externalRoot: realpathSync(process.argv[2]), typescriptRoot: realpathSync(process.argv[3]), tools };
checkExternal(input);
const run = coldRun(input, Date.UTC(2001, 0, 1));
checkExternal(input);
console.log(JSON.stringify({ state: 'B1_SINGLE_COLD_COMPLETE', nativeExit: run.nativeExit, run: run.run, reportSha256: run.report.reportSha256,
  artifacts: run.report.artifacts.map(item => ({ identity: item.identity, sha256: item.sha256, contentSha256: item.contentSha256 })), wrongConfirmed: run.report.wrongConfirmed }));
