import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { Readable, Writable } from 'node:stream';
import net from 'node:net';
import { runTraceCmd, chooseProjectUrl, projectStartUrl, parseProjectSelection, consoleQuestions } from '../pilot/runtime/trace-cmd.mjs';
import { readTraceMapScan } from '../pilot/runtime/trace-map-interaction.mjs';
import { sourceFingerprint } from '../pilot/runtime/trace-map-source.mjs';

function fixture(t, names = ['Web', 'Api']) {
  const root = mkdtempSync(join(tmpdir(), 'TRACE ALİ Ş Ğ '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'Kod klasörü'), pkg = join(root, 'Paket'), local = join(root, 'Local');
  for (const d of [repo, pkg, local]) mkdirSync(d, { recursive: true });
  const projects = names.map(name => {
    const path = join(repo, name, name + '.csproj');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
    const bin = join(dirname(path), 'bin', 'Release', 'net8.0');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, name + '.dll'), 'test fixture');
    writeFileSync(join(bin, name + '.runtimeconfig.json'), '{}');
    return { name, path };
  });
  if (projects[0]) mkdirSync(join(dirname(projects[0].path), 'Views'));
  const lines = [], answers = ['1,2'];
  let observed;
  const options = { repo, packageRoot: pkg, env: { LOCALAPPDATA: local } };
  const deps = { ask: async () => answers.shift() ?? null, write: s => lines.push(s), readScan: () => ({ pointer: { repo } }),
    observe: async opts => { observed = opts; return { ok: true, exitCode: 0 }; } };
  return { root, repo, pkg, local, projects, options, deps, lines, answers, observed: () => observed };
}
test('tek pencere: çoklu seçim, Türkçe/boşluklu yol, hatırlama, UI adresi, etkileşimli varsayılan', async t => {
  const f = fixture(t);
  assert.equal((await runTraceCmd(f.options, f.deps)).ok, true);
  assert.equal(f.observed().targets.length, 2);
  assert.equal(f.observed().startUrl, f.observed().targets.find(t => t.serviceName === 'Web').urls);
  assert.equal(f.observed().selftestClicks, undefined);
  assert.equal(f.observed().clicks, undefined);
  assert.equal(f.observed().build, false);
  assert.equal(f.observed().installSignalHandlers, true);
  assert.match(f.lines.join('\n'), /Tarama güncel, atlanıyor/);
  const state = JSON.parse(readFileSync(join(f.local, 'TRACE', 'trace-cmd.json')));
  assert.equal(state.lastRepo, f.repo);
  f.answers.push('', '');
  const prompts = [];
  f.deps.ask = async p => { prompts.push(p); return f.answers.shift(); };
  assert.equal((await runTraceCmd({ ...f.options, repo: undefined }, f.deps)).ok, true);
  assert.match(prompts.join('\n'), /Enter = aynı klasör/);
  assert.match(prompts.join('\n'), /Enter = önceki seçim/);
});
test('tek proje otomatik seçilir', async t => {
  const f = fixture(t, ['Only']);
  f.deps.ask = () => { throw new Error('soru olmamali'); };
  assert.equal((await runTraceCmd(f.options, f.deps)).ok, true);
  assert.equal(f.observed().targets.length, 1);
});
for (const invalid of ['9', 'a', '1,9', '1,1', '0', '1,', '-1', '1.2']) {
  test(`geçersiz seçim ${invalid}: yeniden sorulur`, async t => {
    const f = fixture(t);
    f.answers.unshift(invalid);
    assert.equal((await runTraceCmd(f.options, f.deps)).ok, true);
    assert.match(f.lines.join('\n'), /seçim geçersiz/);
  });
}
test('seçim parser boş/eksik girdiyi reddeder', () => {
  assert.equal(parseProjectSelection('', [{ path: 'a' }]), null);
  assert.deepEqual(parseProjectSelection(' 2, 1 ', ['a', 'b']), ['b', 'a']);
});
for (const picked of [{ path: '' }, { fallback: true }]) {
  test(`klasör penceresi/konsol iptali temiz çıkar ${JSON.stringify(picked)}`, async t => {
    const f = fixture(t);
    f.deps.folderDialog = async () => picked;
    f.deps.ask = async () => '';
    const result = await runTraceCmd({ ...f.options, repo: undefined }, f.deps);
    assert.equal(result.exitCode, 0);
    assert.equal(result.cancelled, true);
    assert.equal(f.observed(), undefined);
  });
}
test('konsol EOF seçimde temiz iptal', async t => {
  const f = fixture(t); f.deps.ask = async () => null;
  assert.equal((await runTraceCmd(f.options, f.deps)).cancelled, true);
});
test('paket kod klasörünün içinde: tarama ve gözlem başlamaz', async t => {
  const f = fixture(t);
  f.deps.readScan = () => { throw new Error('cagrilmamali'); };
  assert.equal((await runTraceCmd({ ...f.options, packageRoot: f.repo }, f.deps)).code, 'CONF_MAP_OUTPUT_OVERLAP');
});
test('çıktı kod klasörünün içinde: durur', async t => {
  const f = fixture(t);
  assert.equal((await runTraceCmd({ ...f.options, outDir: join(f.repo, 'out') }, f.deps)).code, 'CONF_MAP_OUTPUT_OVERLAP');
});
test('çalıştırılabilir proje yok: net hata', async t => {
  const f = fixture(t, []);
  const res = await runTraceCmd(f.options, f.deps);
  assert.equal(res.code, 'OBSERVE_NO_RUNNABLE_PROJECT');
  assert.match(res.message, /Ne oldu:.*\nNe yapmalı:/);
});
for (const answer of ['H', 'E']) {
  test(`hazır derleme yok + ${answer}: yalnız E kopyada derlemeye geçer`, async t => {
    const f = fixture(t, ['Only']);
    rmSync(join(dirname(f.projects[0].path), 'bin'), { recursive: true });
    f.deps.ask = async () => answer;
    const res = await runTraceCmd(f.options, f.deps);
    if (answer === 'H') { assert.equal(res.code, 'OBSERVE_BUILD_REQUIRED'); assert.equal(f.observed(), undefined); }
    else { assert.equal(res.ok, true); assert.equal(f.observed().build, true); }
    assert.equal(existsSync(join(dirname(f.projects[0].path), 'bin')), false);
  });
}
for (const reason of ['TRACE_MAP_NOT_READY', 'TRACE_MAP_SOURCE_CHANGED']) {
  test(`${reason}: aynı pencerede yeniden tara, sonucu doğrula`, async t => {
    const f = fixture(t, ['Only']); let scans = 0;
    f.deps.readScan = () => scans ? { pointer: { repo: f.repo } } : { reason };
    f.deps.scan = async () => { scans++; return true; };
    assert.equal((await runTraceCmd(f.options, f.deps)).ok, true);
    assert.equal(scans, 1);
  });
}
test('başarısız/bozuk tarama gözleme geçmez', async t => {
  const f = fixture(t);
  f.deps.readScan = () => ({ reason: 'TRACE_MAP_NOT_READY' });
  f.deps.scan = async () => false;
  assert.equal((await runTraceCmd(f.options, f.deps)).code, 'TRACE_MAP_SCAN_FAILED');
  f.deps.scan = async () => true;
  assert.equal((await runTraceCmd(f.options, f.deps)).code, 'TRACE_MAP_NOT_READY');
  assert.equal(f.observed(), undefined);
});
test('gerçek current.json kaynak parmak izi değişince geçersiz olur', t => {
  const f = fixture(t, ['Only']), out = join(f.local, 'scan');
  mkdirSync(out);
  writeFileSync(join(out, 'zincirler.json'), JSON.stringify({ schemaVersion: 'trace.map/1', evidenceClass: 'STATIC_ESTIMATE', cases: [] }));
  const pointerPath = join(f.local, 'current.json');
  writeFileSync(pointerPath, JSON.stringify({ schemaVersion: 'trace.map.current/1', engineDir: f.pkg, repo: f.repo, out, sourceHash: sourceFingerprint(f.repo) }));
  assert.ok(readTraceMapScan({ pointerPath, expectedRoots: [f.repo] }).pointer);
  writeFileSync(join(f.repo, 'Changed.cs'), 'class Changed {}');
  assert.equal(readTraceMapScan({ pointerPath, expectedRoots: [f.repo] }).reason, 'TRACE_MAP_SOURCE_CHANGED');
});
async function launchSettings(f, url) {
  const folder = join(dirname(f.projects[0].path), 'Properties');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'launchSettings.json'), JSON.stringify({ profiles: { App: { commandName: 'Project', applicationUrl: url } } }));
}
test('launchSettings localhost adresi korunur; dolu port uyarıyla değiştirilir', async t => {
  const f = fixture(t, ['Only']);
  const server = net.createServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  await launchSettings(f, `http://localhost:${port}`);
  const occupied = await chooseProjectUrl(f.projects[0], new Set(), s => f.lines.push(s));
  assert.match(occupied, /^http:\/\/127\.0\.0\.1:/);
  assert.notEqual(Number(new URL(occupied).port), port);
  await new Promise(done => server.close(done));
  assert.equal(await chooseProjectUrl(f.projects[0]), `http://localhost:${port}`);
  assert.match(f.lines.join('\n'), /portu dolu/);
});
for (const url of ['http://0.0.0.0:5000', 'http://*:5000', 'http://+:5000', 'http://10.0.0.1:5000', 'http://localhost:5000;http://0.0.0.0:5001']) {
  test(`dışa açık launchSettings reddedilir ${url}`, async t => {
    const f = fixture(t, ['Only']); await launchSettings(f, url);
    assert.match(await chooseProjectUrl(f.projects[0], new Set(), s => f.lines.push(s)), /^http:\/\/127\.0\.0\.1:/);
    assert.match(f.lines.join('\n'), /OBSERVE_URLS_NOT_LOOPBACK/);
  });
}
test('stdin toplu satırları sorular arasında kaybolmaz', async () => {
  const q = consoleQuestions(Readable.from(['9\na\n1,2\n']), new Writable({ write(c,e,done) { done(); } }));
  assert.equal(await q.ask(''), '9');
  assert.equal(await q.ask(''), 'a');
  assert.equal(await q.ask(''), '1,2');
  assert.equal(await q.ask(''), null);
  q.close();
});
test('launchUrl başlangıç sayfası aynı origin ile sınırlıdır', async t => {
  const f = fixture(t, ['Only']);
  await launchSettings(f, 'http://localhost:5000');
  const file = join(dirname(f.projects[0].path), 'Properties', 'launchSettings.json');
  for (const [launchUrl, expected] of [['Home/Index', 'http://localhost:5000/Home/Index'], ['https://example.invalid', 'http://localhost:5000'], ['//0.0.0.0/', 'http://localhost:5000']]) {
    writeFileSync(file, JSON.stringify({ profiles: { Local: { commandName: 'Project', applicationUrl: 'http://localhost:5000', launchUrl } } }));
    assert.equal(projectStartUrl(f.projects[0], 'http://localhost:5000'), expected);
  }
});
test('TRACE.cmd argümansız çift tıklama simülasyonu: stdin iptal, UTF-8 ve NoDefaultCurrentDirectoryInExePath', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t);
  const cmd = resolve('TRACE.cmd');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `""${cmd}""`], { input: '\n', encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true,
    env: { ...process.env, LOCALAPPDATA: f.local, NoDefaultCurrentDirectoryInExePath: '1' }, timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Klasör seçilmedi/);
});
test('TRACE.cmd argümanlı Türkçe yol: iptal yerine gerçek yol doğrulaması', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t);
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `""${resolve('TRACE.cmd')}" "${join(f.root, 'Yok Ş Ğ')}""`], { input: '\n', encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true, timeout: 30000 });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /CONF_MAP_PATH_NOT_FOUND/);
  assert.match(result.stderr, /Ne oldu:.*\nNe yapmalı:/);
  assert.match(result.stdout, /continue|devam/i);
});
test('klasör seçimi sırasında Ctrl+C temiz kapanış mesajıyla çıkar', t => {
  const f = fixture(t);
  const script = join(f.root, 'signal.mjs');
  writeFileSync(script, `import {runTraceCmd} from ${JSON.stringify(pathToFileURL(resolve('pilot/runtime/trace-cmd.mjs')).href)};
    setTimeout(() => process.emit('SIGINT'), 100);
    await runTraceCmd(${JSON.stringify({ packageRoot: f.pkg, env: { LOCALAPPDATA: f.local } })}, {folderDialog: async () => ({fallback:true}), ask: async () => new Promise(() => {})});`);
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(result.status, 130, result.stderr);
  assert.match(result.stdout, /Oturum kapandı/);
});
test('Node çalışma zamanı yoksa batch hatası da açıklanır ve pencere açık tutulur', { skip: process.platform !== 'win32' }, t => {
  const f = fixture(t);
  const cmd = join(f.pkg, 'TRACE.cmd');
  writeFileSync(cmd, readFileSync(resolve('TRACE.cmd')));
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `""${cmd}""`], { input: '\n', encoding: 'utf8', windowsVerbatimArguments: true, windowsHide: true,
    env: { ...process.env, PATH: '', NoDefaultCurrentDirectoryInExePath: '1' }, timeout: 10000 });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /Ne oldu:[^\r\n]*\r?\nNe yapmali:/);
  assert.match(result.stdout, /continue|devam/i);
});
