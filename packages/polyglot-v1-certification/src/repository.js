import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, lstatSync } from 'node:fs';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { LOCKED_STACK_BASE, canonicalJson, sha256, fail } from './manifest.js';

const installationRoot = fileURLToPath(new URL('../../../', import.meta.url));
const COMPONENTS = Object.freeze([
  ['cross-language-contracts', '@trace/cross-language-contracts', '1.0.0'],
  ['csharp-dotnet-adapter', '@trace/csharp-dotnet-adapter', '1.0.0'],
  ['evidence-model', 'evidence-model', '1.0.0'],
  ['javascript-typescript-adapter', '@trace/javascript-typescript-adapter', '1.0.5'],
  ['kotlin-jvm-adapter', '@trace/kotlin-jvm-adapter', '1.0.0'],
  ['language-adapter-sdk', '@trace/language-adapter-sdk', '1.0.0'],
  ['polyglot-beta', '@trace/polyglot-beta', '1.0.0']
]);
function git(root, args) {
  return execFileSync('git', ['--no-replace-objects', '-C', root, ...args], {
    encoding: null, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}
function containedFile(root, file) {
  const path = resolve(root, file);
  const rel = relative(root, realpathSync(path));
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ||
      !lstatSync(path).isFile()) fail('PROVENANCE');
  return readFileSync(path);
}
function committedSnapshot(root, commit, file) {
  const bytes = containedFile(root, file);
  const committed = git(root, ['show', `${commit}:${file}`]);
  // Git's built-in EOL checkout is authoritative (Windows autocrlf), but
  // custom smudge/clean transformations cannot certify executable source.
  const attributes = git(root, ['check-attr', '-z', 'filter', 'working-tree-encoding', 'ident', '--', file]).toString('utf8').split('\0');
  if ([attributes[2], attributes[5], attributes[8]].some(value => !['unspecified', 'unset'].includes(value))) fail('PROVENANCE');
  const checkout = git(root, ['cat-file', '--filters', `${commit}:${file}`]);
  if (!bytes.equals(committed) && !bytes.equals(checkout)) fail('PROVENANCE');
  return { committed, checkout };
}
function committedFile(root, commit, file) {
  return committedSnapshot(root, commit, file).committed;
}
function inventory(root, prefix) {
  const path = resolve(root, prefix);
  if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) fail('AUTHORITY');
  const result = [];
  for (const entry of readdirSync(resolve(root, prefix), { withFileTypes: true })) {
    const file = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) result.push(...inventory(root, file));
    else if (entry.isFile()) result.push(file);
    else fail('AUTHORITY');
  }
  return result;
}
function publicationInventory(root, prefix, metadata, tree) {
  // Deliberately include every published file, including documentation. Only
  // literal files/directories are supported; npm glob/negation rules are not.
  if (!Array.isArray(metadata.files) || metadata.files.length === 0) fail('AUTHORITY');
  const declarations = ['package.json', ...metadata.files];
  const paths = [];
  for (const declaration of declarations) {
    if (typeof declaration !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/u.test(declaration) ||
        declaration.split('/').some(part => part === '.' || part === '..')) fail('AUTHORITY');
    const file = `${prefix}/${declaration}`;
    const locked = tree.filter(entry => entry.file === file || entry.file.startsWith(`${file}/`));
    if (locked.length === 0 || locked.some(entry => !['100644', '100755'].includes(entry.mode))) fail('AUTHORITY');
    const path = resolve(root, file);
    if (realpathSync(path) !== path) fail('AUTHORITY');
    const stat = lstatSync(path);
    const current = stat.isDirectory() ? inventory(root, file) : stat.isFile() ? [file] : fail('AUTHORITY');
    const expected = locked.map(entry => entry.file).sort();
    if (canonicalJson(current.sort()) !== canonicalJson(expected)) fail('AUTHORITY');
    for (const item of current) {
      if (paths.includes(item)) fail('AUTHORITY'); // Duplicate/overlapping declarations.
      paths.push(item);
    }
  }
  return paths.sort();
}
export function verifyInstalledStack() {
  try {
    const root = realpathSync(installationRoot);
    // SDK's bare import must resolve to this exact verified IR installation.
    const req = createRequire(resolve(root, 'packages/language-adapter-sdk/src/index.js'));
    if (realpathSync(req.resolve('evidence-model')) !== realpathSync(resolve(root, 'packages/evidence-model/src/index.js'))) fail('AUTHORITY');
    const components = COMPONENTS.map(([directory, name, version]) => {
      const prefix = `packages/${directory}`;
      // Parse the exact locked metadata only after verifying installed bytes.
      const metadata = JSON.parse(committedFile(root, LOCKED_STACK_BASE, `${prefix}/package.json`).toString('utf8'));
      if (metadata.name !== name || metadata.version !== version) fail('AUTHORITY');
      const tree = git(root, ['ls-tree', '-rz', LOCKED_STACK_BASE, '--', prefix]).toString('utf8').split('\0').filter(Boolean).map(entry => {
        const match = /^(\d{6}) blob [a-f0-9]{40}\t(.+)$/u.exec(entry);
        if (!match) fail('AUTHORITY');
        return { mode: match[1], file: match[2] };
      });
      const paths = publicationInventory(root, prefix, metadata, tree);
      const content = paths.map(file => {
        const bytes = committedFile(root, LOCKED_STACK_BASE, file);
        return { file, sha256: sha256(bytes) };
      });
      return { name, version, content, contentSha256: sha256(canonicalJson(content)) };
    });
    return { lockedBase: LOCKED_STACK_BASE, components, stackSha256: sha256(canonicalJson(components)) };
  } catch { fail('AUTHORITY'); }
}
export function openRepository(repositoryPath, expectedCommit, manifest) {
  try {
    if (typeof repositoryPath !== 'string' || !repositoryPath.trim()) fail('PROVENANCE');
    const root = realpathSync(repositoryPath);
    const top = realpathSync(git(root, ['rev-parse', '--show-toplevel']).toString('utf8').trim());
    if (top !== root) fail('PROVENANCE');
    const inspect = () => {
      const commitHash = git(root, ['rev-parse', 'HEAD']).toString('utf8').trim();
      const treeHash = git(root, ['rev-parse', 'HEAD^{tree}']).toString('utf8').trim();
      if (commitHash !== expectedCommit || !/^[a-f0-9]{40}$/u.test(treeHash) ||
          git(root, ['status', '--porcelain=v1', '--untracked-files=all']).length !== 0) fail('PROVENANCE');
      return { commitHash, treeHash };
    };
    const identity = inspect();
    const allowed = new Set(manifest.targets.flatMap(target => [
      ...target.sourceFiles, ...(target.configuration?.classpath || []).map(entry => entry.file)
    ]).concat(manifest.contracts.map(contract => contract.contractFile)));
    const bodies = [];
    // Git blobs/checkouts are cached only within this operation's exact commit.
    // Every semantic read still obtains and compares current filesystem bytes;
    // final recheck discards the cache and obtains Git authority again.
    const snapshots = new Map();
    const readSource = async file => {
      try {
        if (!allowed.has(file)) fail('PROVENANCE');
        // Reject Git symlinks/submodules as well as host symlink escapes.
        if (!snapshots.has(file)) {
          const entry = git(root, ['ls-tree', expectedCommit, '--', file]).toString('utf8');
          if (!/^100644 blob [a-f0-9]{40}\t/u.test(entry) && !/^100755 blob [a-f0-9]{40}\t/u.test(entry)) fail('PROVENANCE');
          const snapshot = committedSnapshot(root, expectedCommit, file);
          snapshots.set(file, snapshot);
          bodies.push(snapshot.committed);
        }
        const snapshot = snapshots.get(file);
        const current = containedFile(root, file);
        if (!current.equals(snapshot.committed) && !current.equals(snapshot.checkout)) fail('PROVENANCE');
        return Buffer.from(snapshot.committed);
      } catch { fail('PROVENANCE'); }
    };
    return { identity, bodies, readSource, async recheck() {
      if (canonicalJson(inspect()) !== canonicalJson(identity)) fail('PROVENANCE');
      snapshots.clear();
      for (const file of allowed) await readSource(file);
      if (canonicalJson(inspect()) !== canonicalJson(identity)) fail('PROVENANCE');
    } };
  } catch { fail('PROVENANCE'); }
}
