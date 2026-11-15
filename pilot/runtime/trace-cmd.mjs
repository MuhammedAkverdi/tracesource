// TRACE v1.8: one window, read-only sources, existing deterministic observation pipeline.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import net from 'node:net';
import { readTraceMapScan } from './trace-map-interaction.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const cliRoot = existsSync(join(ROOT, 'packages', 'cli', 'src', 'trace-map', 'observe-launcher.js')) ? ROOT : join(ROOT, 'trace-map');
const { discoverRunnableProjects, findPrebuiltOutput, killProcessTreeSync, validateLoopbackUrls } = await import(pathToFileURL(join(cliRoot, 'packages', 'cli', 'src', 'trace-map', 'observe-product.js')));
const { runTraceGozlem } = await import(pathToFileURL(join(cliRoot, 'packages', 'cli', 'src', 'trace-map', 'observe-launcher.js')));
const preparationChildren = new Set();
function preparationChild(child) {
  preparationChildren.add(child);
  child.once('close', () => preparationChildren.delete(child));
  child.once('error', () => preparationChildren.delete(child));
  return child;
}
function inside(root, path) {
  const r = relative(root, path);
  return r === '' || (!isAbsolute(r) && r !== '..' && !r.startsWith('..' + sep));
}
function storagePath(path) {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  if (parent === path) return path;
  return join(storagePath(parent), basename(path));
}
function fail(code, what, action) {
  return { ok: false, exitCode: 2, code, message: `HATA [${code}]: Ne oldu: ${what}\nNe yapmalı: ${action}` };
}
export function consoleQuestions(input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input, crlfDelay: Infinity });
  // Keep piped answers: readline.question loses lines arriving between questions.
  const lines = rl[Symbol.asyncIterator]();
  return { ask: async text => { output.write(text); const n = await lines.next(); return n.done ? null : n.value; }, close: () => rl.close() };
}
async function folderDialog() {
  if (process.platform !== 'win32' || !process.stdin.isTTY) return { fallback: true };
  const script = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='TRACE: kaynak kod klasörünü seçin'; if($d.ShowDialog() -eq 'OK'){[Console]::Write($d.SelectedPath)}";
  return new Promise(resolveDialog => {
    let path = '';
    const child = preparationChild(spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', s => { path += s; });
    child.once('error', () => resolveDialog({ fallback: true }));
    child.once('close', code => resolveDialog(code === 0 ? { path: path.trim() } : { fallback: true }));
  });
}
export function parseProjectSelection(text, projects) {
  if (!/^\s*[1-9]\d*(\s*,\s*[1-9]\d*)*\s*$/.test(text || '')) return null;
  const indices = text.split(',').map(s => Number(s.trim()) - 1);
  if (indices.some(i => !projects[i]) || new Set(indices).size !== indices.length) return null;
  return indices.map(i => projects[i]);
}
async function portFree(port, host) {
  return new Promise(resolvePort => {
    const server = net.createServer();
    server.once('error', () => resolvePort(false));
    server.listen(port, host, () => server.close(() => resolvePort(true)));
  });
}
async function freeUrl(used) {
  for (let i = 0; i < 40; i++) {
    const port = await new Promise((done, reject) => {
      const server = net.createServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { const p = server.address().port; server.close(() => done(p)); });
    });
    if (!used.has(port)) return `http://127.0.0.1:${port}`;
  }
  throw new Error('TRACE_CMD_PORT_UNAVAILABLE');
}
export async function chooseProjectUrl(project, used = new Set(), write = console.log) {
  let proposed = null;
  try {
    const settings = JSON.parse(readFileSync(join(dirname(project.path), 'Properties', 'launchSettings.json'), 'utf8'));
    const profile = Object.values(settings.profiles || {}).find(p => p.commandName === 'Project' && p.applicationUrl);
    proposed = profile?.applicationUrl || null;
  } catch {}
  if (proposed) {
    const checked = validateLoopbackUrls(proposed);
    if (checked.ok) {
      const urls = proposed.split(/[;,]/).map(u => new URL(u.trim()).origin);
      // Prefer HTTP when both profiles exist: avoids requiring a development TLS certificate.
      const url = urls.find(u => u.startsWith('http://')) || urls[0];
      const parsed = new URL(url);
      const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
      const available = !used.has(port) && await portFree(port, '127.0.0.1') && await portFree(port, '::1');
      if (available) { used.add(port); return url; }
      write(`Uyarı: ${project.name} portu dolu. Ne oldu: adres kullaniliyor. Ne yapmalı: boş loopback adresi kullanılacak; uygulamalar arasi adres ayarini kontrol edin.`);
    } else {
      write(`Uyarı [OBSERVE_URLS_NOT_LOOPBACK]: ${project.name} dışarıya açık adresi reddedildi. Ne oldu: adres loopback değil. Ne yapmalı: yalnız yerel adres kullanılacak.`);
    }
  } else write(`Uyarı: ${project.name} için launchSettings adresi yok. Ne oldu: yerel adres bulunamadı. Ne yapmalı: boş loopback adresi kullanılacak.`);
  const url = await freeUrl(used);
  used.add(Number(new URL(url).port));
  return url;
}
export function projectStartUrl(project, baseUrl) {
  try {
    const settings = JSON.parse(readFileSync(join(dirname(project.path), 'Properties', 'launchSettings.json'), 'utf8'));
    const profile = Object.values(settings.profiles || {}).find(p => p.commandName === 'Project' && p.applicationUrl);
    if (typeof profile?.launchUrl === 'string') {
      const url = new URL(profile.launchUrl, baseUrl + '/');
      if (url.origin === new URL(baseUrl).origin && !url.username && !url.password) return url.href;
    }
  } catch {}
  return baseUrl;
}
async function scanSources(packageRoot, repo, env) {
  const engine = existsSync(join(packageRoot, 'trace-map', 'scripts', 'trace-map.mjs')) ? join(packageRoot, 'trace-map') : packageRoot;
  return new Promise(done => {
    const child = preparationChild(spawn(process.execPath, [join(packageRoot, 'pilot', 'runtime', 'run-trace-map.mjs'), engine, repo], { env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true }));
    const stop = () => killProcessTreeSync(child);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const finish = ok => { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); done(ok); };
    child.once('error', () => finish(false));
    child.once('close', code => finish(code === 0));
  });
}
export async function runTraceCmd(options = {}, deps = {}) {
  const env = options.env || process.env;
  const packageRoot = realpathSync(options.packageRoot || ROOT);
  const write = deps.write || console.log;
  const questions = deps.ask ? null : consoleQuestions();
  const ask = deps.ask || questions.ask;
  const setupSignals = ['SIGINT', 'SIGTERM', 'SIGBREAK'];
  const stopPreparation = () => {
    for (const child of preparationChildren) killProcessTreeSync(child);
    questions?.close();
    write("Oturum kapandı. Tekrar için TRACE.cmd'ye çift tıklayın.");
    process.exit(130);
  };
  const removeSetupSignals = () => { for (const signal of setupSignals) process.off(signal, stopPreparation); };
  for (const signal of setupSignals) process.on(signal, stopPreparation);
  try {
    write('TRACE v1.8 — Tek pencerede kaynak taraması ve gözlem');
    if (!env.LOCALAPPDATA) return fail('TRACE_CMD_STORAGE_UNAVAILABLE', 'Yerel kullanıcı veri klasörü bulunamadı.', 'Windows kullanıcı oturumunuzu kontrol edin.');
    const statePath = join(env.LOCALAPPDATA, 'TRACE', 'trace-cmd.json');
    let state;
    try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch {}
    if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
    let selectedRoot = options.repo;
    if (!selectedRoot && state.lastRepo) {
      const answer = await ask(`Kod klasörü (Enter = aynı klasör: ${state.lastRepo}; yeni seçim için S): `);
      if (answer === null) return { ok: true, cancelled: true, exitCode: 0 };
      if (!answer.trim()) selectedRoot = state.lastRepo;
      else if (answer.trim().toLowerCase() !== 's') selectedRoot = answer.trim();
    }
    if (!selectedRoot) {
      const picked = await (deps.folderDialog || folderDialog)();
      selectedRoot = picked.fallback ? await ask('Kod klasörünü yazın (iptal için Enter): ') : picked.path;
    }
    if (!selectedRoot?.trim()) { write('Klasör seçilmedi. Oturum iptal edildi.'); return { ok: true, cancelled: true, exitCode: 0 }; }
    let repo;
    try {
      repo = realpathSync(selectedRoot.trim().replace(/^"|"$/g, ''));
      if (!statSync(repo).isDirectory()) throw new Error();
    } catch { return fail('CONF_MAP_PATH_NOT_FOUND', 'Kod klasörü bulunamadı.', 'Geçerli bir kaynak kod klasörü seçin.'); }
    if (inside(repo, packageRoot) || inside(repo, storagePath(join(env.LOCALAPPDATA, 'TRACE'))) || options.outDir && inside(repo, storagePath(resolve(options.outDir)))) {
      return fail('CONF_MAP_OUTPUT_OVERLAP', 'Paket veya çıktı klasörü kod klasorunun içinde.', 'Paketi ve yerel ciktilari müşteri deposunun disina tasiyin.');
    }
    const pointerPath = join(env.LOCALAPPDATA, 'TRACE', 'trace-map', 'current.json');
    const readScan = deps.readScan || readTraceMapScan;
    const current = readScan({ pointerPath, expectedRoots: [repo] });
    if (current.pointer && resolve(current.pointer.repo) === repo) write('Tarama güncel, atlanıyor');
    else {
      write(`Tarama basliyor (${current.reason || 'TRACE_MAP_NOT_READY'})...`);
      if (!await (deps.scan || scanSources)(packageRoot, repo, env)) return fail('TRACE_MAP_SCAN_FAILED', 'Kaynak taraması tamamlanamadı.', 'Yukarıdaki tarama hata kodunu ve KILAVUZ.md dosyasını kontrol edin.');
      const scanned = readScan({ pointerPath, expectedRoots: [repo] });
      if (!scanned.pointer || resolve(scanned.pointer.repo) !== repo) return fail(scanned.reason || 'TRACE_MAP_NOT_READY', 'Tarama doğrulanamadı.', 'Kaynak degisikliklerini tamamlayip TRACE.cmd dosyasını yeniden açın.');
    }
    const found = discoverRunnableProjects(repo);
    if (!found.projects.length) return fail('OBSERVE_NO_RUNNABLE_PROJECT', 'Çalıştırılabilir proje yok (Sdk.Web / OutputType Exe).', 'Web ve API projelerini kapsayan kaynak klasörünü seçin.');
    const key = repo.toLowerCase();
    const selections = state.selections && typeof state.selections === 'object' && !Array.isArray(state.selections) ? state.selections : {};
    const previousPaths = Array.isArray(selections[key]) ? selections[key] : [];
    const previous = previousPaths.map(path => found.projects.find(p => p.path === path));
    const reusable = previous.length > 0 && previous.every(Boolean);
    let selected = found.projects.length === 1 ? found.projects : null;
    if (!selected) {
      found.projects.forEach((p, i) => write(`${i + 1}. ${p.name} (${p.reason})`));
      while (!selected) {
        const answer = await ask(`Projeleri seçin (örnek 1,3)${reusable ? `; Enter = önceki seçim (${previous.map(p => p.name).join(', ')})` : ''}: `);
        if (answer === null) return { ok: true, cancelled: true, exitCode: 0 };
        selected = !answer.trim() && reusable ? previous : parseProjectSelection(answer, found.projects);
        if (!selected) write('Ne oldu: seçim geçersiz. Ne yapmalı: listedeki numaraları virgül ile yazın.');
      }
    }
    selections[key] = selected.map(p => p.path);
    mkdirSync(dirname(statePath), { recursive: true });
    const temp = statePath + `.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ lastRepo: repo, selections }));
    renameSync(temp, statePath);
    let build = false;
    if (selected.some(p => !findPrebuiltOutput(dirname(p.path), p.name))) {
      let answer;
      do { answer = await ask('Hazır derleme yok. Kopyada derleyeyim mi? (E/H) '); }
      while (answer !== null && !/^[eh]$/i.test(answer.trim()));
      build = answer?.trim().toLowerCase() === 'e';
      if (!build) return fail('OBSERVE_BUILD_REQUIRED', 'Hazır derleme yok; kopyada derleme seçilmedi.', 'Uygulamayı kendi geliştirme ortamınızda derleyip TRACE.cmd dosyasını yeniden açın.');
    }
    const used = new Set([14318]);
    const targets = [];
    for (const project of selected) {
      const urls = await chooseProjectUrl(project, used, write);
      write(`${project.name} gözlemle başlatılacak: ${urls}`);
      targets.push({ type: 'project', path: project.path, serviceName: project.name, urls, args: [], env: {} });
    }
    // Prefer a project serving UI (Razor/wwwroot); project names carry no semantics.
    const web = selected.find(p => existsSync(join(dirname(p.path), 'Views')) || existsSync(join(dirname(p.path), 'Pages')) || existsSync(join(dirname(p.path), 'wwwroot'))) || selected[0];
    write('TRACE Browser açılıyor. Uygulamada bir düğmeye tıklayın; sağ panel ve geçmiş güncellenir.');
    questions?.close();
    removeSetupSignals();
    const result = await (deps.observe || runTraceGozlem)({ packageRoot, repo, targets, build, baseEnv: env,
      startUrl: projectStartUrl(web, targets.find(t => t.path === web.path).urls), installSignalHandlers: true, preserveLoopbackHost: true,
      onSignalExit: () => { write("Oturum kapandı. Tekrar için TRACE.cmd'ye çift tıklayın."); process.exit(130); },
      ...(options.outDir ? { outDir: options.outDir } : {}),
      ...(options.selftestClicks ? { selftestClicks: options.selftestClicks } : {}),
      ...(options.screenshotPath ? { screenshotPath: options.screenshotPath } : {}) });
    write("Oturum kapandı. Tekrar için TRACE.cmd'ye çift tıklayın.");
    return result;
  } catch {
    // Do not echo exception text: customer configuration can contain sensitive data.
    return fail('TRACE_CMD_FAILED', 'Oturum başlatılamadı veya durdu.', 'Klasör izinlerini ve paket bütünlüğünü kontrol edin; KILAVUZ.md dosyasına bakin.');
  } finally { removeSetupSignals(); questions?.close(); }
}
async function main() {
  const args = process.argv.slice(2);
  const options = {};
  let invalid = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--selftest-clicks' && args[i + 1]) options.selftestClicks = args[++i];
    else if (args[i] === '--screenshot' && args[i + 1]) options.screenshotPath = args[++i];
    else if (args[i] === '--out' && args[i + 1]) options.outDir = args[++i];
    else if (!args[i].startsWith('--') && !options.repo) options.repo = args[i];
    else invalid = true;
  }
  const result = invalid ? fail('CONF_MAP_ARGUMENTS_INVALID', 'Geçersiz arguman.', 'TRACE.cmd dosyasına çift tıklayın veya TRACE.cmd "Kod klasörü" kullanın.') : await runTraceCmd(options);
  if (!result.ok) console.error(result.message?.includes('Ne oldu') ? result.message : `HATA [${result.code || 'TRACE_CMD_FAILED'}]: Ne oldu: gözlem tamamlanamadı.\nNe yapmalı: KILAVUZ.md §8 hata koduna bakin.`);
  process.exitCode = result.exitCode ?? (result.ok ? 0 : 2);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
