import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync
} from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import publicCodes from '../trace-map-public-codes.js';

// Genel (projeye ozel olmayan) gozlem yardimcilari: .sln secimi, yerel adres dogrulama,
// OZET allowlist, musteri repo parmak izi, hazir derleme bulma, cocuk surec kaydi.

export const OBSERVE_PRODUCT_ERROR_CODES = Object.freeze({
  NO_RUNNABLE_PROJECT: 'OBSERVE_NO_RUNNABLE_PROJECT',
  PROJECT_SELECTION_REQUIRED: 'OBSERVE_PROJECT_SELECTION_REQUIRED',
  BUILD_REQUIRED: 'OBSERVE_BUILD_REQUIRED',
  BUILD_FAILED: 'OBSERVE_BUILD_FAILED',
  URLS_NOT_LOOPBACK: 'OBSERVE_URLS_NOT_LOOPBACK',
  NO_CLICKS_FILE: 'OBSERVE_CLICKS_FILE_INVALID'
});

export const OBSERVE_GUIDE_POINTER = 'KILAVUZ.md §8 (Gözlem Modu)';

// ---------------------------------------------------------------------------------------------
// .sln / .csproj kesfi
// ---------------------------------------------------------------------------------------------

export function parseSolutionProjects(slnPath) {
  const full = resolve(slnPath);
  const dir = dirname(full);
  const text = readFileSync(full, 'utf8');
  const out = [];
  const seen = new Set();
  for (const m of text.matchAll(/^\s*Project\("\{[^}]+\}"\)\s*=\s*"[^"]*"\s*,\s*"([^"]+\.csproj)"/gim)) {
    const p = resolve(dir, m[1].replace(/[\\/]/g, sep));
    const key = p.toLowerCase();
    if (seen.has(key) || !existsSync(p)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

export function classifyProject(csprojPath) {
  const full = resolve(csprojPath);
  const xml = readFileSync(full, 'utf8');
  const dir = dirname(full);
  const name = basename(full).replace(/\.csproj$/i, '');
  const sdk = /<Project\b[^>]*\bSdk\s*=\s*"([^"]+)"/i.exec(xml)?.[1] || '';
  const outputType = (/<OutputType>\s*([^<\s]+)\s*<\/OutputType>/i.exec(xml)?.[1] || '').toLowerCase();
  const tfm = (/<TargetFrameworks?>\s*([^<]+?)\s*<\/TargetFrameworks?>/i.exec(xml)?.[1] || '').split(';')[0].trim();
  const isTest = /<IsTestProject>\s*true\s*<\/IsTestProject>/i.test(xml) ||
    /Microsoft\.NET\.Test\.Sdk/i.test(xml) ||
    /<PackageReference[^>]+Include="(?:xunit|nunit|MSTest\.TestFramework)/i.test(xml);
  const launchSettings = join(dir, 'Properties', 'launchSettings.json');
  const hasLaunchSettings = existsSync(launchSettings);
  const isWebSdk = /^Microsoft\.NET\.Sdk\.Web$/i.test(sdk) || /Microsoft\.NET\.Sdk\.Web/i.test(xml);
  const isExe = outputType === 'exe' || outputType === 'winexe';
  const isNetFx = /^(?:net4\d*|v4\.\d+)/i.test(tfm);

  let runnable = false;
  let kind = 'library';
  let reason = 'OutputType Exe veya Sdk.Web değil';
  if (isTest) {
    reason = 'test projesi';
  } else if (isWebSdk) {
    runnable = true;
    kind = 'web';
    reason = 'Sdk.Web';
  } else if (isExe && hasLaunchSettings) {
    runnable = true;
    kind = 'web';
    reason = 'OutputType Exe + launchSettings.json';
  } else if (isExe) {
    runnable = true;
    kind = 'exe';
    reason = 'OutputType Exe';
  }
  return { path: full, name, sdk, outputType, tfm, isTest, hasLaunchSettings, runnable, kind, reason, isNetFx };
}

export function discoverRunnableProjects(input) {
  const full = resolve(input);
  if (!existsSync(full)) return { ok: false, reason: 'YOK', projects: [], all: [] };
  let csprojs = [];
  if (statSync(full).isDirectory()) {
    const slns = readdirSync(full).filter(f => /\.sln$/i.test(f));
    if (slns.length >= 1) {
      csprojs = parseSolutionProjects(join(full, slns[0]));
    } else {
      csprojs = readdirSync(full).filter(f => /\.csproj$/i.test(f)).map(f => join(full, f));
      if (csprojs.length === 0) csprojs = walkForCsproj(full, 4);
    }
  } else if (/\.sln$/i.test(full)) {
    csprojs = parseSolutionProjects(full);
  } else if (/\.csproj$/i.test(full)) {
    csprojs = [full];
  }
  const all = csprojs.map(classifyProject);
  return { ok: true, projects: all.filter(p => p.runnable), all };
}

function walkForCsproj(root, depth) {
  const found = [];
  const skip = /^(?:bin|obj|node_modules|\.git|\.vs|packages)$/i;
  const walk = (dir, d) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isFile() && /\.csproj$/i.test(e.name)) found.push(join(dir, e.name));
      else if (e.isDirectory() && d > 0 && !skip.test(e.name)) walk(join(dir, e.name), d - 1);
    }
  };
  walk(root, depth);
  return found;
}

/**
 * --project girdisini calistirilabilir hedef listesine cevirir.
 * Tek calistirilabilir proje -> otomatik; birden cok -> secim gerekir; sifir -> anlasilir hata.
 */
export function resolveProjectInput(input, { select = [] } = {}) {
  const disc = discoverRunnableProjects(input);
  if (!disc.ok) {
    return {
      ok: false,
      code: OBSERVE_PRODUCT_ERROR_CODES.NO_RUNNABLE_PROJECT,
      message: `Proje/cozum bulunamadı: ${resolve(input)}`
    };
  }
  const direct = /\.csproj$/i.test(input);
  if (direct) {
    return { ok: true, targets: disc.all.map(p => p.path), discovered: disc };
  }
  if (disc.projects.length === 0) {
    return {
      ok: false,
      code: OBSERVE_PRODUCT_ERROR_CODES.NO_RUNNABLE_PROJECT,
      message:
        `"${basename(input)}" içinde çalıştırılabilir (Sdk.Web / OutputType Exe) proje bulunamadı. ` +
        `Bulunan ${disc.all.length} proje: ${disc.all.map(p => `${p.name} (${p.reason})`).join(', ') || 'yok'}.`,
      discovered: disc
    };
  }
  if (select.length > 0) {
    const wanted = select.map(s => s.toLowerCase());
    const picked = disc.projects.filter(p =>
      wanted.includes(p.name.toLowerCase()) || wanted.includes(basename(p.path).toLowerCase()));
    if (picked.length === 0) {
      return {
        ok: false,
        code: OBSERVE_PRODUCT_ERROR_CODES.NO_RUNNABLE_PROJECT,
        message: `Seçilen proje bulunamadı (${select.join(', ')}). Çalıştırılabilir projeler: ${disc.projects.map(p => p.name).join(', ')}.`,
        discovered: disc
      };
    }
    return { ok: true, targets: picked.map(p => p.path), discovered: disc };
  }
  if (disc.projects.length === 1) {
    return { ok: true, targets: [disc.projects[0].path], discovered: disc };
  }
  return {
    ok: false,
    code: OBSERVE_PRODUCT_ERROR_CODES.PROJECT_SELECTION_REQUIRED,
    message:
      `"${basename(input)}" içinde birden çok çalıştırılabilir proje var; hangisini gözlemlemek istediğinizi seçin. ` +
      `Çalıştırılabilir projeler: ${disc.projects.map(p => `${p.name} [${p.kind}] (${relative(dirname(resolve(input)), p.path)})`).join('; ')}. ` +
      `Seçmek için her proje için: --project ${resolve(input) === input ? '' : ''}<dosya.csproj> (birden çok proje için tekrarlayin).`,
    discovered: disc
  };
}

// ---------------------------------------------------------------------------------------------
// Hazir derleme
// ---------------------------------------------------------------------------------------------

function tfmRank(tfm) {
  const m = /^net(\d+)(?:\.(\d+))?/i.exec(tfm);
  if (!m) return -1;
  const major = Number(m[1]);
  return major >= 5 ? major * 10 + Number(m[2] || 0) : 0; // net5.0+ ; netcoreapp / netfx eski
}

/** bin\<Config>\<herhangi TFM>\<App>.dll arar (Release once, sonra Debug, sonra diger). */
export function findPrebuiltOutput(projectDir, appName) {
  const binRoot = join(projectDir, 'bin');
  if (!existsSync(binRoot)) return null;
  const configs = readdirSync(binRoot, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name);
  configs.sort((a, b) => (a === 'Release' ? -1 : b === 'Release' ? 1 : a === 'Debug' ? -1 : b === 'Debug' ? 1 : a.localeCompare(b)));
  const hits = [];
  const visit = (dir, depth) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const dll = entries.find(e => e.isFile() && e.name.toLowerCase() === `${appName}.dll`.toLowerCase());
    if (dll && entries.some(e => e.isFile() && /\.runtimeconfig\.json$/i.test(e.name))) {
      hits.push({ binDir: dir, dllPath: join(dir, dll.name) });
      return;
    }
    if (depth > 0) {
      for (const e of entries) if (e.isDirectory()) visit(join(dir, e.name), depth - 1);
    }
  };
  for (const cfg of configs) {
    const found = [];
    const before = hits.length;
    visit(join(binRoot, cfg), 2);
    for (const h of hits.slice(before)) found.push(h);
    if (found.length > 0) {
      const ranked = found
        .map(h => ({ ...h, config: cfg, tfm: basename(h.binDir) }))
        .sort((a, b) => tfmRank(b.tfm) - tfmRank(a.tfm));
      return ranked[0];
    }
  }
  return null;
}

export function readRuntimeConfigTfm(dllPath) {
  const rc = dllPath.replace(/\.dll$/i, '.runtimeconfig.json');
  try {
    const cfg = JSON.parse(readFileSync(rc, 'utf8'));
    const fw = cfg?.runtimeOptions?.framework || cfg?.runtimeOptions?.frameworks?.[0] || null;
    return { name: fw?.name || null, version: fw?.version || null };
  } catch {
    return { name: null, version: null };
  }
}

export function formatBuildRequiredMessage({ projectName, projectDir }) {
  return (
    `HATA [${OBSERVE_PRODUCT_ERROR_CODES.BUILD_REQUIRED}]: ` +
    `Ne oldu: "${projectName}" için hazır derleme bulunamadı (${join(projectDir, 'bin', '<Config>', '<TFM>')} boş). ` +
    `TRACE_GOZLEM müşteri deposuna dosya yazmaz ve varsayılan olarak derleme yapmaz. ` +
    `Ne yapmalı: Uygulamayı bir kez Visual Studio'da derleyin (Build > Build Solution) ya da --exe/--dll ile derlenmiş uygulamayı verin. ` +
    `Kaynak koddan kopya üzerinde derlemek için --build ekleyin (derleme çıktısı yalnız TRACE çıktı klasörüne yazılır, NuGet erisimi gerekebilir). ` +
    `Ayrıntı: ${OBSERVE_GUIDE_POINTER}.`
  );
}

const COPY_SKIP = /^(?:bin|obj|node_modules|\.git|\.vs|\.idea|packages|TestResults)$/i;

/**
 * Kaynak agacini cikti klasorune KOPYALAR (bin/obj/.git haric) ve kopyada derler.
 * Musteri deposuna tek bayt yazilmaz.
 */
export function buildInCopy({ csprojPath, rootDir, outRoot, env, maxCopyBytes = 600 * 1024 * 1024 }) {
  const root = resolve(rootDir);
  const srcCopy = join(outRoot, 'src-copy');
  let bytes = 0;
  const filter = src => {
    const name = basename(src);
    if (src === root) return true;
    if (COPY_SKIP.test(name)) return false;
    try {
      const st = statSync(src);
      if (st.isFile()) {
        bytes += st.size;
        if (bytes > maxCopyBytes) throw new Error('OBSERVE_BUILD_COPY_TOO_LARGE');
      }
    } catch (e) {
      if (e.message === 'OBSERVE_BUILD_COPY_TOO_LARGE') throw e;
      return false;
    }
    return true;
  };
  mkdirSync(srcCopy, { recursive: true });
  cpSync(root, srcCopy, { recursive: true, filter });
  const rel = relative(root, resolve(csprojPath));
  const copiedProj = join(srcCopy, rel);
  const binDir = join(outRoot, 'bin');
  mkdirSync(binDir, { recursive: true });
  try {
    execFileSync('dotnet', ['build', copiedProj, '-c', 'Release', '-o', binDir, '-v', 'quiet', '--nologo'], {
      cwd: srcCopy,
      env,
      stdio: 'pipe',
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024
    });
  } catch (err) {
    const tail = String(err.stdout || err.message || '').split(/\r?\n/).filter(Boolean).slice(-6).join(' | ');
    const e = new Error(
      `HATA [${OBSERVE_PRODUCT_ERROR_CODES.BUILD_FAILED}]: Ne oldu: kopya üzerinde dotnet build başarısız (${tail.slice(0, 600)}). ` +
      `Ne yapmalı: Uygulamayı Visual Studio'da derleyip tekrar deneyin ya da --exe/--dll verin. Ayrıntı: ${OBSERVE_GUIDE_POINTER}.`
    );
    e.code = OBSERVE_PRODUCT_ERROR_CODES.BUILD_FAILED;
    throw e;
  }
  return { binDir, srcCopy, copiedProj, contentRoot: dirname(copiedProj) };
}

// ---------------------------------------------------------------------------------------------
// Yerel adres kurali (--urls)
// ---------------------------------------------------------------------------------------------

export function validateLoopbackUrls(urlsInput) {
  const raw = String(urlsInput ?? '').trim();
  if (!raw) return { ok: false, reason: 'bos' };
  const parts = raw.split(/[;,]/).map(s => s.trim()).filter(Boolean);
  const normalized = [];
  for (const part of parts) {
    if (!/^https?:\/\//i.test(part)) return { ok: false, reason: `sema yok: ${part}` };
    // new URL('http://+:5000') / '*' / '0.0.0.0' gibi joker adresleri ham metinde yakala
    const hostRaw = /^https?:\/\/(\[[^\]]*\]|[^/:?#]*)/i.exec(part)?.[1] ?? '';
    if (!/^(?:127\.0\.0\.1|localhost)$/i.test(hostRaw)) {
      return { ok: false, reason: `yerel olmayan adres: ${part}` };
    }
    let parsed;
    try { parsed = new URL(part); } catch { return { ok: false, reason: `geçersiz adres: ${part}` }; }
    if (parsed.username || parsed.password) return { ok: false, reason: `kimlik bilgisi iceren adres: ${part}` };
    const port = parsed.port ? parsed.port : (parsed.protocol === 'https:' ? '443' : '80');
    normalized.push(`${parsed.protocol}//127.0.0.1:${port}`);
  }
  return { ok: true, urls: normalized.join(';'), first: normalized[0] };
}

export function formatUrlsRejectedMessage(urls, reason) {
  return (
    `HATA [${OBSERVE_PRODUCT_ERROR_CODES.URLS_NOT_LOOPBACK}]: ` +
    `Ne oldu: --urls "${urls}" reddedildi (${reason}). Gözlem yalnız bu bilgisayardan erisilebilir uygulama adresi kabul eder. ` +
    `Ne yapmalı: --urls http://127.0.0.1:<port> veya http://localhost:<port> kullanın (0.0.0.0, +, *, dış IP veya ana bilgisayar adı kabul edilmez). ` +
    `Ayrıntı: ${OBSERVE_GUIDE_POINTER}.`
  );
}

/** Port bos degilse genel kuralla sonraki bos portu secer (proje sabiti yok). */
export function pickFreePortCandidates(start = 5080, count = 40) {
  return Array.from({ length: count }, (_, i) => start + i);
}

// ---------------------------------------------------------------------------------------------
// OZET gizlilik: ALLOWLIST
// ---------------------------------------------------------------------------------------------

const OZET_KIND_KEYS = new Set(['UI', 'VIEW_COMPONENT', 'TAG_HELPER', 'FORM', 'HANDLER', 'ACTION', 'ENDPOINT', 'WEB_ACTION', 'REFIT',
  'HTTP_CLIENT', 'API_ACTION', 'EXTERNAL_SERVICE', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE', 'UNRESOLVED']);
const OZET_DERIVED_CODES = new Set(['API_CALL', 'REFIT_CALL', 'CALL_SITE_LINE', 'COMPOSITION_DEPTH', 'OTHER_REASON']);

const OZET_FIXED_LINES = [
  /^(?:ADAY_SAYISI|GUVEN_GE_090_SAYISI|PAGE_UNKNOWN)=\d+$/,
  /^GUVEN_GE_090_ORANI=\d+(?:\.\d+)?$/,
  /^(?:CONFIRMED|WRONG_CONFIRMED)=0$/,
  /^SURE_MS=\d+$/,
  /^MOTOR_SHA=[a-f0-9]{40}$/
];

function ozetKeyedLineAllowed(line) {
  const m = /^(TAVAN|HALKA|UYARI)_([A-Z][A-Z0-9_]*)=\d+$/.exec(line);
  if (!m) return false;
  if (m[1] === 'HALKA') return OZET_KIND_KEYS.has(m[2]);
  return publicCodes.has(m[2]) || OZET_DERIVED_CODES.has(m[2]);
}

/** OZET yalniz sayac / ANAHTAR=sayi / hex satirlarindan olusabilir; anahtarlar motorun halka/kod sozlugunden olmak ZORUNDA. */
export function assertOzetAllowlist(ozetText) {
  const lines = String(ozetText ?? '').split(/\r?\n/).filter(l => l.length > 0);
  if (lines.length === 0) throw new Error('PRIVACY_VIOLATION_OZET: TRACE-MAP-OZET.txt boş');
  for (const line of lines) {
    if (!OZET_FIXED_LINES.some(re => re.test(line)) && !ozetKeyedLineAllowed(line)) {
      throw new Error(`PRIVACY_VIOLATION_OZET: TRACE-MAP-OZET.txt izin listesi disi satır (${line.length} karakter, ilk 12: ${JSON.stringify(line.slice(0, 12))})`);
    }
  }
  return true;
}

// ---------------------------------------------------------------------------------------------
// Musteri deposu parmak izi (sifir yazma kaniti)
// ---------------------------------------------------------------------------------------------

export function snapshotTree(rootDir, { skipDirs = [] } = {}) {
  const root = resolve(rootDir);
  const skip = new Set(skipDirs.map(d => resolve(d).toLowerCase()));
  const files = [];
  const walk = dir => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (skip.has(p.toLowerCase())) continue;
      if (e.isDirectory()) {
        files.push({ path: relative(root, p).replace(/\\/g, '/') + '/', dir: true });
        walk(p);
      } else if (e.isFile()) {
        const st = statSync(p);
        files.push({
          path: relative(root, p).replace(/\\/g, '/'),
          size: st.size,
          mtimeMs: Math.round(st.mtimeMs),
          sha: createHash('sha256').update(readFileSync(p)).digest('hex')
        });
      }
    }
  };
  walk(root);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const digest = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  return { fileCount: files.filter(f => !f.dir).length, dirCount: files.filter(f => f.dir).length, digest, files };
}

export function diffSnapshots(before, after) {
  const b = new Map(before.files.map(f => [f.path, f]));
  const a = new Map(after.files.map(f => [f.path, f]));
  const added = [...a.keys()].filter(k => !b.has(k));
  const removed = [...b.keys()].filter(k => !a.has(k));
  const changed = [...a.keys()].filter(k => b.has(k) && JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k)));
  return { added, removed, changed, same: added.length + removed.length + changed.length === 0 };
}

// ---------------------------------------------------------------------------------------------
// Cikti klasoru
// ---------------------------------------------------------------------------------------------

export function defaultObserveOutDir(env = process.env) {
  const base = env.LOCALAPPDATA || (env.USERPROFILE ? join(env.USERPROFILE, 'AppData', 'Local') : null);
  if (base) return join(base, 'TRACE', 'observe');
  return join(process.cwd(), 'trace-observe-out');
}

// ---------------------------------------------------------------------------------------------
// Cocuk surec kaydi + kapatma
// ---------------------------------------------------------------------------------------------

export function killProcessTreeSync(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(proc.pid)], { stdio: 'ignore', windowsHide: true });
    }
  } catch {}
  try { proc.kill(); } catch {}
}

export function spawnFireAndForgetKill(pid) {
  try {
    if (process.platform === 'win32' && pid) {
      spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true, detached: true }).unref();
    }
  } catch {}
}

export function isLoopbackOnlyHost(host) {
  return /^(?:127\.0\.0\.1|localhost)$/i.test(String(host || ''));
}

export function extnameLower(p) {
  return extname(p).toLowerCase();
}
