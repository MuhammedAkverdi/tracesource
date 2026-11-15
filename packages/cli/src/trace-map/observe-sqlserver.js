// SQL Server (T-SQL) lehcesi: db.statement / db.query.text metninden ifade bazli {tablo, islem} cikarimi.
// Genel dilbilgisi; proje, sema veya tablo adi sabiti yok. Tablo uydurmaz: belirsizse ifade AMBIGUOUS kalir ve yazma sayilmaz.

const STOP_WORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER', 'ON', 'AS', 'INTO',
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'USING', 'VALUES', 'SET', 'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN',
  'EXISTS', 'BETWEEN', 'LIKE', 'ORDER', 'BY', 'GROUP', 'HAVING', 'OFFSET', 'FETCH', 'TOP', 'DISTINCT', 'ALL',
  'UNION', 'EXCEPT', 'INTERSECT', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'WITH', 'OUTPUT', 'OPTION', 'FOR',
  'PIVOT', 'UNPIVOT', 'APPLY', 'TABLESAMPLE', 'DEFAULT', 'STATISTICS', 'TABLE', 'WHILE', 'IF', 'BEGIN', 'RETURN',
  'EXEC', 'EXECUTE', 'DECLARE', 'GO'
]);

const NO_OP_LEADS = new Set([
  'SET', 'DECLARE', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVE', 'USE', 'PRINT', 'END', 'GO', 'IF', 'ELSE', 'WHILE', 'RETURN',
  'CREATE', 'ALTER', 'DROP', 'TRUNCATE'
]);

const TABLE_HINTS = new Set([
  'NOLOCK', 'UPDLOCK', 'ROWLOCK', 'HOLDLOCK', 'READPAST', 'TABLOCK', 'TABLOCKX', 'XLOCK', 'NOWAIT',
  'READUNCOMMITTED', 'READCOMMITTED', 'REPEATABLEREAD', 'SERIALIZABLE', 'PAGLOCK', 'INDEX', 'FORCESEEK',
  'FORCESCAN', 'NOEXPAND', 'SNAPSHOT', 'READCOMMITTEDLOCK', 'KEEPIDENTITY', 'KEEPDEFAULTS', 'IGNORE_CONSTRAINTS',
  'IGNORE_TRIGGERS', 'SPATIAL_WINDOW_MAX_CELLS'
]);

const SYSTEM_SCHEMAS = new Set(['sys', 'information_schema']);
const SP_UNKNOWN_WARNING = 'SP: icerik bilinmiyor';
const MAX_NESTING = 3;

function tokenize(sql) {
  const tokens = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < n && sql[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) return null;
      i = end + 2;
      continue;
    }
    if ((ch === 'N' || ch === 'n') && sql[i + 1] === "'") {
      i++;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      let value = '';
      let closed = false;
      while (j < n) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") { value += "'"; j += 2; continue; }
          closed = true;
          j++;
          break;
        }
        value += sql[j++];
      }
      if (!closed) return null;
      tokens.push({ t: 'str', v: value });
      i = j;
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      let value = '';
      let closed = false;
      while (j < n) {
        if (sql[j] === ']') {
          if (sql[j + 1] === ']') { value += ']'; j += 2; continue; }
          closed = true;
          j++;
          break;
        }
        value += sql[j++];
      }
      if (!closed) return null;
      tokens.push({ t: 'id', v: value, delimited: true });
      i = j;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let value = '';
      let closed = false;
      while (j < n) {
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') { value += '"'; j += 2; continue; }
          closed = true;
          j++;
          break;
        }
        value += sql[j++];
      }
      if (!closed) return null;
      tokens.push({ t: 'id', v: value, delimited: true });
      i = j;
      continue;
    }
    const varMatch = /^@@?[A-Za-z_][A-Za-z0-9_$#@]*/.exec(sql.slice(i, i + 130));
    if (varMatch) {
      tokens.push({ t: 'var', v: varMatch[0] });
      i += varMatch[0].length;
      continue;
    }
    const tmpMatch = /^##?[A-Za-z_][A-Za-z0-9_$#@]*/.exec(sql.slice(i, i + 130));
    if (tmpMatch) {
      tokens.push({ t: 'tmp', v: tmpMatch[0] });
      i += tmpMatch[0].length;
      continue;
    }
    const wordMatch = /^[A-Za-z0-9_$À-￿][A-Za-z0-9_$#@À-￿]*/.exec(sql.slice(i, i + 130));
    if (wordMatch) {
      tokens.push({ t: 'word', v: wordMatch[0], u: wordMatch[0].toUpperCase() });
      i += wordMatch[0].length;
      continue;
    }
    tokens.push({ t: 'p', v: ch });
    i++;
  }
  return tokens;
}

function splitStatements(tokens) {
  const statements = [];
  let current = [];
  let depth = 0;
  for (const tok of tokens) {
    if (tok.t === 'p' && tok.v === '(') depth++;
    else if (tok.t === 'p' && tok.v === ')') depth--;
    if (tok.t === 'p' && tok.v === ';' && depth <= 0) {
      if (current.length) statements.push(current);
      current = [];
      continue;
    }
    current.push(tok);
  }
  if (current.length) statements.push(current);
  return statements;
}

const isP = (tok, v) => tok?.t === 'p' && tok.v === v;
const isWord = (tok, u) => tok?.t === 'word' && tok.u === u;
const isNamePart = (tok) => tok?.t === 'id' || tok?.t === 'word';

function skipBalanced(T, open) {
  let depth = 0;
  for (let i = open; i < T.length; i++) {
    if (isP(T[i], '(')) depth++;
    else if (isP(T[i], ')')) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

// name := part ('.' part)* ; bos parca (db..tablo) desteklenir
function readName(T, start) {
  const parts = [];
  let i = start;
  if (!isNamePart(T[i])) return null;
  while (i < T.length) {
    if (isNamePart(T[i])) {
      parts.push({ v: T[i].v, delimited: T[i].t === 'id' });
      i++;
      if (isP(T[i], '.')) {
        i++;
        if (isP(T[i], '.')) { parts.push({ v: '', delimited: false }); i++; }
        continue;
      }
      break;
    }
    return null;
  }
  return { parts, next: i };
}

function qualify(parts) {
  const clean = parts.map(p => p.v).filter(Boolean);
  if (!clean.length) return null;
  // db.schema.tablo -> schema.tablo ; sunucu parcalari dusurulur
  const tail = clean.slice(-2);
  return { qualified: tail.join('.'), table: clean.at(-1), schema: tail.length === 2 ? tail[0] : null };
}

function isUndelimitedStop(parts) {
  return parts.length === 1 && !parts[0].delimited && STOP_WORDS.has(parts[0].v.toUpperCase());
}

function isHintGroup(T, open) {
  const close = skipBalanced(T, open);
  if (close < 0) return -1;
  const inner = T.slice(open + 1, close - 1);
  if (!inner.length) return -1;
  let depth = 0;
  let sawHint = false;
  for (let k = 0; k < inner.length; k++) {
    const tok = inner[k];
    if (isP(tok, '(')) { depth++; continue; }
    if (isP(tok, ')')) { depth--; continue; }
    if (depth > 0 || isP(tok, ',') || isP(tok, '=')) continue;
    if (tok.t === 'word' && TABLE_HINTS.has(tok.u)) { sawHint = true; continue; }
    if (tok.t === 'word' && /^\d+$/.test(tok.v)) continue;
    if (tok.t === 'id' && inner[k - 2]?.u === 'INDEX') continue;
    return -1;
  }
  return sawHint ? close : -1;
}

function skipTemporal(T, i) {
  if (!(isWord(T[i], 'FOR') && isWord(T[i + 1], 'SYSTEM_TIME'))) return i;
  i += 2;
  const takeExpr = () => {
    if (isP(T[i], '(')) { const e = skipBalanced(T, i); i = e < 0 ? T.length : e; }
    else i++;
  };
  if (isWord(T[i], 'ALL')) return i + 1;
  if (isWord(T[i], 'AS') && isWord(T[i + 1], 'OF')) { i += 2; takeExpr(); return i; }
  if (isWord(T[i], 'FROM') || isWord(T[i], 'BETWEEN')) {
    i++;
    takeExpr();
    i++; // TO | AND
    takeExpr();
    return i;
  }
  if (isWord(T[i], 'CONTAINED') && isWord(T[i + 1], 'IN') && isP(T[i + 2], '(')) {
    const e = skipBalanced(T, i + 2);
    return e < 0 ? T.length : e;
  }
  return i;
}

function skipTop(T, i) {
  if (!isWord(T[i], 'TOP')) return i;
  i++;
  if (isP(T[i], '(')) { const e = skipBalanced(T, i); return e < 0 ? T.length : e; }
  i++;
  if (isWord(T[i], 'PERCENT')) i++;
  return i;
}

function collectCteNames(T) {
  const names = new Set();
  for (let i = 0; i < T.length; i++) {
    if (!isWord(T[i], 'WITH')) continue;
    let pos = i + 1;
    while (isNamePart(T[pos])) {
      const name = T[pos].v;
      pos++;
      if (isP(T[pos], '(')) { const e = skipBalanced(T, pos); if (e < 0) break; pos = e; }
      if (!isWord(T[pos], 'AS')) break;
      pos++;
      if (!isP(T[pos], '(')) break;
      const e = skipBalanced(T, pos);
      if (e < 0) break;
      names.add(name.toLowerCase());
      pos = e;
      if (isP(T[pos], ',')) { pos++; continue; }
      break;
    }
  }
  return names;
}

function analyzeStatement(T, nesting) {
  const cte = collectCteNames(T);
  const entries = [];
  const writeTargets = [];
  const aliases = new Map();
  const nested = [];
  let warning = null;
  let ambiguousDynamic = false;

  const addEntry = (parts, operation, extra = {}) => {
    const q = qualify(parts);
    if (!q) return null;
    const e = { table: q.qualified, operation, ...extra, _lc: q.qualified.toLowerCase() };
    entries.push(e);
    return e;
  };

  const readSourceRef = (start) => {
    let i = start;
    if (isP(T[i], '(')) return { next: i, derived: true };
    if (T[i]?.t === 'var' || T[i]?.t === 'tmp') {
      // @tablo / #gecici: tablo degil; alias ve ipuclarini atla
      i++;
      if (isWord(T[i], 'AS')) i += 2;
      return { next: i };
    }
    const nm = readName(T, i);
    if (!nm || isUndelimitedStop(nm.parts)) return { next: i, none: true };
    i = nm.next;
    if (isP(T[i], '(')) {
      const hintEnd = isHintGroup(T, i);
      if (hintEnd < 0) {
        // ad( ... ) = tablo degerli fonksiyon (OPENJSON, STRING_SPLIT, kullanici TVF): tablo degil
        const e = skipBalanced(T, i);
        i = e < 0 ? T.length : e;
        if (isWord(T[i], 'WITH') && isP(T[i + 1], '(')) { const e2 = skipBalanced(T, i + 1); i = e2 < 0 ? T.length : e2; }
        if (isWord(T[i], 'AS') && isNamePart(T[i + 1])) i += 2;
        else if (isNamePart(T[i]) && !(T[i].t === 'word' && STOP_WORDS.has(T[i].u))) i++;
        return { next: i, tvf: true };
      }
      i = hintEnd;
    }
    i = skipTemporal(T, i);
    let alias = null;
    if (isWord(T[i], 'AS') && isNamePart(T[i + 1])) { alias = T[i + 1].v; i += 2; }
    else if (isNamePart(T[i]) && !(T[i].t === 'word' && STOP_WORDS.has(T[i].u)) && !isP(T[i + 1], '.')) { alias = T[i].v; i++; }
    if (isWord(T[i], 'WITH') && isP(T[i + 1], '(')) {
      const e = skipBalanced(T, i + 1);
      i = e < 0 ? T.length : e;
    }
    return { next: i, parts: nm.parts, alias };
  };

  const addSource = (ref) => {
    if (!ref.parts) return;
    const q = qualify(ref.parts);
    if (!q) return;
    const lcName = q.table.toLowerCase();
    if (ref.parts.length === 1 && cte.has(lcName)) {
      if (ref.alias) aliases.set(ref.alias.toLowerCase(), { cte: true });
      return;
    }
    if (ref.parts.length > 1 && SYSTEM_SCHEMAS.has(ref.parts.at(-2).v.toLowerCase())) return;
    const e = addEntry(ref.parts, 'SELECT');
    if (ref.alias && e) aliases.set(ref.alias.toLowerCase(), { entry: e });
    if (e && ref.parts.length === 1) aliases.set(lcName, aliases.get(lcName) ?? { entry: e });
  };

  const stack = [false];
  let i = 0;
  while (i < T.length) {
    const tok = T[i];
    if (isP(tok, '(')) { stack.push(false); i++; continue; }
    if (isP(tok, ')')) { if (stack.length > 1) stack.pop(); i++; continue; }
    if (tok.t !== 'word') { i++; continue; }
    const u = tok.u;
    const prev = T[i - 1];

    if (u === 'SELECT') {
      stack[stack.length - 1] = true;
      i++;
      continue;
    }

    if (u === 'INSERT') {
      stack[stack.length - 1] = true;
      let j = skipTop(T, i + 1);
      if (isWord(T[j], 'INTO')) j++;
      if (T[j]?.t === 'var' || T[j]?.t === 'tmp') { i = j + 1; continue; }
      const nm = readName(T, j);
      if (nm && !isUndelimitedStop(nm.parts) && !(isWord(prev, 'FOR') || isWord(prev, 'ON'))) {
        if (!(nm.parts.length === 1 && cte.has(nm.parts[0].v.toLowerCase()))) {
          const e = addEntry(nm.parts, 'INSERT');
          if (e) writeTargets.push(e);
        }
        i = nm.next;
        continue;
      }
      i++;
      continue;
    }

    if (u === 'UPDATE') {
      if (isWord(prev, 'FOR') || isWord(prev, 'ON') || isWord(prev, 'OF') || isWord(prev, 'AFTER') || isP(T[i + 1], '(')) { i++; continue; }
      stack[stack.length - 1] = true;
      const j = skipTop(T, i + 1);
      if (T[j]?.t === 'var' || T[j]?.t === 'tmp') { i = j + 1; continue; }
      const nm = readName(T, j);
      if (nm && !isUndelimitedStop(nm.parts)) {
        writeTargets.push({ pending: 'UPDATE', parts: nm.parts });
        i = nm.next;
        continue;
      }
      i++;
      continue;
    }

    if (u === 'DELETE') {
      if (isWord(prev, 'THEN')) { i++; continue; }
      stack[stack.length - 1] = true;
      let j = skipTop(T, i + 1);
      if (isWord(T[j], 'FROM')) j++;
      if (T[j]?.t === 'var' || T[j]?.t === 'tmp') { i = j + 1; continue; }
      const nm = readName(T, j);
      if (nm && !isUndelimitedStop(nm.parts)) {
        writeTargets.push({ pending: 'DELETE', parts: nm.parts });
        i = nm.next;
        continue;
      }
      i++;
      continue;
    }

    if (u === 'MERGE') {
      stack[stack.length - 1] = true;
      let j = skipTop(T, i + 1);
      if (isWord(T[j], 'INTO')) j++;
      if (T[j]?.t === 'var' || T[j]?.t === 'tmp') { i = j + 1; continue; }
      const nm = readName(T, j);
      if (nm && !isUndelimitedStop(nm.parts)) {
        const e = addEntry(nm.parts, 'MERGE');
        if (e) writeTargets.push(e);
        let k = nm.next;
        if (isP(T[k], '(')) { const h = isHintGroup(T, k); if (h > 0) k = h; }
        if (isWord(T[k], 'WITH') && isP(T[k + 1], '(')) { const h = skipBalanced(T, k + 1); k = h < 0 ? T.length : h; }
        i = k;
        continue;
      }
      i++;
      continue;
    }

    if (u === 'USING' && stack.length >= 1 && T.slice(0, i).some(t => isWord(t, 'MERGE'))) {
      const ref = readSourceRef(i + 1);
      addSource(ref);
      i = ref.next > i ? ref.next : i + 1;
      continue;
    }

    if (u === 'INTO') {
      // INSERT/MERGE kendi INTO'sunu tuketir; kalan INTO = SELECT ... INTO / OUTPUT ... INTO (yazma)
      const j = i + 1;
      if (T[j]?.t === 'var' || T[j]?.t === 'tmp') { i = j + 1; continue; }
      const nm = readName(T, j);
      if (nm && !isUndelimitedStop(nm.parts)) {
        const e = addEntry(nm.parts, 'INSERT');
        if (e) writeTargets.push(e);
        i = nm.next;
        continue;
      }
      i++;
      continue;
    }

    if (u === 'TABLE' && prev?.t === 'word' && ['CREATE', 'ALTER', 'DROP', 'TRUNCATE'].includes(prev.u)) {
      let j = i + 1;
      if (isWord(T[j], 'IF') && isWord(T[j + 1], 'EXISTS')) j += 2;
      if (T[j]?.t === 'var' || T[j]?.t === 'tmp') { i = j + 1; continue; }
      const nm = readName(T, j);
      if (nm && !isUndelimitedStop(nm.parts)) {
        const e = addEntry(nm.parts, `${prev.u} TABLE`);
        if (e) writeTargets.push(e);
        i = nm.next;
        continue;
      }
      i++;
      continue;
    }

    if ((u === 'FROM' || u === 'JOIN') && stack[stack.length - 1]) {
      let ref = readSourceRef(i + 1);
      addSource(ref);
      let j = ref.next;
      if (u === 'FROM' && !ref.derived) {
        while (isP(T[j], ',')) {
          const next = readSourceRef(j + 1);
          if (next.derived || next.none) break;
          addSource(next);
          j = next.next;
        }
      }
      i = j > i ? j : i + 1;
      continue;
    }

    if (u === 'EXEC' || u === 'EXECUTE') {
      if (isWord(T[i + 1], 'AS')) { i++; continue; }
      let j = i + 1;
      if (T[j]?.t === 'var' && isP(T[j + 1], '=')) j += 2;
      if (isP(T[j], '(')) {
        // EXEC('...') / EXEC (@sql)
        if (T[j + 1]?.t === 'str' && isP(T[j + 2], ')')) nested.push(T[j + 1].v);
        else ambiguousDynamic = true;
        const e = skipBalanced(T, j);
        i = e < 0 ? T.length : e;
        continue;
      }
      if (T[j]?.t === 'var') { ambiguousDynamic = true; i = j + 1; continue; }
      const nm = readName(T, j);
      if (nm) {
        const last = nm.parts.at(-1).v.toLowerCase();
        if (last === 'sp_executesql') {
          if (T[nm.next]?.t === 'str') nested.push(T[nm.next].v);
          else ambiguousDynamic = true;
        } else {
          const q = qualify(nm.parts);
          entries.push({ table: null, operation: 'EXEC', procedure: q.qualified, _lc: null });
          warning = SP_UNKNOWN_WARNING;
        }
        i = nm.next;
        continue;
      }
      i++;
      continue;
    }

    i++;
  }

  // UPDATE/DELETE hedefi takma ad olabilir (UPDATE [b] SET ... FROM [Blogs] AS [b])
  const resolvedWrites = [];
  for (const w of writeTargets) {
    if (!w.pending) { resolvedWrites.push(w); continue; }
    const lc = w.parts.length === 1 ? w.parts[0].v.toLowerCase() : null;
    const aliasHit = lc ? aliases.get(lc) : null;
    if (aliasHit?.entry) {
      const target = aliasHit.entry;
      target.operation = w.pending;
      resolvedWrites.push(target);
      continue;
    }
    if (aliasHit?.cte || (lc && cte.has(lc))) { warning = warning ?? 'UYARI: hedef CTE/gorunum uzerinden yazma — tablo belirsiz (yazma sayilmaz).'; continue; }
    const e = addEntry(w.parts, w.pending);
    if (e) resolvedWrites.push(e);
  }
  // UPDATE/DELETE ile yazilan tablonun ayni ifadedeki okuma kaydi yinelenmez
  const modified = new Set(resolvedWrites.filter(e => e._lc && (e.operation === 'UPDATE' || e.operation === 'DELETE')).map(e => e._lc));
  const deduped = [];
  const seen = new Set();
  for (const e of entries) {
    if (e.operation === 'SELECT' && modified.has(e._lc)) continue;
    const key = `${e._lc}|${e.operation}|${e.procedure ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(e);
  }

  return { entries: deduped, nested, warning, ambiguousDynamic };
}

function bareProcedure(T) {
  if (!T.length || T.length > 5) return null;
  const nm = readName(T, 0);
  if (!nm || nm.next !== T.length) return null;
  if (isUndelimitedStop(nm.parts)) return null;
  if (nm.parts.length === 1 && !nm.parts[0].delimited && NO_OP_LEADS.has(nm.parts[0].v.toUpperCase())) return null;
  return nm.parts;
}

function parseInner(sql, nesting) {
  const tokens = tokenize(sql);
  if (!tokens) return [{ status: 'AMBIGUOUS', entries: [], warning: 'UYARI: SQL sozdizimi dengesiz — islem turu belirsiz (yazma sayilmaz).' }];
  if (!tokens.length) return [{ status: 'AMBIGUOUS', entries: [], warning: 'UYARI: SQL bos — islem turu belirsiz (yazma sayilmaz).' }];
  const out = [];
  for (const T of splitStatements(tokens)) {
    const bare = bareProcedure(T);
    if (bare) {
      const q = qualify(bare);
      out.push({ status: 'OK', entries: [{ table: null, operation: 'EXEC', procedure: q.qualified }], warning: SP_UNKNOWN_WARNING });
      continue;
    }
    const a = analyzeStatement(T, nesting);
    const lead = T.find(t => t.t === 'word')?.u ?? null;
    const innerStatements = [];
    let innerAmbiguous = a.ambiguousDynamic;
    for (const innerSql of a.nested) {
      if (nesting >= MAX_NESTING) { innerAmbiguous = true; continue; }
      innerStatements.push(...parseInner(innerSql, nesting + 1));
    }
    const entries = a.entries.map(({ _lc, ...rest }) => rest);
    if (entries.length) {
      out.push({ status: 'OK', entries, warning: a.warning });
    } else if (!innerStatements.length) {
      const writeLead = lead && ['INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(lead);
      if (innerAmbiguous || writeLead || (lead && !NO_OP_LEADS.has(lead) && lead !== 'SELECT' && lead !== 'WITH')) {
        out.push({
          status: 'AMBIGUOUS',
          entries: [],
          warning: innerAmbiguous
            ? 'UYARI: Dinamik SQL saptandi — islem turu belirsiz (yazma sayilmaz, inceleme gerekir).'
            : (a.warning ?? 'UYARI: SQL tablo veya islem turu belirsiz (yazma sayilmaz, inceleme gerekir).')
        });
      } else {
        out.push({ status: 'NONE', entries: [], warning: null });
      }
    }
    if (innerStatements.length) {
      out.push(...innerStatements);
    }
    if (entries.length && innerAmbiguous) {
      out.push({ status: 'AMBIGUOUS', entries: [], warning: 'UYARI: Dinamik SQL saptandi — islem turu belirsiz (yazma sayilmaz, inceleme gerekir).' });
    }
  }
  return out;
}

export function parseSqlServerStatements(sqlText) {
  if (typeof sqlText !== 'string' || !sqlText.trim()) {
    return [{ status: 'AMBIGUOUS', entries: [], warning: 'UYARI: SQL bos veya ayristirilamadi — islem turu belirsiz (yazma sayilmaz).' }];
  }
  return parseInner(sqlText, 0);
}

const WRITE_OPERATIONS = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'EXEC', 'CREATE TABLE', 'ALTER TABLE', 'DROP TABLE', 'TRUNCATE TABLE']);

// observe-chain parseSqlTables ile ayni donus bicimi (+ perTable / statements)
export function parseSqlServerTables(sqlText) {
  const statements = parseSqlServerStatements(sqlText);
  const perTable = new Map();
  const procedures = [];
  const operations = [];
  let ambiguous = false;
  let warning = null;
  for (const st of statements) {
    if (st.status === 'AMBIGUOUS') ambiguous = true;
    if (st.warning) warning = warning ?? st.warning;
    for (const e of st.entries) {
      if (!operations.includes(e.operation)) operations.push(e.operation);
      if (e.operation === 'EXEC') { procedures.push(e.procedure); continue; }
      const bare = e.table.split('.').at(-1);
      const key = bare.toLowerCase();
      const slot = perTable.get(key) ?? { table: bare, qualified: e.table, operations: [] };
      if (!slot.operations.includes(e.operation)) slot.operations.push(e.operation);
      perTable.set(key, slot);
    }
  }
  const tables = [...perTable.values()].map(s => s.table);
  const base = { tables, operations, perTable: [...perTable.values()], procedures, statements, warning };
  if (tables.length) {
    return { ...base, status: 'RESOLVED', reason: ambiguous ? 'OBSERVED_SQL_TABLE_PARSED_PARTIAL' : 'OBSERVED_SQL_TABLE_PARSED' };
  }
  if (procedures.length) return { ...base, status: 'UNRESOLVED', reason: 'OBSERVED_SQL_STORED_PROCEDURE' };
  if (ambiguous) return { ...base, status: 'UNRESOLVED', reason: 'OBSERVED_SQL_TABLE_AMBIGUOUS' };
  return { ...base, status: 'NON_TABLE_COMMAND', reason: 'OBSERVED_SQL_NO_TABLE' };
}

export function isWriteOperation(op) {
  return WRITE_OPERATIONS.has(op);
}

export function isSqlServerDbSystem(dbSystem) {
  return typeof dbSystem === 'string' && /mssql|sql[_\s-]?server|sqlserver/i.test(dbSystem);
}
