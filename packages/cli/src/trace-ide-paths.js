import { realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute, sep, dirname } from 'node:path';

const outside = () => { throw new Error('TRACE_IDE_PATH_OUTSIDE_REPO'); };
const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};

// Check the nearest existing ancestor too: a missing file below an escaping
// junction must not become an apparently safe, merely unindexed query.
export function ideSourcePath(root, file) {
  if (typeof file !== 'string' || !file || file.includes('\0')) outside();
  if (/^[\\/]{2}/.test(file) || file.split(/[\\/]/).includes('..')) outside();
  const full = resolve(root, file);
  if (!inside(root, full)) outside();
  const rel = relative(root, full).split(sep).join('/');
  if (!rel || rel.includes(':')) outside();
  let ancestor = full;
  for (;;) {
    try {
      if (!inside(root, realpathSync(ancestor))) outside();
      break;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) outside();
      const parent = dirname(ancestor);
      if (parent === ancestor || !inside(root, parent)) outside();
      ancestor = parent;
    }
  }
  return rel;
}
