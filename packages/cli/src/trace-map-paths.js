import { existsSync, lstatSync, realpathSync, readdirSync, mkdirSync, openSync, closeSync, unlinkSync, rmdirSync } from 'node:fs';
import { resolve, relative, isAbsolute, dirname, sep, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === '' || rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};
export function sourceRoot(repo) {
  if (!repo) throw new Error('TRACE_MAP_ARGUMENTS_INVALID');
  const root = resolve(repo);
  if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) throw new Error('TRACE_MAP_SOURCE_INVALID');
  return realpathSync(root);
}
export function verifyOutputWritable(dir) {
  let existingAncestor = dir;
  const missingDirs = [];
  while (!existsSync(existingAncestor)) {
    missingDirs.push(existingAncestor);
    const parent = dirname(existingAncestor);
    if (parent === existingAncestor) break;
    existingAncestor = parent;
  }
  if (existsSync(existingAncestor)) {
    const st = lstatSync(existingAncestor);
    if ((st.mode & 0o222) === 0 && !existsSync(join(existingAncestor, 'desktop.ini'))) {
      throw Object.assign(new Error('CONF_MAP_ACCESS_DENIED'), { code: 'EACCES' });
    }
  }
  const createdDirs = [];
  const probe = join(dir, '.trace-write-probe-' + randomUUID());
  try {
    for (let i = missingDirs.length - 1; i >= 0; i--) {
      mkdirSync(missingDirs[i]);
      createdDirs.push(missingDirs[i]);
    }
    const fd = openSync(probe, 'wx');
    closeSync(fd);
    unlinkSync(probe);
  } catch (err) {
    for (let i = createdDirs.length - 1; i >= 0; i--) {
      try { rmdirSync(createdDirs[i]); } catch {}
    }
    throw Object.assign(new Error('CONF_MAP_ACCESS_DENIED'), { code: err?.code || 'EACCES' });
  }
  for (let i = createdDirs.length - 1; i >= 0; i--) {
    try { rmdirSync(createdDirs[i]); } catch {}
  }
}
// Check every existing ancestor and verify write access before discovery starts.
export function externalOutput(root, target, directory = false) {
  const out = resolve(target);
  if (inside(root, out) || inside(out, root)) throw new Error('TRACE_MAP_OUTPUT_OVERLAP');
  for (let at = out;; at = dirname(at)) {
    if (existsSync(at)) {
      if (lstatSync(at).isSymbolicLink() || resolve(realpathSync(at)).toLowerCase() !== at.toLowerCase()) throw new Error('TRACE_MAP_OUTPUT_ESCAPE');
    }
    if (dirname(at) === at) break;
  }
  if (existsSync(out) && (!directory || !lstatSync(out).isDirectory() || readdirSync(out).length)) throw new Error('TRACE_MAP_OUTPUT_EXISTS');
  verifyOutputWritable(directory ? out : dirname(out));
  return out;
}
