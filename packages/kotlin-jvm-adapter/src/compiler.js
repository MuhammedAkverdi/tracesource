import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { resolve, dirname, join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import { KOTLIN_ERROR_CODES as E, fail } from './errors.js';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}
export function safePath(file, extension) {
  if (typeof file !== 'string' || !file.endsWith(extension) || /[\\:<>"|?*\u0000-\u001f]/u.test(file)
    || file.startsWith('/') || file.split('/').some(p => !p || p === '.' || p === '..'
      || /[ .]$/u.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(p))) fail(E.CONFIG_INVALID);
  return file;
}
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cacheRoot = resolve(packageRoot, '../../node_modules/.cache/trace-kotlin-engine');
const runtimeNames = ['kotlin-compiler.jar', 'kotlin-stdlib.jar', 'kotlin-reflect.jar', 'kotlinx-coroutines-core-jvm.jar', 'annotations-13.0.jar'];
const buildReceipts = new Map();
const decoder = new TextDecoder('utf-8', { fatal: true });
const injectionKeys = ['JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS'];
function rejectJavaInjection() {
  if (injectionKeys.some(key => process.env[key])) fail(E.TOOLCHAIN_INVALID);
}
function invoke(java, args, input = '') {
  rejectJavaInjection();
  const env = { ...process.env };
  for (const key of injectionKeys) delete env[key];
  try { return execFileSync(java, args, { input, env, encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024 }); }
  catch { fail(E.SEMANTIC_REJECTED); }
}

// Options are host-owned tool paths, never persisted in evidence or selected heuristically.
export function createCompiler(options = {}) {
  const { kotlinHome, javaHome } = options;
  if (typeof kotlinHome !== 'string' || typeof javaHome !== 'string'
    || Object.keys(options).some(k => !['kotlinHome', 'javaHome'].includes(k))) fail(E.TOOLCHAIN_INVALID);
  const java = join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  return {
    async snapshot(context) {
      rejectJavaInjection();
      if (context.git?.isClean !== true || !/^[a-f0-9]{40}$/u.test(context.git?.commitHash || '')) fail(E.CONFIG_INVALID);
      const config = context.configuration;
      if (!config || Object.keys(config).some(k => !['sourceFiles', 'classpath', 'jvmTarget'].includes(k))
        || !Array.isArray(config.sourceFiles) || !config.sourceFiles.length
        || !Array.isArray(config.classpath) || !['1.8', '11', '17', '21'].includes(config.jvmTarget)) fail(E.CONFIG_INVALID);
      const names = config.sourceFiles.map(f => safePath(f, '.kt')).sort();
      if (new Set(names.map(f => f.toLowerCase())).size !== names.length) fail(E.CONFIG_INVALID);
      const sources = [];
      for (const file of names) {
        const bytes = await context.readSource(file);
        try { decoder.decode(bytes); } catch { fail(E.CONFIG_INVALID); }
        sources.push({ file, bytes, sha256: sha256(bytes) });
      }
      const classpath = [];
      const seenPaths = new Set();
      const seenHashes = new Set();
      for (const item of config.classpath) {
        if (!item || Object.keys(item).sort().join(',') !== 'file,sha256' || !/^[a-f0-9]{64}$/u.test(item.sha256 || '')) fail(E.CLASSPATH_INVALID);
        const file = safePath(item.file, '.jar');
        const bytes = await context.readSource(file);
        const hash = sha256(bytes);
        if (hash !== item.sha256 || seenPaths.has(file.toLowerCase()) || seenHashes.has(hash)) fail(E.CLASSPATH_INVALID);
        seenPaths.add(file.toLowerCase()); seenHashes.add(hash);
        classpath.push({ file, bytes, sha256: hash });
      }
      classpath.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
      let runtime, jdk, engineBytes;
      try {
        runtime = runtimeNames.map(file => ({ file, path: join(kotlinHome, 'lib', file), sha256: sha256(readFileSync(join(kotlinHome, 'lib', file))) }));
        jdk = ['release', 'lib/modules', `bin/${process.platform === 'win32' ? 'java.exe' : 'java'}`]
          .map(file => ({ file, sha256: sha256(readFileSync(join(javaHome, file))) }));
        engineBytes = readFileSync(join(packageRoot, 'engine/TraceKotlinEngine.kt'));
      } catch { fail(E.TOOLCHAIN_INVALID); }
      const environment = {
        compilerVersion: '2.4.20', jvmTarget: config.jvmTarget,
        compilerRuntime: runtime.map(({ file, sha256 }) => ({ file, sha256 })),
        jdk, engineSourceSha256: sha256(engineBytes),
        classpath: [{ file: 'kotlin-stdlib.jar', sha256: runtime[1].sha256 }, ...classpath.map(({ file, sha256 }) => ({ file, sha256 }))],
        sources: sources.map(({ file, sha256 }) => ({ file, sha256 })),
        commitHash: context.git.commitHash
      };
      return { sources, classpath, runtime, engineBytes, environment, key: sha256(canonicalJson(environment)) };
    },
    compile(snapshot) {
      const verifyToolchain = () => {
        try {
          for (const entry of snapshot.runtime) if (sha256(readFileSync(entry.path)) !== entry.sha256) fail(E.TOOLCHAIN_INVALID);
          for (const entry of snapshot.environment.jdk) if (sha256(readFileSync(join(javaHome, entry.file))) !== entry.sha256) fail(E.TOOLCHAIN_INVALID);
        } catch { fail(E.TOOLCHAIN_INVALID); }
      };
      verifyToolchain();
      mkdirSync(cacheRoot, { recursive: true });
      const buildKey = sha256(canonicalJson({ engine: sha256(snapshot.engineBytes), runtime: snapshot.environment.compilerRuntime, jdk: snapshot.environment.jdk }));
      const engineJar = join(cacheRoot, `${buildKey}.jar`);
      const runtimeClasspath = snapshot.runtime.map(r => r.path).join(delimiter);
      const expected = buildReceipts.get(buildKey);
      // No mtime trust, no caller-supplied binary override, no persistent artifact accepted without a receipt.
      if (!expected || !existsSync(engineJar) || sha256(readFileSync(engineJar)) !== expected) {
        const buildSource = join(cacheRoot, `${buildKey}.kt`);
        writeFileSync(buildSource, snapshot.engineBytes);
        // Explicit class name remains stable when the content-addressed build filename changes.
        invoke(java, ['-cp', runtimeClasspath, 'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler', '-no-stdlib', '-no-reflect',
          '-jvm-target', '21', '-classpath', runtimeClasspath, '-d', engineJar, buildSource]);
        buildReceipts.set(buildKey, sha256(readFileSync(engineJar)));
      }
      const stage = mkdtempSync(join(cacheRoot, 'request-'));
      try {
        const sourceRoot = join(stage, 'sources');
        for (const source of snapshot.sources) {
          const target = join(sourceRoot, source.file);
          mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, source.bytes);
        }
        const cp = [snapshot.runtime[1].path];
        snapshot.classpath.forEach((entry, i) => { const path = join(stage, `${i}.jar`); writeFileSync(path, entry.bytes); cp.push(path); });
        const out = invoke(java, ['-cp', [engineJar, runtimeClasspath].join(delimiter), 'TraceKotlinEngineKt',
          sourceRoot, javaHome, kotlinHome, snapshot.environment.jvmTarget, ...cp], snapshot.sources.map(s => s.file).join('\n') + '\n');
        verifyToolchain();
        if (sha256(readFileSync(engineJar)) !== buildReceipts.get(buildKey)) fail(E.TOOLCHAIN_INVALID);
        const records = out.trim().split(/\r?\n/u).map(line => line.split('\t').map(field => Buffer.from(field, 'base64').toString('utf8')));
        if (records[0]?.[0] !== 'OK' || records[0]?.[1] !== snapshot.environment.compilerVersion) fail(E.SEMANTIC_REJECTED);
        return records.slice(1);
      } finally {
        // stage is created under the fixed package cache; never a caller-controlled deletion path.
        if (dirname(stage) !== cacheRoot) fail(E.CONFIG_INVALID);
        rmSync(stage, { recursive: true, force: true });
      }
    }
  };
}
