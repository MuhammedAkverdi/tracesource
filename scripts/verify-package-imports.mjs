// Node's own ESM linker checks names, star exports, cycles and syntax. Modules
// are linked but NEVER evaluated, so CLI entry points cannot start a run.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SourceTextModule, SyntheticModule } from 'node:vm';

export async function verifyPackageImports(directory, sharedRoot = null) {
  const root = realpathSync(directory), shared = sharedRoot ? realpathSync(sharedRoot) : null;
  const modules = new Map(), builtins = new Map();
  function local(file) {
    const path = realpathSync(file), rel = relative(root, path);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      if (!shared) throw new Error('CONF_MAP_PACKAGE_IMPORT_ESCAPE');
      const sharedRel = relative(shared, path);
      if (sharedRel.startsWith('..') || isAbsolute(sharedRel) || !/^(?:packages|node_modules)[\\/]/u.test(sharedRel)) {
        throw new Error('CONF_MAP_PACKAGE_IMPORT_ESCAPE');
      }
    }
    if (!modules.has(path)) modules.set(path, new SourceTextModule(readFileSync(path, 'utf8'), { identifier: pathToFileURL(path).href }));
    return modules.get(path);
  }
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(?:js|mjs)$/.test(entry.name)) local(path);
    }
  }
  walk(root);
  async function linker(specifier, parent) {
    if (isBuiltin(specifier)) {
      if (!builtins.has(specifier)) {
        const namespace = await import(specifier);
        builtins.set(specifier, new SyntheticModule(Object.keys(namespace), function () {}));
      }
      return builtins.get(specifier);
    }
    const parentPath = fileURLToPath(parent.identifier);
    let file;
    if (specifier.startsWith('.')) {
      file = resolve(dirname(parentPath), specifier);
      const sharedMatch = /^((?:\.\.\/){4,})(packages\/.+)$/u.exec(specifier);
      if (shared && !existsSync(file) && sharedMatch) {
        file = resolve(shared, sharedMatch[2]);
      }
    } else {
      file = createRequire(parent.identifier).resolve(specifier);
    }
    return local(file);
  }
  for (const module of modules.values()) if (module.status === 'unlinked') await module.link(linker);
  const backend = 'packages/csharp-dotnet-adapter/src/';
  const source = modules.get(join(root, backend, 'dotnet-sdk-source.js'));
  let backendExports = [];
  if (source) {
    backendExports = Object.getOwnPropertyNames(modules.get(join(root, backend, 'dotnet-sdk-backend.js')).namespace).sort();
    if (Object.getOwnPropertyNames(source.namespace).some(name => !backendExports.includes(name)))
      throw new Error('CONF_MAP_PACKAGE_BACKEND_EXPORT_MISSING');
  }
  return { modules: modules.size, backendExports };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if ((args.length !== 2 && args.length !== 4) || args[0] !== '--root' || !existsSync(args[1])) throw Error();
    const sharedRoot = args.length === 4 && args[2] === '--shared-root' && existsSync(args[3]) ? args[3] : null;
    if (args.length === 4 && !sharedRoot) throw Error();
    console.log(JSON.stringify(await verifyPackageImports(args[1], sharedRoot)));
  } catch {
    console.error('CONF_MAP_PACKAGE_IMPORT_INVALID');
    process.exitCode = 1;
  }
}
