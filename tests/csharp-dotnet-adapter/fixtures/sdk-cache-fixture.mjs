import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const referenceFiles = ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll', 'Newtonsoft.Json.dll'];
export function cacheFixture() {
  const root = mkdtempSync(join(tmpdir(), 'trace-cache-test-'));
  const source = join(root, 'CacheEngine.cs');
  writeFileSync(source, 'class CacheEngine {}');
  for (const file of referenceFiles) writeFileSync(join(root, file), file);
  return { root, source, toolchain: { command: 'fake-dotnet', sdkVersion: '10.0.302', targetFramework: 'net10.0',
    referencePackVersion: '10.0.0', codeAnalysis: join(root, referenceFiles[0]),
    codeAnalysisCsharp: join(root, referenceFiles[1]), newtonsoftJson: join(root, referenceFiles[2]) } };
}
export function fakeCacheBuild(calls = [], marker) {
  return (_command, args, options) => {
    calls.push(args[0]);
    if (args[0] !== 'build') return '';
    if (marker) {
      appendFileSync(marker, 'build\n');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
    const output = join(options.cwd, 'bin', 'Release', 'net10.0');
    mkdirSync(join(output, 'tr'), { recursive: true });
    for (const file of ['CacheEngine' + (process.platform === 'win32' ? '.exe' : ''), 'CacheEngine.dll',
      ...referenceFiles, 'Transitive.dll', 'tr/CacheEngine.resources.dll']) writeFileSync(join(output, file), 'valid-' + file);
    writeFileSync(join(output, 'CacheEngine.deps.json'), JSON.stringify({ targets: { net10: {
      'CacheEngine/1': { runtime: Object.fromEntries(['CacheEngine.dll', ...referenceFiles, 'Transitive.dll'].map(f => [f, {}])),
        resources: { 'tr/CacheEngine.resources.dll': { locale: 'tr' } } }
    } } }));
    writeFileSync(join(output, 'CacheEngine.runtimeconfig.json'), JSON.stringify({ runtimeOptions: { tfm: 'net10.0' } }));
    return '';
  };
}
