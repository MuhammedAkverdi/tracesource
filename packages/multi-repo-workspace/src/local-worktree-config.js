import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { exactKeys, HEX_40, safeRelativePath, deepFreeze } from './canonical.js';
import { fail } from './errors.js';

// Separate pilot contract; the historical clean-commit workspace contract stays intact.
export function validateLocalWorkspaceConfig(config) {
  exactKeys(config, new Set(['version', 'repositories', 'contracts']));
  if (config.version !== 1 || !Array.isArray(config.repositories) || !config.repositories.length ||
      (config.contracts !== undefined && !Array.isArray(config.contracts))) fail('PILOT_INVALID_CONFIG', 'At least one local repository is required.');
  const ids = new Set(), contractIds = new Set();
  const repositories = config.repositories.map(repository => {
    exactKeys(repository, new Set(['repoId', 'role', 'root', 'expectedCommit', 'languages']));
    if (!/^[a-z][a-z0-9-]{0,31}$/u.test(repository.repoId || '') || ids.has(repository.repoId) ||
        !['frontend', 'client', 'api', 'data', 'shared'].includes(repository.role) ||
        typeof repository.root !== 'string' || !isAbsolute(repository.root) ||
        (repository.expectedCommit !== null && !HEX_40.test(repository.expectedCommit || '')) ||
        !Array.isArray(repository.languages) || !repository.languages.length ||
        new Set(repository.languages).size !== repository.languages.length ||
        repository.languages.some(item => !['csharp', 'javascript', 'typescript'].includes(item))) fail('PILOT_INVALID_CONFIG', 'Invalid local repository selection.');
    ids.add(repository.repoId);
    return { ...repository, languages: [...repository.languages].sort((a, b) => a.localeCompare(b, 'en')) };
  }).sort((a, b) => a.repoId.localeCompare(b.repoId, 'en'));
  const contracts = (config.contracts || []).map(contract => {
    exactKeys(contract, new Set(['contractId', 'repoId', 'file', 'sha256']));
    if (!/^[a-zA-Z0-9._-]{1,64}$/u.test(contract.contractId || '') || contractIds.has(contract.contractId) || !ids.has(contract.repoId)) fail('PILOT_INVALID_CONFIG', 'Invalid local contract selection.');
    safeRelativePath(contract.file); contractIds.add(contract.contractId);
    return { ...contract };
  }).sort((a, b) => a.contractId.localeCompare(b.contractId, 'en'));
  return deepFreeze({ version: 1, repositories, contracts });
}

export function loadLocalWorkspaceConfig(file) {
  let config;
  try { config = JSON.parse(readFileSync(file, 'utf8')); } catch { fail('PILOT_INVALID_CONFIG', 'Invalid local workspace JSON.'); }
  return validateLocalWorkspaceConfig(config);
}
