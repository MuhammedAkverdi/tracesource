import {
  CROSS_LANGUAGE_CONTRACT_ERROR_CODES
} from './errors.js';
import {
  SUPPORTED_OPENAPI_VERSIONS,
  fail
} from './manifest.js';

const HTTP_METHODS = Object.freeze([
  'get',
  'post',
  'put',
  'delete',
  'patch',
  'head',
  'options'
]);

// Validate the JSON grammar and decoded object member identities before
// JSON.parse can discard duplicate members. Strings are tokenized separately,
// so escapes and delimiter-like string contents cannot affect object nesting.
function assertUniqueJsonMembers(text) {
  let offset = 0;
  const invalid = () => { throw new SyntaxError('Invalid or duplicate JSON member.'); };
  const whitespace = () => {
    while (/[\u0020\t\r\n]/u.test(text[offset] || '') && offset < text.length) offset++;
  };
  const consume = (character) => {
    whitespace();
    if (text[offset++] !== character) invalid();
  };
  const string = () => {
    const start = offset;
    if (text[offset++] !== '"') invalid();
    while (offset < text.length) {
      const character = text[offset++];
      if (character === '\\') offset++;
      else if (character === '"') return JSON.parse(text.slice(start, offset));
    }
    invalid();
  };
  const value = () => {
    whitespace();
    if (text[offset] === '{') {
      offset++;
      whitespace();
      const members = new Set();
      if (text[offset] === '}') { offset++; return; }
      while (true) {
        whitespace();
        const name = string();
        if (members.has(name)) invalid();
        members.add(name);
        consume(':');
        value();
        whitespace();
        if (text[offset] === '}') { offset++; return; }
        consume(',');
      }
    }
    if (text[offset] === '[') {
      offset++;
      whitespace();
      if (text[offset] === ']') { offset++; return; }
      while (true) {
        value();
        whitespace();
        if (text[offset] === ']') { offset++; return; }
        consume(',');
      }
    }
    if (text[offset] === '"') { string(); return; }
    const scalar = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/u.exec(text.slice(offset));
    if (!scalar) invalid();
    offset += scalar[0].length;
  };
  value();
  whitespace();
  if (offset !== text.length) invalid();
}

export function normalizeOpenApiPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.trim() === '') {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
      'OpenAPI path must be a non-empty string.'
    );
  }
  let path = rawPath.trim();
  if (!path.startsWith('/')) {
    path = '/' + path;
  }
  // Replace multiple slashes with single slash
  path = path.replace(/\/+/gu, '/');
  // Remove trailing slash unless path is just '/'
  if (path.length > 1 && path.endsWith('/')) {
    path = path.slice(0, -1);
  }
  return path;
}

export function parseOpenApiContract(rawContent) {
  if (typeof rawContent !== 'string' && !Buffer.isBuffer(rawContent)) {
    fail(CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID, 'OpenAPI JSON bytes or string required.');
  }
  if (!rawContent) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
      'OpenAPI contract content is empty.'
    );
  }

  const contentStr = Buffer.isBuffer(rawContent)
    ? rawContent.toString('utf8')
    : rawContent;

  let doc;
  try {
    assertUniqueJsonMembers(contentStr);
    doc = JSON.parse(contentStr);
  } catch {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
      'Malformed or ambiguous OpenAPI contract JSON.'
    );
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
      'OpenAPI contract root must be a JSON object.'
    );
  }

  // Exactly one version authority, bound to its full supported spelling.
  const hasOpenapi = Object.hasOwn(doc, 'openapi');
  const hasSwagger = Object.hasOwn(doc, 'swagger');
  if (hasOpenapi === hasSwagger) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.VERSION_UNSUPPORTED,
      'Exactly one OpenAPI or Swagger version declaration is required.'
    );
  }

  const openapiVersion = hasOpenapi ? doc.openapi : doc.swagger;
  const isSupported = SUPPORTED_OPENAPI_VERSIONS.includes(openapiVersion) &&
    (hasSwagger ? openapiVersion === '2.0' : openapiVersion !== '2.0');
  if (!isSupported) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.VERSION_UNSUPPORTED,
      'Unsupported OpenAPI version declaration.'
    );
  }

  if (!doc.paths || typeof doc.paths !== 'object' || Array.isArray(doc.paths)) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
      'OpenAPI document must contain a valid paths object.'
    );
  }

  const seenPaths = new Set();
  const seenOperationIds = new Set();
  const operations = [];

  for (const [rawPath, pathItem] of Object.entries(doc.paths)) {
    if (!pathItem || typeof pathItem !== 'object' || Array.isArray(pathItem)) {
      continue;
    }

    const normalizedPath = normalizeOpenApiPath(rawPath);
    if (seenPaths.has(normalizedPath)) {
      fail(
        CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
        'Duplicate path definition in OpenAPI document.'
      );
    }
    seenPaths.add(normalizedPath);

    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) {
        continue;
      }

      const httpMethod = method.toUpperCase();
      let operationId = null;
      if (operation.operationId !== undefined) {
        if (typeof operation.operationId !== 'string' || operation.operationId.trim() === '') {
          fail(
            CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
            'Invalid OpenAPI operationId.'
          );
        }
        operationId = operation.operationId.trim();
        if (seenOperationIds.has(operationId)) {
          fail(
            CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
            'Duplicate operationId in OpenAPI document.'
          );
        }
        seenOperationIds.add(operationId);
      }

      const signature = `${httpMethod} ${normalizedPath}`;

      operations.push({
        signature,
        httpMethod,
        path: normalizedPath,
        operationId,
        summary: typeof operation.summary === 'string' ? operation.summary.trim() : null
      });
    }
  }

  if (operations.length === 0) {
    fail(
      CROSS_LANGUAGE_CONTRACT_ERROR_CODES.SYNTAX_INVALID,
      'OpenAPI document defines zero valid operations.'
    );
  }

  // Canonical sort: alphabetically by signature
  operations.sort((a, b) => a.signature.localeCompare(b.signature, 'en'));

  return Object.freeze({
    openapiVersion,
    title: typeof doc.info?.title === 'string' ? doc.info.title.trim() : null,
    contractVersion: typeof doc.info?.version === 'string' ? doc.info.version.trim() : null,
    operations: Object.freeze(operations)
  });
}
