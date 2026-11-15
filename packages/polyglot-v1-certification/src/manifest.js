import {
  canonicalJson, sha256, deepFreeze, safeRelativePath, scanForSecrets,
  assertNoHostPaths
} from '../../cross-language-contracts/src/manifest.js';
import {
  SUPPORTED_POLYGLOT_LANGUAGES, EXPECTED_ADAPTERS, EXPECTED_VERIFIERS,
  LANGUAGE_EXTENSIONS, canonicalLanguageConfiguration
} from '../../polyglot-beta/src/manifest.js';

export { canonicalJson, sha256, deepFreeze };
export const CERTIFICATION_FORMAT_VERSION = '1.0.0';
export const CERTIFICATION_SCOPE = 'TRACE-025-031-POLYGLOT-V1-DECLARED-SNAPSHOT';
export const LOCKED_STACK_BASE = '28cfd96c5e8a80931a6b58c2e8d2191c2751e9b2';
export const LIMITATIONS = Object.freeze([
  'Declared four-language source universe only; no complete language coverage.',
  'Production HTTP consumer and cross-language call evidence unsupported.',
  'No distributed-system or deployment certification.',
  'Local reconstruction only; no signature or independent release acceptance.'
]);

const MESSAGES = Object.freeze({
  ERR_CERTIFICATION_INVALID: 'Certification input is malformed or incomplete.',
  ERR_CERTIFICATION_PROVENANCE: 'Exact clean local repository provenance required.',
  ERR_CERTIFICATION_AUTHORITY: 'Locked production component authority unavailable or changed.',
  ERR_CERTIFICATION_CHILD_REJECTED: 'Production evidence reconstruction or privacy verification rejected.',
  ERR_CERTIFICATION_MISMATCH: 'Certificate does not match independently reconstructed evidence.',
  ERR_CERTIFICATION_NONDETERMINISTIC: 'Repeated certification evidence differs.',
  ERR_CERTIFICATION_UNSUPPORTED: 'Certification coverage or component is unsupported.'
});
export class PolyglotCertificationError extends Error {
  constructor(code) {
    super(MESSAGES[code] || MESSAGES.ERR_CERTIFICATION_INVALID);
    this.name = 'PolyglotCertificationError';
    this.code = Object.hasOwn(MESSAGES, code) ? code : 'ERR_CERTIFICATION_INVALID';
    this.state = 'TRACE_STOPPED';
    // Native Error stacks contain machine paths and user directory names.
    // The public boundary exposes only this fixed deterministic diagnostic.
    this.stack = `${this.name}: ${this.message}`;
  }
}
export function fail(kind) { throw new PolyglotCertificationError(`ERR_CERTIFICATION_${kind}`); }

// Snapshot only ordinary JSON data. Reject accessors before evaluating them,
// sparse arrays, symbols, hidden properties, cycles and serialization aliases.
export function snapshot(value, ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return value;
  if (!value || typeof value !== 'object' || ancestors.has(value)) fail('INVALID');
  const array = Array.isArray(value);
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) fail('INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string')) fail('INVALID');
  if (array && Object.keys(descriptors).length !== value.length + 1) fail('INVALID');
  ancestors.add(value);
  const result = array ? [] : {};
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (array && key === 'length') continue;
    if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable || key === '__proto__') fail('INVALID');
    if (array && !/^(0|[1-9][0-9]*)$/u.test(key)) fail('INVALID');
    result[key] = snapshot(descriptor.value, ancestors);
  }
  ancestors.delete(value);
  return result;
}
export function keys(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail('INVALID');
}
function filePath(raw) {
  const file = safeRelativePath(raw);
  if (file === '.') fail('INVALID');
  return file;
}
export function normalizeManifest(raw) {
  const value = snapshot(raw);
  scanForSecrets(value);
  assertNoHostPaths(value);
  keys(value, ['expectedCommit', 'targets', 'contracts']);
  if (typeof value.expectedCommit !== 'string' || !/^[a-f0-9]{40}$/u.test(value.expectedCommit)) fail('INVALID');
  if (!Array.isArray(value.targets) || value.targets.length !== 4 ||
      !Array.isArray(value.contracts) || value.contracts.length === 0) fail('INVALID');
  const languages = new Set();
  const files = new Set();
  const targets = value.targets.map(target => {
    keys(target, ['languageId', 'adapterId', 'verifierId', 'sourceFiles'], ['configuration']);
    if (!SUPPORTED_POLYGLOT_LANGUAGES.includes(target.languageId) || languages.has(target.languageId) ||
        target.adapterId !== EXPECTED_ADAPTERS[target.languageId] ||
        target.verifierId !== EXPECTED_VERIFIERS[target.languageId]) fail('UNSUPPORTED');
    languages.add(target.languageId);
    if (!Array.isArray(target.sourceFiles) || target.sourceFiles.length === 0) fail('INVALID');
    const sourceFiles = target.sourceFiles.map(rawFile => {
      const file = filePath(rawFile);
      if (files.has(file) || !LANGUAGE_EXTENSIONS[target.languageId].some(ext => file.endsWith(ext))) fail('INVALID');
      files.add(file);
      return file;
    }).sort((a, b) => a.localeCompare(b, 'en'));
    const configuration = canonicalLanguageConfiguration(target.languageId, target.configuration);
    if (target.languageId === 'kotlin' && configuration === null) fail('INVALID');
    return { languageId: target.languageId, adapterId: target.adapterId,
      verifierId: target.verifierId, sourceFiles,
      configuration };
  }).sort((a, b) => a.languageId.localeCompare(b.languageId, 'en'));
  const ids = new Set();
  const contracts = value.contracts.map(contract => {
    keys(contract, ['contractId', 'contractFile', 'contractSha256', 'contractType']);
    if (typeof contract.contractId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(contract.contractId) ||
        ids.has(contract.contractId) || contract.contractType !== 'openapi' ||
        typeof contract.contractSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(contract.contractSha256)) fail('INVALID');
    ids.add(contract.contractId);
    const contractFile = filePath(contract.contractFile);
    if (files.has(contractFile)) fail('INVALID');
    files.add(contractFile);
    return { ...contract, contractFile };
  }).sort((a, b) => a.contractId.localeCompare(b.contractId, 'en'));
  return deepFreeze({ expectedCommit: value.expectedCommit, targets, contracts });
}
