export const EVIDENCE_GRAPH_ERROR_CODES = Object.freeze({
  SCHEMA_INVALID: 'EVIDENCE_GRAPH_SCHEMA_INVALID',
  ID_CONFLICT: 'EVIDENCE_GRAPH_ID_CONFLICT',
  CANONICAL_JSON_INVALID: 'EVIDENCE_GRAPH_CANONICAL_JSON_INVALID',
  DANGLING_REFERENCE: 'EVIDENCE_GRAPH_DANGLING_REFERENCE',
  SNAPSHOT_MISMATCH: 'EVIDENCE_GRAPH_SNAPSHOT_MISMATCH'
});

export class EvidenceGraphError extends Error {
  constructor(code, message, fieldPath = null, details = undefined) {
    const normalizedPath = typeof fieldPath === 'string' && fieldPath.length > 0 ? fieldPath : null;
    const prefix = normalizedPath ? `${code} (${normalizedPath})` : code;
    super(`${prefix}: ${message}`);
    this.name = 'EvidenceGraphError';
    this.code = code;
    this.fieldPath = normalizedPath;
    if (details !== undefined && details !== null && typeof details === 'object') {
      this.details = Object.freeze({ ...details });
    }
    Object.freeze(this);
  }
}

export function failEvidenceGraph(code, message, fieldPath = null, details = undefined) {
  throw new EvidenceGraphError(code, message, fieldPath, details);
}

export function compareCanonicalStrings(a, b) {
  const left = String(a);
  const right = String(b);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function serializeInternal(value, path, ancestors) {
  if (value === null) {
    return 'null';
  }

  const valueType = typeof value;

  if (valueType === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (valueType === 'string') {
    return JSON.stringify(value);
  }

  if (valueType === 'number') {
    if (!Number.isFinite(value)) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID,
        `Non-finite number (${String(value)}) is forbidden in canonical JSON.`,
        path
      );
    }
    if (Object.is(value, -0)) {
      return '0';
    }
    return JSON.stringify(value);
  }

  if (valueType === 'undefined') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID,
      'undefined is forbidden in canonical JSON.',
      path
    );
  }

  if (valueType !== 'object') {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID,
      `Unsupported type "${valueType}" is forbidden in canonical JSON.`,
      path
    );
  }

  if (ancestors.has(value)) {
    failEvidenceGraph(
      EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID,
      'Circular reference is forbidden in canonical JSON.',
      path
    );
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const parts = new Array(value.length);
      for (let i = 0; i < value.length; i++) {
        parts[i] = serializeInternal(value[i], `${path}[${i}]`, ancestors);
      }
      return `[${parts.join(',')}]`;
    }

    if (value instanceof Map) {
      const entries = [];
      for (const [key, entryValue] of value.entries()) {
        if (typeof key !== 'string') {
          failEvidenceGraph(
            EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID,
            'Map keys in canonical JSON must be strings.',
            path
          );
        }
        entries.push([key, entryValue]);
      }
      entries.sort((a, b) => compareCanonicalStrings(a[0], b[0]));
      const parts = new Array(entries.length);
      for (let i = 0; i < entries.length; i++) {
        const [k, v] = entries[i];
        const childPath = `${path}.${k}`;
        parts[i] = `${JSON.stringify(k)}:${serializeInternal(v, childPath, ancestors)}`;
      }
      return `{${parts.join(',')}}`;
    }

    if (!isPlainObject(value)) {
      const ctorName = value?.constructor?.name || 'Object';
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID,
        `Non-plain object instance (${ctorName}) is forbidden in canonical JSON.`,
        path
      );
    }

    if (Object.getOwnPropertySymbols(value).length > 0) {
      failEvidenceGraph(
        EVIDENCE_GRAPH_ERROR_CODES.CANONICAL_JSON_INVALID,
        'Symbol-keyed properties are forbidden in canonical JSON.',
        path
      );
    }

    const keys = Object.keys(value).sort(compareCanonicalStrings);
    const parts = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const childPath = `${path}.${key}`;
      parts[i] = `${JSON.stringify(key)}:${serializeInternal(value[key], childPath, ancestors)}`;
    }
    return `{${parts.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}

export function canonicalJson(value) {
  return serializeInternal(value, '$', new Set());
}

export const serializeCanonicalJson = canonicalJson;
export const stringifyCanonicalJson = canonicalJson;
