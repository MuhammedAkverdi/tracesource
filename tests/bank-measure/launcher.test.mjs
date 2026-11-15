import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { pack, verifyWitnessInput, PACKAGE_ALLOW_LIST, WITNESS_FILES, listZipEntries, ensurePilotPackage, PILOT_DYNAMIC_ROSLYN_CS_FILES, verifyAndCollectPilotFiles } from '../../tools/bank-measure/pack-zip.mjs';
import { checkWitnessRuntime, runPreflight } from '../../tools/bank-measure/preflight.mjs';
import { witnessFixture, relativeFiles, digest } from './witness-fixture.mjs';
import { sourceFingerprint } from '../../pilot/runtime/trace-map-source.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = path.join(repo, 'tools/bank-measure');
const launcher = path.join(source, 'Start-BankAppWithTrace.ps1');
const cmd = path.join(source, 'START_BANK_APP_WITH_TRACE.cmd');
const win = process.platform === 'win32';
const ps = (script, args = [], env = process.env) => spawnSync('powershell.exe',
  ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
  { encoding: 'utf8', windowsHide: true, timeout: 20000, env });
const temp = fn => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-launcher-'));
  try { return fn(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
};

// Exercise the real PowerShell launcher and scan wrapper with local process-boundary
// fixtures; no SDK, bank host build, network or customer repository is required.
function pilotScanFixture(root) {
  const pkg = path.join(root, 'paket Turkce'), customer = path.join(root, 'sources', 'repo');
  const local = path.join(root, 'local'), runtime = path.join(pkg, 'pilot/runtime');
  const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  fs.mkdirSync(customer, { recursive: true });
  write(path.join(customer, 'index.js'), 'export const value = 1;');
  for (const file of ['run-trace-map.mjs','trace-map-source.mjs','trace-map-interaction.mjs','check-trace-map.mjs']) {
    write(path.join(runtime,file),fs.readFileSync(path.join(repo,'pilot/runtime',file)));
  }
  for (const file of ['Start-TracePilot.ps1','Read-TraceMapRepo.ps1']) write(path.join(pkg,'pilot/windows',file),fs.readFileSync(path.join(repo,'pilot/windows',file)));
  write(path.join(pkg,'RUN_TRACE_MAP.cmd'),fs.readFileSync(path.join(source,'RUN_TRACE_MAP.cmd')));
  write(path.join(pkg,'VERSION.json'),JSON.stringify({pilotVersion:'TEST'}));
  write(path.join(runtime,'verify-integrity.mjs'),'');
  write(path.join(pkg,'trace-map/runtime/node/node.exe'),fs.readFileSync(process.execPath));
  write(path.join(pkg,'pilot/diagnostics/discovery.mjs'), `export const discoverMachine=()=>({csharpToolchain:{available:false},dotnet:{}}); export const runFullDiscovery=()=>({}); export const generateWorkspaceConfigFromDiscovery=()=>({repositories:[],contracts:[]});`);
  write(path.join(pkg,'pilot/diagnostics/cli.mjs'), `console.log(JSON.stringify({status:'PILOT_READY',turkishSummary:'fixture'}));`);
  write(path.join(runtime,'check-workspace.mjs'), '');
  write(path.join(runtime,'pilot-cli.mjs'), `console.log('FIXTURE_PILOT_STARTED');`);
  write(path.join(runtime,'wait-server-ready.mjs'), '');
  write(path.join(runtime,'pilot-server.mjs'), 'setTimeout(()=>{},700);');
  write(path.join(pkg,'trace-map/scripts/trace-map.mjs'), `
    import {mkdirSync,writeFileSync,appendFileSync} from 'node:fs'; import {join} from 'node:path';
    appendFileSync(process.env.TRACE_TEST_SCAN_LOG,process.argv[process.argv.indexOf('--repo')+1]+'\\n');
    if(process.env.TRACE_TEST_SCAN_FAIL==='1') process.exit(7);
    const out=process.argv[process.argv.indexOf('--out')+1]; mkdirSync(out,{recursive:true});
    writeFileSync(join(out,'zincirler.json'),JSON.stringify({schemaVersion:'trace.map/1',evidenceClass:'STATIC_ESTIMATE',cases:[]}));
    writeFileSync(join(out,'TRACE-MAP-OZET.txt'),'ADAY_SAYISI=0\\nCONFIRMED=0\\n');
  `);
  const env = {...process.env,LOCALAPPDATA:local,TRACE_TEST_SCAN_LOG:path.join(root,'scan.log')};
  delete env.TRACE_MAP_CURRENT;
  const launch = (repos=[customer], extra={}) => ps(path.join(pkg,'pilot/windows/Start-TracePilot.ps1'),['-NonInteractive','-RepoPaths',...repos,'-Port','0'],{...env,...extra});
  return {pkg,customer,local,env,launch,write,scans:()=>fs.readFileSync(env.TRACE_TEST_SCAN_LOG,'utf8').trim().split(/\r?\n/u),pointer:()=>JSON.parse(fs.readFileSync(path.join(local,'TRACE/trace-map/current.json'),'utf8'))};
}

test('Pilot trace-map: NonInteractive + repo + tarama yok -> tara, Pilot baslat, kaynaga yazma', {skip:!win}, () => temp(root => {
  const f=pilotScanFixture(root), before=sourceFingerprint(f.customer), r=f.launch();
  assert.equal(r.status,0,r.stdout+r.stderr); assert.match(r.stdout,/Repo taraniyor/u);
  assert.match(r.stdout,/FIXTURE_PILOT_STARTED/u); assert.match(r.stdout,/TRACE PILOT HAZIR/u);
  assert.equal(f.scans().length,1); assert.equal(f.pointer().sourceHash,before);
  assert.equal(sourceFingerprint(f.customer),before);
}));

test('Pilot trace-map: gecerli tarama atlanir; degisen kaynak, farkli repo ve bozuk harita yeniden taranir', {skip:!win}, () => temp(root => {
  const f=pilotScanFixture(root); let r=f.launch(); assert.equal(r.status,0,r.stdout+r.stderr);
  r=f.launch(); assert.equal(r.status,0,r.stdout+r.stderr); assert.match(r.stdout,/Mevcut tarama kullaniliyor/u); assert.equal(f.scans().length,1);
  f.write(path.join(f.customer,'index.js'),'export const value=2;');
  r=f.launch(); assert.equal(r.status,0,r.stdout+r.stderr); assert.match(r.stdout,/TRACE_MAP_SOURCE_CHANGED/u); assert.equal(f.scans().length,2);
  const other=path.join(root,'sources','other'); f.write(path.join(other,'other.js'),'export const other=1;');
  r=f.launch([other]); assert.equal(r.status,0,r.stdout+r.stderr); assert.equal(f.scans().length,3);
  f.write(path.join(f.pointer().out,'zincirler.json'),'{}');
  r=f.launch([other]); assert.equal(r.status,0,r.stdout+r.stderr); assert.equal(f.scans().length,4);
}));

test('Pilot trace-map: tarama hatasi uyari verir, Pilot devam eder', {skip:!win}, () => temp(root => {
  const f=pilotScanFixture(root), r=f.launch([f.customer],{TRACE_TEST_SCAN_FAIL:'1'});
  assert.equal(r.status,0,r.stdout+r.stderr); assert.match(r.stdout+r.stderr,/TRACE_MAP_SCAN_FAILED/u);
  assert.match(r.stdout,/Zincir haritasi hazir degil; panel INCELE\/TRACE_MAP_NOT_READY gosterecek\. RUN_TRACE_MAP.cmd ile yeniden deneyin\./u);
  assert.match(r.stdout,/TRACE PILOT HAZIR/u); assert.equal(f.scans().length,1);
}));

test('Pilot trace-map: coklu repo en yakin ortak ust klasorden taranir', {skip:!win}, () => temp(root => {
  const f=pilotScanFixture(root), second=path.join(root,'sources','second');
  f.write(path.join(second,'second.js'),'export const second=1;');
  // -File cannot bind multiple native arguments to string[]; call the script
  // from PowerShell with an explicit array, matching the interactive selection.
  const q=s=>"'"+s.replaceAll("'","''")+"'";
  const command=`& ${q(path.join(f.pkg,'pilot/windows/Start-TracePilot.ps1'))} -NonInteractive -Port 0 -RepoPaths @(${q(f.customer)},${q(second)})`;
  const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{encoding:'utf8',env:f.env,windowsHide:true,timeout:20000});
  assert.equal(r.status,0,r.stdout+r.stderr); assert.equal(fs.statSync(f.scans()[0]).ino,fs.statSync(path.join(root,'sources')).ino);
  assert.match(r.stdout,/TRACE PILOT HAZIR/u);
}));

test('RUN_TRACE_MAP: argumansiz stdin yol ister, gecersiz dizini tekrar sorar ve tarar', {skip:!win}, () => temp(root => {
  const f=pilotScanFixture(root);
  const r=spawnSync(process.env.ComSpec||'cmd.exe',['/d','/s','/c','""'+path.join(f.pkg,'RUN_TRACE_MAP.cmd')+'""'],{windowsVerbatimArguments:true,encoding:'utf8',env:f.env,windowsHide:true,input:path.join(root,'missing')+'\r\n'+f.customer+'\r\n\r\n',timeout:20000});
  assert.equal(r.status,0,r.stdout+r.stderr); assert.match(r.stdout,/1\. Repository dizini/u);
  assert.match(r.stdout,/Dizin bulunamadi/u); assert.match(r.stdout,/TRACE_MAP_READY/u); assert.equal(f.scans().length,1);
}));

test('Pilot trace-map: farkli suruculer ilk repoya doner; benzer klasor adi ortak kok sayilmaz', {skip:!win}, () => {
  const script=fs.readFileSync(path.join(repo,'pilot/windows/Start-TracePilot.ps1'),'utf8');
  const block=script.slice(script.indexOf('$scanRoot = $repoPaths[0]'),script.indexOf('$scanReady = $false'));
  for(const [roots,expected,warning] of [[['C:\\first','Z:\\second'],'C:\\first',true],[['C:\\proj','C:\\project'],'C:\\',false]]) {
    const command='$repoPaths=@('+roots.map(p=>"'"+p+"'").join(',')+');\n'+block+'\nWrite-Host ("SCAN_ROOT="+$scanRoot)';
    const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(r.status,0,r.stdout+r.stderr); assert(r.stdout.includes('SCAN_ROOT='+expected));
    assert.equal(r.stdout.includes('farkli suruculerde'),warning);
  }
});

test('RUN_TRACE_MAP: argumanli kullanim ve hata exit kodu korunur', {skip:!win}, () => temp(root => {
  const f=pilotScanFixture(root);
  for(const fail of ['0','1']) {
    const r=spawnSync(process.env.ComSpec||'cmd.exe',['/d','/s','/c','""'+path.join(f.pkg,'RUN_TRACE_MAP.cmd')+'" "'+f.customer+'""'],{windowsVerbatimArguments:true,encoding:'utf8',env:{...f.env,TRACE_TEST_SCAN_FAIL:fail},windowsHide:true,timeout:20000});
    assert.equal(r.status,Number(fail),r.stdout+r.stderr); assert.doesNotMatch(r.stdout,/1\. Repository dizini/u);
  }
}));

test('preflight: yalniz SDK veya Core3 varsa net5 uyarisi statik olcumu engellemez', () => {
  for (const runtime of [null, '3.1.32', '4.0.0']) {
    const result = runPreflight(repo, { dotnet: { dotnet_sdk_version: '9.0.318', dotnet_runtime_version: runtime } });
    assert.equal(result.ok, true);
    assert.equal(result.witness_runtime_available, false);
    assert.deepEqual(result.warnings, ['UNVERIFIED_RW_S1_NET5_RUNTIME_NOT_FOUND']);
  }
  for (const v of ['5.0.17', '9.0.20', '10.0.12']) assert.equal(checkWitnessRuntime(v), true);
  for (const v of [null, '5.0_SECRET_PATH', '3.1.32']) assert.equal(checkWitnessRuntime(v), false);
});

test('paket: sentetik kabul matrisi, tam nested ZIP allow-list ve tum manifest hashleri', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root, { accepted: true });
  const out = path.join(root, 'output');
  const result = pack({ ...input, outDir: out });
  assert.deepEqual(relativeFiles(out), [...PACKAGE_ALLOW_LIST].sort());
  assert.deepEqual(listZipEntries(result.zipPath), [...PACKAGE_ALLOW_LIST].sort());
  assert.equal(fs.readFileSync(result.zipPath).subarray(0, 2).toString('hex'), '504b', 'ZIP, yeniden adlandirilmis TAR olamaz');
  for (const [name, hash] of Object.entries(result.manifest.files)) assert.equal(digest(fs.readFileSync(path.join(out, name))), hash);
  assert.equal(result.manifest.witnessPackage.integritySha256, input.witnessPin);
  assert.equal(result.manifest.witnessPackage.capability, 'RW_S1_RUNTIME_CAPABILITY_PASS');
  assert.equal(digest(fs.readFileSync(path.join(out, 'runtime-witness/integrity.json'))), input.witnessPin);
  assert.equal(digest(fs.readFileSync(path.join(out, 'runtime-witness/runtime-matrix.json'))), digest(fs.readFileSync(input.runtimeMatrix)));
}));

test('paket: olculmemis baytlar kabul kazanmaz; smoke matris yerine gecmez', () => temp(root => {
  const input = witnessFixture(root);
  const result = pack({ ...input, outDir: path.join(root, 'output'), noZip: true });
  assert.deepEqual(result.manifest.witnessPackage.runtimeAcceptance, []);
  assert.equal(result.manifest.witnessPackage.capability, 'RW_S1_RUNTIME_ACCEPTANCE_PENDING');
  assert.throws(() => verifyWitnessInput({ ...input, runtimeMatrix: 'secret-private-path' }), /MATRIX_PROVENANCE/);
}));

for (const name of ['integrity.json', ...WITNESS_FILES.slice(1)]) {
  test(`paket: degisen veya eksik ${name} reddedilir`, () => temp(root => {
    const input = witnessFixture(root);
    const filename = path.join(input.witnessDir, name);
    fs.appendFileSync(filename, 'changed');
    // Runtime support JSON has a manifest hash in the final package; integrity pins the two DLLs.
    if (name.endsWith('.dll') || name === 'integrity.json') assert.throws(() => verifyWitnessInput(input), /PACKAGE_PIN/);
    fs.unlinkSync(filename);
    assert.throws(() => verifyWitnessInput(input), /PACKAGE_PIN/);
  }));
}

const mutations = {
  wrongHook: rows => { rows[0].hookSha256 = '0'.repeat(64); },
  wrongReceiver: rows => { rows[0].receiverSha256 = '0'.repeat(64); },
  oldSource: rows => { rows[0].sourceCommit = 'b'.repeat(40); },
  duplicateClr: rows => { rows[1].clr = 5; rows[1].control = 'S1-P01'; },
  stringClr: rows => { rows[0].clr = '5'; },
  failedRow: rows => { rows[0].state = 'FAIL'; },
  pendingRow: rows => { rows[0].state = 'NOT_RUN'; },
  nativeExit: rows => { rows[0].exit = 1; },
  stringExit: rows => { rows[0].exit = '0'; },
  wrongCode: rows => { rows[0].code = 'PASS'; },
  wrongControl: rows => { rows[0].control = 'S1-P02'; },
  missingRow: rows => { rows.pop(); },
  extraRow: rows => { rows.push(rows[0]); }
};
for (const [name, mutate] of Object.entries(mutations)) {
  test(`paket matris fail-closed: ${name}`, () => temp(root => {
    const input = witnessFixture(root, { accepted: true });
    const rows = JSON.parse(fs.readFileSync(input.runtimeMatrix));
    mutate(rows);
    fs.writeFileSync(input.runtimeMatrix, JSON.stringify(rows));
    assert.throws(() => pack({ ...input, outDir: path.join(root, 'out'), noZip: true }), /TRACE_STOPPED_RW_S1_MATRIX_PROVENANCE/);
    assert.equal(fs.existsSync(path.join(root, 'out')), false);
  }));
}
test('paket: pin yok/yanlis; bilinmeyen cikti dosyasi ve kaynak overlap silinmez', () => temp(root => {
  const input = witnessFixture(root);
  for (const pin of [undefined, '0'.repeat(64), 'x']) assert.throws(() => verifyWitnessInput({ ...input, witnessPin: pin }), /PACKAGE_PIN/);
  const out = path.join(root, 'out'); fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'keep.txt'), 'keep');
  assert.throws(() => pack({ ...input, outDir: out, noZip: true }), /PACKAGE_PIN/);
  assert.equal(fs.readFileSync(path.join(out, 'keep.txt'), 'utf8'), 'keep');
  assert.throws(() => pack({ ...input, outDir: input.witnessDir, noZip: true }), /PACKAGE_PIN/);
}));

for (const args of [[], ['--role'], ['--role', 'OTHER', '--', 'dotnet', 'a.dll'],
  ['--role', 'WEB', 'dotnet', 'a.dll'], ['--vs-f5', 'extra'], ['--role', 'WEB', '--'],
  ['--role', 'WEB', '--', 'dotnet'], ['--package-pin'], ['--package-pin', 'value']]) {
  test(`PowerShell arguman exit2: ${JSON.stringify(args)}`, { skip: !win }, () => {
    const result = ps(launcher, args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /BANK_TRACE_ARGUMENT_ERROR/);
  });
  test(`cmd /c arguman exit2: ${JSON.stringify(args)}`, { skip: !win }, () => {
    const result = spawnSync('cmd.exe', ['/d', '/c', cmd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /BANK_TRACE_ARGUMENT_ERROR/);
  });
}
test('VS F5 ve dotnet run fail-closed: Turkce mesaj, exit3, yol/arguman sizmaz', { skip: !win }, () => {
  for (const args of [['--vs-f5'], ['--role', 'WEB', '--', 'dotnet', 'run', 'PRIVATE_MARKER'],
    ['--role', 'API', '--', 'PRIVATE_PROGRAM', 'PRIVATE_ARGUMENT']]) {
    const r = ps(launcher, args);
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /TRACE_STOPPED_RW_S1_(?:VS_ENV_UNVERIFIED|REPO_WRITE_FORBIDDEN)/);
    assert.equal((r.stdout + r.stderr).includes('PRIVATE_'), false);
  }
});
test('launcher: pin tamper starttan once reddedilir, ebeveyn ortami degismez', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root);
  const out = path.join(root, 'paket bosluk Turkce');
  pack({ ...input, outDir: out, noZip: true });
  const parent = { ...process.env };
  const env = { ...parent, TRACE_RW_PACKAGE_PIN: input.witnessPin, TRACE_RW_TOKEN: 'SYNTHETIC_PRIVATE_MARKER' };
  const run = () => ps(path.join(out, 'Start-BankAppWithTrace.ps1'), ['--role', 'WEB', '--', 'dotnet', 'PRIVATE_PATH.dll'], env);
  fs.appendFileSync(path.join(out, 'runtime-witness/Hook/TraceRuntimeWitnessHook.dll'), 'tamper');
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PACKAGE_PIN/);
  assert.equal((r.stdout + r.stderr).includes('PRIVATE_'), false);
  assert.deepEqual({ ...process.env }, parent);
  // The script has no persistent environment writer; S1 performs child-only injection.
  const script = fs.readFileSync(launcher, 'utf8');
  assert.equal(/\$env:\w+\s*=|\[Environment\]::SetEnvironmentVariable\s*\(/iu.test(script), false);
}));
test('launcher: paket pending runtime, inherited hook ve eski runtimeconfig reddedilir', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root);
  const out = path.join(root, 'out'); pack({ ...input, outDir: out, noZip: true });
  const dll = path.join(root, 'test.dll'); fs.writeFileSync(dll, 'synthetic');
  const config = path.join(root, 'test.runtimeconfig.json');
  fs.writeFileSync(config, '{"runtimeOptions":{"tfm":"net9.0"}}');
  const args = ['--package-pin', input.witnessPin, '--role', 'API', '--', 'dotnet', dll];
  const script = path.join(out, 'Start-BankAppWithTrace.ps1');
  const env = { ...process.env }; delete env.DOTNET_STARTUP_HOOKS; delete env.DOTNET_MODIFIABLE_ASSEMBLIES;
  let r = ps(script, args, env);
  assert.equal(r.status, 3, r.stderr); assert.match(r.stderr, /UNVERIFIED_RW_S1_RUNTIME_NOT_TESTED/);
  r = ps(script, args, { ...env, DOTNET_STARTUP_HOOKS: 'PRIVATE_EXISTING_HOOK' });
  assert.equal(r.status, 1); assert.match(r.stderr, /EXISTING_HOOK_UNVERIFIED/); assert.equal(r.stderr.includes('PRIVATE_EXISTING_HOOK'), false);
  fs.writeFileSync(config, '{"runtimeOptions":{"tfm":"netcoreapp3.1"}}');
  r = ps(script, args, env);
  assert.equal(r.status, 3); assert.match(r.stderr, /TFM_INCOMPATIBLE/);
}));
test('cmd CRLF ve PowerShell BOM sabit; arguman/veri/yol hata ciktilarina eklenmez', () => {
  const bytes = fs.readFileSync(cmd);
  assert.equal(/(?<!\r)\n/u.test(bytes.toString()), false);
  assert.equal(fs.readFileSync(launcher).subarray(0, 3).toString('hex'), 'efbbbf');
});

test('launcher: paket yan dosyasi tamper ve bagimsiz pin uyusmazligi child baslatmaz', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root);
  const out = path.join(root, 'out'); pack({ ...input, outDir: out, noZip: true });
  const script = path.join(out, 'Start-BankAppWithTrace.ps1');
  const args = ['--package-pin', '0'.repeat(64), '--role', 'WEB', '--', 'dotnet', 'PRIVATE_PATH.dll'];
  let r = ps(script, args);
  assert.equal(r.status, 1); assert.match(r.stderr, /PACKAGE_PIN/); assert.equal(r.stderr.includes('PRIVATE_PATH'), false);
  args[1] = input.witnessPin;
  fs.writeFileSync(path.join(out, 'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.runtimeconfig.json'), '{}');
  r = ps(script, args);
  assert.equal(r.status, 1); assert.match(r.stderr, /PACKAGE_PIN/);
}));
test('launcher: eksik ve stale receiver locator genel kodla reddedilir', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root, { accepted: true });
  const out = path.join(root, 'out'); pack({ ...input, outDir: out, noZip: true });
  const dll = path.join(root, 'test.dll'); fs.writeFileSync(dll, 'synthetic');
  fs.writeFileSync(path.join(root, 'test.runtimeconfig.json'), '{"runtimeOptions":{"tfm":"net9.0","framework":{"name":"Microsoft.AspNetCore.App","version":"9.0.0"}}}');
  const locatorPath = path.join(root, 'PRIVATE_LOCATOR.json');
  const env = { ...process.env, TRACE_BANK_WITNESS_LOCATOR: locatorPath };
  delete env.DOTNET_STARTUP_HOOKS; delete env.DOTNET_MODIFIABLE_ASSEMBLIES;
  const run = () => ps(path.join(out, 'Start-BankAppWithTrace.ps1'),
    ['--package-pin', input.witnessPin, '--role', 'API', '--', 'dotnet', dll], env);
  let r = run();
  assert.equal(r.status, 1); assert.match(r.stderr, /SERVER_IDENTITY/); assert.equal(r.stderr.includes('PRIVATE_LOCATOR'), false);
  fs.writeFileSync(locatorPath, JSON.stringify({ protocol: 1, packagePin: input.witnessPin,
    receiverPid: process.pid, receiverTicks: '000000000000000000',
    controlPipe: 'trace-rw-control-' + 'a'.repeat(32),
    receiverPath: path.join(out, 'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.dll'),
    receiverSha256: digest('SYNTHETIC_RECEIVER_NOT_EXECUTABLE') }));
  r = run(); assert.equal(r.status, 1); assert.match(r.stderr, /SERVER_IDENTITY/);
}));
test('paketleyici CLI: eksik parametre exit2, deger veya yol ciktiya sizmaz', () => {
  for (const args of [['--out'], ['--zip'], ['--witness-package'], ['--witness-pin'], ['--runtime-matrix'], ['--witness-source-commit'], ['--PRIVATE_PARAMETER']]) {
    const r = spawnSync(process.execPath, [path.join(source, 'pack-zip.mjs'), ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2); assert.equal((r.stdout + r.stderr).includes('PRIVATE_PARAMETER'), false);
  }
});
test('launcher: alici icin gereken runtime yoksa acik kod ve exit3 verir', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root);
  fs.writeFileSync(path.join(input.witnessDir, 'Receiver/TraceRuntimeWitnessReceiver.runtimeconfig.json'),
    '{"runtimeOptions":{"tfm":"net99.0","framework":{"name":"Microsoft.NETCore.App","version":"99.0.0"}}}');
  const out = path.join(root, 'out'); pack({ ...input, outDir: out, noZip: true });
  const env = { ...process.env }; delete env.DOTNET_STARTUP_HOOKS; delete env.DOTNET_MODIFIABLE_ASSEMBLIES;
  const r = ps(path.join(out, 'Start-BankAppWithTrace.ps1'),
    ['--package-pin', input.witnessPin, '--role', 'WEB', '--', 'dotnet', 'PRIVATE_APP.dll'], env);
  assert.equal(r.status, 3); assert.match(r.stderr, /UNVERIFIED_RW_S1_RECEIVER_RUNTIME_NOT_FOUND/);
  assert.equal(r.stderr.includes('PRIVATE_APP'), false);
}));
test('launcher: uygulamanin net5+ runtime surumu eksikse baslatmadan exit3 verir', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root, { accepted: true });
  const out = path.join(root, 'out'); pack({ ...input, outDir: out, noZip: true });
  const dll = path.join(root, 'test.dll'); fs.writeFileSync(dll, 'synthetic');
  fs.writeFileSync(path.join(root, 'test.runtimeconfig.json'),
    '{"runtimeOptions":{"tfm":"net9.0","framework":{"name":"Microsoft.AspNetCore.App","version":"9.999.0"}}}');
  const env = { ...process.env }; delete env.DOTNET_STARTUP_HOOKS; delete env.DOTNET_MODIFIABLE_ASSEMBLIES;
  const r = ps(path.join(out, 'Start-BankAppWithTrace.ps1'),
    ['--package-pin', input.witnessPin, '--role', 'WEB', '--', 'dotnet', dll], env);
  assert.equal(r.status, 3); assert.match(r.stderr, /UNVERIFIED_RW_S1_APP_RUNTIME_NOT_FOUND/);
}));

test('launcher --project: sentetik launchSettings, coklu profil ve IIS Express fail-closed', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'App');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');

  // 1. launchSettings.json yok
  let r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_LAUNCHSETTINGS_NOT_FOUND/);

  // 2. launchSettings.json bozuk JSON
  const propsDir = path.join(projDir, 'Properties');
  fs.mkdirSync(propsDir, { recursive: true });
  const lsPath = path.join(propsDir, 'launchSettings.json');
  fs.writeFileSync(lsPath, '{ invalid json');
  r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_LAUNCHSETTINGS_INVALID/);

  // 3. profiles tanimi yok
  fs.writeFileSync(lsPath, '{}');
  r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_NO_PROFILES/);

  // 4. IIS Express profili
  fs.writeFileSync(lsPath, JSON.stringify({
    profiles: {
      'IIS Express': { commandName: 'IISExpress', launchBrowser: true }
    }
  }));
  r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_NO_PROJECT_PROFILE/);

  r = ps(launcher, ['--role', 'WEB', '--project', csproj, '--profile', 'IIS Express']);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_IIS_EXPRESS_UNSUPPORTED/);

  // 5. Belirtilen profil bulunamadi
  r = ps(launcher, ['--role', 'WEB', '--project', csproj, '--profile', 'Yok']);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PROFILE_NOT_FOUND/);
}));

test('launcher --project: derleme ciktisi eksik veya coklu DLL fail-closed', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'App');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  const propsDir = path.join(projDir, 'Properties');
  fs.mkdirSync(propsDir, { recursive: true });
  fs.writeFileSync(path.join(propsDir, 'launchSettings.json'), JSON.stringify({
    profiles: {
      App: { commandName: 'Project', applicationUrl: 'http://localhost:5000' }
    }
  }));

  // bin/ yok
  let r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_BUILD_OUTPUT_NOT_FOUND/);

  // bin/ var ama DLL yok
  const binDir = path.join(projDir, 'bin', 'Release', 'net9.0');
  fs.mkdirSync(binDir, { recursive: true });
  r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_BUILD_OUTPUT_NOT_FOUND/);

  // Tek DLL ve runtimeconfig var -> sonraki adima gecer (paket pini kontrolu)
  fs.writeFileSync(path.join(binDir, 'App.dll'), 'fake');
  fs.writeFileSync(path.join(binDir, 'App.runtimeconfig.json'), '{}');
  r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PACKAGE_PIN/);

  // Coklu DLL (Debug ve Release)
  const debugDir = path.join(projDir, 'bin', 'Debug', 'net9.0');
  fs.mkdirSync(debugDir, { recursive: true });
  fs.writeFileSync(path.join(debugDir, 'App.dll'), 'fake');
  fs.writeFileSync(path.join(debugDir, 'App.runtimeconfig.json'), '{}');
  r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_MULTIPLE_BUILD_OUTPUTS/);
}));

test('launcher --project: ortam degiskeni degerleri sizmaz, yalniz anahtar sayisi basilir', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'App');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  const propsDir = path.join(projDir, 'Properties');
  fs.mkdirSync(propsDir, { recursive: true });
  fs.writeFileSync(path.join(propsDir, 'launchSettings.json'), JSON.stringify({
    profiles: {
      App: {
        commandName: 'Project',
        applicationUrl: 'http://localhost:5000',
        environmentVariables: {
          SECRET_DB_PASS: 'SUPER_SECRET_PASSWORD_XYZ',
          API_KEY: 'KEY_VALUE_12345'
        }
      }
    }
  }));
  const binDir = path.join(projDir, 'bin', 'Release', 'net9.0');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'App.dll'), 'fake');
  fs.writeFileSync(path.join(binDir, 'App.runtimeconfig.json'), '{}');

  const parent = { ...process.env };
  const r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.match(r.stdout, /anahtar sayisi: 2/);
  assert.equal((r.stdout + r.stderr).includes('SUPER_SECRET_PASSWORD_XYZ'), false);
  assert.equal((r.stdout + r.stderr).includes('KEY_VALUE_12345'), false);
  assert.deepEqual({ ...process.env }, parent);
}));

test('launcher --project: Turkce ve bosluklu yol destegi', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'Proje Klasörü Türkçe ve Boşluklu');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'Banka Uygulaması.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><AssemblyName>BankaApp</AssemblyName></PropertyGroup></Project>');
  const propsDir = path.join(projDir, 'Properties');
  fs.mkdirSync(propsDir, { recursive: true });
  fs.writeFileSync(path.join(propsDir, 'launchSettings.json'), JSON.stringify({
    profiles: {
      Varsayilan: { commandName: 'Project', applicationUrl: 'http://localhost:5000' }
    }
  }));
  const binDir = path.join(projDir, 'bin', 'Release', 'net9.0');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'BankaApp.dll'), 'fake');
  fs.writeFileSync(path.join(binDir, 'BankaApp.runtimeconfig.json'), '{}');

  const r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PACKAGE_PIN/);
  assert.match(r.stdout, /anahtar sayisi: 0/);
}));

test('cmd /c --project exit kodlari', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'App');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');

  // Arguman hatasi: exit 2
  let r = spawnSync('cmd.exe', ['/d', '/c', cmd, '--role', 'WEB', '--project'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(r.status, 2);
  assert.match(r.stdout + r.stderr, /BANK_TRACE_ARGUMENT_ERROR/);

  // Proje bulunamadi: exit 3
  r = spawnSync('cmd.exe', ['/d', '/c', cmd, '--role', 'WEB', '--project', path.join(root, 'NonExistent.csproj')], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(r.status, 3);
  assert.match(r.stdout + r.stderr, /TRACE_STOPPED_RW_S1_PROJECT_NOT_FOUND/);

  // launchSettings yok: exit 3
  r = spawnSync('cmd.exe', ['/d', '/c', cmd, '--role', 'WEB', '--project', csproj], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(r.status, 3);
  assert.match(r.stdout + r.stderr, /TRACE_STOPPED_RW_S1_LAUNCHSETTINGS_NOT_FOUND/);
}));

test('launcher: F01 alici arguman sayisi (32) veya uzunlugu (1024) limiti asilirsa baslatmadan once exit3 verir, deger sizmaz', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'App');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  const propsDir = path.join(projDir, 'Properties');
  fs.mkdirSync(propsDir, { recursive: true });

  const envVars = {};
  for (let i = 0; i < 35; i++) {
    envVars[`KEY_${i}`] = `VALUE_${i}`;
  }
  fs.writeFileSync(path.join(propsDir, 'launchSettings.json'), JSON.stringify({
    profiles: {
      App: {
        commandName: 'Project',
        applicationUrl: 'http://localhost:5000',
        environmentVariables: envVars
      }
    }
  }));
  const binDir = path.join(projDir, 'bin', 'Release', 'net9.0');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'App.dll'), 'fake');
  fs.writeFileSync(path.join(binDir, 'App.runtimeconfig.json'), '{}');

  let r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_ARGUMENT_LIMIT/);
  assert.match(r.stderr, /en fazla 32 arguman/);
  assert.equal((r.stdout + r.stderr).includes('VALUE_'), false);

  const secretLong = 'SECRET_' + 'A'.repeat(1050);
  fs.writeFileSync(path.join(propsDir, 'launchSettings.json'), JSON.stringify({
    profiles: {
      App: {
        commandName: 'Project',
        applicationUrl: 'http://localhost:5000',
        environmentVariables: {
          LONG_KEY: secretLong
        }
      }
    }
  }));
  r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_ARGUMENT_LIMIT/);
  assert.match(r.stderr, /en fazla 1024 karakter/);
  assert.equal((r.stdout + r.stderr).includes(secretLong), false);
}));

test('launcher: F02 commandName != Project profilleri acik kodla reddedilir', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'App');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  const propsDir = path.join(projDir, 'Properties');
  fs.mkdirSync(propsDir, { recursive: true });
  fs.writeFileSync(path.join(propsDir, 'launchSettings.json'), JSON.stringify({
    profiles: {
      ExeProfile: {
        commandName: 'Executable',
        executablePath: 'notepad.exe'
      },
      CustomProfile: {
        commandName: 'Docker'
      }
    }
  }));

  let r = ps(launcher, ['--role', 'WEB', '--project', csproj, '--profile', 'ExeProfile']);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PROFILE_COMMAND_UNSUPPORTED/);

  r = ps(launcher, ['--role', 'WEB', '--project', csproj, '--profile', 'CustomProfile']);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PROFILE_COMMAND_UNSUPPORTED/);
}));

test('launcher: F03 updatedAtUtc baslatma zamanindan eski ise kabul edilmez', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root, { accepted: true });
  const out = path.join(root, 'out'); pack({ ...input, outDir: out, noZip: true });
  const dll = path.join(root, 'test.dll'); fs.writeFileSync(dll, 'synthetic');
  fs.writeFileSync(path.join(root, 'test.runtimeconfig.json'), '{"runtimeOptions":{"tfm":"net9.0","framework":{"name":"Microsoft.AspNetCore.App","version":"9.0.0"}}}');
  const locatorPath = path.join(root, 'smoke-locator.json');
  const env = { ...process.env, TRACE_BANK_WITNESS_LOCATOR: locatorPath };
  delete env.DOTNET_STARTUP_HOOKS; delete env.DOTNET_MODIFIABLE_ASSEMBLIES;

  const staleStatus = {
    protocol: 1,
    role: 'WEB',
    status: 'CONNECTED',
    receiverPid: process.pid,
    updatedAtUtc: new Date(Date.now() - 3600000).toISOString()
  };
  fs.writeFileSync(path.join(root, 'status-web.json'), JSON.stringify(staleStatus));
  fs.writeFileSync(path.join(root, 'status.json'), JSON.stringify(staleStatus));

  const ticksResult = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Process -Id ${process.pid}).StartTime.ToUniversalTime().Ticks.ToString()`], { encoding: 'utf8', windowsHide: true });
  const ticks = ticksResult.stdout.trim();
  fs.writeFileSync(locatorPath, JSON.stringify({
    protocol: 1, packagePin: input.witnessPin,
    receiverPid: process.pid, receiverTicks: ticks,
    controlPipe: 'trace-rw-control-' + 'a'.repeat(32),
    receiverPath: path.join(out, 'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.dll'),
    receiverSha256: digest(fs.readFileSync(path.join(out, 'runtime-witness/Receiver/TraceRuntimeWitnessReceiver.dll')))
  }));

  const r = ps(path.join(out, 'Start-BankAppWithTrace.ps1'),
    ['--package-pin', input.witnessPin, '--role', 'WEB', '--', 'dotnet', dll], env);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout.includes('İzleyici bağlandı'), false);
}));

test('launcher --project: dogru ASP.NET yapilandirma eslemesi, Turkce UYARI satiri ve sir izolasyonu', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'App');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  const propsDir = path.join(projDir, 'Properties');
  fs.mkdirSync(propsDir, { recursive: true });
  fs.writeFileSync(path.join(propsDir, 'launchSettings.json'), JSON.stringify({
    profiles: {
      App: {
        commandName: 'Project',
        applicationUrl: 'http://localhost:5000',
        environmentVariables: {
          ASPNETCORE_ENVIRONMENT: 'Staging',
          ConnectionStrings__Default: 'Server=bank-db;Password=Secret123;',
          Section__SubSection__Key: 'CustomValueXYZ',
          ASPNETCORE_Logging__LogLevel__Default: 'Information',
          DOTNET_CustomSetting: 'DotnetVal'
        }
      }
    }
  }));
  const binDir = path.join(projDir, 'bin', 'Release', 'net9.0');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'App.dll'), 'fake');
  fs.writeFileSync(path.join(binDir, 'App.runtimeconfig.json'), '{}');

  const parent = { ...process.env };
  const r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PACKAGE_PIN/);
  assert.match(r.stdout, /anahtar sayisi: 5/);
  assert.match(r.stdout, /UYARI: 5 değişken yapılandırma argümanı olarak aktarıldı; uygulama kodu ortamdan doğrudan okuyorsa göremez\./);
  assert.equal((r.stdout + r.stderr).includes('Secret123'), false);
  assert.equal((r.stdout + r.stderr).includes('CustomValueXYZ'), false);
  assert.deepEqual({ ...process.env }, parent);
}));

test('launcher --project --urls: launchSettings olmadan fallback calisir, uyari basilir, deger yalniz cocukta', { skip: !win }, () => temp(root => {
  const projDir = path.join(root, 'App');
  fs.mkdirSync(projDir, { recursive: true });
  const csproj = path.join(projDir, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  const binDir = path.join(projDir, 'bin', 'Release', 'net9.0');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(path.join(binDir, 'App.dll'), 'fake');
  fs.writeFileSync(path.join(binDir, 'App.runtimeconfig.json'), '{}');

  // launchSettings.json YOK; --urls belirtilmis ama --environment verilmemis
  const parent = { ...process.env };
  let r = ps(launcher, ['--role', 'WEB', '--project', csproj, '--urls', 'http://127.0.0.1:5000']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PACKAGE_PIN/);
  assert.match(r.stdout, /Profil olmadan baslatiliyor: urls=http:\/\/127\.0\.0\.1:5000/);
  assert.match(r.stdout, /UYARI: Ortam belirtilmedi \(--environment\); ASP\.NET varsayılani kullanilacak\./);
  assert.deepEqual({ ...process.env }, parent);

  // --urls ve --environment birlikte belirtildiginde
  r = ps(launcher, ['--role', 'WEB', '--project', csproj, '--urls', 'http://127.0.0.1:5000', '--environment', 'CustomEnv']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_PACKAGE_PIN/);
  assert.match(r.stdout, /Profil olmadan baslatiliyor: urls=http:\/\/127\.0\.0\.1:5000, environment=CustomEnv/);
  assert.equal(r.stdout.includes('UYARI: Ortam belirtilmedi'), false);
  assert.deepEqual({ ...process.env }, parent);

  // launchSettings.json yokken --urls verilmezse acik yonlendirme mesaji basilir
  r = ps(launcher, ['--role', 'WEB', '--project', csproj]);
  assert.equal(r.status, 3);
  assert.match(r.stderr, /TRACE_STOPPED_RW_S1_LAUNCHSETTINGS_NOT_FOUND/);
  assert.match(r.stderr, /--urls <adres> \[--environment <ortam>\]/);
}));

test('launcher: Windows 8.3 kisa yol kanoniklestirme (Get-NormalizedPath)', { skip: !win }, () => temp(root => {
  const nested = path.join(root, 'Uzun Klasor Adi Turkce Karakterli');
  fs.mkdirSync(nested, { recursive: true });
  const csproj = path.join(nested, 'App.csproj');
  fs.writeFileSync(csproj, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  
  const testScript = `
    $s = Join-Path '${source.replace(/'/g, "''")}' 'Start-BankAppWithTrace.ps1';
    . $s;
    $p = Get-NormalizedPath '${csproj.replace(/'/g, "''")}';
    Write-Output "NORMALIZED:$p";
  `;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', testScript], { encoding: 'utf8', windowsHide: true });
  assert.match(r.stdout, /NORMALIZED:/);
  const normalized = r.stdout.split('NORMALIZED:')[1].trim();
  const expectedLong = fs.realpathSync.native(csproj);
  assert.equal(normalized.toLowerCase(), expectedLong.toLowerCase());
  assert.equal(normalized.includes('~'), false, 'Kisa 8.3 ad (~) kalmamalidir');
}));

test('paket: tek tumlesik paket pilot + browser allow-list, manifest sha256 ve boyut limiti', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root, { accepted: true });
  const out = path.join(root, 'output-unified');
  const pilotDir = process.env.TRACE_BANK_PILOT_TEST_DIR;
  const result = pack({ ...input, outDir: out, includePilot: true, pilotDir });
  assert.ok(result.files.length > 150, 'Tek paket 150+ dosya icermeli');
  assert.ok(result.files.includes('START_TRACE_PILOT.cmd'));
  assert.ok(result.files.includes('START_TRACE_BROWSER.cmd'));
  assert.ok(result.files.includes('pilot/browser/TRACE_BROWSER.exe'));
  assert.equal(result.manifest.pilotPackage.version, pilotDir ? JSON.parse(fs.readFileSync(path.join(pilotDir, 'VERSION.json'), 'utf8')).pilotVersion : JSON.parse(fs.readFileSync(new URL('../../tools/bank-measure/version.json', import.meta.url), 'utf8')).version);
  assert.match(result.manifest.pilotPackage.packageContentSha256, /^[a-f0-9]{64}$/);
  const zipSize = fs.statSync(result.zipPath).size;
  assert.ok(zipSize >= 20 * 1024 * 1024 && zipSize <= 150 * 1024 * 1024, 'ZIP boyutu 20-150MB arasinda olmali');
  assert.deepEqual(listZipEntries(result.zipPath), [...result.files].sort());
}));

test('paket: allow-list disi pilot dosyasi veya yetkisiz klasor fail-closed reddedilir', () => temp(root => {
  const input = witnessFixture(root, { accepted: true });
  const fakePilot = path.join(root, 'fake-pilot');
  fs.mkdirSync(fakePilot, { recursive: true });
  fs.writeFileSync(path.join(fakePilot, 'START_TRACE_PILOT.cmd'), '@echo off');
  fs.writeFileSync(path.join(fakePilot, 'START_TRACE_BROWSER.cmd'), '@echo off');
  fs.writeFileSync(path.join(fakePilot, 'README-FIRST.txt'), 'readme');
  fs.writeFileSync(path.join(fakePilot, 'VERSION.json'), JSON.stringify({ pilotVersion: 'V12.6', packageContentSha256: 'a'.repeat(64) }));
  const bDir = path.join(fakePilot, 'pilot/browser'); fs.mkdirSync(bDir, { recursive: true });
  fs.writeFileSync(path.join(bDir, 'TRACE_BROWSER.exe'), 'browser');
  const rDir = path.join(fakePilot, 'pilot/runtime'); fs.mkdirSync(rDir, { recursive: true });
  fs.writeFileSync(path.join(rDir, 'pilot-cli.mjs'), '// cli');
  const wDir = path.join(fakePilot, 'pilot/windows'); fs.mkdirSync(wDir, { recursive: true });
  fs.writeFileSync(path.join(wDir, 'Start-TracePilot.ps1'), '# ps1');
  const mDir = path.join(fakePilot, 'packages/multi-repo-workspace/src'); fs.mkdirSync(mDir, { recursive: true });
  fs.writeFileSync(path.join(mDir, 'index.js'), '// multi');
  const tDir = path.join(fakePilot, 'node_modules/typescript/lib'); fs.mkdirSync(tDir, { recursive: true });
  fs.writeFileSync(path.join(tDir, 'typescript.js'), '// ts');

  // Yasakli dosya
  fs.writeFileSync(path.join(fakePilot, 'unauthorized-file.txt'), 'secret');
  assert.throws(() => pack({ ...input, outDir: path.join(root, 'out1'), pilotDir: fakePilot, noZip: true }), /Allow-list disi pilot dosyasi/);

  // Yasakli test klasoru
  fs.unlinkSync(path.join(fakePilot, 'unauthorized-file.txt'));
  const testDir = path.join(fakePilot, 'pilot/tests'); fs.mkdirSync(testDir, { recursive: true });
  fs.writeFileSync(path.join(testDir, 'test.js'), 'test');
  assert.throws(() => pack({ ...input, outDir: path.join(root, 'out2'), pilotDir: fakePilot, noZip: true }), /Pilot yasakli klasor tespit edildi/);
}));

test('B1-02: pilot paketi eksikse taze worktree icin Turkce rehber hatasi verir ve derlemeye cokmez', () => temp(root => {
  const missingDir = path.join(root, 'nonexistent-pilot-dir');
  assert.throws(
    () => ensurePilotPackage(missingDir),
    err => {
      assert.match(err.message, /Pilot paketi bulunamadi/);
      assert.match(err.message, /node scripts\/build-real-bank-pilot\.mjs/);
      return true;
    }
  );
}));

test('B1-03: RUN.cmd pin satiri yalniz ^[a-f0-9]{64}$ formatini basar', { skip: !win }, () => temp(root => {
  const input = witnessFixture(root);
  const out = path.join(root, 'pkg');
  pack({ ...input, outDir: out, noZip: true });
  const runCmdPath = path.join(out, 'RUN.cmd');
  const manifestPath = path.join(out, 'MANIFEST.json');

  // Gecerli 64 haneli hex pin: basılmalı
  const rValid = spawnSync('cmd.exe', ['/d', '/c', runCmdPath, repo], {
    cwd: root, encoding: 'utf8', windowsHide: true
  });
  assert.equal(rValid.status, 0);
  assert.match(rValid.stdout, new RegExp(`Banka Paket Pini:\\s*${input.witnessPin}`));

  // Gecersiz pin (regex uymuyor): basılmamalı
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.witnessPackage.integritySha256 = 'invalid_sha256_format_here';
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  const rInvalid = spawnSync('cmd.exe', ['/d', '/c', runCmdPath, repo], {
    cwd: root, encoding: 'utf8', windowsHide: true
  });
  assert.equal(rInvalid.status, 0);
  assert.equal(rInvalid.stdout.includes('Banka Paket Pini:'), false, 'Gecersiz pin formatinda pin satiri basilmamalidir');
}));

test('B1-04: allow-list 7 dinamik Roslyn .cs motor dosyasini kabul eder, diger .cs kaynaklarini reddeder', () => temp(root => {
  assert.equal(PILOT_DYNAMIC_ROSLYN_CS_FILES.length, 7);
  assert.ok(PILOT_DYNAMIC_ROSLYN_CS_FILES.includes('packages/csharp-dotnet-adapter/engine/TraceCSharpEngine.cs'));
  assert.ok(PILOT_DYNAMIC_ROSLYN_CS_FILES.includes('packages/csharp-dotnet-adapter/engine/AnalyzerMetadata.cs'));
  assert.ok(PILOT_DYNAMIC_ROSLYN_CS_FILES.includes('packages/csharp-dotnet-adapter/engine/SdkRegexGeneration.cs'));
  assert.ok(PILOT_DYNAMIC_ROSLYN_CS_FILES.includes('packages/csharp-dotnet-adapter/src/PackageGeneratorCatalog.cs'));
  assert.ok(PILOT_DYNAMIC_ROSLYN_CS_FILES.includes('packages/multi-repo-workspace/pilot-csharp/PilotHttpConsumerEngine.cs'));
  assert.ok(PILOT_DYNAMIC_ROSLYN_CS_FILES.includes('packages/multi-repo-workspace/src/RazorRawGuard.cs'));
  assert.ok(PILOT_DYNAMIC_ROSLYN_CS_FILES.includes('packages/multi-repo-workspace/src/TagHelperCatalog.cs'));

  const fakePilot = path.join(root, 'fake-pilot-cs');
  fs.mkdirSync(fakePilot, { recursive: true });
  fs.writeFileSync(path.join(fakePilot, 'START_TRACE_PILOT.cmd'), '@echo off');
  fs.writeFileSync(path.join(fakePilot, 'START_TRACE_BROWSER.cmd'), '@echo off');
  fs.writeFileSync(path.join(fakePilot, 'README-FIRST.txt'), 'readme');
  fs.writeFileSync(path.join(fakePilot, 'VERSION.json'), JSON.stringify({ pilotVersion: 'V12.6', packageContentSha256: 'a'.repeat(64) }));
  const bDir = path.join(fakePilot, 'pilot/browser'); fs.mkdirSync(bDir, { recursive: true });
  fs.writeFileSync(path.join(bDir, 'TRACE_BROWSER.exe'), 'browser');
  const rDir = path.join(fakePilot, 'pilot/runtime'); fs.mkdirSync(rDir, { recursive: true });
  fs.writeFileSync(path.join(rDir, 'pilot-cli.mjs'), '// cli');
  const wDir = path.join(fakePilot, 'pilot/windows'); fs.mkdirSync(wDir, { recursive: true });
  fs.writeFileSync(path.join(wDir, 'Start-TracePilot.ps1'), '# ps1');
  const mDir = path.join(fakePilot, 'packages/multi-repo-workspace/src'); fs.mkdirSync(mDir, { recursive: true });
  fs.writeFileSync(path.join(mDir, 'index.js'), '// multi');
  const tDir = path.join(fakePilot, 'node_modules/typescript/lib'); fs.mkdirSync(tDir, { recursive: true });
  fs.writeFileSync(path.join(tDir, 'typescript.js'), '// ts');

  // Izin verilen 4 dosyadan biri: verifyAndCollectPilotFiles ile kabul edilmeli
  fs.writeFileSync(path.join(mDir, 'RazorRawGuard.cs'), '// Roslyn dynamic engine');
  const pilotRes = verifyAndCollectPilotFiles(fakePilot);
  assert.ok(pilotRes.files.includes('packages/multi-repo-workspace/src/RazorRawGuard.cs'));

  // Yetkisiz .cs kaynak dosyasi: fail-closed reddedilmeli
  fs.writeFileSync(path.join(fakePilot, 'pilot/runtime/UnauthorizedSource.cs'), '// unauthorized cs source');
  assert.throws(
    () => verifyAndCollectPilotFiles(fakePilot),
    /Allow-list disi C# kaynak dosyasi/
  );
}));

