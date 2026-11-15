import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeSource } from '../../../csharp-dotnet-adapter/src/source-decoding.js';
import { buildConfidenceCatalog } from '../../../csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper, routeMatches } from '../../../multi-repo-workspace/src/confidence-map.js';
import { buildEfModel } from '../../../../scripts/conf-efmodel/index.mjs';
import { discoverConfMapMetadata } from '../conf-map-metadata.js';
import { traceConfMap } from '../conf-map.js';
import { discoverTraceMap } from '../trace-map-discover.js';
import { sourceFiles, readBoundedFile, warningCollector } from '../trace-map-io.js';
import { exportSummary } from '../trace-map-report.js';
import { engineCommit } from '../trace-map-run.js';
import { isSqlServerDbSystem, parseSqlServerTables } from './observe-sqlserver.js';

const SQL_RESERVED_WORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER',
  'ON', 'AS', 'INTO', 'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'USING', 'VALUES', 'SET',
  'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN', 'EXISTS', 'BETWEEN', 'LIKE', 'ORDER', 'BY',
  'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'TOP', 'DISTINCT', 'ALL', 'UNION', 'EXCEPT',
  'INTERSECT', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'WITH', 'RECURSIVE', 'RETURNING',
  'OUTPUT', 'CREATE', 'ALTER', 'DROP', 'TABLE', 'INDEX', 'VIEW', 'TRIGGER', 'PROCEDURE',
  'FUNCTION', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'CONSTRAINT', 'DEFAULT',
  'AUTOINCREMENT', 'IDENTITY', 'UNIQUE', 'CHECK', 'ASC', 'DESC', ' PRAGMA', 'BEGIN',
  'COMMIT', 'ROLLBACK', 'TRANSACTION', 'IMMEDIATE', 'DEFERRED', 'EXCLUSIVE', 'MAIN', 'TEMP'
]);

const NON_TABLE_SQL_RE = /^\s*(?:BEGIN(?:\s+(?:IMMEDIATE|DEFERRED|EXCLUSIVE|TRANSACTION))?|COMMIT(?:\s+TRANSACTION)?|ROLLBACK(?:\s+TRANSACTION)?|PRAGMA\s+[A-Za-z0-9_]+(?:\s*=\s*[^;]+)?)\s*;?\s*$/i;
const DYNAMIC_OR_PROC_SQL_RE = /\b(?:EXEC|EXECUTE|sp_executesql|CALL|OPENROWSET|OPENQUERY|OPENDATASOURCE)\b/i;

function normalizeRoute(route) {
  if (typeof route !== 'string' || !route.trim()) return '';
  const clean = route.split('?')[0].split('#')[0].trim();
  return '/' + clean.replace(/^~?\/+|\/+$/g, '');
}

function slugifySegment(seg) {
  if (typeof seg !== 'string' || !seg) return '';
  return seg.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

function stripGenericArgs(typeName) {
  if (typeof typeName !== 'string') return '';
  return typeName.replace(/<[^>]*>/g, '').trim();
}

function shortTypeName(typeName) {
  const noGen = stripGenericArgs(typeName);
  const parts = noGen.split('.');
  return parts.at(-1) || noGen;
}

function parseTimeNano(val) {
  if (typeof val === 'bigint') return val;
  if (typeof val === 'number' && Number.isFinite(val)) return BigInt(Math.trunc(val));
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) return BigInt(val.trim());
  return 0n;
}

function extractAttrValue(valObj) {
  if (!valObj || typeof valObj !== 'object') return undefined;
  if ('stringValue' in valObj) return valObj.stringValue;
  if ('intValue' in valObj) return Number(valObj.intValue);
  if ('doubleValue' in valObj) return Number(valObj.doubleValue);
  if ('boolValue' in valObj) return Boolean(valObj.boolValue);
  return undefined;
}

function normalizeSpanKind(kind) {
  if (kind === 2 || kind === '2' || kind === 'SPAN_KIND_SERVER' || kind === 'SERVER') return 'SERVER';
  if (kind === 3 || kind === '3' || kind === 'SPAN_KIND_CLIENT' || kind === 'CLIENT') return 'CLIENT';
  if (kind === 4 || kind === '4' || kind === 'SPAN_KIND_PRODUCER' || kind === 'PRODUCER') return 'PRODUCER';
  if (kind === 5 || kind === '5' || kind === 'SPAN_KIND_CONSUMER' || kind === 'CONSUMER') return 'CONSUMER';
  return 'INTERNAL';
}

export function parseTraceparent(header) {
  if (typeof header !== 'string') return null;
  const m = /^\s*00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})\s*$/i.exec(header);
  if (!m) return null;
  const traceId = m[1].toLowerCase();
  const spanId = m[2].toLowerCase();
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return null;
  return { version: '00', traceId, spanId, flags: m[3].toLowerCase() };
}

export function parseOtelSpans(input) {
  if (!input) return [];
  const rawObjects = [];
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) rawObjects.push(...parsed);
    } else {
      for (const line of trimmed.split(/\r?\n/)) {
        const l = line.trim();
        if (!l) continue;
        rawObjects.push(JSON.parse(l));
      }
    }
  } else if (Array.isArray(input)) {
    rawObjects.push(...input);
  } else if (typeof input === 'object') {
    rawObjects.push(input);
  }

  const spans = [];
  for (const item of rawObjects) {
    if (!item || typeof item !== 'object') continue;
    // Already-normalized span object support (for concise unit fixtures)
    if (typeof item.traceId === 'string' && typeof item.spanId === 'string' && !item.resourceSpans) {
      const attrs = item.attributes && !Array.isArray(item.attributes) ? item.attributes : {};
      const httpMethod = (item.httpMethod || attrs['http.request.method'] || attrs['http.method'] || '').toUpperCase() || null;
      const httpRoute = item.httpRoute ?? attrs['http.route'] ?? null;
      const urlFull = item.urlFull ?? attrs['url.full'] ?? attrs['http.url'] ?? null;
      let urlPath = item.urlPath ?? attrs['url.path'] ?? attrs['http.target'] ?? null;
      if (!urlPath && typeof urlFull === 'string') {
        try { urlPath = new URL(urlFull, 'http://localhost').pathname; } catch { urlPath = null; }
      }
      spans.push({
        traceId: item.traceId.toLowerCase(),
        spanId: item.spanId.toLowerCase(),
        parentSpanId: item.parentSpanId ? item.parentSpanId.toLowerCase() : null,
        name: item.name || '',
        kind: normalizeSpanKind(item.kind),
        serviceName: item.serviceName || attrs['service.name'] || 'unknown',
        scopeName: item.scopeName || '',
        startTimeUnixNano: parseTimeNano(item.startTimeUnixNano ?? 0),
        endTimeUnixNano: parseTimeNano(item.endTimeUnixNano ?? 0),
        httpMethod,
        httpRoute,
        urlFull,
        urlPath,
        statusCode: Number(item.statusCode ?? attrs['http.response.status_code'] ?? attrs['http.status_code'] ?? 0) || null,
        dbSystem: item.dbSystem ?? attrs['db.system.name'] ?? attrs['db.system'] ?? null,
        dbStatement: item.dbStatement ?? attrs['db.statement'] ?? attrs['db.query.text'] ?? null,
        dbQueryText: item.dbQueryText ?? attrs['db.query.text'] ?? null,
        dbQuerySummary: item.dbQuerySummary ?? attrs['db.query.summary'] ?? null,
        dbOperation: item.dbOperation ?? attrs['db.operation.name'] ?? attrs['db.operation'] ?? null,
        attributes: attrs
      });
      continue;
    }

    for (const rs of item.resourceSpans || []) {
      const resAttrs = {};
      for (const a of rs.resource?.attributes || []) {
        resAttrs[a.key] = extractAttrValue(a.value);
      }
      const serviceName = resAttrs['service.name'] || 'unknown';
      for (const ss of rs.scopeSpans || []) {
        const scopeName = ss.scope?.name || '';
        for (const sp of ss.spans || []) {
          const attrs = {};
          for (const a of sp.attributes || []) {
            attrs[a.key] = extractAttrValue(a.value);
          }
          const httpMethod = (attrs['http.request.method'] || attrs['http.method'] || '').toUpperCase() || null;
          const httpRoute = attrs['http.route'] ?? null;
          const urlFull = attrs['url.full'] ?? attrs['http.url'] ?? null;
          let urlPath = attrs['url.path'] ?? attrs['http.target'] ?? null;
          if (!urlPath && typeof urlFull === 'string') {
            try { urlPath = new URL(urlFull, 'http://localhost').pathname; } catch { urlPath = null; }
          }
          spans.push({
            traceId: String(sp.traceId || '').toLowerCase(),
            spanId: String(sp.spanId || '').toLowerCase(),
            parentSpanId: sp.parentSpanId ? String(sp.parentSpanId).toLowerCase() : null,
            name: sp.name || '',
            kind: normalizeSpanKind(sp.kind),
            serviceName,
            scopeName,
            startTimeUnixNano: parseTimeNano(sp.startTimeUnixNano),
            endTimeUnixNano: parseTimeNano(sp.endTimeUnixNano),
            httpMethod,
            httpRoute,
            urlFull,
            urlPath,
            statusCode: Number(attrs['http.response.status_code'] ?? attrs['http.status_code'] ?? 0) || null,
            dbSystem: attrs['db.system.name'] ?? attrs['db.system'] ?? null,
            dbStatement: attrs['db.statement'] ?? attrs['db.query.text'] ?? null,
            dbQueryText: attrs['db.query.text'] ?? null,
            dbQuerySummary: attrs['db.query.summary'] ?? null,
            dbOperation: attrs['db.operation.name'] ?? attrs['db.operation'] ?? null,
            attributes: attrs
          });
        }
      }
    }
  }
  return spans;
}

function hasBalancedDelimiters(sql) {
  let inSingle = false;
  let inDouble = false;
  let inBracket = false;
  let parenDepth = 0;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inSingle) {
      if (ch === "'" && sql[i + 1] === "'") { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && sql[i + 1] === '"') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inBracket) {
      if (ch === ']') inBracket = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '[') { inBracket = true; continue; }
    if (ch === '(') parenDepth++;
    else if (ch === ')') {
      parenDepth--;
      if (parenDepth < 0) return false;
    }
  }
  return !inSingle && !inDouble && !inBracket && parenDepth === 0;
}

function cleanIdentifierToken(rawToken) {
  if (!rawToken) return null;
  const trimmed = rawToken.trim().replace(/[;,)]+$/g, '');
  if (!trimmed) return null;
  // Reject variable/parameter tokens or expressions
  if (/^[@?:$]/.test(trimmed) || /[()*+/=<>!]/.test(trimmed)) return null;
  const rawParts = trimmed.split('.').map(p => p.trim()).filter(Boolean);
  if (!rawParts.length) return null;
  const lastRaw = rawParts.at(-1);
  const wasDelimited = (lastRaw.startsWith('"') && lastRaw.endsWith('"') && lastRaw.length >= 2) ||
    (lastRaw.startsWith('[') && lastRaw.endsWith(']') && lastRaw.length >= 2) ||
    (lastRaw.startsWith('`') && lastRaw.endsWith('`') && lastRaw.length >= 2);
  const parts = rawParts.map(p => {
    if (p.startsWith('"') && p.endsWith('"') && p.length >= 2) return p.slice(1, -1).replace(/""/g, '"');
    if (p.startsWith('[') && p.endsWith(']') && p.length >= 2) return p.slice(1, -1);
    if (p.startsWith('`') && p.endsWith('`') && p.length >= 2) return p.slice(1, -1);
    return p;
  }).filter(Boolean);
  if (!parts.length) return null;
  const tableName = parts.at(-1);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tableName)) return null;
  if (!wasDelimited && SQL_RESERVED_WORDS.has(tableName.toUpperCase())) return null;
  return tableName;
}

function skipBalancedParens(text, openIdx) {
  if (text[openIdx] !== '(') return -1;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBracket = false;
  let inBacktick = false;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (inSingle) {
      if (ch === "'" && text[i + 1] === "'") { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && text[i + 1] === '"') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inBracket) {
      if (ch === ']') inBracket = false;
      continue;
    }
    if (inBacktick) {
      if (ch === '`') inBacktick = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '[') { inBracket = true; continue; }
    if (ch === '`') { inBacktick = true; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function extractCteNames(masked) {
  const cteNames = new Set();
  const withRegex = /\bWITH\b(?:\s+RECURSIVE\b)?/gi;
  const identRe = /^\s*("[^"]+"|\[[^\]]+\]|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)/;
  let wm;
  while ((wm = withRegex.exec(masked)) !== null) {
    let pos = wm.index + wm[0].length;
    while (pos < masked.length) {
      const idMatch = identRe.exec(masked.slice(pos));
      if (!idMatch) break;
      const rawName = idMatch[1];
      if (SQL_RESERVED_WORDS.has(rawName.replace(/["[\]`]/g, '').toUpperCase())) break;
      pos += idMatch[0].length;
      while (pos < masked.length && /\s/.test(masked[pos])) pos++;
      // Optional CTE column list: WITH cte_name (col1, col2) AS (...)
      if (masked[pos] === '(') {
        const afterCols = skipBalancedParens(masked, pos);
        if (afterCols < 0) break;
        pos = afterCols;
        while (pos < masked.length && /\s/.test(masked[pos])) pos++;
      }
      const asMatch = /^AS\b(?:\s+(?:NOT\s+)?MATERIALIZED\b)?\s*/i.exec(masked.slice(pos));
      if (!asMatch) break;
      pos += asMatch[0].length;
      if (masked[pos] !== '(') break;
      const afterBody = skipBalancedParens(masked, pos);
      if (afterBody < 0) break;
      const cleaned = cleanIdentifierToken(rawName);
      if (cleaned) cteNames.add(cleaned.toLowerCase());
      pos = afterBody;
      while (pos < masked.length && /\s/.test(masked[pos])) pos++;
      if (masked[pos] === ',') {
        pos++;
        continue;
      }
      break;
    }
  }
  return cteNames;
}

export function parseSqlTables(sqlText, options = {}) {
  if (isSqlServerDbSystem(options?.dbSystem)) return parseSqlServerTables(sqlText);
  if (typeof sqlText !== 'string' || !sqlText.trim()) {
    return { status: 'UNRESOLVED', tables: [], operations: [], reason: 'OBSERVED_SQL_STATEMENT_MISSING' };
  }

  // Strip comments while keeping whitespace
  const withoutComments = sqlText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .trim();

  if (!withoutComments) {
    return { status: 'UNRESOLVED', tables: [], operations: [], reason: 'OBSERVED_SQL_STATEMENT_EMPTY' };
  }

  if (NON_TABLE_SQL_RE.test(withoutComments)) {
    return { status: 'NON_TABLE_COMMAND', tables: [], operations: [], reason: 'OBSERVED_SQL_TRANSACTION_CONTROL' };
  }

  if (!hasBalancedDelimiters(withoutComments)) {
    return { status: 'UNRESOLVED', tables: [], operations: [], reason: 'OBSERVED_SQL_SYNTAX_UNBALANCED' };
  }

  // Mask string literals ('...') so literal contents cannot masquerade as table names
  const masked = withoutComments.replace(/'(?:''|[^'])*'/g, "''");

  if (DYNAMIC_OR_PROC_SQL_RE.test(masked)) {
    return { status: 'UNRESOLVED', tables: [], operations: [], reason: 'OBSERVED_SQL_DYNAMIC_OR_PROC_UNSUPPORTED' };
  }

  const operations = [];
  for (const m of masked.matchAll(/\b(SELECT|INSERT|UPDATE|DELETE|MERGE|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE|TRUNCATE\s+TABLE)\b/gi)) {
    const op = m[1].toUpperCase().replace(/\s+/g, ' ');
    if (!operations.includes(op)) operations.push(op);
  }

  if (operations.length === 0) {
    return { status: 'UNRESOLVED', tables: [], operations: [], reason: 'OBSERVED_SQL_OPERATION_UNKNOWN' };
  }

  // Collect CTE alias names (including column-list CTEs and recursive CTEs)
  const cteNames = extractCteNames(masked);

  const tables = [];
  const seenLower = new Set();
  let ambiguousConstruct = false;

  const addTable = (rawCandidate) => {
    const cleaned = cleanIdentifierToken(rawCandidate);
    if (!cleaned) {
      ambiguousConstruct = true;
      return;
    }
    if (cteNames.has(cleaned.toLowerCase())) return;
    if (!seenLower.has(cleaned.toLowerCase())) {
      seenLower.add(cleaned.toLowerCase());
      tables.push(cleaned);
    }
  };

  // Match FROM / JOIN / UPDATE / INSERT INTO / DELETE FROM / MERGE INTO / CREATE TABLE / ALTER TABLE / DROP TABLE / TRUNCATE TABLE
  const identPart = '(?:"[^"]+"|\\[[^\\]]+\\]|`[^`]+`|[A-Za-z_@#][A-Za-z0-9_$#@]*)';
  const qualifiedIdent = `${identPart}(?:\\s*\\.\\s*${identPart})?`;
  const clauseRegex = new RegExp(
    `\\b(FROM|JOIN|UPDATE|INTO|TABLE)\\s+(?:ONLY\\s+)?(\\(|${qualifiedIdent})`,
    'gi'
  );

  let match;
  while ((match = clauseRegex.exec(masked)) !== null) {
    const keyword = match[1].toUpperCase();
    const target = match[2].trim();
    if (target === '(') {
      // Subquery in FROM (...) or JOIN (...) is allowed if inner query resolves tables;
      // INTO ( or UPDATE ( is invalid.
      if (keyword === 'UPDATE' || keyword === 'INTO' || keyword === 'TABLE') {
        ambiguousConstruct = true;
      }
      continue;
    }
    // General rule: any identifier followed by '(' in FROM/JOIN is a Table-Valued Function (TVF), never a table
    if ((keyword === 'FROM' || keyword === 'JOIN') && /^\s*\(/.test(masked.slice(clauseRegex.lastIndex))) {
      continue;
    }
    addTable(target);

    // Check comma-separated tables in FROM clause: e.g. FROM "TableA" AS "a", "TableB" AS "t"
    if (keyword === 'FROM') {
      let rest = masked.slice(clauseRegex.lastIndex);
      const aliasRegex = /^\s*(?:AS\s+(?:"[^"]+"|\[[^\]]+\]|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)|(?:"[^"]+"|\[[^\]]+\]|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*))?\s*,\s*/i;
      while (true) {
        const am = aliasRegex.exec(rest);
        if (!am) break;
        const afterComma = rest.slice(am[0].length);
        const nextIdent = new RegExp(`^\\s*(${qualifiedIdent})`, 'i').exec(afterComma);
        if (!nextIdent) break;
        const firstWord = nextIdent[1].trim().split(/\s+/)[0].replace(/["[\]`]/g, '').toUpperCase();
        if (SQL_RESERVED_WORDS.has(firstWord)) break;
        const afterNextIdent = afterComma.slice(nextIdent[0].length);
        if (/^\s*\(/.test(afterNextIdent)) {
          const openIdx = afterNextIdent.indexOf('(');
          const afterParens = skipBalancedParens(afterNextIdent, openIdx);
          if (afterParens < 0) break;
          rest = afterNextIdent.slice(afterParens);
          continue;
        }
        addTable(nextIdent[1]);
        rest = afterNextIdent;
      }
    }
  }

  if (ambiguousConstruct || tables.length === 0) {
    return {
      status: 'UNRESOLVED',
      tables: [],
      operations,
      reason: 'OBSERVED_SQL_TABLE_AMBIGUOUS'
    };
  }

  return {
    status: 'RESOLVED',
    tables,
    operations,
    reason: 'OBSERVED_SQL_TABLE_PARSED'
  };
}

const SQL_WRITE_OPERATIONS = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'SP', 'STORED_PROCEDURE',
  'CREATE TABLE', 'ALTER TABLE', 'DROP TABLE', 'TRUNCATE TABLE'
]);

export function classifySqlOperation(sqlText) {
  if (typeof sqlText !== 'string' || !sqlText.trim()) {
    return {
      status: 'AMBIGUOUS',
      kind: 'AMBIGUOUS',
      category: 'AMBIGUOUS',
      operations: [],
      writeOperations: [],
      readOperations: [],
      tables: [],
      procedureName: null,
      isWrite: false,
      isRead: false,
      isStoredProcedure: false,
      isAmbiguous: true,
      label: 'işlem türü belirsiz',
      warning: 'UYARI: SQL boş veya ayrıştırılamadı — işlem türü belirsiz (yazma sayılmaz).'
    };
  }

  const withoutComments = sqlText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .trim();

  if (!withoutComments) {
    return {
      status: 'AMBIGUOUS',
      kind: 'AMBIGUOUS',
      category: 'AMBIGUOUS',
      operations: [],
      writeOperations: [],
      readOperations: [],
      tables: [],
      procedureName: null,
      isWrite: false,
      isRead: false,
      isStoredProcedure: false,
      isAmbiguous: true,
      label: 'işlem türü belirsiz',
      warning: 'UYARI: SQL yorum dışında boş — işlem türü belirsiz (yazma sayılmaz).'
    };
  }

  if (NON_TABLE_SQL_RE.test(withoutComments)) {
    return {
      status: 'NON_TABLE_COMMAND',
      kind: 'NON_TABLE',
      category: 'NONE',
      operations: [],
      writeOperations: [],
      readOperations: [],
      tables: [],
      procedureName: null,
      isWrite: false,
      isRead: false,
      isStoredProcedure: false,
      isAmbiguous: false,
      label: 'işlem kontrolu',
      warning: null
    };
  }

  if (!hasBalancedDelimiters(withoutComments)) {
    return {
      status: 'AMBIGUOUS',
      kind: 'AMBIGUOUS',
      category: 'AMBIGUOUS',
      operations: [],
      writeOperations: [],
      readOperations: [],
      tables: [],
      procedureName: null,
      isWrite: false,
      isRead: false,
      isStoredProcedure: false,
      isAmbiguous: true,
      label: 'işlem türü belirsiz',
      warning: 'UYARI: SQL sözdizimi dengesiz — işlem türü belirsiz (yazma sayılmaz).'
    };
  }

  const masked = withoutComments.replace(/'(?:''|[^'])*'/g, "''");

  // Dynamic SQL or ad-hoc rowset functions stay fail-closed AMBIGUOUS (never counted as write, warning emitted)
  if (/\b(?:sp_executesql|OPENROWSET|OPENQUERY|OPENDATASOURCE)\b/i.test(masked) || /^\s*(?:EXEC|EXECUTE|CALL)\s*[(+@]/i.test(masked)) {
    return {
      status: 'AMBIGUOUS',
      kind: 'AMBIGUOUS',
      category: 'AMBIGUOUS',
      operations: [],
      writeOperations: [],
      readOperations: [],
      tables: [],
      procedureName: null,
      isWrite: false,
      isRead: false,
      isStoredProcedure: false,
      isAmbiguous: true,
      label: 'işlem türü belirsiz',
      warning: 'UYARI: Dinamik SQL saptandi — işlem türü belirsiz (yazma sayılmaz, inceleme gerekir).'
    };
  }

  // Stored Procedure call: EXEC / EXECUTE / CALL <ProcedureName>
  const spMatch = /^\s*(?:EXEC|EXECUTE|CALL)\s+((?:"[^"]+"|\[[^\]]+\]|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*(?:"[^"]+"|\[[^\]]+\]|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*))?)/i.exec(masked);
  if (spMatch) {
    const procName = cleanIdentifierToken(spMatch[1]);
    if (procName) {
      return {
        status: 'RESOLVED_SP',
        kind: 'SP',
        category: 'WRITE',
        operations: ['SP'],
        writeOperations: ['SP'],
        readOperations: [],
        tables: [procName],
        procedureName: procName,
        isWrite: true,
        isRead: false,
        isStoredProcedure: true,
        isAmbiguous: false,
        label: 'SP',
        warning: null
      };
    }
    return {
      status: 'AMBIGUOUS',
      kind: 'AMBIGUOUS',
      category: 'AMBIGUOUS',
      operations: [],
      writeOperations: [],
      readOperations: [],
      tables: [],
      procedureName: null,
      isWrite: false,
      isRead: false,
      isStoredProcedure: false,
      isAmbiguous: true,
      label: 'işlem türü belirsiz',
      warning: 'UYARI: Saklı yordam (SP) hedefi çözülemedi — işlem türü belirsiz (yazma sayılmaz).'
    };
  }

  // MERGE statement classification
  const mergeMatch = /^\s*MERGE\s+(?:INTO\s+)?((?:"[^"]+"|\[[^\]]+\]|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*(?:"[^"]+"|\[[^\]]+\]|`[^`]+`|[A-Za-z_][A-Za-z0-9_]*))?)/i.exec(masked);
  if (mergeMatch) {
    const targetTable = cleanIdentifierToken(mergeMatch[1]);
    if (targetTable) {
      return {
        status: 'RESOLVED',
        kind: 'MERGE',
        category: 'WRITE',
        operations: ['MERGE'],
        writeOperations: ['MERGE'],
        readOperations: [],
        tables: [targetTable],
        procedureName: null,
        isWrite: true,
        isRead: false,
        isStoredProcedure: false,
        isAmbiguous: false,
        label: 'MERGE',
        warning: null
      };
    }
  }

  const parsed = parseSqlTables(sqlText);
  if (parsed.status !== 'RESOLVED' || parsed.tables.length === 0) {
    return {
      status: 'AMBIGUOUS',
      kind: 'AMBIGUOUS',
      category: 'AMBIGUOUS',
      operations: [],
      writeOperations: [],
      readOperations: [],
      tables: [],
      procedureName: null,
      isWrite: false,
      isRead: false,
      isStoredProcedure: false,
      isAmbiguous: true,
      label: 'işlem türü belirsiz',
      warning: 'UYARI: SQL tablo veya işlem türü belirsiz (yazma sayılmaz, inceleme gerekir).'
    };
  }

  const writeOperations = parsed.operations.filter(op => SQL_WRITE_OPERATIONS.has(op));
  const readOperations = parsed.operations.filter(op => op === 'SELECT');

  if (writeOperations.length > 0) {
    return {
      status: 'RESOLVED',
      kind: writeOperations[0],
      category: 'WRITE',
      operations: [...parsed.operations],
      writeOperations,
      readOperations,
      tables: [...parsed.tables],
      procedureName: null,
      isWrite: true,
      isRead: readOperations.length > 0,
      isStoredProcedure: false,
      isAmbiguous: false,
      label: writeOperations.join(', '),
      warning: null
    };
  }

  if (readOperations.length > 0) {
    return {
      status: 'RESOLVED',
      kind: 'SELECT',
      category: 'READ',
      operations: [...parsed.operations],
      writeOperations: [],
      readOperations,
      tables: [...parsed.tables],
      procedureName: null,
      isWrite: false,
      isRead: true,
      isStoredProcedure: false,
      isAmbiguous: false,
      label: 'SELECT',
      warning: null
    };
  }

  return {
    status: 'AMBIGUOUS',
    kind: 'AMBIGUOUS',
    category: 'AMBIGUOUS',
    operations: [],
    writeOperations: [],
    readOperations: [],
    tables: [],
    procedureName: null,
    isWrite: false,
    isRead: false,
    isStoredProcedure: false,
    isAmbiguous: true,
    label: 'işlem türü belirsiz',
    warning: 'UYARI: SQL işlem türü belirsiz (yazma sayılmaz, inceleme gerekir).'
  };
}

function deriveRazorPageRoutesFromFile(file) {
  if (typeof file !== 'string') return [];
  const norm = file.replace(/\\/g, '/').replace(/\.cs$/i, '');
  if (/(?:^|\/)_[^/]+\.cshtml$/i.test(norm) || /(?:^|\/)(?:Shared|Partials|Components|EditorTemplates|DisplayTemplates)\//i.test(norm)) {
    return [];
  }
  const routes = new Set();
  const areaMatch = /(?:^|\/)Areas\/([^/]+)\/Pages\/(.+)\.cshtml$/i.exec(norm);
  if (areaMatch) {
    const area = areaMatch[1];
    const sub = areaMatch[2];
    routes.add(normalizeRoute(`${area}/${sub}`));
    routes.add(normalizeRoute(sub));
    if (/\/Index$/i.test(sub)) {
      const withoutIndex = sub.replace(/\/Index$/i, '');
      routes.add(normalizeRoute(`${area}/${withoutIndex}`));
      routes.add(normalizeRoute(withoutIndex));
    }
    return [...routes];
  }
  const pageMatch = /(?:^|\/)Pages\/(.+)\.cshtml$/i.exec(norm);
  if (pageMatch) {
    const sub = pageMatch[1];
    routes.add(normalizeRoute(sub));
    if (/^Index$/i.test(sub)) {
      routes.add('/');
    } else if (/\/Index$/i.test(sub)) {
      routes.add(normalizeRoute(sub.replace(/\/Index$/i, '')));
    }
    return [...routes];
  }
  const areaViewMatch = /(?:^|\/)Areas\/([^/]+)\/Views\/([^/]+)\/([^/]+)\.cshtml$/i.exec(norm);
  if (areaViewMatch && !areaViewMatch[3].startsWith('_')) {
    const area = areaViewMatch[1];
    const ctrl = areaViewMatch[2];
    const act = areaViewMatch[3];
    routes.add(normalizeRoute(`${area}/${ctrl}/${act}`));
    routes.add(normalizeRoute(`${ctrl}/${act}`));
    if (/^Index$/i.test(act)) {
      routes.add(normalizeRoute(`${area}/${ctrl}`));
    }
    return [...routes];
  }
  const viewMatch = /(?:^|\/)Views\/([^/]+)\/([^/]+)\.cshtml$/i.exec(norm);
  if (viewMatch && !viewMatch[2].startsWith('_')) {
    const ctrl = viewMatch[1];
    const act = viewMatch[2];
    routes.add(normalizeRoute(`${ctrl}/${act}`));
    routes.add(normalizeRoute(`${slugifySegment(ctrl)}/${slugifySegment(act)}`));
  }
  return [...routes];
}

const CSHARP_CONTROL_KEYWORDS = new Set([
  'if', 'for', 'foreach', 'while', 'switch', 'using', 'lock', 'catch', 'return', 'throw',
  'nameof', 'typeof', 'sizeof', 'default', 'new', 'await', 'base', 'this', 'when', 'where'
]);

function unwrapFieldType(rawType) {
  if (typeof rawType !== 'string') return '';
  const trimmed = rawType.trim().replace(/\?$/, '');
  const lazyMatch = /^(?:System\.)?Lazy\s*<\s*(.+)\s*>$/.exec(trimmed);
  return lazyMatch ? lazyMatch[1].trim() : trimmed;
}

function findMatchingBraceIndex(text, openBraceIdx) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBraceIdx; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseAttributeBlock(attrText) {
  const attrs = [];
  if (!attrText || !attrText.includes('[')) return attrs;
  const cleanedAttrText = attrText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\r\n]*/g, ' ');
  for (const bracketMatch of cleanedAttrText.matchAll(/\[([^\]]+)\]/g)) {
    const inner = bracketMatch[1];
    // Split top-level comma-separated attributes inside [...]
    const parts = [];
    let cur = '';
    let pDepth = 0;
    let inStr = false;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (inStr) {
        cur += ch;
        if (ch === '\\' && i + 1 < inner.length) { cur += inner[++i]; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; cur += ch; continue; }
      if (ch === '(' || ch === '<') pDepth++;
      else if (ch === ')' || ch === '>') pDepth = Math.max(0, pDepth - 1);
      if (ch === ',' && pDepth === 0) {
        if (cur.trim()) parts.push(cur.trim());
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());

    for (const part of parts) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?(?:\s*\(([\s\S]*)\))?$/.exec(part);
      if (!m) continue;
      const origName = m[1];
      const rawName = origName.replace(/Attribute$/, '');
      const args = (m[2] || '').trim();
      const allStrings = [...args.matchAll(/"([^"\\]*)"/g)].map(sm => sm[1]);
      const firstStr = allStrings[0] ?? null;
      if (rawName === 'ActionName' && !firstStr) {
        const constEnd = /([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(args);
        const val = constEnd ? constEnd[2] : null;
        attrs.push({ name: rawName, rawName: origName, value: val, values: val ? [val] : [], rawArgs: args });
      } else {
        attrs.push({ name: rawName, rawName: origName, value: firstStr, values: allStrings, rawArgs: args });
      }
    }
  }
  return attrs;
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineNumberAtOffset(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lineStarts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(1, hi + 1);
}

function extractPrecedingAttributeBlock(text, keywordIndex) {
  let pos = keywordIndex;
  while (pos > 0) {
    // Skip whitespace and comments backwards
    let wsPos = pos - 1;
    let skippedComment = true;
    while (skippedComment) {
      skippedComment = false;
      while (wsPos >= 0 && (text[wsPos] === ' ' || text[wsPos] === '\t' || text[wsPos] === '\r' || text[wsPos] === '\n')) {
        wsPos--;
      }
      if (wsPos >= 1 && text[wsPos - 1] === '*' && text[wsPos] === '/') {
        const blockStart = text.lastIndexOf('/*', wsPos - 2);
        if (blockStart >= 0) {
          wsPos = blockStart - 1;
          skippedComment = true;
          continue;
        }
      }
      if (wsPos >= 0) {
        const lineStart = text.lastIndexOf('\n', wsPos) + 1;
        const lineSlice = text.slice(lineStart, wsPos + 1);
        const commentIdx = lineSlice.indexOf('//');
        if (commentIdx >= 0) {
          wsPos = lineStart + commentIdx - 1;
          skippedComment = true;
        }
      }
    }
    if (wsPos < 0 || text[wsPos] !== ']') break;
    // Find matching '[' on the same or preceding lines
    let openPos = wsPos - 1;
    let depth = 1;
    while (openPos >= 0 && depth > 0) {
      if (text[openPos] === ']') depth++;
      else if (text[openPos] === '[') depth--;
      openPos--;
    }
    if (depth !== 0) break;
    pos = openPos + 1;
  }
  return pos < keywordIndex ? text.slice(pos, keywordIndex) : '';
}

export function extractSourceCatalogFromCSharpFiles(sources) {
  if (!(sources instanceof Map) || sources.size === 0) return { types: [] };

  const rawClassParts = [];
  const fieldsByClassName = new Map();
  const basesByClassName = new Map();
  const methodNamesByClassName = new Map();

  for (const [file, text] of sources.entries()) {
    if (!file.endsWith('.cs') || /^(?:test|tests|tools)\//i.test(file) || /(?:^|\/)Migrations\//i.test(file)) continue;

    const lineStarts = buildLineStarts(text);
    const nsMatch = /\bnamespace\s+([A-Za-z_][A-Za-z0-9_.]*)/.exec(text);
    const namespace = nsMatch ? nsMatch[1] : '';

    // Collect interface property declarations for general C# member-access resolution
    const ifaceRegex = /\b(?:public|internal|protected|private)?\s*(?:partial\s+)?interface\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?(?:\s*:\s*([^{\r\n]+))?\s*\{/g;
    let im;
    while ((im = ifaceRegex.exec(text)) !== null) {
      const ifaceName = im[1];
      const ifaceBasesRaw = (im[2] || '').replace(/\bwhere\s+[A-Za-z_][\s\S]*$/, '').trim();
      const openBraceIdx = im.index + im[0].length - 1;
      const closeBraceIdx = findMatchingBraceIndex(text, openBraceIdx);
      if (closeBraceIdx < 0) continue;
      const ifaceBody = text.slice(openBraceIdx + 1, closeBraceIdx);
      const ifaceMembers = fieldsByClassName.get(ifaceName) || new Map();
      fieldsByClassName.set(ifaceName, ifaceMembers);
      if (ifaceBasesRaw) {
        const list = basesByClassName.get(ifaceName) || [];
        for (const b of ifaceBasesRaw.split(',').map(s => s.trim()).filter(Boolean)) {
          if (!list.includes(b)) list.push(b);
        }
        basesByClassName.set(ifaceName, list);
      }
      for (const ipm of ifaceBody.matchAll(/(?:^|[\r\n;])\s*([A-Za-z_][A-Za-z0-9_.<>?]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{\s*get\b/g)) {
        const pType = unwrapFieldType(ipm[1]);
        const pName = ipm[2];
        if (!CSHARP_CONTROL_KEYWORDS.has(pType)) {
          ifaceMembers.set(pName, pType);
        }
      }
    }

    const classRegex = /\b(public|internal|protected|private)\s+((?:(?:abstract|sealed|static|partial)\s+)*)class\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?(?:\s*\(([^)]*)\))?(?:\s*:\s*([^{\r\n]+))?\s*\{/g;
    let cm;
    while ((cm = classRegex.exec(text)) !== null) {
      const attrBlock = extractPrecedingAttributeBlock(text, cm.index);
      const modifiers = cm[2] || '';
      const className = cm[3];
      const primaryCtor = cm[4] || '';
      const basesRaw = (cm[5] || '').replace(/\bwhere\s+[A-Za-z_][\s\S]*$/, '').trim();
      const openBraceIdx = cm.index + cm[0].length - 1;
      const closeBraceIdx = findMatchingBraceIndex(text, openBraceIdx);
      if (closeBraceIdx < 0) continue;

      const classLine = lineNumberAtOffset(lineStarts, cm.index);
      const classBody = text.slice(openBraceIdx + 1, closeBraceIdx);
      const classBodyStartOffset = openBraceIdx + 1;

      const bases = [];
      if (basesRaw) {
        let cur = '';
        let gDepth = 0;
        for (const ch of basesRaw) {
          if (ch === '<') gDepth++;
          else if (ch === '>') gDepth = Math.max(0, gDepth - 1);
          if (ch === ',' && gDepth === 0) {
            if (cur.trim()) bases.push(cur.trim());
            cur = '';
          } else {
            cur += ch;
          }
        }
        if (cur.trim()) bases.push(cur.trim());
      }

      const classFields = fieldsByClassName.get(className) || new Map();
      fieldsByClassName.set(className, classFields);
      const classBases = basesByClassName.get(className) || [];
      for (const b of bases) {
        if (!classBases.includes(b)) classBases.push(b);
      }
      basesByClassName.set(className, classBases);
      const classMethodNames = methodNamesByClassName.get(className) || new Set();
      methodNamesByClassName.set(className, classMethodNames);

      if (primaryCtor.trim()) {
        for (const pm of primaryCtor.matchAll(/(?:^|,)\s*(?:\[[^\]]+\]\s*)*([A-Za-z_][A-Za-z0-9_.<>?]+)\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
          classFields.set(pm[2], unwrapFieldType(pm[1]));
        }
      }

      for (const fm of classBody.matchAll(/\b(?:private|protected|internal|public)\s+(?:readonly\s+)?([A-Za-z_][A-Za-z0-9_.<>?]+)\s+(_?[A-Za-z_][A-Za-z0-9_]*)\s*[;=]/g)) {
        const fType = unwrapFieldType(fm[1]);
        const fName = fm[2];
        if (!CSHARP_CONTROL_KEYWORDS.has(fType)) {
          classFields.set(fName, fType);
        }
      }

      for (const cpm of classBody.matchAll(/\b(?:public|protected|internal|private)\s+(?:(?:virtual|override|abstract|sealed|new|required|internal)\s+)*([A-Za-z_][A-Za-z0-9_.<>?]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{\s*get\b/g)) {
        const pType = unwrapFieldType(cpm[1]);
        const pName = cpm[2];
        if (!CSHARP_CONTROL_KEYWORDS.has(pType) && !/^DbSet\s*</.test(pType)) {
          classFields.set(pName, pType);
        }
      }

      for (const mNameMatch of classBody.matchAll(/\b(?:public|protected|internal|private)\s+(?:(?:virtual|override|async|static|new|partial|sealed)\s+)*[A-Za-z_][A-Za-z0-9_.<>?[\]]*\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?\s*\(/g)) {
        if (!CSHARP_CONTROL_KEYWORDS.has(mNameMatch[1]) && mNameMatch[1] !== className) {
          classMethodNames.add(mNameMatch[1]);
        }
      }

      const properties = [];
      for (const pm of classBody.matchAll(/\bpublic\s+(?:virtual\s+)?(DbSet\s*<\s*[A-Za-z_][A-Za-z0-9_.]*\s*>)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g)) {
        const propLine = lineNumberAtOffset(lineStarts, classBodyStartOffset + pm.index);
        properties.push({
          name: pm[2],
          type: pm[1].replace(/\s+/g, ''),
          line: propLine
        });
      }

      rawClassParts.push({
        name: className,
        qualifiedName: namespace ? `${namespace}.${className}` : className,
        file,
        line: classLine,
        isAbstract: /\babstract\b/.test(modifiers),
        isStatic: /\bstatic\b/.test(modifiers),
        bases,
        attributes: parseAttributeBlock(attrBlock),
        properties,
        text,
        lineStarts,
        classBody,
        classBodyStartOffset
      });
    }
  }

  function resolveMemberTypeOnClass(typeName, memberName, visited = new Set()) {
    if (!typeName || !memberName || visited.has(typeName)) return null;
    visited.add(typeName);
    const own = fieldsByClassName.get(typeName)?.get(memberName);
    if (own) return own;
    for (const b of basesByClassName.get(typeName) || []) {
      const bShort = shortTypeName(b);
      const inherited = resolveMemberTypeOnClass(bShort, memberName, visited);
      if (inherited) return inherited;
    }
    return null;
  }

  const types = [];
  for (const part of rawClassParts) {
    const classFields = fieldsByClassName.get(part.name) || new Map();
    const classMethodNames = methodNamesByClassName.get(part.name) || new Set();
    const methods = [];

    const methodRegex = /\b(public|protected|internal|private)\s+((?:(?:virtual|override|async|static|new|partial|sealed)\s+)*)([A-Za-z_][A-Za-z0-9_.<>?[\]]*)\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]+>)?\s*\(([^)]*)\)/g;
    let mm;
    while ((mm = methodRegex.exec(part.classBody)) !== null) {
      const visibility = mm[1];
      const mModifiers = mm[2] || '';
      const returnType = mm[3];
      const methodName = mm[4];
      const paramsText = mm[5] || '';

      if (methodName === part.name || CSHARP_CONTROL_KEYWORDS.has(methodName) || CSHARP_CONTROL_KEYWORDS.has(returnType)) {
        continue;
      }

      const afterSigIdx = mm.index + mm[0].length;
      const afterSigSlice = part.classBody.slice(afterSigIdx, afterSigIdx + 240);
      const bodyStartMatch = /^(?:\s*where\s+[^{;=>]+)*\s*(\{|=>)/.exec(afterSigSlice);
      if (!bodyStartMatch) continue;

      const mAttrBlock = extractPrecedingAttributeBlock(part.classBody, mm.index);
      let bodyText = '';
      let bodyStartInClass = afterSigIdx + bodyStartMatch.index;
      if (bodyStartMatch[1] === '{') {
        const absOpenBrace = part.classBodyStartOffset + afterSigIdx + bodyStartMatch.index + bodyStartMatch[0].length - 1;
        const absCloseBrace = findMatchingBraceIndex(part.text, absOpenBrace);
        if (absCloseBrace > absOpenBrace) {
          bodyText = part.text.slice(absOpenBrace + 1, absCloseBrace);
          bodyStartInClass = absOpenBrace + 1 - part.classBodyStartOffset;
          methodRegex.lastIndex = absCloseBrace + 1 - part.classBodyStartOffset;
        }
      } else {
        const exprEnd = part.classBody.indexOf(';', afterSigIdx + bodyStartMatch.index);
        if (exprEnd > afterSigIdx) {
          bodyText = part.classBody.slice(afterSigIdx + bodyStartMatch.index + bodyStartMatch[0].length, exprEnd);
          bodyStartInClass = afterSigIdx + bodyStartMatch.index + bodyStartMatch[0].length;
          methodRegex.lastIndex = exprEnd + 1;
        }
      }

      const methodKeywordOffset = part.classBodyStartOffset + mm.index;
      const methodLine = lineNumberAtOffset(part.lineStarts, methodKeywordOffset);
      const mAttrs = parseAttributeBlock(mAttrBlock);

      const localTypes = new Map(classFields);
      let isExtension = false;
      let firstParamType = null;
      if (paramsText.trim()) {
        const paramParts = paramsText.split(',');
        for (let pi = 0; pi < paramParts.length; pi++) {
          const pClean = paramParts[pi].replace(/\[[^\]]+\]/g, '').trim();
          if (pi === 0 && /^this\s+/.test(pClean)) isExtension = true;
          const pm = /^(?:this\s+)?([A-Za-z_][A-Za-z0-9_.<>?]+)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(pClean);
          if (pm) {
            const uType = unwrapFieldType(pm[1]);
            if (pi === 0 && isExtension) {
              firstParamType = uType;
              localTypes.set(pm[2], uType);
            }
          }
        }
      }

      const calls = [];
      if (bodyText) {
        // 1. Two-hop property/field member calls: receiver.SubMember.Method(...)
        for (const cm3 of bodyText.matchAll(/(?:^|[^.\w])(_?[A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(/g)) {
          const recv1 = cm3[1];
          const recv2 = cm3[2];
          const cName = cm3[3];
          if (recv2 === 'Value' || CSHARP_CONTROL_KEYWORDS.has(recv1) || CSHARP_CONTROL_KEYWORDS.has(cName)) continue;
          const outerType = localTypes.get(recv1) || resolveMemberTypeOnClass(part.name, recv1) || null;
          if (!outerType) continue;
          const innerType = resolveMemberTypeOnClass(shortTypeName(outerType), recv2);
          if (!innerType) continue;
          const callLine = lineNumberAtOffset(part.lineStarts, part.classBodyStartOffset + bodyStartInClass + cm3.index);
          calls.push({
            name: cName,
            receiver: `${recv1}.${recv2}`,
            receiverType: innerType,
            line: callLine
          });
        }

        // 2. Direct receiver.Method(...) or receiver.Value.Method(...)
        for (const cm2 of bodyText.matchAll(/(?:^|[^.\w])(_?[A-Za-z_][A-Za-z0-9_]*)(?:\s*\.\s*Value)?\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(/g)) {
          const recv = cm2[1];
          const cName = cm2[2];
          if (CSHARP_CONTROL_KEYWORDS.has(recv) || CSHARP_CONTROL_KEYWORDS.has(cName)) continue;
          const recvType = localTypes.get(recv) || resolveMemberTypeOnClass(part.name, recv) || null;
          if (!recvType) continue;
          const callLine = lineNumberAtOffset(part.lineStarts, part.classBodyStartOffset + bodyStartInClass + cm2.index);
          calls.push({
            name: cName,
            receiver: recv,
            receiverType: recvType,
            line: callLine
          });
        }

        // 3. Unqualified same-class helper calls: HelperMethod(...) only if HelperMethod is a method of this class
        if (classMethodNames.size > 1) {
          for (const hm of bodyText.matchAll(/(?:^|[^.\w])(?:await\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(/g)) {
            const hName = hm[1];
            if (hName === methodName || !classMethodNames.has(hName)) continue;
            const callLine = lineNumberAtOffset(part.lineStarts, part.classBodyStartOffset + bodyStartInClass + hm.index);
            calls.push({
              name: hName,
              receiver: '',
              receiverType: null,
              line: callLine
            });
          }
        }
      }

      methods.push({
        name: methodName,
        visibility,
        returnType,
        isStatic: /\bstatic\b/.test(mModifiers),
        isExtension,
        firstParamType,
        line: methodLine,
        attributes: mAttrs,
        calls
      });
    }

    types.push({
      name: part.name,
      qualifiedName: part.qualifiedName,
      file: part.file,
      line: part.line,
      isAbstract: part.isAbstract,
      isStatic: part.isStatic,
      bases: part.bases,
      attributes: part.attributes,
      properties: part.properties,
      methods
    });
  }

  return { types };
}

export function buildStaticRouteAndEfIndex({ catalog, efModel, sources }) {
  const controllerActions = [];
  let types = catalog?.types ? [...catalog.types] : [];
  if (sources instanceof Map && sources.size > 0 && types.length === 0) {
    types = extractSourceCatalogFromCSharpFiles(sources).types;
  }

  const typeByName = new Map();
  const partialMethodsByClassName = new Map();
  for (const t of types) {
    typeByName.set(t.name, t);
    if (t.qualifiedName) typeByName.set(t.qualifiedName, t);
    const list = partialMethodsByClassName.get(t.name) || [];
    for (const m of t.methods || []) list.push(m);
    partialMethodsByClassName.set(t.name, list);
  }

  // Discover custom route attributes deriving from RouteAttribute / IRouteTemplateProvider / HttpMethodAttribute
  const routeAttrNames = new Set(['Route', 'RouteAttribute', 'IRouteTemplateProvider']);
  const ROUTE_BASE_TYPES = new Set(['RouteAttribute', 'IRouteTemplateProvider', 'HttpMethodAttribute']);
  let routeAttrAdded = true;
  while (routeAttrAdded) {
    routeAttrAdded = false;
    for (const t of types) {
      const short = t.name.replace(/Attribute$/, '');
      if (routeAttrNames.has(short) && routeAttrNames.has(t.name)) continue;
      const derivesFromRoute = (t.bases || []).some(b => {
        const bShort = shortTypeName(b);
        const bNoAttr = bShort.replace(/Attribute$/, '');
        return ROUTE_BASE_TYPES.has(bShort) || routeAttrNames.has(bShort) || routeAttrNames.has(bNoAttr);
      });
      if (derivesFromRoute) {
        routeAttrNames.add(short);
        routeAttrNames.add(t.name);
        routeAttrAdded = true;
      }
    }
  }

  // Discover ActionMethodSelectorAttribute / ActionConstraintAttribute subclasses
  const selectorAttrNames = new Set(['FormValueRequired', 'FormValueAbsent', 'ActionMethodSelector']);
  const SELECTOR_BASE_TYPES = new Set(['ActionMethodSelectorAttribute', 'ActionConstraintAttribute', 'IActionConstraint', 'FormValueRequiredAttribute']);
  let selectorAttrAdded = true;
  while (selectorAttrAdded) {
    selectorAttrAdded = false;
    for (const t of types) {
      const short = t.name.replace(/Attribute$/, '');
      if (selectorAttrNames.has(short) && selectorAttrNames.has(t.name)) continue;
      const derivesFromSelector = (t.bases || []).some(b => {
        const bShort = shortTypeName(b);
        const bNoAttr = bShort.replace(/Attribute$/, '');
        return SELECTOR_BASE_TYPES.has(bShort) || selectorAttrNames.has(bShort) || selectorAttrNames.has(bNoAttr);
      });
      if (derivesFromSelector) {
        selectorAttrNames.add(short);
        selectorAttrNames.add(t.name);
        selectorAttrAdded = true;
      }
    }
  }

  function resolveControllerArea(type, visited = new Set()) {
    if (!type) return null;
    const key = type.qualifiedName || type.name;
    if (visited.has(key)) return null;
    visited.add(key);
    const ownArea = (type.attributes || []).find(a => a.name === 'Area' && typeof a.value === 'string')?.value;
    if (ownArea) return ownArea;
    for (const b of type.bases || []) {
      const bShort = shortTypeName(b);
      const baseType = typeByName.get(b) || typeByName.get(bShort);
      if (baseType) {
        const baseArea = resolveControllerArea(baseType, visited);
        if (baseArea) return baseArea;
      }
    }
    const fileArea = /(?:^|\/)Areas\/([^/]+)\/Controllers\//i.exec(type.file || '');
    return fileArea ? fileArea[1] : null;
  }

  function stripRouteConstraints(routeStr) {
    if (typeof routeStr !== 'string') return '';
    return routeStr.replace(/\{([A-Za-z0-9_?*]+):[^{}]+\}/g, '{$1}');
  }

  function isRouteAttribute(attr) {
    if (!attr || typeof attr.value !== 'string') return false;
    return routeAttrNames.has(attr.name) || (attr.rawName ? routeAttrNames.has(attr.rawName) : false);
  }

  for (const type of types) {
    if (type.isAbstract || type.kind === 'InterfaceDeclaration') continue;

    // 1. Razor Pages PageModel handlers (OnGet, OnPost, OnPostAsync, OnPostUpdate, ...)
    const isPageModel = (type.bases || []).some(b => b === 'PageModel' || b.endsWith('.PageModel')) || /\.cshtml\.cs$/i.test(type.file || '');
    if (isPageModel && type.file) {
      const pageRoutes = deriveRazorPageRoutesFromFile(type.file);
      for (const method of type.methods || []) {
        const hm = /^On(Get|Post|Put|Delete|Patch|Head|Options)([A-Za-z0-9_]*?)(?:Async)?$/i.exec(method.name);
        if (!hm) continue;
        const verb = hm[1].toUpperCase();
        const handlerName = hm[2] || '';
        for (const pr of pageRoutes) {
          if (!handlerName) {
            controllerActions.push({
              verb,
              routeTemplate: pr,
              isLiteralRoute: true,
              controllerType: type.name,
              actionName: method.name,
              effectiveActionName: method.name,
              areaName: null,
              file: type.file,
              line: method.line,
              symbol: `${type.name}.${method.name}`,
              attributes: method.attributes || [],
              calls: method.calls || [],
              ownerType: type
            });
          } else {
            const subRoute = normalizeRoute(`${pr === '/' ? '' : pr}/${handlerName}`);
            controllerActions.push({
              verb,
              routeTemplate: subRoute,
              isLiteralRoute: true,
              controllerType: type.name,
              actionName: method.name,
              effectiveActionName: method.name,
              areaName: null,
              file: type.file,
              line: method.line,
              symbol: `${type.name}.${method.name}`,
              attributes: method.attributes || [],
              calls: method.calls || [],
              ownerType: type
            });
          }
        }
      }
      continue;
    }

    // 2. MinimalApi IEndpoint (AddRoute -> app.MapGet/Post/Put/Delete + HandleAsync)
    const isMinimalEndpoint = (type.bases || []).some(b => /^IEndpoint\b/.test(b) || b.includes('.IEndpoint<'));
    if (isMinimalEndpoint && type.file && sources instanceof Map && sources.has(type.file)) {
      const srcText = sources.get(type.file) || '';
      const handleMethod = (type.methods || []).find(m => m.name === 'HandleAsync') || (type.methods || [])[0];
      if (handleMethod) {
        for (const mm of srcText.matchAll(/\.\s*Map(Get|Post|Put|Delete|Patch)\s*\(\s*"([^"]+)"/gi)) {
          const verb = mm[1].toUpperCase();
          const routeTemplate = normalizeRoute(mm[2]);
          controllerActions.push({
            verb,
            routeTemplate,
            isLiteralRoute: !routeTemplate.includes('{'),
            controllerType: type.name,
            actionName: handleMethod.name,
            effectiveActionName: handleMethod.name,
            areaName: null,
            file: type.file,
            line: handleMethod.line,
            symbol: `${type.name}.${handleMethod.name}`,
            attributes: handleMethod.attributes || [],
            calls: handleMethod.calls || [],
            ownerType: type
          });
        }
      }
    }

    // 3. MVC / WebAPI Controllers and Ardalis EndpointBase
    const isController = type.name.endsWith('Controller') ||
      (type.attributes || []).some(a => a.name === 'ApiController' || a.name === 'Controller') ||
      (type.bases || []).some(b => b.includes('Controller') || b.includes('EndpointBase'));
    if (!isController) continue;
    const controllerShort = type.name.replace(/Controller$/, '');
    const areaName = resolveControllerArea(type);
    const classRoutes = (type.attributes || []).filter(isRouteAttribute).map(a => a.value);
    const prefixes = classRoutes.length ? classRoutes : [''];

    for (const method of type.methods || []) {
      if (method.visibility && method.visibility !== 'public') continue;
      const verbAttrs = (method.attributes || []).filter(a => /^(?:Http)?(Get|Post|Put|Delete|Patch|Head|Options)$/i.test(a.name));
      const methodRoutes = (method.attributes || []).filter(isRouteAttribute);
      const actionNameAttr = (method.attributes || []).find(a => a.name === 'ActionName' && typeof a.value === 'string')?.value || null;
      const effectiveActionName = actionNameAttr || method.name;
      const entries = [];
      if (verbAttrs.length) {
        for (const va of verbAttrs) {
          const verb = va.name.replace(/^Http/i, '').toUpperCase();
          if (typeof va.value === 'string' && va.value.length > 0) {
            entries.push({ verb, template: va.value });
          } else if (methodRoutes.length) {
            for (const mr of methodRoutes) entries.push({ verb, template: mr.value });
          } else {
            entries.push({ verb, template: '' });
          }
        }
      } else if (methodRoutes.length) {
        for (const mr of methodRoutes) {
          entries.push({ verb: 'GET', template: mr.value });
        }
      } else if (!classRoutes.length && (!method.returnType || /ActionResult|JsonResult|ViewResult|PartialViewResult|IResult/i.test(method.returnType))) {
        entries.push({ verb: 'GET', template: '' });
      }

      for (const { verb, template } of entries) {
        const isAbs = template.startsWith('/') || template.startsWith('~/');
        for (const prefix of (isAbs ? [''] : prefixes)) {
          const candidateTemplates = [];
          if (!template && !prefix) {
            if (areaName) {
              candidateTemplates.push(`${areaName}/${controllerShort}/${effectiveActionName}`);
              candidateTemplates.push(`${areaName}/${controllerShort}/${effectiveActionName}/{id}`);
            } else {
              candidateTemplates.push(`${controllerShort}/${effectiveActionName}`);
              candidateTemplates.push(`${controllerShort}/${effectiveActionName}/{id}`);
            }
          } else {
            candidateTemplates.push([prefix, template].filter(Boolean).join('/'));
          }

          for (const rawTpl of candidateTemplates) {
            const rawCombined = stripRouteConstraints(normalizeRoute(rawTpl));
            const pascalRoute = rawCombined
              .replace(/\[area\]/gi, areaName || '')
              .replace(/\[controller\]/gi, controllerShort)
              .replace(/\[action\]/gi, effectiveActionName);
            const slugRoute = rawCombined
              .replace(/\[area\]/gi, slugifySegment(areaName || ''))
              .replace(/\[controller\]/gi, slugifySegment(controllerShort))
              .replace(/\[action\]/gi, slugifySegment(effectiveActionName));
            const routeVariants = new Map();
            routeVariants.set(pascalRoute.toLowerCase(), pascalRoute);
            routeVariants.set(slugRoute.toLowerCase(), slugRoute);
            for (const combined of routeVariants.values()) {
              controllerActions.push({
                verb,
                routeTemplate: combined,
                isLiteralRoute: !combined.includes('{'),
                controllerType: type.name,
                controllerShort,
                actionName: method.name,
                effectiveActionName,
                areaName: areaName || null,
                file: type.file,
                line: method.line,
                symbol: `${type.name}.${method.name}`,
                attributes: method.attributes || [],
                calls: method.calls || [],
                ownerType: type
              });
            }
          }
        }
      }
    }
  }

  // Index service / handler implementations for static downstream resolution
  const serviceMethods = [];
  let genericRepositoryType = null;
  const repoTypes = types.filter(t =>
    !t.isAbstract &&
    t.kind !== 'InterfaceDeclaration' &&
    (t.bases || []).some(b => /^I(?:Read)?Repository(?:Base)?\s*</.test(b) || /\.I(?:Read)?Repository(?:Base)?\s*</.test(b))
  );
  if (repoTypes.length === 1) {
    genericRepositoryType = repoTypes[0];
  }

  for (const type of types) {
    if (type.isAbstract || type.kind === 'InterfaceDeclaration' || type.name.endsWith('Controller')) continue;
    for (const method of type.methods || []) {
      serviceMethods.push({
        typeName: type.name,
        qualifiedName: type.qualifiedName,
        bases: type.bases || [],
        isExtension: Boolean(method.isExtension),
        firstParamType: method.firstParamType || null,
        methodName: method.name,
        file: type.file,
        line: method.line,
        symbol: `${type.name}.${method.name}`,
        calls: method.calls || [],
        ownerType: type
      });
    }
  }

  function expandCallsWithSameClassHelpers(ownerType, initialCalls) {
    const result = [];
    const seenMethods = new Set();
    const allOwnerMethods = partialMethodsByClassName.get(ownerType?.name) || ownerType?.methods || [];
    const visitCalls = (calls, depth) => {
      for (const call of calls || []) {
        result.push(call);
        if (depth < 3 && !call.receiver && allOwnerMethods.length) {
          const helpers = allOwnerMethods.filter(m => m.name === call.name);
          for (const helper of helpers) {
            const hKey = `${helper.line}:${helper.name}`;
            if (!seenMethods.has(hKey)) {
              seenMethods.add(hKey);
              visitCalls(helper.calls || [], depth + 1);
            }
          }
        }
      }
    };
    visitCalls(initialCalls, 0);
    return result;
  }

  function matchesReceiverType(sm, receiverType) {
    if (!receiverType) return true;
    const recvShort = shortTypeName(receiverType);
    const recvNoGen = stripGenericArgs(receiverType);
    if (sm.typeName === recvShort || sm.qualifiedName === recvNoGen) return true;
    if (sm.isExtension && sm.firstParamType) {
      const extShort = shortTypeName(sm.firstParamType);
      if (extShort === recvShort) return true;
    }
    return (sm.bases || []).some(b => {
      const bShort = shortTypeName(b);
      const bNoGen = stripGenericArgs(b);
      return bShort === recvShort || bNoGen === recvNoGen || bNoGen.endsWith('.' + recvShort);
    });
  }

  function resolveDownstreamChain(actionEntry) {
    const actionCalls = expandCallsWithSameClassHelpers(actionEntry.ownerType, actionEntry.calls || []);
    const serviceTargets = [];
    const seenServiceSymbols = new Set();
    const addServiceTarget = (sm) => {
      if (!sm || seenServiceSymbols.has(sm.symbol)) return;
      seenServiceSymbols.add(sm.symbol);
      serviceTargets.push(sm);
    };

    for (const call of actionCalls) {
      // 1. MediatR IMediator.Send(new TRequest(...)) -> IRequestHandler<TRequest, ...>.Handle
      if (call.name === 'Send' && call.receiverType && /(?:^|\.)IMediator$/i.test(stripGenericArgs(call.receiverType))) {
        const argType = call.argumentTypes?.[0];
        if (argType) {
          const reqShort = shortTypeName(argType);
          const handlerMatches = serviceMethods.filter(sm =>
            sm.methodName === 'Handle' &&
            (sm.bases || []).some(b => b.includes('IRequestHandler') && new RegExp(`\\b${reqShort}\\b`).test(b))
          );
          if (handlerMatches.length === 1) {
            addServiceTarget(handlerMatches[0]);
            continue;
          }
        }
      }

      // 2. DI Service interface/class method call
      if (!call.receiverType && (!call.receiver || !actionEntry.controllerType?.endsWith('Controller'))) continue;
      if (call.receiverType && /(?:^|\.)(?:ILogger|IAppLogger|SignInManager|UserManager|RoleManager|IMemoryCache|IUriComposer)\b/.test(call.receiverType)) {
        continue;
      }
      const svcMatches = serviceMethods.filter(sm =>
        sm.methodName === call.name && matchesReceiverType(sm, call.receiverType)
      );
      if (svcMatches.length === 1) {
        addServiceTarget(svcMatches[0]);
      } else if (svcMatches.length >= 2) {
        // Check Decorator pattern: candidate A delegates to candidate B with same method name
        if (svcMatches.length === 2) {
          const [a, b] = svcMatches;
          const aDelegatesToB = (a.calls || []).some(c => c.name === call.name && matchesReceiverType(b, c.receiverType));
          const bDelegatesToA = (b.calls || []).some(c => c.name === call.name && matchesReceiverType(a, c.receiverType));
          if (aDelegatesToB && !bDelegatesToA) {
            addServiceTarget(a);
            addServiceTarget(b);
            continue;
          } else if (bDelegatesToA && !aDelegatesToB) {
            addServiceTarget(b);
            addServiceTarget(a);
            continue;
          }
        }
        // Prefer primary implementation whose class name matches interface name without leading 'I'
        const recvShort = shortTypeName(call.receiverType || '');
        const expectedImplName = /^I[A-Z]/.test(recvShort) ? recvShort.slice(1) : recvShort;
        const primaryImpls = svcMatches.filter(sm => sm.typeName === expectedImplName);
        if (primaryImpls.length >= 1) {
          primaryImpls.sort((x, y) => x.line - y.line);
          addServiceTarget(primaryImpls[0]);
        } else if (new Set(svcMatches.map(sm => sm.typeName)).size === 1) {
          const sortedOverloads = [...svcMatches].sort((x, y) => x.line - y.line);
          addServiceTarget(sortedOverloads[0]);
        }
      }
    }

    // 3. Check if action or resolved services call generic repository (IRepository<T> / IReadRepository<T>)
    let repositoryTarget = null;
    if (genericRepositoryType) {
      const allRelevantCalls = [...actionCalls];
      for (const st of serviceTargets) {
        allRelevantCalls.push(...expandCallsWithSameClassHelpers(st.ownerType, st.calls || []));
      }
      const repoMethods = [];
      for (const c of allRelevantCalls) {
        if (c.receiverType && /(?:^|\.)I(?:Read)?Repository(?:Base)?\s*</.test(c.receiverType)) {
          if (!repoMethods.includes(c.name)) repoMethods.push(c.name);
        }
      }
      if (repoMethods.length > 0) {
        let repoLine = genericRepositoryType.line || 1;
        if (sources instanceof Map && sources.has(genericRepositoryType.file)) {
          const repoSrc = sources.get(genericRepositoryType.file) || '';
          const ctorMatch = new RegExp(`\\bpublic\\s+${genericRepositoryType.name}\\s*\\(`).exec(repoSrc);
          if (ctorMatch) {
            repoLine = repoSrc.slice(0, ctorMatch.index).split('\n').length;
          }
        }
        repositoryTarget = {
          file: genericRepositoryType.file,
          line: repoLine,
          symbol: `${genericRepositoryType.name}.${repoMethods.join(',')}`
        };
      }
    }

    return {
      serviceTarget: serviceTargets[0] || null,
      serviceTargets,
      repositoryTarget
    };
  }

  // Index EF table mappings (both RESOLVED and UNVERIFIED with source evidence; prefer RESOLVED and DEFAULT over OWNED_ONE)
  const tableMap = new Map();
  for (const mapping of efModel?.mappings || []) {
    if (typeof mapping.table !== 'string' || !mapping.table.trim()) continue;
    const ev = Array.isArray(mapping.evidence) && mapping.evidence.length
      ? mapping.evidence.at(-1)
      : null;
    if (!ev?.file && mapping.status !== 'RESOLVED') continue;
    const key = mapping.table.toLowerCase();
    const existing = tableMap.get(key);
    if (existing) {
      const existingIsPrimary = existing.strategy === 'DEFAULT' || existing.status === 'RESOLVED';
      const candidateIsOwned = mapping.strategy && mapping.strategy !== 'DEFAULT';
      if (existingIsPrimary && candidateIsOwned) continue;
    }
    tableMap.set(key, {
      table: mapping.table,
      entity: mapping.entity,
      context: mapping.context,
      strategy: mapping.strategy || 'DEFAULT',
      status: mapping.status,
      file: ev?.file ?? null,
      line: ev?.line ?? null,
      confidence: mapping.status === 'RESOLVED' ? (mapping.confidence ?? 0.95) : 0.9,
      reasons: mapping.reasons || ['EF_FLUENT_TABLE']
    });
  }

  // Index IdentityDbContext standard AspNet* tables if an IdentityDbContext subclass exists in catalog
  const identityCtxType = types.find(t => (t.bases || []).some(b => b.includes('IdentityDbContext')));
  if (identityCtxType?.file) {
    for (const idTable of ['AspNetUsers', 'AspNetRoles', 'AspNetUserRoles', 'AspNetUserClaims', 'AspNetRoleClaims', 'AspNetUserLogins', 'AspNetUserTokens']) {
      if (!tableMap.has(idTable.toLowerCase())) {
        tableMap.set(idTable.toLowerCase(), {
          table: idTable,
          entity: 'ApplicationUser',
          context: identityCtxType.qualifiedName || identityCtxType.name,
          strategy: 'IDENTITY_CONVENTION',
          status: 'RESOLVED',
          file: identityCtxType.file,
          line: identityCtxType.line || 1,
          confidence: 0.9,
          reasons: ['EF_IDENTITY_TABLE_CONVENTION']
        });
      }
    }
  }

  // Source syntax scan for .ToTable("..."), [Table("...")], .UsingEntity<...>("..."), and IEntityTypeConfiguration<TEntity>
  if (sources instanceof Map) {
    for (const [file, text] of sources.entries()) {
      if (!file.endsWith('.cs') || /(?:^|\/)Migrations\//i.test(file) || /^(?:test|tests)\//i.test(file)) continue;
      for (const m of text.matchAll(/\.ToTable\s*\(\s*"([^"\\]+)"\s*\)/g)) {
        const line = text.slice(0, m.index).split('\n').length;
        const tableName = m[1];
        if (!tableMap.has(tableName.toLowerCase())) {
          tableMap.set(tableName.toLowerCase(), {
            table: tableName,
            entity: null,
            context: null,
            file,
            line,
            confidence: 0.9,
            reasons: ['EF_FLUENT_TABLE']
          });
        }
      }
      for (const m of text.matchAll(/\[Table\s*\(\s*"([^"\\]+)"\s*\)\]/g)) {
        const line = text.slice(0, m.index).split('\n').length;
        const tableName = m[1];
        if (!tableMap.has(tableName.toLowerCase())) {
          tableMap.set(tableName.toLowerCase(), {
            table: tableName,
            entity: null,
            context: null,
            file,
            line,
            confidence: 0.9,
            reasons: ['EF_TABLE_ATTRIBUTE']
          });
        }
      }
      for (const m of text.matchAll(/\.UsingEntity(?:<[^>]+>+)?\s*\(\s*"([^"\\]+)"/g)) {
        const line = text.slice(0, m.index).split('\n').length;
        const tableName = m[1];
        if (!tableMap.has(tableName.toLowerCase())) {
          tableMap.set(tableName.toLowerCase(), {
            table: tableName,
            entity: null,
            context: null,
            file,
            line,
            confidence: 0.9,
            reasons: ['EF_JOIN_TABLE_CONFIG']
          });
        }
      }
      for (const m of text.matchAll(/\bIEntityTypeConfiguration\s*<\s*([A-Za-z_][A-Za-z0-9_]*)\s*>/g)) {
        const line = text.slice(0, m.index).split('\n').length;
        const entityName = m[1];
        if (!tableMap.has(entityName.toLowerCase())) {
          tableMap.set(entityName.toLowerCase(), {
            table: entityName,
            entity: entityName,
            context: null,
            file,
            line,
            confidence: 0.9,
            reasons: ['EF_ENTITY_CONFIGURATION']
          });
        }
      }
    }
  }

  // Index DbSet<TEntity> properties on DbContext classes in catalog
  for (const type of types) {
    const isDbCtx = (type.bases || []).some(b => b.includes('DbContext')) || type.name.endsWith('DbContext');
    if (!isDbCtx) continue;
    for (const prop of type.properties || []) {
      const dm = /^(?:Microsoft\.EntityFrameworkCore\.)?DbSet\s*<\s*([^>]+)\s*>$/.exec(prop.type || '');
      if (!dm || !prop.name) continue;
      const entityShort = shortTypeName(dm[1].trim());
      for (const tableCandidate of [prop.name, entityShort]) {
        if (!tableCandidate) continue;
        const key = tableCandidate.toLowerCase();
        if (!tableMap.has(key)) {
          tableMap.set(key, {
            table: tableCandidate,
            entity: dm[1].trim(),
            context: type.qualifiedName || type.name,
            strategy: 'DBSET_CONVENTION',
            status: 'RESOLVED',
            file: type.file,
            line: prop.line || type.line || 1,
            confidence: 0.9,
            reasons: ['EF_DBSET_CONVENTION']
          });
        }
      }
    }
  }

  function dedupeActionsByLocation(actions) {
    const byLoc = new Map();
    for (const a of actions) {
      const k = `${a.file}:${a.line}:${a.symbol}`;
      if (!byLoc.has(k)) byLoc.set(k, a);
    }
    return [...byLoc.values()];
  }

  function extractSubmittedFormKeys(requestContext) {
    const keys = new Set();
    let hasFormEvidence = false;
    if (!requestContext || typeof requestContext !== 'object') {
      return { keys, hasFormEvidence };
    }
    const sourcesToRead = [
      requestContext,
      ...(Array.isArray(requestContext.networkCandidates) && requestContext.networkCandidates.length === 1
        ? [requestContext.networkCandidates[0]]
        : [])
    ];
    for (const src of sourcesToRead) {
      if (!src || typeof src !== 'object') continue;
      if (src.clickedElement && typeof src.clickedElement === 'object') {
        if (typeof src.clickedElement.name === 'string' && src.clickedElement.name.trim()) {
          keys.add(src.clickedElement.name.trim().toLowerCase());
          hasFormEvidence = true;
        }
        if (typeof src.clickedElement.value === 'string' && src.clickedElement.value.trim()) {
          keys.add(src.clickedElement.value.trim().toLowerCase());
          hasFormEvidence = true;
        }
      }
      if (typeof src.buttonName === 'string' && src.buttonName.trim()) {
        keys.add(src.buttonName.trim().toLowerCase());
        hasFormEvidence = true;
      }
      if (Array.isArray(src.formFields)) {
        hasFormEvidence = true;
        for (const f of src.formFields) {
          if (typeof f === 'string' && f.trim()) {
            keys.add(f.trim().toLowerCase());
          } else if (f && typeof f === 'object' && typeof f.name === 'string' && f.name.trim()) {
            if (f.value === undefined || f.value === null || String(f.value) !== '') {
              keys.add(f.name.trim().toLowerCase());
            }
          }
        }
      } else if (src.formFields && typeof src.formFields === 'object') {
        hasFormEvidence = true;
        for (const [k, v] of Object.entries(src.formFields)) {
          if (k.trim() && v !== undefined && v !== null && String(v) !== '') {
            keys.add(k.trim().toLowerCase());
          }
        }
      }
    }
    return { keys, hasFormEvidence };
  }

  function getActionSelectorAttributes(action) {
    return (action.attributes || []).filter(attr =>
      selectorAttrNames.has(attr.name) || (attr.rawName ? selectorAttrNames.has(attr.rawName) : false)
    );
  }

  function actionMatchesFormSelectors(action, submittedKeys) {
    const selAttrs = getActionSelectorAttributes(action);
    if (selAttrs.length === 0) return true;
    for (const attr of selAttrs) {
      const reqNames = (Array.isArray(attr.values) && attr.values.length > 0
        ? attr.values
        : (typeof attr.value === 'string' && attr.value ? [attr.value] : [])
      ).map(s => s.trim().toLowerCase()).filter(Boolean);
      if (reqNames.length === 0) return false;
      const isInverse = attr.name === 'FormValueAbsent' || attr.rawName === 'FormValueAbsent' || Boolean(attr.inverse);
      const isMatchAll = /\bMatchAll\b/i.test(attr.rawArgs || '') || attr.match === 'MatchAll';
      const isStartsWith = /\bStartsWith\b/i.test(attr.rawArgs || '') || attr.operator === 'StartsWith';
      const checkKey = (rk) => {
        const present = isStartsWith
          ? [...submittedKeys].some(k => k.startsWith(rk))
          : submittedKeys.has(rk);
        return isInverse ? !present : present;
      };
      const matched = isMatchAll ? reqNames.every(checkKey) : reqNames.some(checkKey);
      if (!matched) return false;
    }
    return true;
  }

  function pickPreferredControllerAction(actions, requestContext = null) {
    if (actions.length === 0) return null;
    const { keys: submittedKeys, hasFormEvidence } = extractSubmittedFormKeys(requestContext);

    if (actions.length === 1) {
      const only = actions[0];
      const selAttrs = getActionSelectorAttributes(only);
      if (selAttrs.length > 0 && hasFormEvidence && submittedKeys.size > 0) {
        if (!actionMatchesFormSelectors(only, submittedKeys)) return null;
      }
      return only;
    }

    // Multiple candidate actions for the same HTTP method + route:
    // Disambiguate strictly via general [FormValueRequired] / ActionMethodSelector matching against submitted form fields / clicked button.
    // Without matching form evidence, fail closed (null -> ambiguous, no binding).
    if (!hasFormEvidence) {
      return null;
    }

    const withSelectors = actions.filter(a => getActionSelectorAttributes(a).length > 0);
    const withoutSelectors = actions.filter(a => getActionSelectorAttributes(a).length === 0);

    const matchingWithSelectors = withSelectors.filter(a => actionMatchesFormSelectors(a, submittedKeys));
    if (matchingWithSelectors.length === 1) {
      return matchingWithSelectors[0];
    }
    if (matchingWithSelectors.length > 1) {
      return null;
    }
    if (withSelectors.length > 0 && withoutSelectors.length === 1) {
      return withoutSelectors[0];
    }
    return null;
  }

  function matchControllerRoute(httpMethod, rawRouteOrPath, roleFilter = null, rawUrlPath = null, requestContext = null) {
    let effectiveRoleFilter = roleFilter;
    let effectiveRawUrlPath = rawUrlPath;
    let effectiveContext = requestContext;
    if (roleFilter && typeof roleFilter === 'object') {
      effectiveContext = roleFilter;
      effectiveRoleFilter = roleFilter.roleFilter ?? null;
      effectiveRawUrlPath = roleFilter.rawUrlPath ?? rawUrlPath;
    }

    const verb = (httpMethod || 'GET').toUpperCase();
    const routeInputs = [effectiveRawUrlPath, rawRouteOrPath].filter(Boolean).map(r => stripRouteConstraints(normalizeRoute(r)));
    if (routeInputs.length === 0) return null;

    const filterByRole = (ca) => {
      if (ca.verb !== verb) return false;
      if (effectiveRoleFilter === 'API' && !/api/i.test(ca.file) && !ca.routeTemplate.toLowerCase().startsWith('/api/')) return false;
      if (effectiveRoleFilter === 'WEB' && (/\.Api\//i.test(ca.file) || ca.routeTemplate.toLowerCase().startsWith('/api/'))) return false;
      return true;
    };

    // 1. Prefer exact literal route match on urlPath or httpRoute
    for (const norm of routeInputs) {
      const exactMatches = dedupeActionsByLocation(controllerActions.filter(ca =>
        filterByRole(ca) && ca.routeTemplate.toLowerCase() === norm.toLowerCase()
      ));
      if (exactMatches.length > 0) {
        const picked = pickPreferredControllerAction(exactMatches, effectiveContext);
        if (picked) {
          return { ...picked, ...resolveDownstreamChain(picked) };
        }
        if (exactMatches.length > 1) {
          return null;
        }
      }
    }

    // 2. Fallback to template routeMatches
    for (const norm of routeInputs) {
      const paramMatches = dedupeActionsByLocation(controllerActions.filter(ca =>
        filterByRole(ca) && Boolean(routeMatches(ca.routeTemplate, norm))
      ));
      if (paramMatches.length > 0) {
        const picked = pickPreferredControllerAction(paramMatches, effectiveContext);
        if (picked) {
          return { ...picked, ...resolveDownstreamChain(picked) };
        }
        if (paramMatches.length > 1) {
          return null;
        }
      }
    }

    return null;
  }

  function resolveTableSource(tableName) {
    if (typeof tableName !== 'string') return null;
    return tableMap.get(tableName.toLowerCase()) || null;
  }

  return {
    controllerActions,
    tableMap,
    matchControllerRoute,
    resolveTableSource
  };
}

export const CAUSAL_CLICK_TRACKER_SCRIPT = `(() => {
  if (window.__traceObserve) return;

  let currentContext = null;
  let clickSeq = 0;
  const contextsByTp = new Map();
  const clickHistory = [];
  const stampedRequestsInSystem = [];
  let lastContext = null;
  let insidePeriodicTimer = false;

  function isPeriodicOrBackgroundUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return /(?:\\/poll|\\/heartbeat|\\/ping|\\/signalr|\\/hub|\\/eventsource|\\/background)/i.test(url);
  }

  function findSingleActiveClickForUnstampedRequest(now) {
    if (insidePeriodicTimer) return null;
    if (clickHistory.length === 0) return null;

    const lastClick = clickHistory[clickHistory.length - 1];
    const elapsed = now - lastClick.timestamp;
    if (elapsed < 0 || elapsed > 2000) {
      return null;
    }

    for (let i = 0; i < clickHistory.length - 1; i++) {
      const other = clickHistory[i];
      if (Math.abs(lastClick.timestamp - other.timestamp) <= 2000) {
        lastClick.hasAmbiguousConcurrentClicks = true;
        return null;
      }
    }

    for (const s of stampedRequestsInSystem) {
      if (Math.abs(s.timestamp - lastClick.timestamp) <= 2000) {
        return null;
      }
    }

    return lastClick;
  }

  function getCurrentContext() {
    if (typeof globalThis !== 'undefined' && globalThis.__traceCurrentContext !== undefined) {
      return globalThis.__traceCurrentContext;
    }
    return currentContext;
  }

  function setCurrentContext(ctx) {
    currentContext = ctx;
    if (typeof globalThis !== 'undefined') {
      globalThis.__traceCurrentContext = ctx;
    }
  }

  function runInContext(ctx, fn, thisArg, args) {
    const prev = getCurrentContext();
    setCurrentContext(ctx);
    try {
      return fn.apply(thisArg, args);
    } finally {
      setCurrentContext(prev);
    }
  }

  function bindContext(fn, ctx) {
    if (typeof fn !== 'function') return fn;
    if (!ctx) return fn;
    if (fn.__traceCtx === ctx) return fn;
    const wrapped = function(...args) {
      const prev = getCurrentContext();
      setCurrentContext(ctx);
      try {
        return fn.apply(this, args);
      } finally {
        setCurrentContext(prev);
      }
    };
    wrapped.__traceCtx = ctx;
    return wrapped;
  }

  function addFormFieldName(name, ctx) {
    const target = ctx || getCurrentContext() || lastContext;
    if (!target || typeof name !== 'string') return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === '__RequestVerificationToken' || /password/i.test(trimmed)) return;
    const root = target.root || target;
    if (!root.formFields.includes(trimmed)) root.formFields.push(trimmed);
  }

  function recordElement(el, ctx) {
    const target = ctx || getCurrentContext() || lastContext;
    if (!target || !el || typeof el !== 'object') return;
    const root = target.root || target;
    const name = el.getAttribute?.('name') || el.name || '';
    const val = el.getAttribute?.('value') ?? el.value ?? '';
    if (name || val) {
      root.clickedElement = { name: String(name), value: String(val ?? '') };
      if (name) addFormFieldName(String(name), root);
      else if (val) addFormFieldName(String(val), root);
    }
    const form = el.form || el.closest?.('form');
    if (form) recordForm(form, null, root);
  }

  function recordForm(form, submitter, ctx) {
    const target = ctx || getCurrentContext() || lastContext;
    if (!target || !form) return;
    const root = target.root || target;
    root.documentNavCausal = true;
    if (submitter) recordElement(submitter, root);
    try {
      if (typeof FormData === 'function') {
        const fd = new FormData(form);
        for (const [k, v] of fd.entries()) {
          if (v !== null && v !== undefined && String(v) !== '') addFormFieldName(k, root);
        }
      }
    } catch {}
  }

  // 1. Promise.prototype.then / catch / finally
  const PromiseCtor = (typeof window !== 'undefined' && window.Promise) || (typeof Promise !== 'undefined' ? Promise : null);
  if (PromiseCtor && PromiseCtor.prototype && !PromiseCtor.prototype.then.__tracePatched) {
    const origThen = PromiseCtor.prototype.then;
    PromiseCtor.prototype.then = function(onFulfilled, onRejected) {
      const ctx = getCurrentContext();
      const wrappedFulfilled = typeof onFulfilled === 'function' && ctx ? bindContext(onFulfilled, ctx) : onFulfilled;
      const wrappedRejected = typeof onRejected === 'function' && ctx ? bindContext(onRejected, ctx) : onRejected;
      return origThen.call(this, wrappedFulfilled, wrappedRejected);
    };
    PromiseCtor.prototype.then.__tracePatched = true;
    PromiseCtor.prototype.then.__traceOrig = origThen;

    const origCatch = PromiseCtor.prototype.catch;
    if (origCatch && !origCatch.__tracePatched) {
      PromiseCtor.prototype.catch = function(onRejected) {
        const ctx = getCurrentContext();
        const wrappedRejected = typeof onRejected === 'function' && ctx ? bindContext(onRejected, ctx) : onRejected;
        return origCatch.call(this, wrappedRejected);
      };
      PromiseCtor.prototype.catch.__tracePatched = true;
      PromiseCtor.prototype.catch.__traceOrig = origCatch;
    }

    const origFinally = PromiseCtor.prototype.finally;
    if (origFinally && !origFinally.__tracePatched) {
      PromiseCtor.prototype.finally = function(onFinally) {
        const ctx = getCurrentContext();
        const wrappedFinally = typeof onFinally === 'function' && ctx ? bindContext(onFinally, ctx) : onFinally;
        return origFinally.call(this, wrappedFinally);
      };
      PromiseCtor.prototype.finally.__tracePatched = true;
      PromiseCtor.prototype.finally.__traceOrig = origFinally;
    }
  }

  if (typeof Promise !== 'undefined' && Promise.prototype && (!PromiseCtor || Promise !== PromiseCtor) && !Promise.prototype.then.__tracePatched) {
    const origGlobalThen = Promise.prototype.then;
    Promise.prototype.then = function(onFulfilled, onRejected) {
      const ctx = getCurrentContext();
      const wrappedFulfilled = typeof onFulfilled === 'function' && ctx ? bindContext(onFulfilled, ctx) : onFulfilled;
      const wrappedRejected = typeof onRejected === 'function' && ctx ? bindContext(onRejected, ctx) : onRejected;
      return origGlobalThen.call(this, wrappedFulfilled, wrappedRejected);
    };
    Promise.prototype.then.__tracePatched = true;
    Promise.prototype.then.__traceOrig = origGlobalThen;
  }

  // 2. queueMicrotask
  const origQueueMicrotask = (typeof window !== 'undefined' && window.queueMicrotask) || (typeof queueMicrotask !== 'undefined' ? queueMicrotask : null);
  if (origQueueMicrotask) {
    const wrappedQueueMicrotask = function(cb) {
      const ctx = getCurrentContext();
      const wrappedCb = typeof cb === 'function' && ctx ? bindContext(cb, ctx) : cb;
      return origQueueMicrotask.call(this, wrappedCb);
    };
    if (typeof window !== 'undefined') window.queueMicrotask = wrappedQueueMicrotask;
  }

  // 3. requestAnimationFrame
  const origRaf = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame : null;
  if (origRaf) {
    window.requestAnimationFrame = function(cb) {
      const ctx = getCurrentContext();
      const wrappedCb = typeof cb === 'function' && ctx ? bindContext(cb, ctx) : cb;
      return origRaf.call(this, wrappedCb);
    };
  }

  // 4. MutationObserver, ResizeObserver, IntersectionObserver: BAGLAM TASIMAZ
  // Observer geri cagrilarindan cikan istekler damgasiz (baglanmaz) calisir.
  const OrigMutationObserver = (typeof window !== 'undefined' && window.MutationObserver) || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
  if (OrigMutationObserver && typeof OrigMutationObserver === 'function' && !OrigMutationObserver.__tracePatched) {
    const WrappedMutationObserver = function(cb) {
      const uncontextedCb = typeof cb === 'function' ? function(...args) {
        return runInContext(null, cb, this, args);
      } : cb;
      return new OrigMutationObserver(uncontextedCb);
    };
    WrappedMutationObserver.prototype = OrigMutationObserver.prototype;
    WrappedMutationObserver.__tracePatched = true;
    if (typeof window !== 'undefined') window.MutationObserver = WrappedMutationObserver;
  }

  const OrigResizeObserver = (typeof window !== 'undefined' && window.ResizeObserver) || (typeof ResizeObserver !== 'undefined' ? ResizeObserver : null);
  if (OrigResizeObserver && typeof OrigResizeObserver === 'function' && !OrigResizeObserver.__tracePatched) {
    const WrappedResizeObserver = function(cb) {
      const uncontextedCb = typeof cb === 'function' ? function(...args) {
        return runInContext(null, cb, this, args);
      } : cb;
      return new OrigResizeObserver(uncontextedCb);
    };
    WrappedResizeObserver.prototype = OrigResizeObserver.prototype;
    WrappedResizeObserver.__tracePatched = true;
    if (typeof window !== 'undefined') window.ResizeObserver = WrappedResizeObserver;
  }

  const OrigIntersectionObserver = (typeof window !== 'undefined' && window.IntersectionObserver) || (typeof IntersectionObserver !== 'undefined' ? IntersectionObserver : null);
  if (OrigIntersectionObserver && typeof OrigIntersectionObserver === 'function' && !OrigIntersectionObserver.__tracePatched) {
    const WrappedIntersectionObserver = function(cb) {
      const uncontextedCb = typeof cb === 'function' ? function(...args) {
        return runInContext(null, cb, this, args);
      } : cb;
      return new OrigIntersectionObserver(uncontextedCb);
    };
    WrappedIntersectionObserver.prototype = OrigIntersectionObserver.prototype;
    WrappedIntersectionObserver.__tracePatched = true;
    if (typeof window !== 'undefined') window.IntersectionObserver = WrappedIntersectionObserver;
  }

  // 5. setTimeout and setInterval
  const origSetTimeout = typeof window !== 'undefined' && typeof window.setTimeout === 'function' ? window.setTimeout : (typeof setTimeout !== 'undefined' ? setTimeout : null);
  const origSetInterval = typeof window !== 'undefined' && typeof window.setInterval === 'function' ? window.setInterval : (typeof setInterval !== 'undefined' ? setInterval : null);

  if (typeof origSetTimeout === 'function') {
    window.setTimeout = function(fn, delay, ...args) {
      if (typeof fn !== 'function') return origSetTimeout.call(this, fn, delay, ...args);
      const numDelay = typeof delay === 'number' ? delay : (Number(delay) || 0);
      const ctx = getCurrentContext();
      // yalniz tek seferlik ve gecikme <= 1000 ms setTimeout baglami tasir (derinlik siniri 3)
      if (ctx && numDelay <= 1000 && (ctx.depth || 0) < 3) {
        const root = ctx.root || ctx;
        const childCtx = {
          id: ctx.id,
          traceparent: ctx.traceparent,
          depth: (ctx.depth || 0) + 1,
          root: root,
          causalRequests: root.causalRequests,
          formFields: root.formFields,
          get clickedElement() { return (this.root || this)._clickedElement; },
          set clickedElement(v) { (this.root || this)._clickedElement = v; },
          get documentNavCausal() { return (this.root || this)._documentNavCausal; },
          set documentNavCausal(v) { (this.root || this)._documentNavCausal = v; }
        };
        const wrappedCb = function(...cbArgs) {
          return runInContext(childCtx, fn, this, cbArgs);
        };
        wrappedCb.__traceCtx = childCtx;
        return origSetTimeout.call(this, wrappedCb, delay, ...args);
      }
      // > 1000 ms, derinlik >= 3 veya baglamsiz: baglamsiz calistirilir (null context)
      const uncontextedCb = function(...cbArgs) {
        const prevPeriodic = insidePeriodicTimer;
        if (numDelay > 1000 || (ctx && (ctx.depth || 0) >= 3)) {
          insidePeriodicTimer = true;
        }
        try {
          return runInContext(null, fn, this, cbArgs);
        } finally {
          insidePeriodicTimer = prevPeriodic;
        }
      };
      return origSetTimeout.call(this, uncontextedCb, delay, ...args);
    };
  }

  if (typeof origSetInterval === 'function') {
    window.setInterval = function(fn, delay, ...args) {
      if (typeof fn !== 'function') return origSetInterval.call(this, fn, delay, ...args);
      // setInterval ASLA baglam tasimaz (polling'e donusmesin)
      const uncontextedCb = function(...cbArgs) {
        const prevPeriodic = insidePeriodicTimer;
        insidePeriodicTimer = true;
        try {
          return runInContext(null, fn, this, cbArgs);
        } finally {
          insidePeriodicTimer = prevPeriodic;
        }
      };
      return origSetInterval.call(this, uncontextedCb, delay, ...args);
    };
  }

  // 6. fetch
  const origFetch = typeof window !== 'undefined' ? window.fetch : (typeof fetch !== 'undefined' ? fetch : null);
  if (typeof origFetch === 'function') {
    window.fetch = function(input, init) {
      const ctx = getCurrentContext();
      const urlStr = typeof input === 'string' ? input : (input?.url || '');
      const methodStr = (init?.method || input?.method || 'GET').toUpperCase();
      if (ctx && ctx.traceparent) {
        const tp = ctx.traceparent;
        const nextInit = init ? { ...init } : {};
        const headers = typeof Headers === 'function'
          ? new Headers(nextInit.headers || (typeof Request === 'function' && input instanceof Request ? input.headers : undefined) || {})
          : { ...(nextInit.headers || {}) };
        if (typeof headers.set === 'function') headers.set('traceparent', tp);
        else headers.traceparent = tp;
        nextInit.headers = headers;

        if (typeof nextInit.body === 'string') {
          try {
            const sp = new URLSearchParams(nextInit.body);
            for (const [k, v] of sp.entries()) { if (v !== '') addFormFieldName(k, ctx); }
          } catch {}
        }
        const root = ctx.root || ctx;
        const now = Date.now();
        root.causalRequests.push({
          method: methodStr,
          url: urlStr,
          traceparent: tp,
          timestamp: now,
          initiatedByClick: true,
          initiatorType: 'fetch',
          evidenceType: 'OBSERVED',
          note: 'bu çalıştırmada gözlendi'
        });
        stampedRequestsInSystem.push({ timestamp: now, traceparent: tp });
        return origFetch.call(this, input, nextInit);
      }
      const singleClick = findSingleActiveClickForUnstampedRequest(Date.now());
      if (singleClick && !isPeriodicOrBackgroundUrl(urlStr)) {
        const root = singleClick.ctx.root || singleClick.ctx;
        root.causalRequests.push({
          method: methodStr,
          url: urlStr,
          traceparent: null,
          timestamp: Date.now(),
          initiatedByClick: true,
          initiatorType: 'fetch',
          evidenceType: 'OBSERVED_TIME_WINDOW',
          note: 'zaman penceresiyle eşleşti'
        });
      }
      return origFetch.call(this, input, init);
    };
  }

  // 7. XMLHttpRequest
  const XhrCtor = typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest : (typeof window !== 'undefined' && window.XMLHttpRequest ? window.XMLHttpRequest : null);
  if (XhrCtor && XhrCtor.prototype) {
    const origXhrOpen = XhrCtor.prototype.open;
    const origXhrSend = XhrCtor.prototype.send;
    const origXhrAddEventListener = XhrCtor.prototype.addEventListener;

    if (origXhrOpen && origXhrSend) {
      XhrCtor.prototype.open = function(method, url, ...rest) {
        this.__traceMethod = String(method || 'GET').toUpperCase();
        this.__traceUrl = String(url || '');
        this.__traceContext = getCurrentContext();
        return origXhrOpen.call(this, method, url, ...rest);
      };

      XhrCtor.prototype.send = function(body) {
        const ctx = getCurrentContext() || this.__traceContext;
        const methodStr = this.__traceMethod || 'GET';
        const urlStr = this.__traceUrl || '';
        if (ctx && ctx.traceparent) {
          const tp = ctx.traceparent;
          try { this.setRequestHeader('traceparent', tp); } catch {}
          if (typeof body === 'string') {
            try {
              const sp = new URLSearchParams(body);
              for (const [k, v] of sp.entries()) { if (v !== '') addFormFieldName(k, ctx); }
            } catch {}
          }
          const root = ctx.root || ctx;
          const now = Date.now();
          root.causalRequests.push({
            method: methodStr,
            url: urlStr,
            traceparent: tp,
            timestamp: now,
            initiatedByClick: true,
            initiatorType: 'xhr',
            evidenceType: 'OBSERVED',
            note: 'bu çalıştırmada gözlendi'
          });
          stampedRequestsInSystem.push({ timestamp: now, traceparent: tp });
          for (const evtName of ['onload', 'onreadystatechange', 'onerror', 'onloadend']) {
            if (typeof this[evtName] === 'function' && !this[evtName].__traceCtx) {
              this[evtName] = bindContext(this[evtName], ctx);
            }
          }
        } else {
          const singleClick = findSingleActiveClickForUnstampedRequest(Date.now());
          if (singleClick && !isPeriodicOrBackgroundUrl(urlStr)) {
            const root = singleClick.ctx.root || singleClick.ctx;
            root.causalRequests.push({
              method: methodStr,
              url: urlStr,
              traceparent: null,
              timestamp: Date.now(),
              initiatedByClick: true,
              initiatorType: 'xhr',
              evidenceType: 'OBSERVED_TIME_WINDOW',
              note: 'zaman penceresiyle eşleşti'
            });
          }
        }
        return origXhrSend.call(this, body);
      };

      if (origXhrAddEventListener) {
        XhrCtor.prototype.addEventListener = function(type, listener, ...args) {
          if (typeof listener === 'function') {
            const ctx = getCurrentContext() || this.__traceContext;
            const wrappedListener = ctx ? bindContext(listener, ctx) : listener;
            return origXhrAddEventListener.call(this, type, wrappedListener, ...args);
          }
          return origXhrAddEventListener.call(this, type, listener, ...args);
        };
      }

      for (const evtName of ['onload', 'onreadystatechange', 'onerror', 'onloadend']) {
        const desc = Object.getOwnPropertyDescriptor(XhrCtor.prototype, evtName);
        if (desc && desc.set) {
          const origSet = desc.set;
          Object.defineProperty(XhrCtor.prototype, evtName, {
            configurable: true,
            enumerable: true,
            get: desc.get,
            set: function(fn) {
              if (typeof fn === 'function') {
                const ctx = getCurrentContext() || this.__traceContext;
                return origSet.call(this, ctx ? bindContext(fn, ctx) : fn);
              }
              return origSet.call(this, fn);
            }
          });
        }
      }
    }
  }

  // 8. HTMLFormElement submit / requestSubmit
  const FormCtor = typeof HTMLFormElement !== 'undefined' ? HTMLFormElement : (typeof window !== 'undefined' && window.HTMLFormElement ? window.HTMLFormElement : null);
  if (FormCtor && FormCtor.prototype) {
    const origFormSubmit = FormCtor.prototype.submit;
    const origFormRequestSubmit = FormCtor.prototype.requestSubmit;
    if (origFormSubmit) {
      FormCtor.prototype.submit = function(...args) {
        const ctx = getCurrentContext();
        if (ctx) recordForm(this, null, ctx);
        return origFormSubmit.apply(this, args);
      };
    }
    if (origFormRequestSubmit) {
      FormCtor.prototype.requestSubmit = function(submitter, ...args) {
        const ctx = getCurrentContext();
        if (ctx) recordForm(this, submitter || null, ctx);
        return origFormRequestSubmit.call(this, submitter, ...args);
      };
    }
  }

  // 9. Document click & submit listeners
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('click', (e) => {
      const ctx = getCurrentContext();
      if (!ctx) return;
      const target = e.target?.closest?.('button, input, a, [name]') || e.target;
      if (target) {
        recordElement(target, ctx);
        const tag = (target.tagName || '').toUpperCase();
        const href = target.getAttribute?.('href') || '';
        if (tag === 'A' && href && !href.startsWith('#') && !href.toLowerCase().startsWith('javascript:')) {
          const root = ctx.root || ctx;
          root.documentNavCausal = true;
        }
        if (tag === 'BUTTON' || (tag === 'INPUT' && /^(?:submit|image)$/i.test(target.type || ''))) {
          const root = ctx.root || ctx;
          root.documentNavCausal = true;
        }
      }
    }, true);

    document.addEventListener('submit', (e) => {
      const ctx = getCurrentContext();
      if (!ctx) return;
      recordForm(e.target, e.submitter, ctx);
    }, true);
  }

  // 10. window.__traceObserve interface
  window.__traceObserve = {
    begin(tp, selector, interaction) {
      const now = Date.now();
      const ctx = {
        id: 'click_' + (++clickSeq),
        traceparent: tp,
        depth: 0,
        clickTimestamp: now,
        _documentNavCausal: false,
        _clickedElement: null,
        formFields: [],
        causalRequests: [],
        get clickedElement() { return this._clickedElement; },
        set clickedElement(v) { this._clickedElement = v; },
        get documentNavCausal() { return this._documentNavCausal; },
        set documentNavCausal(v) { this._documentNavCausal = v; }
      };
      ctx.root = ctx;
      contextsByTp.set(tp, ctx);
      lastContext = ctx;

      const clickRec = {
        id: ctx.id,
        traceparent: tp,
        selector,
        interaction,
        timestamp: now,
        ctx
      };
      clickHistory.push(clickRec);

      const el = typeof document !== 'undefined' ? document.querySelector?.(selector) : null;
      if (!el) {
        return false;
      }

      recordElement(el, ctx);
      const hrefBefore = typeof location !== 'undefined' ? location.href : '';

      runInContext(ctx, () => {
        try {
          if (interaction === 'submit') {
            const btn = el.querySelector?.('button[type="submit"],input[type="submit"],input[type="image"]');
            if (btn) { recordElement(btn, ctx); btn.click(); }
            else if (typeof el.requestSubmit === 'function') { recordForm(el, null, ctx); el.requestSubmit(); }
            else if (typeof el.submit === 'function') { recordForm(el, null, ctx); el.submit(); }
          } else if (interaction === 'change') {
            if (typeof window.jQuery === 'function') window.jQuery(el).trigger('change');
            else if (typeof Event === 'function' && typeof el.dispatchEvent === 'function') {
              el.dispatchEvent(new Event('change', { bubbles: true }));
            }
          } else if (typeof el.click === 'function') {
            el.click();
          }
          if (typeof location !== 'undefined' && location.href !== hrefBefore) {
            ctx.documentNavCausal = true;
          }
        } catch {}
      });

      return true;
    },
    getSnapshot(targetTp) {
      const target = (targetTp && contextsByTp.get(targetTp)) || lastContext;
      if (!target) {
        return {
          documentNavCausal: false,
          clickedElement: null,
          formFields: [],
          causalRequests: [],
          hasConcurrentClicks: false
        };
      }
      const root = target.root || target;

      const clickRec = clickHistory.find(c => (c.ctx.root || c.ctx) === root);
      let isConcurrent = Boolean(clickRec?.hasAmbiguousConcurrentClicks);
      if (clickRec) {
        for (const other of clickHistory) {
          if (other === clickRec) continue;
          if (Math.abs(other.timestamp - clickRec.timestamp) <= 2000) {
            isConcurrent = true;
            break;
          }
        }
      }

      let filteredReqs = root.causalRequests;
      if (isConcurrent) {
        filteredReqs = filteredReqs.filter(r => r.traceparent !== null && r.evidenceType !== 'OBSERVED_TIME_WINDOW');
      }

      const hasStamped = filteredReqs.some(r => r.traceparent !== null);
      if (hasStamped) {
        filteredReqs = filteredReqs.filter(r => r.traceparent !== null);
      }

      return {
        documentNavCausal: Boolean(root.documentNavCausal),
        clickedElement: root.clickedElement,
        formFields: [...root.formFields],
        causalRequests: [...filteredReqs],
        hasConcurrentClicks: isConcurrent
      };
    }
  };
})();`;

export function installCausalClickTracker(win) {
  if (!win || typeof win !== 'object') return null;
  const fn = new Function('window', 'document', 'location', 'XMLHttpRequest', 'HTMLFormElement', 'Headers', 'Request', 'FormData', 'Event', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', CAUSAL_CLICK_TRACKER_SCRIPT);
  fn(
    win,
    win.document,
    win.location,
    win.XMLHttpRequest,
    win.HTMLFormElement,
    win.Headers,
    win.Request,
    win.FormData,
    win.Event,
    win.MutationObserver,
    win.ResizeObserver,
    win.IntersectionObserver
  );
  return win.__traceObserve;
}

function collectDescendantSpans(rootSpanId, traceSpans) {
  const byParent = new Map();
  for (const s of traceSpans) {
    if (!s.parentSpanId) continue;
    const list = byParent.get(s.parentSpanId) || [];
    list.push(s);
    byParent.set(s.parentSpanId, list);
  }
  const result = [];
  const visited = new Set([rootSpanId]);
  const queue = [rootSpanId];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const child of byParent.get(current) || []) {
      if (visited.has(child.spanId)) continue;
      visited.add(child.spanId);
      result.push(child);
      queue.push(child.spanId);
    }
  }
  return result;
}

function isDbSpan(span) {
  return span.kind === 'CLIENT' && Boolean(
    span.dbStatement !== null ||
    span.dbQueryText !== null ||
    span.dbSystem !== null ||
    /EntityFrameworkCore|SqlClient|AdoNet|Sqlite/i.test(span.scopeName || '')
  );
}

function isHttpClientSpan(span) {
  return span.kind === 'CLIENT' && !isDbSpan(span) && Boolean(span.httpMethod || span.urlFull || span.urlPath);
}

const NON_CAUSAL_INITIATOR_TYPES = new Set([
  'timer', 'settimeout', 'setinterval', 'polling', 'signalr', 'websocket', 'eventsource', 'background'
]);

function isStaticAssetPath(path) {
  if (!path || typeof path !== 'string') return false;
  return /\.(?:css|js|png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|eot|map)(?:$|\?)/i.test(path) ||
         /(?:^|\/)(?:css|js|lib|bundle|media|themes|images|fonts|favicon\.ico)(?:$|\/)/i.test(path);
}

function extractNormalizedPathFromUrl(rawUrl, fallbackPath = null) {
  if (fallbackPath) return normalizeRoute(fallbackPath).toLowerCase();
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    return normalizeRoute(new URL(rawUrl, 'http://localhost').pathname).toLowerCase();
  } catch {
    return normalizeRoute(rawUrl.split('?')[0]).toLowerCase();
  }
}

function isCandidateCausalForClick(netCandidate, clickEvent, idleInfo) {
  if (!netCandidate || typeof netCandidate !== 'object') return false;
  if (netCandidate.initiatedByClick === false || netCandidate.causal === false || netCandidate.isBackground === true) {
    return false;
  }
  if (typeof netCandidate.initiatorType === 'string' && NON_CAUSAL_INITIATOR_TYPES.has(netCandidate.initiatorType.trim().toLowerCase())) {
    return false;
  }
  if (typeof netCandidate.initiator === 'string' && NON_CAUSAL_INITIATOR_TYPES.has(netCandidate.initiator.trim().toLowerCase())) {
    return false;
  }

  // Damgali (W3C traceparent olan) istek ASLA arka plan sayilmaz.
  // Tek gorulen idle istek 'arka plan adayi' olsa bile damgali ayni endpoint tiklamaya baglanir.
  const hasTp = Boolean(netCandidate.traceparent && parseTraceparent(netCandidate.traceparent));
  if (hasTp) {
    return true;
  }

  // Baglamsiz istek: idle penceresinde gorulen istekler arka plan sayilir ve elenir
  const candPath = extractNormalizedPathFromUrl(netCandidate.url, netCandidate.urlPath);
  if (candPath) {
    if (idleInfo instanceof Set && idleInfo.has(candPath)) return false;
    if (idleInfo instanceof Map && idleInfo.has(candPath)) return false;
    if (Array.isArray(idleInfo) && idleInfo.includes(candPath)) return false;
  }

  if (clickEvent?.initiatedByClick === false || clickEvent?.causal === false || clickEvent?.isBackground === true) {
    return false;
  }
  return true;
}

export function correlateClickToRootSpan(clickEvent, allSpans, options = {}) {
  const windowBeforeNs = BigInt(options.windowBeforeNs ?? 50_000_000); // 50ms clock skew guard
  const windowAfterNs = BigInt(options.windowAfterNs ?? 2_000_000_000); // 2000ms click correlation window (leader rule: <= 2000ms)

  if (!clickEvent || typeof clickEvent !== 'object') {
    return { bound: false, reason: 'OBSERVED_CLICK_EVENT_MISSING', note: null, rootSpan: null, requestInfo: null };
  }

  const hasConcurrentClicks = Boolean(
    clickEvent.hasConcurrentClicks ||
    clickEvent.ambiguousConcurrentClicks ||
    clickEvent.concurrentClicks ||
    options.hasConcurrentClicks
  );

  // Collect periodic/background paths observed during the pre-click idle window
  const idlePathsSet = new Set();
  const idleObservations = new Map();
  for (const list of [options.idleBackgroundPaths, clickEvent.idleBackgroundPaths, options.preClickRequests, clickEvent.preClickRequests]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const u = typeof item === 'string' ? item : item?.url || item?.urlPath;
      const p = extractNormalizedPathFromUrl(u);
      if (p) {
        idlePathsSet.add(p);
        const ts = (typeof item === 'object' && item !== null)
          ? (item.requestTimestampUnixNano ?? item.timestamp ?? item.startTimeUnixNano ?? null)
          : null;
        if (!idleObservations.has(p)) {
          idleObservations.set(p, []);
        }
        if (ts !== null && ts !== undefined) {
          idleObservations.get(p).push(BigInt(ts));
        }
      }
    }
  }

  // Filter networkCandidates to only those initiated in the click's causal chain (excluding timers/polling/SignalR/idle-window requests)
  if (Array.isArray(clickEvent.networkCandidates)) {
    let causalCandidates = clickEvent.networkCandidates.filter(nc => isCandidateCausalForClick(nc, clickEvent, idlePathsSet));

    if (hasConcurrentClicks) {
      causalCandidates = causalCandidates.filter(nc => Boolean(nc.traceparent));
      if (causalCandidates.length === 0 && clickEvent.networkCandidates.length > 0) {
        return {
          bound: false,
          reason: 'OBSERVED_AMBIGUOUS_CONCURRENT_CLICKS',
          note: null,
          rootSpan: null,
          requestInfo: null
        };
      }
    }

    const hasStampedCandidate = causalCandidates.some(nc => Boolean(nc.traceparent));
    if (hasStampedCandidate) {
      causalCandidates = causalCandidates.filter(nc => Boolean(nc.traceparent));
    }
    if (causalCandidates.length === 0) {
      return {
        bound: false,
        reason: 'OBSERVED_NO_NETWORK_REQUEST',
        note: 'bu tıklama sunucuya istek göndermedi',
        rootSpan: null,
        requestInfo: null
      };
    }
    if (causalCandidates.length > 1) {
      // Kural A: ayni tiklamanin nedensel damgasini (ayni traceparent) tasiyan TUM istekler o tiklamanin etkisidir.
      // Belirsizlik yalniz istek tek bir tiklamaya baglanamiyorsa (damgasiz, farkli damga, cakisan tiklama) kalir.
      const stamps = new Set(causalCandidates.map(nc => {
        const tpx = parseTraceparent(nc.traceparent);
        return tpx ? `${tpx.traceId}:${tpx.spanId}` : null;
      }));
      if (!hasConcurrentClicks && stamps.size === 1 && !stamps.has(null)) {
        return correlateStampedRequests(causalCandidates, clickEvent, allSpans);
      }
      return {
        bound: false,
        reason: 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS',
        note: null,
        candidateCount: causalCandidates.length,
        rootSpan: null,
        requestInfo: null
      };
    }
    const singleNet = causalCandidates[0];
    return correlateSingleNetworkCandidate(singleNet, clickEvent, allSpans, windowBeforeNs, windowAfterNs);
  }

  if (hasConcurrentClicks && !clickEvent.traceparent) {
    return {
      bound: false,
      reason: 'OBSERVED_AMBIGUOUS_CONCURRENT_CLICKS',
      note: null,
      rootSpan: null,
      requestInfo: null
    };
  }

  if (!isCandidateCausalForClick(clickEvent, clickEvent, idlePathsSet)) {
    return {
      bound: false,
      reason: 'OBSERVED_NO_NETWORK_REQUEST',
      note: 'bu tıklama sunucuya istek göndermedi',
      rootSpan: null,
      requestInfo: null
    };
  }

  if (!clickEvent.url && !clickEvent.urlPath && !clickEvent.traceparent) {
    return {
      bound: false,
      reason: 'OBSERVED_NO_NETWORK_REQUEST',
      note: 'bu tıklama sunucuya istek göndermedi',
      rootSpan: null,
      requestInfo: null
    };
  }

  return correlateSingleNetworkCandidate(clickEvent, clickEvent, allSpans, windowBeforeNs, windowAfterNs);
}

const MUTATING_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function spanWritesData(span, traceSpans) {
  if (MUTATING_HTTP_METHODS.has(String(span.httpMethod || '').toUpperCase())) return true;
  for (const d of collectDescendantSpans(span.spanId, traceSpans)) {
    if (!isDbSpan(d)) continue;
    const parsed = parseSqlTables(d.dbStatement ?? d.dbQueryText ?? '', { dbSystem: d.dbSystem });
    if (parsed.status === 'NON_TABLE_COMMAND') continue;
    const ops = (parsed.operations || []).map(o => String(o).toUpperCase());
    if (ops.some(o => SQL_WRITE_OPERATIONS.has(o) || o === 'EXEC' || o === 'EXECUTE' || o === 'SP' || o === 'STORED_PROCEDURE')) return true;
    if (parsed.status !== 'RESOLVED' && /\b(INSERT|UPDATE|DELETE|MERGE|EXEC)/i.test(d.dbStatement ?? d.dbQueryText ?? '')) return true;
  }
  return false;
}

/**
 * Tek tiklama = tek nedensel damga (traceparent): damgayi tasiyan her sunucu istegi o tiklamanin etkisidir.
 * Ana istek = baslangic zamanina gore ILK veri degistiren istek (yoksa ilk istek); digerleri yan istek.
 * Etkilesimli ve betikli mod ayni siniflandirmayi kullanir (buildHybridChainForCandidate).
 */
function correlateStampedRequests(candidates, clickEvent, allSpans) {
  const tp = parseTraceparent(candidates[0].traceparent);
  const serverSpans = allSpans.filter(s => s.kind === 'SERVER');
  if (serverSpans.length === 0) {
    return { bound: false, reason: 'OBSERVED_SPAN_MISSING', note: null, rootSpan: null, requestInfo: null };
  }
  const reqKey = (m, p) => `${String(m || '').toUpperCase()} ${p ? normalizeRoute(p).toLowerCase() : ''}`;
  const netByKey = new Map();
  for (const nc of candidates) {
    const rawUrl = nc.url || null;
    let path = nc.urlPath || null;
    if (!path && typeof rawUrl === 'string') {
      try { path = new URL(rawUrl, 'http://localhost').pathname; } catch { path = rawUrl.split('?')[0]; }
    }
    const k = reqKey(nc.method || clickEvent.method, path);
    if (!netByKey.has(k)) netByKey.set(k, { nc, path, rawUrl });
  }
  const entry = serverSpans.filter(s => {
    if (s.traceId !== tp.traceId) return false;
    if (!(s.parentSpanId === tp.spanId || (s.parentSpanId === undefined && s.spanId === tp.spanId))) return false;
    return netByKey.has(reqKey(s.httpMethod, s.urlPath)) || [...netByKey.keys()].some(k => {
      const [m, p] = [k.slice(0, k.indexOf(' ')), k.slice(k.indexOf(' ') + 1)];
      return (!s.httpMethod || m === String(s.httpMethod).toUpperCase()) && (!s.urlPath || (p && normalizeRoute(s.urlPath).toLowerCase() === p));
    });
  });
  if (entry.length === 0) {
    return { bound: false, reason: 'OBSERVED_SPAN_MISSING', note: null, rootSpan: null, requestInfo: null };
  }
  entry.sort((a, b) => (a.startTimeUnixNano < b.startTimeUnixNano ? -1 : a.startTimeUnixNano > b.startTimeUnixNano ? 1 : 0));
  const traceSpans = allSpans.filter(s => s.traceId === tp.traceId);
  const rootSpan = entry.find(s => spanWritesData(s, traceSpans)) || entry[0];
  const sideSpans = entry.filter(s => s !== rootSpan);
  const mainNet = netByKey.get(reqKey(rootSpan.httpMethod, rootSpan.urlPath))
    || [...netByKey.values()].find(n => !rootSpan.urlPath || (n.path && normalizeRoute(n.path).toLowerCase() === normalizeRoute(rootSpan.urlPath).toLowerCase()))
    || { nc: candidates[0], path: rootSpan.urlPath, rawUrl: null };
  const mainPath = mainNet.path ? normalizeRoute(mainNet.path) : (rootSpan.urlPath ? normalizeRoute(rootSpan.urlPath) : '/');
  return {
    bound: true,
    reason: 'OBSERVED_W3C_TRACEPARENT_BOUND',
    evidenceType: 'OBSERVED',
    note: 'bu çalıştırmada gözlendi',
    rootSpan,
    sideSpans,
    requestCount: entry.length,
    requestInfo: {
      method: (mainNet.nc.method || clickEvent.method || rootSpan.httpMethod || 'GET').toUpperCase(),
      url: mainNet.rawUrl || rootSpan.urlPath || '/',
      urlPath: mainPath,
      traceparent: mainNet.nc.traceparent,
      browserSpanId: tp.spanId,
      evidenceType: 'OBSERVED',
      note: 'bu çalıştırmada gözlendi'
    }
  };
}

function correlateSingleNetworkCandidate(singleNet, clickEvent, allSpans, windowBeforeNs, windowAfterNs) {
  const expectedMethod = (singleNet.method || clickEvent.method || '').toUpperCase() || null;
  const rawUrl = singleNet.url || clickEvent.url || null;
  let expectedPath = singleNet.urlPath || clickEvent.urlPath || null;
  if (!expectedPath && typeof rawUrl === 'string') {
    try { expectedPath = new URL(rawUrl, 'http://localhost').pathname; } catch { expectedPath = rawUrl.split('?')[0]; }
  }
  const normExpectedPath = expectedPath ? normalizeRoute(expectedPath) : null;
  const tp = parseTraceparent(singleNet.traceparent || clickEvent.traceparent || null);
  const clickNano = parseTimeNano(singleNet.clickTimestampUnixNano ?? clickEvent.clickTimestampUnixNano ?? singleNet.timestampUnixNano ?? 0);

  const serverSpans = allSpans.filter(s => s.kind === 'SERVER');
  if (serverSpans.length === 0) {
    return { bound: false, reason: 'OBSERVED_SPAN_MISSING', note: null, rootSpan: null, requestInfo: null };
  }

  const spanIdsInSet = new Set(allSpans.map(s => s.spanId));
  let candidates = [];
  if (tp) {
    candidates = serverSpans.filter(s => {
      if (s.traceId !== tp.traceId) return false;
      const isEntry = s.parentSpanId === tp.spanId || (s.parentSpanId === undefined && s.spanId === tp.spanId);
      if (!isEntry) return false;
      if (expectedMethod && s.httpMethod && s.httpMethod !== expectedMethod) return false;
      if (normExpectedPath && s.urlPath && normalizeRoute(s.urlPath).toLowerCase() !== normExpectedPath.toLowerCase()) return false;
      return true;
    });
  } else {
    // Timestamp + URL + HTTP method matching (fail-closed if multiple concurrent requests occur in the click window)
    if (clickNano > 0n) {
      const minNano = clickNano > windowBeforeNs ? clickNano - windowBeforeNs : 0n;
      const maxNano = clickNano + windowAfterNs;
      const rootWebServerSpansInWindow = serverSpans.filter(s => {
        const isEntryServerSpan = !s.parentSpanId || !spanIdsInSet.has(s.parentSpanId);
        if (s.urlPath && isStaticAssetPath(s.urlPath)) return false;
        if (!isEntryServerSpan) return false;
        return s.startTimeUnixNano >= minNano && s.startTimeUnixNano <= maxNano;
      });
      if (rootWebServerSpansInWindow.length > 1) {
        return {
          bound: false,
          reason: 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS',
          note: null,
          candidateCount: rootWebServerSpansInWindow.length,
          rootSpan: null,
          requestInfo: null
        };
      }
    }
    candidates = serverSpans.filter(s => {
      const isEntry = !s.parentSpanId || !spanIdsInSet.has(s.parentSpanId);
      if (!isEntry) return false;
      if (expectedMethod && s.httpMethod !== expectedMethod) return false;
      if (normExpectedPath && (!s.urlPath || normalizeRoute(s.urlPath).toLowerCase() !== normExpectedPath.toLowerCase())) return false;
      if (clickNano > 0n && s.startTimeUnixNano > 0n) {
        const minNano = clickNano > windowBeforeNs ? clickNano - windowBeforeNs : 0n;
        const maxNano = clickNano + windowAfterNs;
        if (s.startTimeUnixNano < minNano || s.startTimeUnixNano > maxNano) return false;
      }
      return true;
    });
  }

  if (candidates.length === 0) {
    return { bound: false, reason: 'OBSERVED_SPAN_MISSING', note: null, rootSpan: null, requestInfo: null };
  }
  if (candidates.length > 1) {
    return {
      bound: false,
      reason: 'OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS',
      note: null,
      candidateCount: candidates.length,
      rootSpan: null,
      requestInfo: null
    };
  }

  const rootSpan = candidates[0];
  const isTimeWindow = !tp;
  return {
    bound: true,
    reason: isTimeWindow ? 'OBSERVED_TIME_WINDOW' : 'OBSERVED_W3C_TRACEPARENT_BOUND',
    evidenceType: isTimeWindow ? 'OBSERVED_TIME_WINDOW' : 'OBSERVED',
    note: isTimeWindow ? 'zaman penceresiyle eşleşti' : 'bu çalıştırmada gözlendi',
    rootSpan,
    requestInfo: {
      method: expectedMethod || rootSpan.httpMethod || 'GET',
      url: rawUrl || rootSpan.urlPath || '/',
      urlPath: normExpectedPath || (rootSpan.urlPath ? normalizeRoute(rootSpan.urlPath) : '/'),
      traceparent: singleNet.traceparent || clickEvent.traceparent || null,
      browserSpanId: tp?.spanId || rootSpan.parentSpanId || rootSpan.spanId,
      evidenceType: isTimeWindow ? 'OBSERVED_TIME_WINDOW' : 'OBSERVED',
      note: isTimeWindow ? 'zaman penceresiyle eşleşti' : 'bu çalıştırmada gözlendi'
    }
  };
}

export const UI_LIVE_SUBSET_CAP = 0.88;

/** Canli eleman aday seciciden FAZLA sinif tasiyorsa (birebir degil, id eslesmesi degil) alt-kume eslesmesidir: JS'in sonradan sinif eklemesi baska kaynagi isaret edebilir. */
function isLiveSubsetMatch(candidateSelector, clickEvent) {
  if (!clickEvent || clickEvent.selector === candidateSelector) return false;
  const cand = parseSimpleSelector(candidateSelector);
  const live = parseSimpleSelector(clickEvent.selector);
  return Boolean(cand && live && !cand.id && live.classes.length > cand.classes.length);
}

function capSubsetUiLink(link) {
  if (!link || (link.confidence ?? 0) <= UI_LIVE_SUBSET_CAP) {
    return link && { ...link, reasons: [...(link.reasons || []), 'UI_LIVE_SELECTOR_SUBSET'] };
  }
  return { ...link, confidence: UI_LIVE_SUBSET_CAP, reasons: [...(link.reasons || []), 'UI_LIVE_SELECTOR_SUBSET'] };
}

export function buildHybridChainForCandidate({
  candidate,
  staticResult,
  clickEvent = null,
  spans = [],
  staticIndex = null,
  windowOptions = {}
}) {
  const subsetMatch = isLiveSubsetMatch(candidate.selector, clickEvent);
  const staticLinks = (staticResult?.links || []).map(l => {
    const base = { ...l, evidenceType: 'STATIC', spanId: null };
    return subsetMatch && l.kind === 'UI' ? capSubsetUiLink(base) : base;
  });
  if (subsetMatch && staticResult && staticResult.chainConfidence > UI_LIVE_SUBSET_CAP) {
    staticResult = { ...staticResult, chainConfidence: UI_LIVE_SUBSET_CAP };
  }

  const countResolvedStaticLinks = (links) =>
    links.filter(l => l.file !== null && l.kind !== 'UNRESOLVED').length;

  // Unclicked element: preserve static chain 100% unchanged
  if (!clickEvent) {
    return {
      id: candidate.id,
      page: candidate.page,
      selector: candidate.selector,
      interaction: candidate.interaction,
      source: candidate.source,
      flags: candidate.flags || [],
      observationStatus: 'UNCLICKED_STATIC_PRESERVED',
      observedBound: false,
      observedScope: null,
      observedNote: null,
      evidenceClass: 'STATIC_ESTIMATE',
      chainConfidence: staticResult?.chainConfidence ?? 0,
      staticLinksCount: countResolvedStaticLinks(staticLinks),
      staticTables: staticLinks.filter(l => l.kind === 'TABLE' && l.file !== null).map(l => l.table || `${l.file}:${l.line}`),
      observedTables: [],
      links: staticLinks
    };
  }

  const correlation = correlateClickToRootSpan(clickEvent, spans, windowOptions);
  const isTimeWindow = correlation.reason === 'OBSERVED_TIME_WINDOW' || correlation.evidenceType === 'OBSERVED_TIME_WINDOW';
  if (!correlation.bound) {
    return {
      id: candidate.id,
      page: candidate.page,
      selector: candidate.selector,
      interaction: candidate.interaction,
      source: candidate.source,
      flags: candidate.flags || [],
      observationStatus: correlation.reason,
      observedBound: false,
      observedScope: null,
      observedNote: correlation.note ?? (correlation.reason === 'OBSERVED_NO_NETWORK_REQUEST' ? 'bu tıklama sunucuya istek göndermedi' : null),
      observedRequestCount: correlation.candidateCount ?? null,
      evidenceClass: 'STATIC_ESTIMATE',
      chainConfidence: staticResult?.chainConfidence ?? 0,
      staticLinksCount: countResolvedStaticLinks(staticLinks),
      staticTables: staticLinks.filter(l => l.kind === 'TABLE' && l.file !== null).map(l => l.table || `${l.file}:${l.line}`),
      observedTables: [],
      links: staticLinks
    };
  }

  const { rootSpan, requestInfo } = correlation;
  const sideSpans = Array.isArray(correlation.sideSpans) ? correlation.sideSpans : [];
  const traceSpans = spans.filter(s => s.traceId === rootSpan.traceId);
  const descendants = collectDescendantSpans(rootSpan.spanId, traceSpans);
  const requestLabelOf = span => `${span.httpMethod || 'GET'} ${span.urlPath ? normalizeRoute(span.urlPath) : '/'}`;
  const mainRequestLabel = requestLabelOf(rootSpan);
  // Yan istekler: ayni tiklamanin diger sunucu istekleri; her birinin DB span'lari ayri izlenir
  const sideDescendants = sideSpans.map(sp => ({ span: sp, label: requestLabelOf(sp), spans: collectDescendantSpans(sp.spanId, traceSpans) }));

  const hybridLinks = [];

  // 1. UI link (from static candidate / chain)
  const staticUi = staticLinks.find(l => l.kind === 'UI');
  const hasValidStaticUi = Boolean(staticUi?.file && (staticUi?.confidence ?? 0) > 0);
  hybridLinks.push({
    kind: 'UI',
    file: staticUi?.file ?? candidate.source?.file ?? null,
    line: staticUi?.line ?? candidate.source?.line ?? null,
    selector: candidate.selector,
    interaction: candidate.interaction,
    evidenceType: 'STATIC',
    spanId: null,
    confidence: hasValidStaticUi ? staticUi.confidence : (subsetMatch ? UI_LIVE_SUBSET_CAP : 0.98),
    reasons: hasValidStaticUi ? staticUi.reasons : ['SELECTOR_UNIQUE', 'PAGE_ROUTE_MATCH', ...(subsetMatch ? ['UI_LIVE_SELECTOR_SUBSET'] : [])]
  });

  // 2. HANDLER / FORM / ACTION links from static chain (before ENDPOINT/WEB_ACTION)
  for (const sl of staticLinks) {
    if (['HANDLER', 'FORM', 'ACTION'].includes(sl.kind)) {
      hybridLinks.push({
        ...sl,
        evidenceType: 'STATIC',
        spanId: null
      });
    }
  }

  // 3. Observed HTTP request (UI -> HTTP method+url)
  const staticEndpoint = staticLinks.find(l => l.kind === 'ENDPOINT');
  hybridLinks.push({
    kind: 'ENDPOINT',
    role: 'HTTP',
    method: requestInfo.method,
    url: requestInfo.urlPath,
    file: staticEndpoint?.file ?? candidate.source?.file ?? null,
    line: staticEndpoint?.line ?? candidate.source?.line ?? null,
    evidenceType: isTimeWindow ? 'OBSERVED_TIME_WINDOW' : 'OBSERVED',
    spanId: requestInfo.browserSpanId,
    traceId: rootSpan.traceId,
    confidence: staticEndpoint?.confidence ?? 0.96,
    observedNote: isTimeWindow ? 'zaman penceresiyle eşleşti' : undefined,
    reasons: ['OBSERVED_HTTP_REQUEST', correlation.reason, ...(staticEndpoint?.reasons || [])]
  });

  // 4. Web Server Span (http.route -> Web Controller Action / Razor PageModel file:line)
  const staticWebAction = staticLinks.find(l => l.kind === 'WEB_ACTION');
  const routeWebMatch = staticIndex?.matchControllerRoute(rootSpan.httpMethod, rootSpan.httpRoute || rootSpan.urlPath, 'WEB', rootSpan.urlPath, clickEvent);
  const webFile = staticWebAction?.file ?? routeWebMatch?.file ?? null;
  const webLine = staticWebAction?.line ?? routeWebMatch?.line ?? null;
  const webSymbol = staticWebAction?.symbol ?? routeWebMatch?.symbol ?? null;
  hybridLinks.push({
    kind: 'WEB_ACTION',
    file: webFile,
    line: webLine,
    symbol: webSymbol,
    httpMethod: rootSpan.httpMethod,
    httpRoute: rootSpan.httpRoute || rootSpan.urlPath,
    evidenceType: isTimeWindow ? 'OBSERVED_TIME_WINDOW' : 'OBSERVED',
    spanId: rootSpan.spanId,
    traceId: rootSpan.traceId,
    observedNote: isTimeWindow ? 'zaman penceresiyle eşleşti' : (webFile ? 'bu çalıştırmada gözlendi' : 'gözlendi, kaynak satırı bulunamadı'),
    confidence: staticWebAction?.confidence ?? (webFile ? 0.94 : 0.65),
    reasons: [
      'OBSERVED_WEB_SERVER_SPAN',
      ...(webFile ? ['STATIC_WEB_ACTION_MERGED'] : ['STATIC_WEB_ACTION_UNRESOLVED'])
    ]
  });

  // 5. Web-side static SERVICE link if present before HTTP_CLIENT
  const staticWebService = staticLinks.find(l => l.kind === 'SERVICE' && l.file && /\.Web\//i.test(l.file));
  if (staticWebService) {
    hybridLinks.push({
      ...staticWebService,
      evidenceType: 'STATIC',
      spanId: null
    });
  }

  // 6. Outgoing HttpClient span(s) & Api Server span(s)
  const httpClientSpans = descendants.filter(isHttpClientSpan);
  if (httpClientSpans.length === 0) {
    for (const svcTarget of routeWebMatch?.serviceTargets || (routeWebMatch?.serviceTarget ? [routeWebMatch.serviceTarget] : [])) {
      if (hybridLinks.some(l => l.kind === 'SERVICE' && l.file === svcTarget.file && l.line === svcTarget.line)) continue;
      hybridLinks.push({
        kind: 'SERVICE',
        file: svcTarget.file,
        line: svcTarget.line,
        symbol: svcTarget.symbol,
        evidenceType: 'STATIC',
        spanId: null,
        confidence: 0.94,
        reasons: ['STATIC_WEB_SERVICE_MERGED']
      });
    }
    if (routeWebMatch?.repositoryTarget) {
      hybridLinks.push({
        kind: 'REPOSITORY',
        file: routeWebMatch.repositoryTarget.file,
        line: routeWebMatch.repositoryTarget.line,
        symbol: routeWebMatch.repositoryTarget.symbol,
        evidenceType: 'STATIC',
        spanId: null,
        confidence: 0.94,
        reasons: ['STATIC_REPOSITORY_MERGED']
      });
    }
  }

  for (const hcSpan of httpClientSpans) {
    const staticHttpClient = staticLinks.find(l => l.kind === 'HTTP_CLIENT');
    hybridLinks.push({
      kind: 'HTTP_CLIENT',
      method: hcSpan.httpMethod,
      url: hcSpan.urlFull || hcSpan.urlPath,
      file: staticHttpClient?.file ?? staticWebService?.file ?? null,
      line: staticHttpClient?.line ?? staticWebService?.line ?? null,
      evidenceType: 'OBSERVED',
      spanId: hcSpan.spanId,
      traceId: hcSpan.traceId,
      confidence: staticHttpClient?.confidence ?? 0.94,
      reasons: ['OBSERVED_HTTP_CLIENT_SPAN']
    });

    const apiServerSpans = descendants.filter(s => s.kind === 'SERVER' && s.parentSpanId === hcSpan.spanId);
    for (const apiSpan of apiServerSpans) {
      const staticApiAction = staticLinks.find(l => l.kind === 'API_ACTION' && l.file !== null);
      const routeApiMatch = staticIndex?.matchControllerRoute(apiSpan.httpMethod, apiSpan.httpRoute || apiSpan.urlPath, 'API', apiSpan.urlPath);
      const apiFile = staticApiAction?.file ?? routeApiMatch?.file ?? null;
      const apiLine = staticApiAction?.line ?? routeApiMatch?.line ?? null;
      const apiSymbol = staticApiAction?.symbol ?? routeApiMatch?.symbol ?? null;

      hybridLinks.push({
        kind: 'API_ACTION',
        file: apiFile,
        line: apiLine,
        symbol: apiSymbol,
        httpMethod: apiSpan.httpMethod,
        httpRoute: apiSpan.httpRoute || apiSpan.urlPath,
        evidenceType: 'OBSERVED',
        spanId: apiSpan.spanId,
        traceId: apiSpan.traceId,
        observedNote: apiFile ? 'bu çalıştırmada gözlendi' : 'gözlendi, kaynak satırı bulunamadı',
        confidence: staticApiAction?.confidence ?? (apiFile ? 0.94 : 0.65),
        reasons: [
          'OBSERVED_API_SERVER_SPAN',
          ...(apiFile ? ['STATIC_API_ROUTE_MERGED'] : ['STATIC_API_ROUTE_UNRESOLVED'])
        ]
      });

      for (const svcTarget of routeApiMatch?.serviceTargets || (routeApiMatch?.serviceTarget ? [routeApiMatch.serviceTarget] : [])) {
        hybridLinks.push({
          kind: 'SERVICE',
          file: svcTarget.file,
          line: svcTarget.line,
          symbol: svcTarget.symbol,
          evidenceType: 'STATIC',
          spanId: null,
          confidence: 0.94,
          reasons: ['STATIC_API_SERVICE_MERGED']
        });
      }
      if (routeApiMatch?.repositoryTarget) {
        hybridLinks.push({
          kind: 'REPOSITORY',
          file: routeApiMatch.repositoryTarget.file,
          line: routeApiMatch.repositoryTarget.line,
          symbol: routeApiMatch.repositoryTarget.symbol,
          evidenceType: 'STATIC',
          spanId: null,
          confidence: 0.94,
          reasons: ['STATIC_REPOSITORY_MERGED']
        });
      }
    }
  }

  // 7. DB Spans -> SQL table extraction + Static EF Model merge
  const dbOwner = new Map();
  for (const d of descendants.filter(isDbSpan)) dbOwner.set(d.spanId, mainRequestLabel);
  for (const sd of sideDescendants) for (const d of sd.spans.filter(isDbSpan)) dbOwner.set(d.spanId, sd.label);
  const rawDbSpans = [...descendants, ...sideDescendants.flatMap(sd => sd.spans)].filter(isDbSpan);
  const dbSpanIds = new Set(rawDbSpans.map(s => s.spanId));
  // Deduplicate child ADO.NET spans that wrap an EF Core parent DB span for the same command
  const effectiveDbSpans = rawDbSpans.filter(s => !s.parentSpanId || !dbSpanIds.has(s.parentSpanId));

  const tableEntries = new Map();
  const ambiguousDbSpans = [];

  for (const dbSpan of effectiveDbSpans) {
    const sqlText = dbSpan.dbStatement ?? dbSpan.dbQueryText ?? '';
    const parsed = parseSqlTables(sqlText, { dbSystem: dbSpan.dbSystem });
    if (parsed.status === 'NON_TABLE_COMMAND') continue;
    if (parsed.status !== 'RESOLVED') {
      ambiguousDbSpans.push({ dbSpan, parsed });
      continue;
    }
    for (const tableName of parsed.tables) {
      const key = tableName.toLowerCase();
      const existing = tableEntries.get(key);
      const tableOps = parsed.perTable?.find(p => p.table.toLowerCase() === key)?.operations ?? parsed.operations;
      if (existing) {
        for (const op of tableOps) {
          if (!existing.operations.includes(op)) existing.operations.push(op);
        }
        if (!existing.spanIds.includes(dbSpan.spanId)) existing.spanIds.push(dbSpan.spanId);
        const ownerLabel = dbOwner.get(dbSpan.spanId);
        if (ownerLabel && !existing.fromRequests.includes(ownerLabel)) existing.fromRequests.push(ownerLabel);
        if (ownerLabel) existing.requestOperations[ownerLabel] = [...new Set([...(existing.requestOperations[ownerLabel] || []), ...tableOps])];
      } else {
        const efSource = staticIndex?.resolveTableSource(tableName) || null;
        tableEntries.set(key, {
          table: efSource?.table || tableName,
          file: efSource?.file ?? null,
          line: efSource?.line ?? null,
          spanId: dbSpan.spanId,
          spanIds: [dbSpan.spanId],
          operations: [...tableOps],
          fromRequests: dbOwner.get(dbSpan.spanId) ? [dbOwner.get(dbSpan.spanId)] : [],
          requestOperations: dbOwner.get(dbSpan.spanId) ? { [dbOwner.get(dbSpan.spanId)]: [...tableOps] } : {},
          staticConfidence: efSource?.confidence ?? null
        });
      }
    }
  }

  for (const entry of tableEntries.values()) {
    hybridLinks.push({
      kind: 'TABLE',
      table: entry.table,
      file: entry.file,
      line: entry.line,
      operations: entry.operations,
      evidenceType: isTimeWindow ? 'OBSERVED_TIME_WINDOW' : 'OBSERVED',
      spanId: entry.spanId,
      spanIds: entry.spanIds,
      ...(sideSpans.length > 0 ? { fromRequests: entry.fromRequests, requestOperations: entry.requestOperations } : {}),
      traceId: rootSpan.traceId,
      observedScope: 'SINGLE_RUN_OBSERVED',
      observedNote: isTimeWindow ? 'zaman penceresiyle eşleşti' : (entry.file ? 'bu çalıştırmada gözlendi' : 'gözlendi, kaynak satırı bulunamadı'),
      confidence: entry.staticConfidence ?? 0.9,
      reasons: [
        'OBSERVED_DB_SPAN',
        'SINGLE_RUN_OBSERVED',
        ...(entry.file ? ['STATIC_EF_TABLE_MERGED'] : [])
      ]
    });
  }

  for (const { dbSpan, parsed } of ambiguousDbSpans) {
    hybridLinks.push({
      kind: 'TABLE',
      table: null,
      status: 'TABLE_AMBIGUOUS',
      file: null,
      line: null,
      evidenceType: 'OBSERVED',
      spanId: dbSpan.spanId,
      traceId: rootSpan.traceId,
      observedScope: 'SINGLE_RUN_OBSERVED',
      observedNote: 'bu çalıştırmada gözlendi',
      confidence: 0,
      reasons: ['OBSERVED_SQL_TABLE_UNRESOLVED', parsed.reason]
    });
  }

  const observedTables = [...tableEntries.values()].map(e => e.table);
  const hasAmbiguousSql = ambiguousDbSpans.length > 0;
  const sideRequests = sideDescendants.map(sd => ({
    method: sd.span.httpMethod || 'GET',
    url: sd.span.urlPath ? normalizeRoute(sd.span.urlPath) : '/',
    label: sd.label,
    spanId: sd.span.spanId,
    tables: [...tableEntries.values()]
      .filter(e => e.fromRequests.includes(sd.label))
      .map(e => ({ table: e.table, operations: e.operations }))
  }));

  return {
    id: candidate.id,
    page: candidate.page,
    selector: candidate.selector,
    interaction: candidate.interaction,
    source: candidate.source,
    flags: candidate.flags || [],
    observationStatus: isTimeWindow ? 'OBSERVED_TIME_WINDOW' : (hasAmbiguousSql ? 'OBSERVED_WITH_AMBIGUOUS_SQL' : 'OBSERVED_COMPLETE'),
    observedBound: true,
    observedScope: 'SINGLE_RUN_OBSERVED',
    observedNote: isTimeWindow ? 'zaman penceresiyle eşleşti' : 'bu çalıştırmada gözlendi',
    evidenceType: isTimeWindow ? 'OBSERVED_TIME_WINDOW' : 'OBSERVED',
    evidenceClass: isTimeWindow ? 'HYBRID_TIME_WINDOW' : 'HYBRID_OBSERVED',
    traceId: rootSpan.traceId,
    ...(sideSpans.length > 0 ? { requestCount: sideSpans.length + 1, mainRequest: mainRequestLabel, sideRequests } : {}),
    chainConfidence: hasAmbiguousSql ? 0 : Math.min(...hybridLinks.map(l => l.confidence ?? 0.9)),
    staticLinksCount: countResolvedStaticLinks(staticLinks),
    staticTables: staticLinks.filter(l => l.kind === 'TABLE' && l.file !== null).map(l => l.table || `${l.file}:${l.line}`),
    observedTables,
    links: hybridLinks
  };
}

const REASON_CODE_DESCRIPTIONS_TR = Object.freeze({
  PAGE_UNKNOWN: 'Sayfa rotası statik olarak çözülemedi; kismi görünüm (partial) veya dinamik rota olabilir.',
  SELECTOR_UNIQUE: 'Seçici bu sayfa kaynaginda tekil bir arayuz elemanini işaret ediyor.',
  UI_LIVE_SELECTOR_SUBSET: 'Canli eleman statik adaydan fazla sınıf taşıyor (alt-kume eşleşmesi); sayfada sonradan eklenen sınıf başka bir kaynagi işaret edebilir, güven <=0.88 (incele).',
  SELECTOR_NON_UNIQUE: 'Aynı seçici sayfada birden fazla elemanla eşleşiyor (örnek: döngü içi buton); çalışma zamani gözlemi önerilir.',
  PAGE_ROUTE_MATCH: 'Sayfa adresi ile denetleyici/Razor sayfasi rotası birebir eşleşti.',
  DYNAMIC_MARKUP: 'Seçici veya oznitelik çalışma zamanında dinamik Razor/JS ifadesiyle uretiliyor.',
  ATTRIBUTE_ROUTE_UNIQUE: 'Denetleyici aksiyonu tekil bir [Route]/[Http*] özniteliği ile eşleşti.',
  CONVENTIONAL_ROUTE_UNIQUE: 'Denetleyici aksiyonu standart MVC rota şablonu ile tekil eşleşti.',
  LITERAL_ROUTE: 'Sabit (literal) URL adresi kaynak kodda doğrudan doğrulandı.',
  NATIVE_FORM_SUBMIT: 'Standart HTML form gönderimi (submit) ile hedef aksiyona baglandi.',
  FORM_OWNER_SYNTAX: 'Butonun bağlı oldugu ust <form> elemani sözdizimi agacinda doğrulandı.',
  JQUERY_SELECTOR_BINDING: 'jQuery olay dinleyicisi seçici üzerinden bu elemana baglandi.',
  JQUERY_DIRECT: 'jQuery doğrudan olay bağlaması tespit edildi.',
  JQUERY_DELEGATED: 'jQuery delegasyonlu (.on) olay bağlaması tespit edildi.',
  INLINE_EVENT: 'Satır içi (inline) HTML olay özniteliği tespit edildi.',
  LOCAL_EFFECT_EXPRESSION: 'Yerel istemci içi JavaScript etkisi (sunucu cagrisi yok).',
  ROSLYN_SEMANTIC_MODEL: 'C# derleyici semantik modeli (Roslyn) ile metot ve tür bildirimi doğrulandı.',
  ROSLYN_SYNTAX: 'C# sözdizimi agaci (Roslyn) üzerinden doğrulandı.',
  ROSLYN_SOURCE_DECLARATION_INDEPENDENT: 'Kaynak kod bildirimi bağımsız olarak doğrulandı.',
  SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE: 'Metot adı sözdiziminde tekil bulundu ancak derlenmiş referans eksikligi nedeniyle tam semantik doğrulama yapilamadi.',
  APPLICATION_CONTINUATION_UNRESOLVED: 'Bu noktadan sonraki uygulama cagri hedefi statik olarak tekil çözülemedi.',
  DATA_CONTINUATION_UNKNOWN: 'Alt cagrinin veritabani etkisi statik olarak kanıtlanamadı (fail-closed).',
  DATA_EFFECT_UNRESOLVED: 'Veri erişim etkisi statik analizde tekil olarak çözülemedi.',
  HTTPCLIENT_DESTINATION_UNRESOLVED: 'HttpClient cagrisinin hedef URL/servis adresi statik koddan tekil çözülemedi.',
  EF_FLUENT_TABLE: 'Tablo adı EF Core Fluent API (.ToTable) yapılandırmasından çözüldü.',
  EFCORE_TABLE_MAPPING: 'Tablo adı EF Core varlik modelinden çözüldü.',
  LITERAL_TO_TABLE: 'Tablo adı sabit .ToTable("...") ifadesinden çözüldü.',
  EF_TABLE_ATTRIBUTE: 'Tablo adı [Table("...")] özniteliğinden çözüldü.',
  DATA_ANNOTATION_TABLE_CANDIDATE: 'Tablo adı veri anotasyonu özniteliğinden çözüldü.',
  EF_DBSET_CONVENTION: 'Tablo adı DbContext üzerindeki DbSet<T> ozelliginden çözüldü.',
  DBSET_ENTITY_SYNTAX: 'Tablo adı DbSet<T> sözdizimi bildiriminden çözüldü.',
  EF_IDENTITY_TABLE_CONVENTION: 'Standart ASP.NET Core IdentityDbContext tablo eşlemesi.',
  EF_JOIN_TABLE_CONFIG: 'Coka-cok (.UsingEntity) ara tablo yapılandırmasından çözüldü.',
  EF_ENTITY_CONFIGURATION: 'IEntityTypeConfiguration<T> varlik yapılandırmasından çözüldü.',
  OBSERVED_HTTP_REQUEST: 'Tarayici ag katmaninda gerçek HTTP isteği yakalandı.',
  OBSERVED_W3C_TRACEPARENT_BOUND: 'Tıklama ile sunucu isteği W3C traceparent basligi üzerinden deterministik eşleşti.',
  OBSERVED_TIMESTAMP_URL_METHOD_BOUND: 'Tıklama ile sunucu isteği zaman penceresi, URL ve HTTP metodu ile eşleşti.',
  OBSERVED_WEB_SERVER_SPAN: 'Web sunucusu OpenTelemetry SERVER span kaydı yakalandı.',
  OBSERVED_API_SERVER_SPAN: 'Arka uc API sunucusu OpenTelemetry SERVER span kaydı yakalandı.',
  OBSERVED_HTTP_CLIENT_SPAN: 'Servisler arasi giden HTTP istemci (HttpClient) span kaydı yakalandı.',
  OBSERVED_DB_SPAN: 'Veritabani sorgusu OpenTelemetry DB CLIENT span kaydiyla çalışma zamanında gözlendi.',
  SINGLE_RUN_OBSERVED: 'Bu çalıştırmada gözlendi (tek kosu kanıtı; farklı girdilerde koşullu dallar değişebilir).',
  STATIC_WEB_ACTION_MERGED: 'Çalışma zamani web isteği statik denetleyici kaynak konumu (dosya:satir) ile birlestirildi.',
  STATIC_WEB_ACTION_UNRESOLVED: 'Çalışma zamani web isteği yakalandı ancak kaynak kod satırı statik olarak eslestirilemedi.',
  STATIC_API_ROUTE_MERGED: 'Çalışma zamani API isteği statik API denetleyici kaynak konumu ile birlestirildi.',
  STATIC_API_ROUTE_UNRESOLVED: 'Çalışma zamani API isteği yakalandı ancak kaynak kod satırı statik olarak eslestirilemedi.',
  STATIC_WEB_SERVICE_MERGED: 'Denetleyicinin cagirdigi servis metodu statik kaynak kodundan çözüldü.',
  STATIC_API_SERVICE_MERGED: 'API denetleyicisinin cagirdigi servis metodu statik kaynak kodundan çözüldü.',
  STATIC_REPOSITORY_MERGED: 'Veri erişim (Repository) katmani statik kaynak kodundan çözüldü.',
  STATIC_EF_TABLE_MERGED: 'Çalışma zamanında gözlenen tablo EF Core varlik/DbSet kaynak satırı ile birlestirildi.',
  OBSERVED_SQL_TABLE_UNRESOLVED: 'SQL sorgusundan hedef tablo adı güvenli bicimde ayrıştırılamadı (fail-closed: yazma sayılmaz).',
  OBSERVED_SQL_TABLE_AMBIGUOUS: 'SQL sorgusunda tablo hedefi belirsiz (geçici tablo, TVF veya karmaşık yapı — fail-closed).',
  OBSERVED_SQL_DYNAMIC_OR_PROC_UNSUPPORTED: 'Dinamik SQL veya saklı yordam (SP) nedeniyle tablo listesi statik SQL metninden cikarilmadi.',
  OBSERVED_SAME_CLICK_STAMP: 'Aynı tıklamanın nedensel damgasini (traceparent) taşıyan istek; bu tıklamanın etkisi (yan istek).',
  OBSERVED_NO_NETWORK_REQUEST: 'Bu tıklama sunucuya herhangi bir ag isteği göndermedi (yalnız istemci içi etkileşim).',
  OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS: 'Tıklama penceresinde birden fazla eşzamanlı istek görüldüğü için yanlış bağlamayı önlemek adina reddedildi (fail-closed).',
  OBSERVED_SPAN_MISSING: 'Sunucu tarafında eşleşen OpenTelemetry span kaydı bulunamadı.',
  UNCLICKED_STATIC_PRESERVED: 'Bu aday çalışma zamanında tiklanmadi; statik kod analizi sonucu korundu.',
  TRACE_MAP_CANDIDATE_FAILED: 'Statik analiz bu aday için tamamlanamadı; inceleme gerekir.'
});

export function explainReasonCodeTr(code) {
  if (typeof code !== 'string' || !code.trim()) return 'Aciklama bulunmuyor.';
  const clean = code.trim();
  if (REASON_CODE_DESCRIPTIONS_TR[clean]) return REASON_CODE_DESCRIPTIONS_TR[clean];
  if (/AMBIGUOUS/i.test(clean)) return `${clean}: Birden fazla olasi hedef bulunduğu için belirsiz bırakıldı (fail-closed).`;
  if (/UNRESOLVED|UNVERIFIED|UNKNOWN|MISSING/i.test(clean)) return `${clean}: Kesin kanıt bulunamadığı için doğrulanmadı olarak işaretlendi (inceleme gerekir).`;
  if (/PROVEN|UNIQUE|RESOLVED|MERGED|MATCH/i.test(clean)) return `${clean}: Kaynak kod veya çalışma zamani kanıtı ile tekil olarak doğrulandı.`;
  return `${clean}: Teknik analiz kuralı kodu.`;
}

export function getLinkLabelTr(link) {
  const kind = typeof link === 'string' ? link : link?.kind;
  if (kind === 'UI') return 'Arayüz';
  if (kind === 'ENDPOINT' || kind === 'HTTP' || kind === 'HTTP_CLIENT' || kind === 'REFIT') return 'HTTP isteği';
  if (kind === 'WEB_ACTION') return 'Web aksiyonu';
  if (kind === 'API_ACTION') return 'API';
  if (kind === 'SERVICE') return 'Servis';
  if (kind === 'REPOSITORY') return 'Depo';
  if (kind === 'TABLE') return 'Tablo';
  if (kind === 'FORM') return 'Form';
  if (kind === 'HANDLER') return 'Olay isleyici';
  if (kind === 'ACTION') return 'Aksiyon';
  if (kind === 'VIEW_COMPONENT') return 'Bilesen';
  if (kind === 'TAG_HELPER') return 'Etiket yardimcisi';
  if (kind === 'DBSET' || kind === 'ENTITY_CONFIG') return 'Veri modeli';
  if (kind === 'EXTERNAL_SERVICE') return 'Dış servis';
  return 'Belirsiz halka';
}

export function getSourceLabelTr(link) {
  if (!link || typeof link !== 'object') return 'Kod okuma (güven 0.00)';
  if (link.evidenceType === 'OBSERVED') {
    if (link.kind === 'TABLE' && (!link.table && !link.procedureName || link.status === 'TABLE_AMBIGUOUS')) {
      return 'Gözlendi (işlem türü belirsiz)';
    }
    return 'Gozlendi';
  }
  const conf = Number(link.confidence ?? 0);
  return `Kod okuma (güven ${conf.toFixed(2)})`;
}

export function computeSessionCommonReads(cases = []) {
  if (!Array.isArray(cases) || cases.length === 0) return [];
  const observedCases = cases.filter(c =>
    c && (c.observedBound || (Array.isArray(c.links) && c.links.some(l => l.kind === 'TABLE' && l.table)))
  );
  if (observedCases.length < 2) return [];

  const perCaseReadMaps = [];
  for (const c of observedCases) {
    const readMap = new Map();
    for (const l of c.links || []) {
      if (l.kind !== 'TABLE' || !l.table || l.status === 'TABLE_AMBIGUOUS') continue;
      const ops = Array.isArray(l.operations) ? l.operations.map(o => String(o).toUpperCase()) : [];
      const hasRead = ops.length === 0 || ops.includes('SELECT');
      if (hasRead) {
        readMap.set(l.table.toLowerCase(), l.table);
      }
    }
    if (readMap.size > 0) {
      perCaseReadMaps.push(readMap);
    }
  }

  if (perCaseReadMaps.length < 2) return [];

  const firstMap = perCaseReadMaps[0];
  const commonTables = [];
  for (const [lowerKey, displayName] of firstMap.entries()) {
    if (perCaseReadMaps.every(m => m.has(lowerKey))) {
      commonTables.push(displayName);
    }
  }
  return commonTables;
}

export function groupSessionCommonReads(cases = []) {
  const commonTables = computeSessionCommonReads(cases);
  const commonSet = new Set(commonTables.map(t => t.toLowerCase()));
  const byCaseId = new Map();
  for (const c of cases || []) {
    if (!c) continue;
    const summary = classifyCaseTables(c, { commonReadTables: commonTables });
    byCaseId.set(c.id || c.selector, summary);
  }
  return {
    commonTables,
    commonSet,
    byCaseId
  };
}

function writeRequestsOf(link) {
  const isWrite = op => {
    const o = String(op).toUpperCase().trim();
    return SQL_WRITE_OPERATIONS.has(o) || ['STORED_PROCEDURE', 'SP', 'EXEC', 'EXECUTE', 'CALL'].includes(o);
  };
  const writers = Object.entries(link.requestOperations || {}).filter(([, ops]) => ops.some(isWrite)).map(([label]) => label);
  return writers.length > 0 ? writers : (link.fromRequests || []);
}

export function classifyCaseTables(hybridCase, options = {}) {
  const rawCommon = options.commonReadTables
    ?? hybridCase?.commonReadTables
    ?? (Array.isArray(options.allCases) ? computeSessionCommonReads(options.allCases) : []);
  const commonSet = new Set(
    (Array.isArray(rawCommon) ? rawCommon : [...(rawCommon || [])]).map(t => String(t).toLowerCase())
  );

  const writtenTables = [];
  const specificReadTables = [];
  const commonReadTables = [];
  const readTables = [];
  const ambiguousTables = [];

  const tableLinks = (hybridCase?.links || []).filter(l => l && l.kind === 'TABLE');
  for (const link of tableLinks) {
    const isObserved = link.evidenceType === 'OBSERVED';
    const locText = link.file
      ? `${link.file}:${link.line || '—'}`
      : noSourceText(hybridCase, isObserved);
    const sourceLabel = getSourceLabelTr(link);
    const rawOps = Array.isArray(link.operations)
      ? link.operations.map(o => String(o).toUpperCase().trim()).filter(Boolean)
      : [];

    const isExplicitAmbiguous = link.status === 'TABLE_AMBIGUOUS' || (!link.table && !link.procedureName);
    if (isExplicitAmbiguous) {
      ambiguousTables.push({
        table: link.table || link.procedureName || 'BELIRSIZ_TABLO',
        category: 'AMBIGUOUS',
        operationLabel: 'işlem türü belirsiz',
        allOperationsLabel: 'işlem türü belirsiz',
        writeOperations: [],
        readOperations: [],
        file: link.file ?? null,
        line: link.line ?? null,
        location: locText,
        sourceLabel,
        isWrite: false,
        isRead: false,
        isCommonRead: false,
        isAmbiguous: true,
        spanId: link.spanId ?? null,
        reasons: link.reasons || []
      });
      continue;
    }

    const writeOps = [];
    const readOps = [];
    let hasUnknownOp = false;

    if (rawOps.length === 0) {
      if (isObserved) {
        hasUnknownOp = true;
      } else {
        // Static TABLE link: inspect reasons for STORED_PROCEDURE or CRUD hints
        const reasonStr = (link.reasons || []).join(' ');
        if (/STORED_PROCEDURE/i.test(reasonStr)) {
          writeOps.push('SP');
        } else {
          readOps.push('SELECT');
        }
      }
    } else {
      for (const op of rawOps) {
        if (op === 'STORED_PROCEDURE' || op === 'SP' || op === 'EXEC' || op === 'EXECUTE' || op === 'CALL') {
          if (!writeOps.includes('SP')) writeOps.push('SP');
        } else if (SQL_WRITE_OPERATIONS.has(op)) {
          if (!writeOps.includes(op)) writeOps.push(op);
        } else if (op === 'SELECT' || op === 'READ') {
          if (!readOps.includes('SELECT')) readOps.push('SELECT');
        } else {
          hasUnknownOp = true;
        }
      }
    }

    if (hasUnknownOp && writeOps.length === 0 && readOps.length === 0) {
      ambiguousTables.push({
        table: link.table || link.procedureName || 'BELIRSIZ_TABLO',
        category: 'AMBIGUOUS',
        operationLabel: 'işlem türü belirsiz',
        allOperationsLabel: 'işlem türü belirsiz',
        writeOperations: [],
        readOperations: [],
        file: link.file ?? null,
        line: link.line ?? null,
        location: locText,
        sourceLabel,
        isWrite: false,
        isRead: false,
        isCommonRead: false,
        isAmbiguous: true,
        spanId: link.spanId ?? null,
        reasons: link.reasons || []
      });
      continue;
    }

    const tableName = link.table || link.procedureName;
    if (writeOps.length > 0) {
      const allOps = [...readOps, ...writeOps];
      writtenTables.push({
        table: tableName,
        category: 'WRITE',
        operationLabel: writeOps.join(', '),
        allOperationsLabel: allOps.join(', '),
        writeOperations: writeOps,
        readOperations: readOps,
        file: link.file ?? null,
        line: link.line ?? null,
        location: locText,
        sourceLabel,
        isWrite: true,
        isRead: readOps.length > 0,
        isCommonRead: false,
        isAmbiguous: false,
        spanId: link.spanId ?? null,
        // Yazma birden cok istekte okumayla karisabilir: yalniz yazan istekler listelenir
        fromRequests: writeRequestsOf(link),
        reasons: link.reasons || []
      });
    } else {
      const isCommon = commonSet.has(String(tableName).toLowerCase());
      const item = {
        table: tableName,
        category: 'READ',
        operationLabel: readOps.join(', ') || 'SELECT',
        allOperationsLabel: readOps.join(', ') || 'SELECT',
        writeOperations: [],
        readOperations: readOps.length ? readOps : ['SELECT'],
        file: link.file ?? null,
        line: link.line ?? null,
        location: locText,
        sourceLabel,
        isWrite: false,
        isRead: true,
        isCommonRead: isCommon,
        isAmbiguous: false,
        spanId: link.spanId ?? null,
        fromRequests: link.fromRequests || [],
        reasons: link.reasons || []
      };
      readTables.push(item);
      if (isCommon) commonReadTables.push(item);
      else specificReadTables.push(item);
    }
  }

  const hasAmbiguousWarning = ambiguousTables.length > 0 || hybridCase?.observationStatus === 'OBSERVED_WITH_AMBIGUOUS_SQL';
  const warningMessage = hasAmbiguousWarning
    ? 'UYARI: İşlem türü belirsiz SQL/tablo gözlendi — yazma sayılmadı, inceleme gerekir.'
    : null;

  return {
    writtenTables,
    readTables,
    specificReadTables,
    commonReadTables,
    ambiguousTables,
    hasAmbiguousWarning,
    warningMessage
  };
}

function classifyServiceSideCallCategory(link) {
  const target = `${link.file || ''} ${link.symbol || ''}`;
  if (/(?:^|[./_])(?:[A-Za-z0-9_]*(?:Filter|Interceptor|Middleware)[A-Za-z0-9_]*)\b/i.test(target) ||
      /\bOnActionExecution(?:Async)?\b/i.test(target)) {
    return 'Filter';
  }
  if (/(?:^|[./_])(?:[A-Za-z0-9_]*(?:Logger|Logging|AuditLog|ActivityLog|Telemetry|Diagnostics)[A-Za-z0-9_]*)\b/i.test(target) ||
      /\.(?:Log|LogActivity|WriteLog|RecordAudit)\b/i.test(target)) {
    return 'Log';
  }
  if (/(?:^|[./_])(?:[A-Za-z0-9_]*(?:Cache|Caching)[A-Za-z0-9_]*)\b/i.test(target)) {
    return 'Cache';
  }
  if (/(?:^|[./_])(?:[A-Za-z0-9_]*(?:Event|Notification)[A-Za-z0-9_]*)\b/i.test(target) ||
      /\bPublish(?:Async)?\b/i.test(target)) {
    return 'Olay (Event)';
  }
  if (/(?:^|[./_])(?:[A-Za-z0-9_]*(?:Helper|Utility|Extension|Permission|Acl|Authorization|Localiz|Mapping|Slug|Seo|Context)[A-Za-z0-9_]*)\b/i.test(target) ||
      /\/Extensions\//i.test(link.file || '')) {
    return 'Yardimci / Yetki';
  }
  return null;
}

export function classifyChainLinks(hybridCase, tableSummary = null) {
  const resolvedTableSummary = tableSummary || classifyCaseTables(hybridCase);
  const links = hybridCase?.links || [];
  const hasHttpClientOnFile = new Set(
    links.filter(l => l.kind === 'HTTP_CLIENT' && l.file).map(l => l.file)
  );

  const nonTableLinks = links.filter(link =>
    link.kind !== 'TABLE' &&
    !(link.kind === 'SERVICE' && /\.Web\//i.test(link.file || '') && hasHttpClientOnFile.has(link.file))
  );

  const serviceLinks = nonTableLinks.filter(l => l.kind === 'SERVICE');
  const taggedServices = serviceLinks.map(l => ({
    link: l,
    sideCategory: classifyServiceSideCallCategory(l)
  }));
  const primaryServiceCount = taggedServices.filter(s => !s.sideCategory).length;

  const mainChain = [];
  const sideCalls = [];
  let keptPrimaryServices = 0;

  const toStepView = (link, sideCategory = null) => {
    const isObserved = link.evidenceType === 'OBSERVED';
    const conf = Number(link.confidence ?? 0);
    const locText = link.file
      ? `${link.file}:${link.line || '—'}`
      : (link.kind === 'UI' ? uiNoSourceText(hybridCase, isObserved) : noSourceText(hybridCase, isObserved));

    let title = '';
    if (link.kind === 'UI') {
      title = `${link.selector || hybridCase?.selector || '—'} (${link.interaction || hybridCase?.interaction || 'click'})`;
    } else if (link.kind === 'ENDPOINT' || link.kind === 'HTTP_CLIENT') {
      title = `${link.method || 'GET'} ${link.url || link.route || '/'}`;
    } else if (link.kind === 'WEB_ACTION' || link.kind === 'API_ACTION') {
      const routePart = link.httpRoute ? `${link.httpMethod || ''} /${String(link.httpRoute).replace(/^\/+/, '')}`.trim() : '';
      title = link.symbol
        ? (routePart ? `${link.symbol} (${routePart})` : link.symbol)
        : (routePart || locText);
    } else if (link.kind === 'SERVICE' || link.kind === 'REPOSITORY') {
      title = link.symbol || locText;
    } else {
      title = link.symbol || link.kind;
    }

    const reasonTooltips = (link.reasons || []).map(r => `${r}: ${explainReasonCodeTr(r)}`);
    return {
      kind: link.kind,
      labelTr: getLinkLabelTr(link),
      sourceLabelTr: getSourceLabelTr(link),
      isObserved,
      confidence: conf,
      reviewRequired: !isObserved && conf < 0.9,
      title,
      location: locText,
      sideCallCategory: sideCategory,
      reasonTooltips
    };
  };

  for (const link of nonTableLinks) {
    if (link.kind === 'SERVICE') {
      const sideCat = classifyServiceSideCallCategory(link);
      // If all services are side-categorized, keep the first one in mainChain so the main chain still shows a service step
      if (sideCat && (primaryServiceCount > 0 || keptPrimaryServices >= 1)) {
        sideCalls.push(toStepView(link, sideCat));
        continue;
      }
      if (keptPrimaryServices >= 2) {
        sideCalls.push(toStepView(link, sideCat || 'Ek servis'));
        continue;
      }
      keptPrimaryServices++;
      mainChain.push(toStepView(link, null));
    } else {
      mainChain.push(toStepView(link, null));
    }
  }

  // Append concise single TABLE summary step to the end of mainChain (written tables first; if none, concise read summary)
  if (resolvedTableSummary.writtenTables.length > 0) {
    const firstWt = resolvedTableSummary.writtenTables[0];
    const allReasons = [...new Set(resolvedTableSummary.writtenTables.flatMap(w => w.reasons || []))];
    mainChain.push({
      kind: 'TABLE',
      labelTr: 'Tablo',
      sourceLabelTr: firstWt.sourceLabel,
      isObserved: firstWt.sourceLabel === 'Gozlendi',
      confidence: 0.9,
      reviewRequired: false,
      title: resolvedTableSummary.writtenTables.map(wt => `${wt.table} (${wt.operationLabel})`).join(', '),
      location: resolvedTableSummary.writtenTables.length === 1
        ? firstWt.location
        : `${firstWt.location} (+${resolvedTableSummary.writtenTables.length - 1} tablo)`,
      sideCallCategory: null,
      reasonTooltips: allReasons.map(r => `${r}: ${explainReasonCodeTr(r)}`)
    });
  } else if (resolvedTableSummary.readTables.length > 0) {
    const previewNames = resolvedTableSummary.specificReadTables.length > 0
      ? resolvedTableSummary.specificReadTables.slice(0, 3).map(t => t.table)
      : resolvedTableSummary.readTables.slice(0, 3).map(t => t.table);
    const firstRead = resolvedTableSummary.specificReadTables[0] || resolvedTableSummary.readTables[0];
    const extraCount = resolvedTableSummary.readTables.length - previewNames.length;
    mainChain.push({
      kind: 'TABLE',
      labelTr: 'Tablo',
      sourceLabelTr: firstRead.sourceLabel,
      isObserved: firstRead.sourceLabel === 'Gozlendi',
      confidence: 0.9,
      reviewRequired: false,
      title: `${previewNames.join(', ')}${extraCount > 0 ? ` (+${extraCount} okunan tablo)` : ''} (SELECT)`,
      location: firstRead.location,
      sideCallCategory: null,
      reasonTooltips: (firstRead.reasons || []).map(r => `${r}: ${explainReasonCodeTr(r)}`)
    });
  } else if (resolvedTableSummary.ambiguousTables.length > 0) {
    mainChain.push({
      kind: 'TABLE',
      labelTr: 'Tablo',
      sourceLabelTr: 'Gözlendi (işlem türü belirsiz)',
      isObserved: true,
      confidence: 0,
      reviewRequired: true,
      title: 'Tablo / SQL: işlem türü belirsiz (yazma sayılmadı)',
      location: noSourceText(hybridCase, false),
      sideCallCategory: null,
      reasonTooltips: ['OBSERVED_SQL_TABLE_UNRESOLVED: ' + explainReasonCodeTr('OBSERVED_SQL_TABLE_UNRESOLVED')]
    });
  }

  // Ayni tiklamanin yan istekleri (Kural A): her birinin tablolari ayri ayri
  for (const sr of hybridCase?.sideRequests || []) {
    const tableText = sr.tables.length > 0
      ? sr.tables.map(t => `${t.table} (${(t.operations || []).join(', ') || 'SQL'})`).join(', ')
      : 'tablo yok';
    sideCalls.push({
      kind: 'ENDPOINT',
      labelTr: 'HTTP isteği',
      sourceLabelTr: 'Gozlendi',
      isObserved: true,
      confidence: 0.9,
      reviewRequired: false,
      title: `${sr.label} → ${tableText}`,
      location: noSourceText(hybridCase, false),
      sideCallCategory: 'Yan istek',
      reasonTooltips: ['OBSERVED_SAME_CLICK_STAMP: ' + explainReasonCodeTr('OBSERVED_SAME_CLICK_STAMP')]
    });
  }

  return { mainChain, sideCalls };
}

const AMBIGUOUS_OBSERVED_REASON_TR = Object.freeze({
  OBSERVED_AMBIGUOUS_CONCURRENT_REQUESTS: 'istekler tek bir tıklamaya bağlanamadı: damgasız ya da farklı damgalı',
  OBSERVED_AMBIGUOUS_CONCURRENT_CLICKS: 'eşzamanlı tıklamalar'
});

/** Ana istegi secilemeyen ama tarayicida gorulen tiklama icin dogru durum metni (bkz. Bulgu C). */
function describeAmbiguousObservation(hybridCase) {
  const reasonTr = AMBIGUOUS_OBSERVED_REASON_TR[hybridCase?.observationStatus];
  if (!reasonTr) return null;
  const n = Number(hybridCase?.observedRequestCount);
  const countPart = Number.isInteger(n) && n > 0 ? `${n} istek, ` : '';
  const unmatched = uiMatchNote(hybridCase);
  return `Gözlendi — ${countPart}ana istek seçilemedi (${reasonTr})${unmatched}`;
}

export function buildObserveSummaryCard(hybridCase, tableSummary = null) {
  const resolvedTableSummary = tableSummary || classifyCaseTables(hybridCase);
  const links = hybridCase?.links || [];
  const httpLink = links.find(l => l.kind === 'ENDPOINT');
  const webLink = links.find(l => l.kind === 'WEB_ACTION');
  const apiLink = links.find(l => l.kind === 'API_ACTION');

  let httpSummary = '';
  if (httpLink && (httpLink.method || httpLink.url || httpLink.route || httpLink.symbol)) {
    if (httpLink.method || httpLink.url || httpLink.route) {
      httpSummary = `${httpLink.method || webLink?.httpMethod || 'GET'} ${httpLink.url || httpLink.route || '/'}`.trim();
    } else {
      httpSummary = String(httpLink.symbol);
    }
  } else if (webLink && (webLink.httpMethod || webLink.httpRoute)) {
    httpSummary = `${webLink.httpMethod || 'GET'} /${String(webLink.httpRoute || '').replace(/^\/+/, '')}`.trim();
  } else {
    httpSummary = `${hybridCase?.selector || '—'} (${hybridCase?.interaction || 'click'})`;
  }

  let actionSummary = '';
  if (webLink?.symbol && apiLink?.symbol) {
    actionSummary = `${webLink.symbol} → ${apiLink.symbol}`;
  } else if (webLink?.symbol) {
    actionSummary = webLink.symbol;
  } else if (apiLink?.symbol) {
    actionSummary = apiLink.symbol;
  } else if (webLink?.file) {
    actionSummary = `${webLink.file.split('/').at(-1)}:${webLink.line || '—'}`;
  } else if (hybridCase?.observedBound) {
    actionSummary = noSourceText(hybridCase, true);
  } else {
    const actLink = links.find(l => l.kind === 'ACTION' || l.kind === 'HANDLER');
    actionSummary = actLink?.symbol || (hybridCase?.page ? `${hybridCase.page}` : 'statik aday');
  }

  const multiRequest = Number(hybridCase?.requestCount) > 1;
  const writtenSummary = resolvedTableSummary.writtenTables.length > 0
    ? resolvedTableSummary.writtenTables.map(t => `${t.table} (${t.operationLabel})${multiRequest && t.fromRequests?.length ? ` [${t.fromRequests.join(', ')}]` : ''}`).join(', ')
    : 'Yok';

  const readCount = resolvedTableSummary.readTables.length;
  const readSummary = `${readCount} tablo`;

  const headline = `Bu tıklama: ${multiRequest ? `${hybridCase.requestCount} istek — ana: ` : ''}${httpSummary} → ${actionSummary} | YAZILAN tablolar: ${writtenSummary} | OKUNAN: ${readSummary}`;

  const isObserved = Boolean(hybridCase?.observedBound);
  const ambiguousText = isObserved ? null : describeAmbiguousObservation(hybridCase);
  const uiNote = uiMatchNote(hybridCase);
  const note = isObserved
    ? (uiNote ? `bu çalıştırmada gözlendi${uiNote.replace(/^;/, ' —')}` : 'bu çalıştırmada gözlendi')
    : (ambiguousText || `${pendingAwareNote(hybridCase, hybridCase?.observedNote) || 'statik kod okuma (bu calistirmada gozlenmedi)'}${uiNote}`);

  const conf = Number(hybridCase?.chainConfidence ?? 0);
  const reviewRequired = !isObserved ? conf < 0.9 : resolvedTableSummary.hasAmbiguousWarning;
  const confidenceBadge = isObserved
    ? (resolvedTableSummary.hasAmbiguousWarning ? 'Gözlendi — İncele (işlem türü belirsiz)' : 'Gözlendi · bu çalıştırmada gözlendi')
    : ambiguousText
      ? `${ambiguousText} — İncele`
      : (conf >= 0.9 ? `Güven ${conf.toFixed(2)} (>=0.90 Yüksek)` : `Güven ${conf.toFixed(2)} — İncele (<0.90)`);

  return {
    headline,
    httpSummary,
    actionSummary,
    writtenSummary,
    readSummary,
    note,
    warning: resolvedTableSummary.warningMessage,
    isObserved,
    confidence: conf,
    confidenceBadge,
    reviewRequired
  };
}

export function buildTechnicalDetailsList(hybridCase) {
  const details = [];
  details.push(`Durum kodu: ${hybridCase?.observationStatus || 'STATIC_ESTIMATE'}`);
  details.push(`Kanıt sinifi: ${hybridCase?.evidenceClass || 'STATIC_ESTIMATE'}`);
  if (hybridCase?.id) details.push(`Aday ID: ${hybridCase.id}`);
  if (hybridCase?.selector) details.push(`Seçici: ${hybridCase.selector} (${hybridCase.interaction || 'click'})`);
  if (hybridCase?.traceId) details.push(`Trace ID: ${hybridCase.traceId}`);
  if (Array.isArray(hybridCase?.flags) && hybridCase.flags.length > 0) {
    details.push(`Bayraklar: ${hybridCase.flags.map(f => `${f} (${explainReasonCodeTr(f)})`).join(' | ')}`);
  }
  for (const link of hybridCase?.links || []) {
    const spanPart = link.spanId ? `span:${link.spanId}` : 'span:yok';
    const targetPart = link.table || link.symbol || link.url || link.httpRoute || linkLocText(hybridCase, link);
    const reasonsPart = (link.reasons || []).map(r => `${r} [${explainReasonCodeTr(r)}]`).join('; ');
    details.push(`[${link.kind}] ${targetPart} | ${spanPart} | ${reasonsPart}`);
  }
  return details;
}

export function formatObservedChainPlainText(hybridCase, options = {}) {
  const tableSummary = classifyCaseTables(hybridCase, options);
  const summaryCard = buildObserveSummaryCard(hybridCase, tableSummary);
  const { mainChain, sideCalls } = classifyChainLinks(hybridCase, tableSummary);
  const techDetails = buildTechnicalDetailsList(hybridCase);

  const lines = [];
  lines.push(summaryCard.headline);
  lines.push(`Not: ${summaryCard.note} | Durum: ${summaryCard.confidenceBadge}`);
  if (summaryCard.warning) {
    lines.push(summaryCard.warning);
  }
  lines.push('');
  lines.push(`=== YAZILAN TABLOLAR (${tableSummary.writtenTables.length}) ===`);
  if (tableSummary.writtenTables.length === 0) {
    lines.push('- Yok (yazma gözlenmedi)');
  } else {
    for (const t of tableSummary.writtenTables) {
      lines.push(`- ${t.table} [${t.operationLabel}] (tüm islemler: ${t.allOperationsLabel}) -> ${t.location} (${t.sourceLabel})`);
    }
  }

  if (tableSummary.ambiguousTables.length > 0) {
    lines.push('');
    lines.push(`=== BELİRSİZ TABLO / SQL (${tableSummary.ambiguousTables.length}) ===`);
    for (const a of tableSummary.ambiguousTables) {
      lines.push(`- ${a.table}: ${a.operationLabel} (yazma sayılmadı) -> ${a.location}`);
    }
  }

  lines.push('');
  lines.push(`=== OKUNAN TABLOLAR (${tableSummary.readTables.length} tablo) ===`);
  for (const t of tableSummary.specificReadTables) {
    lines.push(`- ${t.table} [${t.operationLabel}] -> ${t.location} (${t.sourceLabel})`);
  }
  if (tableSummary.commonReadTables.length > 0) {
    lines.push(`Ortak okumalar (${tableSummary.commonReadTables.length} tablo):`);
    for (const t of tableSummary.commonReadTables) {
      lines.push(`  * ${t.table} [${t.operationLabel}] -> ${t.location} (${t.sourceLabel})`);
    }
  }

  lines.push('');
  lines.push(`=== ZİNCİR — ANA YOL (${mainChain.length}) ===`);
  for (const step of mainChain) {
    lines.push(`- [${step.labelTr}] ${step.title} -> ${step.location} | ${step.sourceLabelTr}`);
  }

  if (sideCalls.length > 0) {
    lines.push('');
    lines.push(`=== YAN CAGRILAR (${sideCalls.length}) ===`);
    for (const sc of sideCalls) {
      lines.push(`- [${sc.labelTr} / ${sc.sideCallCategory || 'Yan cagri'}] ${sc.title} -> ${sc.location} | ${sc.sourceLabelTr}`);
    }
  }

  lines.push('');
  lines.push('=== TEKNIK AYRINTI ===');
  for (const td of techDetails) {
    lines.push(`  ${td}`);
  }

  return lines.join('\n') + '\n';
}

export function formatObservedChainMarkdown(hybridCase, options = {}) {
  const tableSummary = classifyCaseTables(hybridCase, options);
  const summaryCard = buildObserveSummaryCard(hybridCase, tableSummary);
  const { mainChain, sideCalls } = classifyChainLinks(hybridCase, tableSummary);
  const techDetails = buildTechnicalDetailsList(hybridCase);

  const lines = [];
  lines.push(`# TRACE Gözlem ve Zincir Raporu`);
  lines.push('');
  lines.push(`> **${summaryCard.headline}**`);
  lines.push(`> - **Kanıt Notu:** ${summaryCard.note}`);
  lines.push(`> - **Durum / Güven:** ${summaryCard.confidenceBadge}`);
  if (summaryCard.warning) {
    lines.push(`> - **${summaryCard.warning}**`);
  }
  lines.push('');

  lines.push(`## 1. Yazılan Tablolar (${tableSummary.writtenTables.length})`);
  if (tableSummary.writtenTables.length === 0) {
    lines.push(`_Bu tıklamada yazılan tablo gözlenmedi._`);
  } else {
    lines.push(`| Tablo | İşlem Türü | Kaynak (dosya:satır) | Kanıt |`);
    lines.push(`|---|---|---|---|`);
    for (const t of tableSummary.writtenTables) {
      lines.push(`| **${t.table}** | \`${t.operationLabel}\` (${t.allOperationsLabel}) | \`${t.location}\` | ${t.sourceLabel} |`);
    }
  }

  if (tableSummary.ambiguousTables.length > 0) {
    lines.push('');
    lines.push(`### Uyarı: İşlem Türü Belirsiz (${tableSummary.ambiguousTables.length})`);
    for (const a of tableSummary.ambiguousTables) {
      lines.push(`- **${a.table}**: \`${a.operationLabel}\` (yazma sayılmadı) — \`${a.location}\``);
    }
  }

  lines.push('');
  lines.push(`## 2. Okunan Tablolar (${tableSummary.readTables.length} tablo)`);
  if (tableSummary.specificReadTables.length > 0) {
    lines.push(`| Tablo | İşlem Türü | Kaynak (dosya:satır) | Kanıt |`);
    lines.push(`|---|---|---|---|`);
    for (const t of tableSummary.specificReadTables) {
      lines.push(`| ${t.table} | \`${t.operationLabel}\` | \`${t.location}\` | ${t.sourceLabel} |`);
    }
  }
  if (tableSummary.commonReadTables.length > 0) {
    lines.push('');
    lines.push(`### Ortak okumalar (${tableSummary.commonReadTables.length} tablo)`);
    for (const t of tableSummary.commonReadTables) {
      lines.push(`- **${t.table}** (\`${t.operationLabel}\`) — \`${t.location}\` (${t.sourceLabel})`);
    }
  }

  lines.push('');
  lines.push(`## 3. Zincir — Ana Yol (${mainChain.length})`);
  for (const step of mainChain) {
    lines.push(`1. **${step.labelTr}**: \`${step.title}\` → \`${step.location}\` _(${step.sourceLabelTr})_`);
  }

  if (sideCalls.length > 0) {
    lines.push('');
    lines.push(`### Yan Çağrılar (${sideCalls.length})`);
    for (const sc of sideCalls) {
      lines.push(`- **${sc.labelTr} (${sc.sideCallCategory || 'Yan çağrı'})**: \`${sc.title}\` → \`${sc.location}\` _(${sc.sourceLabelTr})_`);
    }
  }

  lines.push('');
  lines.push(`## 4. Teknik Ayrıntı`);
  for (const td of techDetails) {
    lines.push(`- \`${td}\``);
  }

  return lines.join('\n') + '\n';
}

export function formatObservedChainExportJson(hybridCase, options = {}) {
  const tableSummary = classifyCaseTables(hybridCase, options);
  const summaryCard = buildObserveSummaryCard(hybridCase, tableSummary);
  const { mainChain, sideCalls } = classifyChainLinks(hybridCase, tableSummary);
  const technicalDetails = buildTechnicalDetailsList(hybridCase);

  const payload = {
    schemaVersion: 'trace.observe.export/1',
    id: hybridCase?.id ?? null,
    selector: hybridCase?.selector ?? null,
    interaction: hybridCase?.interaction ?? 'click',
    summaryCard,
    tables: {
      written: tableSummary.writtenTables,
      readSpecific: tableSummary.specificReadTables,
      commonReads: tableSummary.commonReadTables,
      ambiguous: tableSummary.ambiguousTables
    },
    chain: {
      mainPath: mainChain,
      sideCalls
    },
    technicalDetails
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

export function exportObservedChainToFiles(hybridCase, outDir, options = {}) {
  const dir = resolve(outDir);
  mkdirSync(dir, { recursive: true });
  const safeId = String(hybridCase?.id || 'chain').replace(/[^A-Za-z0-9_-]/g, '_');
  const txtPath = join(dir, `${safeId}.txt`);
  const jsonPath = join(dir, `${safeId}.json`);
  const mdPath = join(dir, `${safeId}.md`);

  const plainText = formatObservedChainPlainText(hybridCase, options);
  const jsonText = formatObservedChainExportJson(hybridCase, options);
  const markdownText = formatObservedChainMarkdown(hybridCase, options);

  writeFileSync(txtPath, plainText, 'utf8');
  writeFileSync(jsonPath, jsonText, 'utf8');
  writeFileSync(mdPath, markdownText, 'utf8');

  return { txtPath, jsonPath, mdPath, plainText, jsonText, markdownText };
}

export function buildTraceBrowserEvidenceView(hybridCase, commitLabel = 'observe-h1', options = {}) {
  const cards = [];
  const hasHttpClientOnFile = new Set(
    (hybridCase.links || []).filter(l => l.kind === 'HTTP_CLIENT' && l.file).map(l => l.file)
  );
  const displayLinks = (hybridCase.links || []).filter(link =>
    ['UI', 'ENDPOINT', 'WEB_ACTION', 'HTTP_CLIENT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'TABLE'].includes(link.kind) &&
    !(link.kind === 'SERVICE' && /\.Web\//i.test(link.file || '') && hasHttpClientOnFile.has(link.file))
  );

  for (let i = 0; i < displayLinks.length; i++) {
    const link = displayLinks[i];
    const isObserved = link.evidenceType === 'OBSERVED';
    const isAmbiguousTable = link.kind === 'TABLE' && !link.table;
    const state = isAmbiguousTable
      ? 'BELIRSIZ'
      : isObserved
        ? 'GOZLENDI'
        : `STATIK (${Number(link.confidence ?? 0).toFixed(2)})`;

    let typeLabel = link.kind;
    if (link.kind === 'ENDPOINT' && link.role === 'HTTP') typeLabel = 'HTTP';

    let content = '';
    const shortSpan = link.spanId ? link.spanId.slice(0, 8) : '—';
    const locText = link.file ? `${link.file}:${link.line || '—'}` : (link.kind === 'UI' ? uiNoSourceText(hybridCase, isObserved) : noSourceText(hybridCase, isObserved));
    if (link.kind === 'UI') {
      content = `${link.selector || hybridCase.selector} (${link.interaction || hybridCase.interaction}) — ${link.file ? `${link.file}:${link.line || '—'}` : locText}`;
    } else if (typeLabel === 'HTTP') {
      content = `${link.method || 'GET'} ${link.url || '/'} [span:${shortSpan}] (${linkLocText(hybridCase, link)})`;
    } else if (link.kind === 'WEB_ACTION' || link.kind === 'API_ACTION') {
      content = `${link.httpMethod || ''} /${String(link.httpRoute || '').replace(/^\/+/, '')} -> ${locText} [span:${shortSpan}]`.trim();
    } else if (link.kind === 'HTTP_CLIENT') {
      content = `${link.method || 'GET'} ${link.url || ''} (${linkLocText(hybridCase, link)}) [span:${shortSpan}]`;
    } else if (link.kind === 'TABLE') {
      if (link.table) {
        content = `Tablo: ${link.table} [${(link.operations || []).join(',') || 'SQL'}] -> ${locText} [span:${shortSpan}] (${pendingAwareNote(hybridCase, link.observedNote) || 'bu calistirmada gozlendi'})`;
      } else {
        content = 'Tablo: BELIRSIZ (SQL ayrıştırılamadı - fail-closed)';
      }
    } else {
      content = `${linkLocText(hybridCase, link)}${link.symbol ? ' (' + link.symbol + ')' : ''}`;
    }

    cards.push({
      kind: 'node',
      type: typeLabel,
      state,
      content
    });
  }

  const tableSummary = classifyCaseTables(hybridCase, options);
  const summaryCard = buildObserveSummaryCard(hybridCase, tableSummary);
  const { mainChain, sideCalls } = classifyChainLinks(hybridCase, tableSummary);
  const technicalDetails = buildTechnicalDetailsList(hybridCase);
  const copyText = formatObservedChainPlainText(hybridCase, options);
  const exportJson = formatObservedChainExportJson(hybridCase, options);
  const exportMarkdown = formatObservedChainMarkdown(hybridCase, options);

  return {
    ...(Array.isArray(options.clickHistory) ? { clickHistory: options.clickHistory, currentSeq: options.currentSeq ?? null } : {}),
    metaTag: `<${hybridCase.selector}>`,
    metaId: hybridCase.traceId ? hybridCase.traceId.slice(0, 16) : hybridCase.id,
    metaCommit: commitLabel,
    statusLevel: hybridCase.observedBound ? 'GOZLENDI' : 'STATIK',
    statusReason: hybridCase.observedBound
      ? `${hybridCase.observationStatus} (bu çalıştırmada gözlendi; tablo=${hybridCase.observedTables.join(', ') || 'yok'})`
      : (describeAmbiguousObservation(hybridCase) ?? (hybridCase.observedNote ? `${hybridCase.observationStatus} (${pendingAwareNote(hybridCase, hybridCase.observedNote)})` : hybridCase.observationStatus)),
    summaryCard,
    writtenTables: tableSummary.writtenTables,
    specificReadTables: tableSummary.specificReadTables,
    commonReadTables: tableSummary.commonReadTables,
    ambiguousTables: tableSummary.ambiguousTables,
    mainChain,
    sideCalls,
    technicalDetails,
    copyText,
    exportJson,
    exportMarkdown,
    cards
  };
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

export function renderObserveReportHtml({ cases = [], engineSha = '', elapsedMs = 0, commonReadTables = null }) {
  const resolvedCommon = Array.isArray(commonReadTables)
    ? commonReadTables
    : computeSessionCommonReads(cases);
  const observedCases = cases.filter(c => c.observedBound);
  const staticCases = cases.filter(c => !c.observedBound);
  const writeCaseCount = observedCases.filter(c => {
    const ts = classifyCaseTables(c, { commonReadTables: resolvedCommon });
    return ts.writtenTables.length > 0;
  }).length;
  const highStaticCount = staticCases.filter(c => Number(c.chainConfidence ?? 0) >= 0.9).length;

  const renderFullCaseCard = (c, index) => {
    const ts = classifyCaseTables(c, { commonReadTables: resolvedCommon });
    const summary = buildObserveSummaryCard(c, ts);
    const { mainChain, sideCalls } = classifyChainLinks(c, ts);
    const techDetails = buildTechnicalDetailsList(c);
    const plainText = formatObservedChainPlainText(c, { commonReadTables: resolvedCommon });
    const jsonExport = formatObservedChainExportJson(c, { commonReadTables: resolvedCommon });
    const mdExport = formatObservedChainMarkdown(c, { commonReadTables: resolvedCommon });

    const isObs = Boolean(c.observedBound);
    const conf = Number(c.chainConfidence ?? 0);
    const badgeClass = isObs
      ? (ts.hasAmbiguousWarning ? 'badge-warn' : 'badge-observed')
      : (conf >= 0.9 ? 'badge-high' : 'badge-review');

    const warningHtml = summary.warning
      ? `<div class="alert-ambiguous"><strong>${escapeHtml(summary.warning)}</strong></div>`
      : '';

    const writtenRowsHtml = ts.writtenTables.length > 0
      ? ts.writtenTables.map(t => `<div class="table-row table-write"><span class="op-badge op-write">${escapeHtml(t.operationLabel)}</span> <strong>${escapeHtml(t.table)}</strong> <span class="loc"><code>${escapeHtml(t.location)}</code></span> <span class="src-tag">${escapeHtml(t.sourceLabel)}</span>${t.readOperations.length > 0 ? ` <small>(tum islemler: ${escapeHtml(t.allOperationsLabel)})</small>` : ''}</div>`).join('')
      : `<div class="muted-note">Bu tıklamada veritabanina yazma (INSERT/UPDATE/DELETE/MERGE/SP) gözlenmedi.</div>`;

    const ambiguousRowsHtml = ts.ambiguousTables.length > 0
      ? ts.ambiguousTables.map(a => `<div class="table-row table-ambiguous"><span class="op-badge op-ambiguous">${escapeHtml(a.operationLabel)}</span> <strong>${escapeHtml(a.table)}</strong> <span class="loc"><code>${escapeHtml(a.location)}</code></span> <small>(yazma sayılmadı)</small></div>`).join('')
      : '';

    const specificReadHtml = ts.specificReadTables.map(t =>
      `<div class="table-row table-read"><span class="op-badge op-read">${escapeHtml(t.operationLabel)}</span> <strong>${escapeHtml(t.table)}</strong> <span class="loc"><code>${escapeHtml(t.location)}</code></span> <span class="src-tag">${escapeHtml(t.sourceLabel)}</span></div>`
    ).join('');

    const commonReadHtml = ts.commonReadTables.length > 0
      ? `<details class="common-reads"><summary>Ortak okumalar (${ts.commonReadTables.length} tablo — aynı oturumda tüm tıklamalarda tekrarlananlar)</summary><div class="nested-list">${ts.commonReadTables.map(t => `<div class="table-row table-read"><span class="op-badge op-read">${escapeHtml(t.operationLabel)}</span> <strong>${escapeHtml(t.table)}</strong> <span class="loc"><code>${escapeHtml(t.location)}</code></span> <span class="src-tag">${escapeHtml(t.sourceLabel)}</span></div>`).join('')}</div></details>`
      : '';

    const readSectionHtml = `<details class="reads-section"${ts.readTables.length > 0 && ts.readTables.length <= 4 ? ' open' : ''}><summary>OKUNANLAR (${ts.readTables.length} tablo${ts.commonReadTables.length > 0 ? ` — ${ts.specificReadTables.length} bu tiklamaya ozgu, ${ts.commonReadTables.length} ortak okuma` : ''})</summary><div class="nested-list">${specificReadHtml || '<div class="muted-note">Bu tiklamaya ozgu ek okuma yok.</div>'}${commonReadHtml}</div></details>`;

    const mainChainHtml = mainChain.map(step => {
      const tooltipText = (step.reasonTooltips || []).join(' &#10;');
      const stepBadgeClass = step.isObserved ? 'src-observed' : (step.confidence >= 0.9 ? 'src-high' : 'src-review');
      return `<div class="chain-step" title="${escapeHtml(tooltipText)}"><span class="step-label">${escapeHtml(step.labelTr)}</span> <strong class="step-title">${escapeHtml(step.title)}</strong> <code class="step-loc">${escapeHtml(step.location)}</code> <span class="step-src ${stepBadgeClass}" title="${escapeHtml(tooltipText)}">${escapeHtml(step.sourceLabelTr)}${!step.isObserved && step.reviewRequired ? ' — İncele' : ''}</span></div>`;
    }).join('');

    const sideCallsHtml = sideCalls.length > 0
      ? `<details class="side-calls"><summary>Yan cagrilar (${sideCalls.length} — log, cache, filter, yardimci)</summary><div class="nested-list">${sideCalls.map(sc => {
        const tooltipText = (sc.reasonTooltips || []).join(' &#10;');
        return `<div class="chain-step side-step" title="${escapeHtml(tooltipText)}"><span class="step-label">${escapeHtml(sc.labelTr)} (${escapeHtml(sc.sideCallCategory || 'Yan cagri')})</span> <strong>${escapeHtml(sc.title)}</strong> <code class="step-loc">${escapeHtml(sc.location)}</code> <span class="step-src">${escapeHtml(sc.sourceLabelTr)}</span></div>`;
      }).join('')}</div></details>`
      : '';

    const techHtml = `<details class="tech-details"><summary>Teknik ayrıntı (ic kodlar, span id, neden kodlari)</summary><div class="nested-list">${techDetails.map(td => `<div class="tech-line"><code>${escapeHtml(td)}</code></div>`).join('')}</div></details>`;

    return `<article class="case-card" data-observed="${isObs ? '1' : '0'}" data-write="${ts.writtenTables.length > 0 ? '1' : '0'}" data-confidence="${conf}">
      ${warningHtml}
      <div class="summary-card">
        <div class="summary-top">
          <span class="badge ${badgeClass}">${escapeHtml(summary.confidenceBadge)}</span>
          <span class="obs-note">${escapeHtml(summary.note)}</span>
          <div class="card-actions">
            <button type="button" class="btn-act" data-action="copy" data-target="txt-${index}">Kopyala (Düz Metin)</button>
            <button type="button" class="btn-act" data-action="json" data-target="json-${index}" data-name="${escapeHtml(c.id || 'zincir')}.json">Dışa Aktar (JSON)</button>
            <button type="button" class="btn-act" data-action="md" data-target="md-${index}" data-name="${escapeHtml(c.id || 'zincir')}.md">Dışa Aktar (Markdown)</button>
          </div>
        </div>
        <div class="summary-headline">${escapeHtml(summary.headline)}</div>
      </div>
      <div class="tables-box">
        <div class="written-box">
          <h4>YAZILANLAR (${ts.writtenTables.length})</h4>
          ${ambiguousRowsHtml}
          ${writtenRowsHtml}
        </div>
        ${readSectionHtml}
      </div>
      <div class="chain-box">
        <h4>Zincir — Ana Yol (${mainChain.length})</h4>
        ${mainChainHtml}
        ${sideCallsHtml}
      </div>
      ${techHtml}
      <textarea id="txt-${index}" hidden>${escapeHtml(plainText)}</textarea>
      <textarea id="json-${index}" hidden>${escapeHtml(jsonExport)}</textarea>
      <textarea id="md-${index}" hidden>${escapeHtml(mdExport)}</textarea>
    </article>`;
  };

  const renderCompactStaticRow = (c) => {
    const conf = Number(c.chainConfidence ?? 0);
    const isHigh = conf >= 0.9;
    const badgeHtml = isHigh
      ? `<span class="badge badge-high">Güven ${conf.toFixed(2)}</span>`
      : `<span class="badge badge-review">Güven ${conf.toFixed(2)} — İncele</span>`;
    const flagTooltips = (c.flags || []).map(f => `<span class="reason-chip" title="${escapeHtml(explainReasonCodeTr(f))}">${escapeHtml(f)}: ${escapeHtml(explainReasonCodeTr(f))}</span>`).join(' ');
    const linksHtml = (c.links || []).map(l => {
      const reasonsTip = (l.reasons || []).map(r => `${r}: ${explainReasonCodeTr(r)}`).join(' | ');
      return `<span class="compact-link" title="${escapeHtml(reasonsTip)}"><b>${escapeHtml(getLinkLabelTr(l))}</b> ${escapeHtml(l.file || '—')}:${escapeHtml(l.line || '—')} (${escapeHtml(getSourceLabelTr(l))})</span>`;
    }).join(' → ');
    return `<div class="compact-static-row" data-observed="0" data-write="0" data-confidence="${conf}">
      <div>${badgeHtml} <code>${escapeHtml(c.selector)}</code> <small>(${escapeHtml(c.interaction || 'click')})</small> — <code>${escapeHtml(c.source?.file || '—')}:${escapeHtml(c.source?.line || '—')}</code></div>
      <div class="compact-chain">${linksHtml || '<span class="muted-note">Statik halka yok</span>'}</div>
      ${flagTooltips ? `<div class="compact-reasons">${flagTooltips}</div>` : ''}
    </div>`;
  };

  const observedHtml = observedCases.map((c, idx) => renderFullCaseCard(c, `obs-${idx}`)).join('\n');
  const maxFullStatic = cases.length > 200 ? 30 : staticCases.length;
  const staticFullHtml = staticCases.slice(0, maxFullStatic).map((c, idx) => renderFullCaseCard(c, `stat-${idx}`)).join('\n');
  const staticCompactHtml = staticCases.slice(maxFullStatic).map(c => renderCompactStaticRow(c)).join('\n');

  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; base-uri 'none'; form-action 'none'">
<title>TRACE Gözlem ve Statik Zincir Raporu</title>
<style>
  body { font: 14px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 1.5rem 2rem; color: #111827; background: #F3F4F6; }
  h1 { font-size: 1.4rem; margin: 0 0 0.4rem 0; }
  h2 { font-size: 1.15rem; margin: 1.4rem 0 0.6rem 0; color: #1F2937; }
  h4 { font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.03em; margin: 0 0 0.4rem 0; color: #374151; }
  .top-bar { background: #111827; color: #FFFFFF; padding: 1rem 1.25rem; border-radius: 6px; margin-bottom: 1rem; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.75rem; }
  .stats-row { display: flex; gap: 1rem; flex-wrap: wrap; font-size: 0.9rem; }
  .stat-pill { background: #1F2937; padding: 0.3rem 0.65rem; border-radius: 4px; border: 1px solid #374151; }
  .filter-bar { background: #FFFFFF; padding: 0.75rem 1rem; border-radius: 6px; border: 1px solid #D1D5DB; margin-bottom: 1rem; display: flex; gap: 0.75rem; align-items: center; flex-wrap: wrap; }
  input, select, button { font: inherit; padding: 0.38rem 0.65rem; border-radius: 4px; border: 1px solid #D1D5DB; }
  .btn-act { background: #FFFFFF; color: #111827; cursor: pointer; font-size: 0.8rem; font-weight: 600; }
  .btn-act:hover { background: #EEF2F7; }
  .case-card { background: #FFFFFF; border: 1px solid #D1D5DB; border-radius: 6px; padding: 1rem; margin-bottom: 1rem; box-shadow: 0 1px 2px rgba(0,0,0,0.04); }
  .alert-ambiguous { background: #FEF2F2; border: 1px solid #DC2626; color: #991B1B; padding: 0.55rem 0.75rem; border-radius: 4px; margin-bottom: 0.65rem; }
  .summary-card { background: #F8FAFC; border-left: 4px solid #0D7452; padding: 0.65rem 0.85rem; border-radius: 4px; margin-bottom: 0.75rem; }
  .summary-top { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.4rem; }
  .summary-headline { font-weight: 700; font-size: 0.96rem; color: #0F172A; }
  .obs-note { font-size: 0.8rem; color: #0D7452; font-weight: 600; }
  .badge { display: inline-block; padding: 0.18rem 0.55rem; border-radius: 4px; font-size: 0.78rem; font-weight: 700; }
  .badge-observed { background: #D1FAE5; color: #065F46; }
  .badge-high { background: #DCFCE7; color: #15803D; }
  .badge-review { background: #FEF3C7; color: #B45309; }
  .badge-warn { background: #FEE2E2; color: #B91C1C; }
  .tables-box { display: grid; grid-template-columns: 1fr; gap: 0.6rem; margin-bottom: 0.75rem; }
  .written-box { background: #FFFBEB; border: 1px solid #F59E0B; border-radius: 4px; padding: 0.6rem 0.8rem; }
  .table-row { padding: 0.25rem 0; border-bottom: 1px dashed #E5E7EB; display: flex; flex-wrap: wrap; gap: 0.45rem; align-items: center; }
  .table-row:last-child { border-bottom: none; }
  .op-badge { font-size: 0.74rem; font-weight: 700; padding: 0.1rem 0.45rem; border-radius: 3px; font-family: Consolas, monospace; }
  .op-write { background: #DC2626; color: #FFFFFF; }
  .op-read { background: #E0F2FE; color: #0369A1; }
  .op-ambiguous { background: #FEF08A; color: #854D0E; }
  .src-tag { font-size: 0.76rem; color: #0D7452; font-weight: 600; }
  .chain-box { background: #F9FAFB; border: 1px solid #E5E7EB; border-radius: 4px; padding: 0.65rem 0.8rem; margin-bottom: 0.5rem; }
  .chain-step { padding: 0.3rem 0; border-bottom: 1px solid #E5E7EB; display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
  .chain-step:last-child { border-bottom: none; }
  .step-label { background: #1E293B; color: #FFFFFF; font-size: 0.74rem; font-weight: 700; padding: 0.12rem 0.45rem; border-radius: 3px; min-width: 82px; text-align: center; }
  .step-loc { font-size: 0.8rem; color: #4B5563; }
  .step-src { margin-left: auto; font-size: 0.78rem; font-weight: 600; }
  .src-observed { color: #0D7452; }
  .src-high { color: #15803D; }
  .src-review { color: #B45309; }
  details { margin-top: 0.45rem; }
  summary { cursor: pointer; font-weight: 600; font-size: 0.84rem; color: #1F2937; padding: 0.25rem 0; }
  .nested-list { padding: 0.35rem 0 0.25rem 0.85rem; border-left: 2px solid #D1D5DB; margin-top: 0.25rem; }
  .tech-details summary { color: #6B7280; font-size: 0.8rem; }
  .tech-line { font-size: 0.76rem; color: #4B5563; padding: 0.12rem 0; }
  .muted-note { color: #6B7280; font-size: 0.82rem; font-style: italic; }
  .compact-static-row { background: #FFFFFF; border: 1px solid #E5E7EB; border-radius: 4px; padding: 0.5rem 0.75rem; margin-bottom: 0.4rem; font-size: 0.84rem; }
  .reason-chip { display: inline-block; background: #FEF3C7; color: #92400E; font-size: 0.75rem; padding: 0.1rem 0.4rem; border-radius: 3px; margin-top: 0.2rem; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<div class="top-bar">
  <div>
    <h1>TRACE Gözlem ve Statik Zincir Haritası</h1>
    <div>Gözlenen tıklamalarda YAZILAN ve OKUNAN tablolar ayrıştırılır; her istekte tekrarlanan genel tablolar "Ortak okumalar" altında gruplanır.</div>
  </div>
  <div class="stats-row">
    <span class="stat-pill">Toplam Aday: <strong>${cases.length}</strong></span>
    <span class="stat-pill">Gözlenen: <strong>${observedCases.length}</strong></span>
    <span class="stat-pill">Yazma Yapan: <strong>${writeCaseCount}</strong></span>
    <span class="stat-pill">Ortak Okuma: <strong>${resolvedCommon.length} tablo</strong></span>
    <span class="stat-pill">Statik ≥0.90: <strong>${highStaticCount}</strong></span>
  </div>
</div>
<div class="filter-bar">
  <label>Ara <input id="search" type="search" placeholder="Tablo, aksiyon, seçici veya dosya..."></label>
  <label>Filtre <select id="filter">
    <option value="all">Tümü (${cases.length})</option>
    <option value="observed">Gözlenen (${observedCases.length})</option>
    <option value="write">Yazma Yapanlar (${writeCaseCount})</option>
    <option value="high">Güven ≥0.90</option>
    <option value="low">İncele (&lt;0.90)</option>
  </select></label>
  <span id="count" aria-live="polite"></span>
</div>
<section id="observed-section">
  <h2>Gözlenen Etkileşimler (${observedCases.length})</h2>
  ${observedHtml || '<p class="muted-note">Gözlenen etkileşim bulunmuyor.</p>'}
</section>
<section id="static-section">
  <h2>Statik (Gözlenmemiş) Adaylar (${staticCases.length})</h2>
  ${staticFullHtml}
  ${staticCompactHtml}
</section>
<script>
  const items = Array.from(document.querySelectorAll('.case-card, .compact-static-row'));
  const search = document.getElementById('search');
  const filter = document.getElementById('filter');
  function applyFilter() {
    const q = (search.value || '').toLocaleLowerCase('tr');
    const f = filter.value;
    let shown = 0;
    for (const el of items) {
      const matchText = !q || el.textContent.toLocaleLowerCase('tr').includes(q);
      const isObs = el.dataset.observed === '1';
      const isWrite = el.dataset.write === '1';
      const conf = Number(el.dataset.confidence || 0);
      const matchFilter = f === 'all' ||
        (f === 'observed' && isObs) ||
        (f === 'write' && isWrite) ||
        (f === 'high' && conf >= 0.9) ||
        (f === 'low' && conf < 0.9);
      el.hidden = !(matchText && matchFilter);
      if (!el.hidden) shown++;
    }
    document.getElementById('count').textContent = shown + ' / ' + items.length + ' kayıt gösteriliyor';
  }
  search.addEventListener('input', applyFilter);
  filter.addEventListener('change', applyFilter);
  applyFilter();

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const srcEl = document.getElementById(btn.dataset.target);
    if (!srcEl) return;
    const text = srcEl.value;
    const action = btn.dataset.action;
    if (action === 'copy') {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
      const orig = btn.textContent;
      btn.textContent = 'Kopyalandı ✓';
      setTimeout(() => { btn.textContent = orig; }, 1500);
    } else if (action === 'json' || action === 'md') {
      const mime = action === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8';
      const blob = new Blob([text], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = btn.dataset.name || ('trace-export.' + action);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }
  });
</script>
</body>
</html>\n`;
}

const preparedObserveContexts = new WeakSet();

function observeSourceFingerprint(root) {
  const hash = createHash('sha256');
  const warnings = warningCollector();
  for (const full of sourceFiles(root, warnings, root)) {
    if (!/\.(?:cs|cshtml|csproj|asax|html?|js|ts|json|props|targets|config|sln|pubxml|ya?ml|env|xml)$/i.test(full)) continue;
    const file = relative(root, full).replace(/\\/g, '/');
    const bytes = readBoundedFile(full, warnings, file);
    hash.update(file + '\0' + (bytes?.length ?? 'unreadable') + '\0');
    hash.update(bytes === null ? '<unreadable>' : bytes);
  }
  hash.update(JSON.stringify(warnings.values()));
  return hash.digest('hex');
}

const SIMPLE_SELECTOR_RE = /^([A-Za-z][A-Za-z0-9-]*)?(?:#([^.#\s\[\]>:+~]+))?((?:\.[^.#\s\[\]>:+~]+)*)$/;

function parseSimpleSelector(selector) {
  const m = typeof selector === 'string' ? SIMPLE_SELECTOR_RE.exec(selector.trim()) : null;
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return { tag: m[1] ? m[1].toLowerCase() : null, id: m[2] || null, classes: m[3] ? m[3].split('.').filter(Boolean) : [] };
}

/**
 * Statik aday seciciyi (kaynak isaretlemeden: id ya da tag+siniflar) canli elemanin seciciyle eslestirir.
 * Canli eleman gecici durum siniflari (ornek: odak/hover) tasiyabilir: aday siniflari canli siniflarin ALT KUMESI ise eslesir.
 * Ozel sinif listesi yok; genel alt-kume kurali.
 */
export function selectorMatchesLive(candidateSelector, liveSelector) {
  if (candidateSelector === liveSelector) return true;
  const cand = parseSimpleSelector(candidateSelector);
  const live = parseSimpleSelector(liveSelector);
  if (!cand || !live) return false;
  if (cand.tag !== live.tag || cand.id !== live.id) return false;
  if (cand.classes.length === 0 && !cand.id) return false;
  const liveSet = new Set(live.classes);
  return cand.classes.every(c => liveSet.has(c));
}

/**
 * Canli secici icin statik aday havuzu (etkilesimli ve betikli mod AYNI yardimciyi kullanir): birebir secici esleseni varsa yalniz onlar;
 * yoksa alt-kume esleyenler arasinda EN OZGUL olanlar (en cok sinif/kimlik ortusen). Genel adaylar ("button.btn.btn-primary")
 * ozgul adayi bogmaz; ayni ozgullukte birden cok aday kalirsa hepsi doner (belirsizlik gizlenmez).
 */
export function matchingCandidatePool(cases, interaction, liveSelector) {
  const pool = cases.filter(dc => dc.interaction === interaction && selectorMatchesLive(dc.selector, liveSelector));
  const exact = pool.filter(dc => dc.selector === liveSelector);
  if (exact.length > 0) return exact;
  const specificity = dc => {
    const p = parseSimpleSelector(dc.selector);
    return p ? p.classes.length + (p.id ? 1 : 0) : 0;
  };
  const best = Math.max(0, ...pool.map(specificity));
  return pool.filter(dc => specificity(dc) === best);
}

/** Statik adayla baglanamayan canli tiklama: >1 esit ozgul aday varsa belirsizlik bayragi + aday sayisi (uydurma baglama yok). */
function markLiveAmbiguity(live, cases, clickEvent) {
  const n = matchingCandidatePool(cases, clickEvent.interaction || 'click', clickEvent.selector).length;
  return n > 1 ? { ...live, staticCandidateCount: n, flags: [...live.flags, 'STATIC_UI_AMBIGUOUS'] } : live;
}

/** Arayuz halkasi statik adaya baglanamadiysa durust gerekce: >1 aday = belirsiz, 0 aday = eslesen aday yok. */
function uiMatchNote(hybridCase) {
  const flags = hybridCase?.flags || [];
  if (flags.includes('STATIC_UI_AMBIGUOUS')) return `; kod okumada belirsiz: ${hybridCase.staticCandidateCount || '>1'} aday`;
  return flags.includes('STATIC_UI_UNMATCHED') ? '; kod okumada eşleşen aday yok' : '';
}

function uiNoSourceText(hybridCase, isObserved) {
  if ((hybridCase?.flags || []).includes('STATIC_UI_AMBIGUOUS')) return `belirsiz: ${hybridCase.staticCandidateCount || '>1'} aday`;
  return noSourceText(hybridCase, isObserved);
}

/** Statik zenginlestirme beklenirken "bulunamadi" yazilmaz; bittikten sonra yoksa durust metin. */
const SOURCE_PENDING_TEXT = 'kod okuma ekleniyor...';
function noSourceText(hybridCase, isObserved) {
  if (hybridCase?.staticPending) return SOURCE_PENDING_TEXT;
  return isObserved ? 'gözlendi, kaynak satırı bulunamadı' : '—:—';
}
function linkLocText(hybridCase, link) {
  return link.file ? `${link.file}:${link.line || '—'}` : noSourceText(hybridCase, false);
}
function pendingAwareNote(hybridCase, note) {
  return hybridCase?.staticPending && note === 'gözlendi, kaynak satırı bulunamadı' ? SOURCE_PENDING_TEXT : note;
}

/** Session-owned static snapshot. Never shared across repositories or source revisions. */
export function prepareHybridObserveAnalysis({ repo, out, referencePacks, staticBaselineDir = null, onTiming = () => {} }) {

  const root = resolve(repo);
  const output = resolve(out);
  mkdirSync(output, { recursive: true });
  onTiming('static_prepare_started');
  const fingerprint = observeSourceFingerprint(root);
  const discovery = discoverTraceMap({ repo: root, progress: () => {} });
  onTiming('discovery_finished');
  const known = discovery.cases.filter(c => !c.flags.includes('PAGE_UNKNOWN'));
  const staticResults = new Map();
  let capturedCatalog = null;
  let capturedEfModel = null;

  const sources = new Map();
  const ioWarnings = warningCollector();
  for (const full of sourceFiles(root, ioWarnings, root)) {
    if (/\.(?:cs|cshtml|csproj|js|ts|json)$/i.test(full)) {
      const file = relative(root, full).replace(/\\/g, '/');
      const bytes = readBoundedFile(full, ioWarnings, file);
      if (bytes !== null) sources.set(file, decodeSource(bytes, file, null));
    }
  }

  onTiming('sources_loaded');
  const selfRoot = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
  const packageRoot = basename(selfRoot).toLowerCase() === 'trace-map' && existsSync(join(dirname(selfRoot), 'VERSION.json'))
    ? dirname(selfRoot)
    : selfRoot;
  const isPackagedDistribution = existsSync(join(packageRoot, 'VERSION.json')) && !existsSync(join(packageRoot, '.git'));
  const cacheBaseDir = isPackagedDistribution && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'TRACE', 'observe-cache')
    : join(packageRoot, '.trace', 'observe-int', 'static-cache');
  const cacheKey = createHash('sha256')
    .update(root + '\0' + discovery.cases.map(c => `${c.id}:${c.page}:${(c.flags || []).join('|')}`).join(','))
    .digest('hex')
    .slice(0, 16);
  const staticCachePath = join(cacheBaseDir, `${basename(root)}-${cacheKey}.json`);

  let usedBaselineOrCache = false;
  let summary = null;
  const csFileCount = [...sources.keys()].filter(f => f.endsWith('.cs')).length;
  const baselineZincirlerPath = staticBaselineDir ? join(resolve(staticBaselineDir), 'zincirler.json') : null;
  let staticEngineCompleted = true;

  if (baselineZincirlerPath && existsSync(baselineZincirlerPath)) {
    try {
      const baselineObj = JSON.parse(readFileSync(baselineZincirlerPath, 'utf8'));
      const baselineById = new Map((baselineObj.cases || []).map(c => [c.id, c]));
      if (discovery.cases.length === baselineById.size && discovery.cases.every(dc => baselineById.has(dc.id))) {
        for (const [id, c] of baselineById.entries()) {
          staticResults.set(id, c);
        }
        usedBaselineOrCache = true;
      }
    } catch {}
  }

  if (!usedBaselineOrCache && csFileCount > 500) {
    staticEngineCompleted = false;
    capturedCatalog = extractSourceCatalogFromCSharpFiles(sources);
  } else if (!usedBaselineOrCache && referencePacks === undefined && existsSync(staticCachePath)) {
    try {
      const cached = JSON.parse(readFileSync(staticCachePath, 'utf8'));
      const cachedById = new Map((cached.cases || []).map(c => [c.id, c]));
      if (discovery.cases.length === cachedById.size && discovery.cases.every(dc => cachedById.has(dc.id))) {
        for (const [id, c] of cachedById.entries()) {
          staticResults.set(id, c);
        }
        if (cached.catalog?.types) capturedCatalog = cached.catalog;
        if (cached.efModel?.mappings) capturedEfModel = cached.efModel;
        usedBaselineOrCache = true;
      }
    } catch {}
  }

  if (!usedBaselineOrCache && staticEngineCompleted && known.length) {
    const engineCasesPath = join(output, 'engine-cases.json');
    const engineOutDir = join(output, 'motor-static');
    writeFileSync(
      engineCasesPath,
      JSON.stringify(known.map(({ id, page, selector, interaction }) => ({ id, page, selector, interaction }))) + '\n'
    );
    summary = traceConfMap({
      repo: root,
      cases: engineCasesPath,
      out: engineOutDir,
      overwrite: true,
      ...(referencePacks !== undefined ? { referencePacks } : {}),
      mapperFactory: (srcMap, opts) => createConfidenceMapper(srcMap, {
        ...opts,
        onCatalog: c => { capturedCatalog = c; opts.onCatalog?.(c); },
        onEfModel: m => { capturedEfModel = m; opts.onEfModel?.(m); }
      }),
      onResult: r => staticResults.set(r.id, r)
    });
  }

  if (!capturedCatalog) {
    if (csFileCount > 500) {
      staticEngineCompleted = false;
      capturedCatalog = extractSourceCatalogFromCSharpFiles(sources);
    } else {
      const metadata = discoverConfMapMetadata(root, sources);
      capturedCatalog = buildConfidenceCatalog(sources, { semantic: true, binaries: metadata.semanticBinaries || [] });
      if (!capturedEfModel) {
        try { capturedEfModel = buildEfModel(sources, { binaries: metadata.semanticBinaries || [] }); } catch {}
      }
    }
  }

  if (!usedBaselineOrCache && staticEngineCompleted && referencePacks === undefined) {
    try {
      mkdirSync(dirname(staticCachePath), { recursive: true });
      const normalizedCasesForCache = discovery.cases.map(candidate => {
        const unknown = candidate.flags.includes('PAGE_UNKNOWN');
        const raw = staticResults.get(candidate.id) || { chainConfidence: 0, links: [] };
        const links = (raw.links || []).map(l => ({ ...l }));
        if (candidate.flags.length && !links.some(l => l.kind === 'UNRESOLVED' && l.file === candidate.source?.file && l.line === candidate.source?.line)) {
          links.push({
            kind: 'UNRESOLVED',
            file: candidate.source?.file ?? null,
            line: candidate.source?.line ?? null,
            confidence: unknown ? 0 : 0.65,
            reasons: [...candidate.flags]
          });
        }
        const chainConfidence = links.length
          ? Math.min(raw.chainConfidence ?? 0, ...links.map(l => l.confidence ?? 0))
          : (raw.chainConfidence ?? 0);
        return { id: candidate.id, chainConfidence, links };
      });
      writeFileSync(
        staticCachePath,
        JSON.stringify({
          cases: normalizedCasesForCache,
          catalog: { types: capturedCatalog?.types || [] },
          efModel: { mappings: capturedEfModel?.mappings || [] }
        }) + '\n'
      );
    } catch {}
  }

  onTiming('static_engine_finished');
  const staticIndex = buildStaticRouteAndEfIndex({
    catalog: capturedCatalog,
    efModel: capturedEfModel,
    sources
  });

  if (observeSourceFingerprint(root) !== fingerprint) throw new Error('OBSERVE_STATIC_SOURCE_CHANGED');
  const prepared = { root, referencePacks, staticBaselineDir, fingerprint, discovery, staticResults, sources, staticIndex, staticEngineCompleted };
  preparedObserveContexts.add(prepared);
  onTiming('static_prepare_finished');
  return prepared;
}

export function runHybridObserveAnalysis({
  repo,
  out,
  spansInput,
  clicksInput = [],
  referencePacks,
  staticBaselineDir = null,
  preparedStatic = null
}) {
  const start = performance.now();
  const root = resolve(repo);
  const output = resolve(out);
  mkdirSync(output, { recursive: true });
  const prepared = preparedStatic || prepareHybridObserveAnalysis({ repo, out, referencePacks, staticBaselineDir });
  if (!preparedObserveContexts.has(prepared) || prepared.root !== root ||
      prepared.referencePacks !== referencePacks || prepared.staticBaselineDir !== staticBaselineDir) {
    throw new Error('OBSERVE_STATIC_CONTEXT_MISMATCH');
  }
  if (preparedStatic && observeSourceFingerprint(root) !== prepared.fingerprint) {
    throw new Error('OBSERVE_STATIC_SOURCE_CHANGED');
  }
  const { discovery, staticResults, sources, staticIndex, staticEngineCompleted } = prepared;

  const spans = typeof spansInput === 'string' && existsSync(spansInput)
    ? parseOtelSpans(readFileSync(spansInput, 'utf8'))
    : parseOtelSpans(spansInput);

  const clicks = Array.isArray(clicksInput) ? clicksInput : [];

  const cshtmlFiles = sources instanceof Map
    ? [...sources.entries()].filter(([f]) => f.endsWith('.cshtml'))
    : [];

  function deriveViewRoutesWithStaticIndex(viewFile) {
    const routes = new Set(deriveRazorPageRoutesFromFile(viewFile));
    if (typeof viewFile !== 'string') return [...routes];
    const norm = viewFile.replace(/\\/g, '/').replace(/\.cs$/i, '');
    if (/(?:^|\/)_[^/]+\.cshtml$/i.test(norm) || /(?:^|\/)(?:Shared|Partials|Components|EditorTemplates|DisplayTemplates)\//i.test(norm)) {
      return [...routes];
    }
    const vm = /(?:^|\/)(?:Areas\/([^/]+)\/)?Views\/([^/]+)\/([^/]+)\.cshtml$/i.exec(norm);
    if (vm && !vm[3].startsWith('_')) {
      const viewArea = vm[1] ? vm[1].toLowerCase() : null;
      const ctrl = vm[2].toLowerCase();
      const act = vm[3].toLowerCase();
      for (const ca of staticIndex?.controllerActions || []) {
        const caCtrl = (ca.controllerShort || ca.controllerType?.replace(/Controller$/i, '') || '').toLowerCase();
        const caAct = (ca.effectiveActionName || ca.actionName || '').toLowerCase();
        if (caCtrl !== ctrl || caAct !== act) continue;
        if (viewArea && ca.areaName && ca.areaName.toLowerCase() !== viewArea) continue;
        if (ca.routeTemplate) {
          const cleanTpl = normalizeRoute(ca.routeTemplate.replace(/\/\{[^}]+\}\/?$/g, ''));
          routes.add(cleanTpl);
        }
      }
    }
    return [...routes];
  }

  const routeInfoCache = new Map();
  function deriveCandidatePageAndTargetRoutes(candidate) {
    const file = candidate.source?.file || '';
    const cacheKey = `${file}::${candidate.page || ''}`;
    if (routeInfoCache.has(cacheKey)) return routeInfoCache.get(cacheKey);

    const pageRoutes = new Set();
    if (candidate.page && candidate.page !== '/') {
      pageRoutes.add(normalizeRoute(candidate.page).toLowerCase());
    }
    const directPageRoutes = deriveViewRoutesWithStaticIndex(file);
    for (const r of directPageRoutes) {
      pageRoutes.add(r.toLowerCase());
    }

    // Expand parent .cshtml views ONLY if this file is a partial/component view (no direct page route of its own)
    if (directPageRoutes.length === 0 && cshtmlFiles.length > 0 && file) {
      let currentFiles = [file];
      const visitedFiles = new Set([file]);
      for (let hop = 0; hop < 2 && currentFiles.length > 0; hop++) {
        const nextFiles = [];
        for (const curFile of currentFiles) {
          const baseName = curFile.split('/').at(-1)?.replace(/\.cshtml$/i, '') || '';
          const parentFolder = curFile.split('/').slice(-2, -1)[0] || '';
          const relSub = parentFolder && parentFolder !== 'Views' && parentFolder !== 'Shared' && parentFolder !== 'Partials' && parentFolder !== 'Components'
            ? `${parentFolder}/${baseName}`
            : null;
          const compName = /\/Components\/([^/]+)\/[^/]+\.cshtml$/i.exec(curFile)?.[1] || null;
          const searchTokens = [baseName, relSub, compName].filter(Boolean);
          if (searchTokens.length === 0) continue;

          const includePatterns = searchTokens.map(tok => {
            const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return new RegExp(`(?:<partial[^>]+name\\s*=\\s*|Partial(?:Async)?\\s*\\(\\s*|Invoke(?:Async)?\\s*\\(\\s*)["'](?:[^"']*\\/)?${esc}["']`, 'i');
          });

          for (const [srcFile, srcText] of cshtmlFiles) {
            if (visitedFiles.has(srcFile)) continue;
            const matched = includePatterns.some(re => re.test(srcText));
            if (matched) {
              visitedFiles.add(srcFile);
              const parentDirect = deriveViewRoutesWithStaticIndex(srcFile);
              if (parentDirect.length > 0) {
                for (const pr of parentDirect) pageRoutes.add(pr.toLowerCase());
              } else {
                nextFiles.push(srcFile);
              }
            }
          }
        }
        currentFiles = nextFiles;
      }
    }

    if (pageRoutes.size === 0 && candidate.page) {
      pageRoutes.add(normalizeRoute(candidate.page).toLowerCase());
    }

    const targetRoutes = new Set();
    if (sources instanceof Map && sources.has(file)) {
      const text = sources.get(file) || '';
      for (const m of text.matchAll(/\basp-page\s*=\s*"([^"]+)"/gi)) {
        const rawTarget = m[1];
        if (!rawTarget.startsWith('.')) {
          const normT = normalizeRoute(rawTarget);
          targetRoutes.add(normT.toLowerCase());
          if (/\/Index$/i.test(normT)) {
            targetRoutes.add(normalizeRoute(normT.replace(/\/Index$/i, '')).toLowerCase());
          }
        }
      }
      for (const m of text.matchAll(/\bUrl\.Action\s*\(\s*"([^"]+)"\s*,\s*"([^"]+)"/g)) {
        const act = m[1];
        const ctrl = m[2];
        targetRoutes.add(normalizeRoute(`${ctrl}/${act}`).toLowerCase());
      }
    }
    const res = { pageRoutes, targetRoutes };
    routeInfoCache.set(cacheKey, res);
    return res;
  }

  function pageRouteMatchesClickPath(pageRoutes, clickPagePath) {
    if (pageRoutes.has(clickPagePath)) return true;
    for (const pr of pageRoutes) {
      if (pr !== '/' && clickPagePath.startsWith(pr + '/')) {
        const rest = clickPagePath.slice(pr.length + 1);
        if (/^\d+$/.test(rest)) return true;
      }
    }
    return false;
  }

  function candidateMatchesClickByRoutes(dc, click) {
    if (click.candidateId && click.candidateId !== dc.id) return false;
    if (click.sourceFile && click.sourceFile !== dc.source?.file) return false;
    const { pageRoutes, targetRoutes } = deriveCandidatePageAndTargetRoutes(dc);
    if (click.pageUrl) {
      let clickPagePath = '/';
      try { clickPagePath = normalizeRoute(new URL(click.pageUrl, 'http://localhost').pathname).toLowerCase(); } catch {}
      if (!pageRouteMatchesClickPath(pageRoutes, clickPagePath)) return false;
    }
    if (targetRoutes.size > 0 && click.url) {
      let clickReqPath = '/';
      try { clickReqPath = normalizeRoute(new URL(click.url, 'http://localhost').pathname).toLowerCase(); } catch {}
      if (!targetRoutes.has(clickReqPath)) return false;
    }
    return true;
  }

  function findMatchingClickForCandidate(candidate) {
    const sameSelectorClicks = clicks.filter(c =>
      selectorMatchesLive(candidate.selector, c.selector) &&
      (c.interaction || 'click') === candidate.interaction
    );
    if (sameSelectorClicks.length === 0) return null;
    // Bu tiklamayi eslestirebilecek adaylar: birebir secici esleseni varsa yalniz onlar, yoksa alt-kume eslesenler
    const competingFor = click => matchingCandidatePool(discovery.cases, candidate.interaction, click.selector);

    // 1. Explicit candidateId or sourceFile match
    const explicitMatch = sameSelectorClicks.find(c =>
      (c.candidateId && c.candidateId === candidate.id) ||
      (c.sourceFile && c.sourceFile === candidate.source?.file)
    );
    if (explicitMatch) return explicitMatch;

    // Bu aday yalniz kendisi bu tiklamayi eslestirebilen adaylar arasindaysa uygundur (birebir esleyen varsa alt-kume adaylar elenir)
    const eligibleClicks = sameSelectorClicks.filter(c => competingFor(c).some(dc => dc.id === candidate.id));
    if (eligibleClicks.length === 0) return null;

    // 2. If selector+interaction is globally unique across all discovered candidates and none of the clicks specified another candidateId/sourceFile
    if (eligibleClicks.length === 1 && competingFor(eligibleClicks[0]).length === 1) {
      const onlyClick = eligibleClicks[0];
      if (!onlyClick.candidateId && !onlyClick.sourceFile && sameSelectorClicks.length === 1) return onlyClick;
    }

    // 3. Page URL + Target URL disambiguation when multiple candidates share selector across pages
    const matchingClicks = eligibleClicks.filter(click => {
      if (!candidateMatchesClickByRoutes(candidate, click)) return false;
      // Check if multiple candidates match this same click; if so, prefer the one with explicit targetRoutes match
      const competingCandidates = competingFor(click).filter(dc => candidateMatchesClickByRoutes(dc, click));
      if (competingCandidates.length > 1) {
        const withTargetRoutes = competingCandidates.filter(dc => deriveCandidatePageAndTargetRoutes(dc).targetRoutes.size > 0);
        if (withTargetRoutes.length === 1) {
          return withTargetRoutes[0].id === candidate.id;
        }
        return false;
      }
      return true;
    });

    return matchingClicks.length === 1 ? matchingClicks[0] : null;
  }

  const hybridCases = [];
  const summaryReasons = [];
  const summaryKinds = [];
  const summaryWarnings = [...(discovery.warnings || [])];
  let highConfidence = 0;
  let pageUnknown = 0;
  const boundClicks = new Set();

  for (const candidate of discovery.cases) {
    const unknown = candidate.flags.includes('PAGE_UNKNOWN');
    if (unknown) pageUnknown++;
    const rawStatic = staticResults.get(candidate.id) || { chainConfidence: 0, links: [] };
    const normStaticLinks = (rawStatic.links || []).map(l => ({ ...l }));
    if (candidate.flags.length && !normStaticLinks.some(l => l.kind === 'UNRESOLVED' && l.file === candidate.source?.file && l.line === candidate.source?.line)) {
      normStaticLinks.push({
        kind: 'UNRESOLVED',
        file: candidate.source?.file ?? null,
        line: candidate.source?.line ?? null,
        confidence: unknown ? 0 : 0.65,
        reasons: [...candidate.flags]
      });
    }
    const normStaticConfidence = normStaticLinks.length
      ? Math.min(rawStatic.chainConfidence ?? 0, ...normStaticLinks.map(l => l.confidence ?? 0))
      : (rawStatic.chainConfidence ?? 0);
    const staticResult = {
      ...rawStatic,
      chainConfidence: normStaticConfidence,
      links: normStaticLinks
    };
    const clickEvent = findMatchingClickForCandidate(candidate);
    if (clickEvent) boundClicks.add(clickEvent);

    const hybrid = buildHybridChainForCandidate({
      candidate,
      staticResult,
      clickEvent,
      spans,
      staticIndex
    });
    hybridCases.push(hybrid);

    if (hybrid.chainConfidence >= 0.9) highConfidence++;
    for (const l of hybrid.links) {
      summaryKinds.push(l.kind);
      for (const r of l.reasons || []) summaryReasons.push(r);
    }
  }

  // Gozlem statik kesfe bagimli degildir: hicbir adaya baglanamayan (aday yok / sayfa bilinmiyor / ayni secici birden cok adayda
  // belirsiz) tiklamalar gozlenen zincirle ayrica doner; yanlis adaya baglanmaz.
  const liveCases = clicks.filter(c => !boundClicks.has(c)).map((c, i) => {
    return markLiveAmbiguity(buildLiveUnmatchedCase({ clickEvent: c, seq: i + 1, spans, staticIndex }), discovery.cases, c);
  });

  const commonReadTables = computeSessionCommonReads(hybridCases);
  for (const hc of hybridCases) {
    if (hc.observedBound) {
      hc.commonReadTables = commonReadTables;
    }
  }

  const engineSha = engineCommit();
  const elapsedMs = Math.round(performance.now() - start);

  // Privacy invariant: TRACE-MAP-OZET.txt uses exportSummary (numbers and public enum histograms only; NEVER SQL text or table names)
  const ozetText = exportSummary({
    total: hybridCases.length,
    highConfidence,
    pageUnknown,
    elapsedMs,
    engineSha,
    reasons: summaryReasons,
    kinds: summaryKinds,
    warnings: summaryWarnings
  });

  const reportHtmlPath = join(output, 'rapor.html');
  const reportHtml = renderObserveReportHtml({
    cases: hybridCases,
    engineSha,
    elapsedMs,
    commonReadTables
  });

  writeFileSync(join(output, 'TRACE-MAP-OZET.txt'), ozetText);
  writeFileSync(reportHtmlPath, reportHtml, 'utf8');
  writeFileSync(
    join(output, 'hybrid-zincirler.json'),
    JSON.stringify({
      schemaVersion: 'trace.observe.hybrid/1',
      evidenceNote: 'Gözlem tek calistirmadir (bu çalıştırmada gözlendi); koşullu dallar başka girdide farklı tablo uretebilir.',
      commonReadTables,
      cases: hybridCases
    }, null, 2) + '\n'
  );

  const result = {
    total: hybridCases.length,
    observedCount: hybridCases.filter(c => c.observedBound).length,
    unclickedCount: hybridCases.filter(c => c.observationStatus === 'UNCLICKED_STATIC_PRESERVED').length,
    staticEngineCompleted,
    staticStatus: staticEngineCompleted ? 'COMPLETED' : 'statik: analiz tamamlanamadı',
    elapsedMs,
    engineSha,
    commonReadTables,
    reportHtmlPath,
    cases: hybridCases,
    liveCases,
    ozetText
  };
  // Etkilesimli gozlem: statik adaylarla eslesmeyen gercek tiklama icin gozlenen zincir (kaynak satiri olmadan).
  Object.defineProperty(result, 'buildLiveCase', {
    enumerable: false,
    value: (clickEvent, seq) => markLiveAmbiguity(buildLiveUnmatchedCase({ clickEvent, seq, spans, staticIndex }), discovery.cases, clickEvent)
  });
  return result;
}

/**
 * Statik adayla eslesmeyen operator tiklamasi icin gozlenen zincir. UI halkasi KAYNAK BULAMADI olarak isaretlenir
 * (guven 0.65 = incele); gozlenen HTTP/WEB/API/TABLO halkalari mevcut kurallarla kurulur.
 */
export function buildLiveUnmatchedCase({ clickEvent, seq, spans = [], staticIndex = null }) {
  let pagePath = '/';
  try { pagePath = new URL(clickEvent.pageUrl || '/', 'http://localhost').pathname; } catch {}
  const candidate = {
    id: `live_${seq}`,
    page: pagePath,
    selector: clickEvent.selector,
    interaction: clickEvent.interaction || 'click',
    source: null,
    flags: ['STATIC_UI_UNMATCHED']
  };
  const hybrid = buildHybridChainForCandidate({
    candidate,
    staticResult: { chainConfidence: 0, links: [] },
    clickEvent,
    spans,
    staticIndex
  });
  const links = hybrid.links.map(l => (l.kind === 'UI' && l.evidenceType === 'STATIC' && !l.file)
    ? { ...l, confidence: 0.65, reasons: ['STATIC_UI_UNMATCHED'] }
    : l);
  const chainConfidence = hybrid.observedBound && !(hybrid.chainConfidence === 0)
    ? Math.min(...links.map(l => l.confidence ?? 0.9))
    : hybrid.chainConfidence;
  return { ...hybrid, links, chainConfidence };
}
