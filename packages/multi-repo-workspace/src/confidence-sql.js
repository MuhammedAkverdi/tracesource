// Deliberately small SQL grammar. Unsupported SQL is an unresolved effect, never
// a reason to select the first table-shaped token. No SQL text leaves this module.
import { knownDapperCall, KNOWN_API_MODEL_VERSION } from './known-api-model.js';
import { sourceCalls, literal, cleanCsharp, unconditionalCall } from './confidence-hosting.js';

function sqlMainFlow(target, call, facts, sources, transportCalls) {
  if (!facts.uncertain) return true;
  const text = sources?.get(target.type.file) || '';
  const callAt = text.split(/\n/).slice(0, call.line - 1).reduce((n, line) => n + line.length + 1, 0) + call.column;
  let prefix = cleanCsharp(text.slice(target.method.column, callAt));
  let removed = false;
  for (const transport of transportCalls || []) {
    if (!transport.receiver || !transport.expression) continue;
    const expression = transport.expression.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
    const guard = new RegExp('\\bvar\\s+([A-Za-z_]\\w*)\\s*=\\s*await\\s+' + expression + '\\s*;\\s*if\\s*\\(\\s*\\1\\s*==\\s*null\\s*\\)\\s*return\\s+false\\s*;');
    prefix = prefix.replace(guard, () => { removed = true; return ';'; });
  }
  return removed && unconditionalCall(prefix, prefix.length);
}
export function staticSqlTable(sql) {
  if (typeof sql !== 'string' || sql.length > 65536) return null;
  // Strip values before looking for identifiers; reject comments, batches,
  // quoted/dynamic identifiers and every multi-source form outside this grammar.
  let text = sql.replace(/'(?:''|[^'])*'/g, '?').trim().replace(/;\s*$/, '').trim();
  // The scalar identity return adds no table effect to a single INSERT.
  if (/^INSERT\s+INTO\b/i.test(text)) text=text.replace(/;\s*SELECT\s+SCOPE_IDENTITY\s*\(\s*\)\s*$/i,'').trim();
  if (!text || /['"`;#]|--|\/\*|\*\/|\b(?:JOIN|UNION|INTERSECT|EXCEPT|EXEC(?:UTE)?|OPENQUERY|OPENROWSET|INTO\s+@|WITH|OUTPUT|RETURNING)\b/i.test(text)) return null;
  const identifier = '(?:[A-Za-z_][A-Za-z0-9_]*|\\[[A-Za-z_][A-Za-z0-9_]*\\])';
  const table = identifier + '(?:\\s*\\.\\s*' + identifier + ')?';
  const value = '(?:@[A-Za-z_][A-Za-z0-9_]*|\\?|NULL|[-+]?\\d+(?:\\.\\d+)?)';
  const predicate = table + '\\s*(?:(?:=|<>|!=|<=|>=|<|>)\\s*' + value + '|IS\\s+(?:NOT\\s+)?NULL)';
  const where = text => !text || new RegExp('^' + predicate + '(?:\\s+(?:AND|OR)\\s+' + predicate + ')*$', 'i').test(text.trim());
  let match, op;
  if ((match = new RegExp('^SELECT\\s+(?:TOP\\s+[0-9]+\\s+)?(.+?)\\s+FROM\\s+(' + table + ')(?:\\s+WHERE\\s+(.+?))?(?:\\s+ORDER\\s+BY\\s+(.+))?$', 'is').exec(text))) {
    op = 'READ';
    if (!new RegExp('^(?:\\*|' + identifier + '(?:\\s*,\\s*' + identifier + ')*)$').test(match[1]) || /\b(?:SELECT|FROM|INSERT|UPDATE|DELETE)\b/i.test(match[1]) || !where(match[3]) ||
        match[4] && !new RegExp('^'+identifier+'(?:\\s+(?:ASC|DESC))?(?:\\s*,\\s*'+identifier+'(?:\\s+(?:ASC|DESC))?)*$','i').test(match[4].trim())) return null;
    match = { table: match[2] };
  } else if ((match = new RegExp('^INSERT\\s+INTO\\s+(' + table + ')\\s*\\(([A-Za-z0-9_,\\s\\[\\]]+)\\)\\s+VALUES\\s*\\(([^()]*)\\)$', 'is').exec(text))) {
    op = 'INSERT';
    if (!match[2].split(',').every(s => new RegExp('^\\s*' + identifier + '\\s*$').test(s)) ||
        !match[3].split(',').every(s => /^\s*(?:@[A-Za-z_]\w*|\?|NULL|[-+]?\d+(?:\.\d+)?)\s*$/i.test(s)) || match[2].split(',').length !== match[3].split(',').length) return null;
    match = { table: match[1] };
  } else if ((match = new RegExp('^UPDATE\\s+(' + table + ')\\s+SET\\s+(.+?)(?:\\s+WHERE\\s+(.+))?$', 'is').exec(text))) {
    op = 'UPDATE';
    if (!match[2].split(',').every(s => new RegExp('^\\s*' + identifier + '\\s*=\\s*(?:'+identifier+'\\s*[+-]\\s*)?' + value + '\\s*$', 'i').test(s)) || !where(match[3])) return null;
    match = { table: match[1] };
  } else if ((match = new RegExp('^DELETE\\s+FROM\\s+(' + table + ')(?:\\s+WHERE\\s+(.+))?$', 'is').exec(text))) {
    op = 'DELETE';
    if (!where(match[2])) return null;
    match = { table: match[1] };
  } else return null;
  return { table: match.table.replace(/[\[\]\s]/g, ''), op };
}

// Optional read-only SP snapshot export. The existing bounded grammar owns the
// body analysis; only a parameterless, single-statement source body is accepted.
// No SQL text or values are returned. Unsupported definitions remain unknown.
export function readProcedureBody(sources, name, projectId) {
  if (!name || !sources) return null;
  const found = [];
  const identifier = '(?:[A-Za-z_]\\w*|\\[[A-Za-z_]\\w*\\])';
  const definition = new RegExp('^\\s*CREATE\\s+(?:OR\\s+ALTER\\s+)?PROC(?:EDURE)?\\s+(' + identifier + '\\.' + identifier + ')\\s+AS\\s+([\\s\\S]+)$','i');
  for (const [file,text] of sources) {
    if (!file.endsWith('.sql') || projectId && projectId !== '.' && !file.startsWith(projectId + '/')) continue;
    const match=definition.exec(text);
    if(!match || match[1].replace(/[\[\]]/g,'') !== name) continue;
    let body=match[2].trim();
    if(/^BEGIN\b/i.test(body) && /\bEND\s*;?$/i.test(body)) body=body.replace(/^BEGIN\b/i,'').replace(/\bEND\s*;?$/i,'').trim();
    const effect=staticSqlTable(body);
    found.push({file,line:1,verified:!!effect,effect});
  }
  return found.length===1 ? found[0] : null;
}

export function appendSqlData(target, snapshot, { link, missing, hasDapperBinary, projectAllowed, sources, transportCalls, dapperPackage, efConnectionCalls = new Set() }) {
  const calls = target.method.calls.filter(c => c.adoAdapter || /^(?:Execute|ExecuteReader|ExecuteNonQuery|ExecuteScalar|Query(?:First(?:OrDefault)?|Single(?:OrDefault)?)?)(?:Async)?$/.test(c.name));
  const handled = new Set(), links = [];
  for (const call of calls) {
    if(call.adoAdapter&&!call.semantic?.target?.file){
      handled.add(call);
      const effect=staticSqlTable(call.adoAdapter.sql);
      links.push(effect&&effect.op==='READ'?link('TABLE',target.type.file,call.adoAdapter.constructorLine,effect.table,.65,
        ['STATIC_SQL_SINGLE_TABLE','ADO_ADAPTER_FILL','ADO_COMMAND_BINDING_UNVERIFIED','SQL_EXECUTION_PATH_UNVERIFIED'],{op:effect.op}):
        {...missing('TABLE','SQL_STATIC_TABLE_UNRESOLVED'),file:target.type.file,line:call.line});
      continue;
    }
    const facts = snapshot?.calls?.find(f => f.file === target.type.file && f.column === call.column && f.line === call.line && f.spanLength === call.spanLength);
    const symbol = call.semantic?.target;
    if (facts?.ado && !symbol?.file) {
      handled.add(call);
      const command = facts.ado;
      if (command.storedProcedure) {
        const text = cleanCsharp(sources?.get(target.type.file) || '');
        const receiver = (call.receiver || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const declaration = new RegExp('\\b(?:var|(?:[\\w.]+\\.)?SqlCommand)\\s+' + receiver + '\\s*=\\s*new\\s+(?:[\\w.]+\\.)?$');
        const constructors = sourceCalls(text, ['SqlCommand']).filter(c => text.slice(0,c.at).split('\n').length === command.constructorLine && declaration.test(text.slice(0,c.at)));
        const directLiteral = constructors.length === 1 && literal(constructors[0].args[0]) === command.sql;
        const proven = !!projectAllowed && directLiteral && command.hasConnection && sqlMainFlow(target, call, facts, sources, transportCalls) && !facts.invalidArguments && !call.semantic?.argumentErrors;
        links.push(procedureLink(command.sql, target.type.file, command.sqlLine || command.constructorLine, link, missing, 'ADO_COMMAND_BINDING_UNVERIFIED', proven));
      } else {
        const effect = command.commandText ? staticSqlTable(command.sql) : null;
        if (!effect) {
          links.push({ ...missing('TABLE', 'SQL_STATIC_TABLE_UNRESOLVED'), file: target.type.file, line: call.line });
          continue;
        }
        const strippedSql = (command.sql || '').replace(/'(?:''|[^'])*'/g, '?');
        const sqlParams = [...new Set((strippedSql.match(/@[A-Za-z_][A-Za-z0-9_]*/g) || []).map(p => p.toLowerCase()))];
        const boundParams = new Set((command.parameters || []).map(p => p.toLowerCase()));
        const paramsMatched = command.parametersSafe !== false && sqlParams.every(p => boundParams.has(p));
        const opValid = /^ExecuteReader(?:Async)?$/.test(call.name) ? effect.op === 'READ' :
          /^ExecuteNonQuery(?:Async)?$/.test(call.name) ? effect.op !== 'READ' :
          /^ExecuteScalar(?:Async)?$/.test(call.name) && (effect.op === 'READ' || effect.op === 'INSERT');
        const resolved = !!projectAllowed && !facts.uncertain && !facts.invalidArguments && !call.semantic?.argumentErrors &&
          !!command.hasConnection && command.readerSafe !== false && paramsMatched && opValid;
        links.push(link('TABLE', target.type.file, command.constructorLine, effect.table, resolved ? .92 : .65,
          ['STATIC_SQL_SINGLE_TABLE', ...(resolved ? ['KNOWN_API_MODEL', KNOWN_API_MODEL_VERSION, 'STATIC_DATA_PATH_RESOLVED'] : ['ADO_COMMAND_BINDING_UNVERIFIED', 'SQL_EXECUTION_PATH_UNVERIFIED'])], { op: effect.op }));
      }
      continue;
    }
    const bound = call.semantic?.status === 'RESOLVED' && symbol?.assembly === 'Dapper' && symbol.type === 'Dapper.SqlMapper' && symbol.extension && !symbol.file;
    const modeled = knownDapperCall(call, facts, snapshot, {hasDapperBinary,projectAllowed});
    // A source-defined Query/Execute is ordinary application code. Missing
    // Dapper metadata permits only a visible candidate on a connection type.
    const candidate = facts?.dapperImport && !symbol?.file && /^(?:System\.Data\.)?IDbConnection$|^(?:System\.Data\.Common\.)?DbConnection$|^(?:(?:Microsoft|System)\.Data\.SqlClient\.)?SqlConnection$/.test(call.receiverType || '');
    const efConnection = efConnectionCalls.has(call) && facts?.effectiveDapperImport && !symbol?.file &&
      !snapshot.declaredExtensions?.includes(call.name) && !snapshot.declaredTypes?.some(n => ['Dapper','SqlMapper'].includes(n));
    if (!bound && !candidate && !efConnection) continue;
    const efCandidate = efConnection && !bound && !candidate;
    handled.add(call);
    if (facts?.storedProcedure) {
      // sourceCalls scans ordinary invocation names; erase only the already
      // parsed generic arguments so Query<T> uses the same argument grammar.
      const expression = (call.expression || '').replace(new RegExp('\\b' + call.name + '\\s*<[^;()]+>\\s*\\('), call.name + '(');
      const args = sourceCalls(expression, [call.name])[0]?.args || [];
      const slots = ['sql', 'param', 'transaction', ...(call.name === 'Query' ? ['buffered'] : []), 'commandTimeout', 'commandType'];
      const names = args.map((_, i) => call.argumentNames?.[i] || slots[i]);
      const values = new Map(args.map((arg, i) => [names[i], arg.replace(/^[A-Za-z_]\w*\s*:\s*/, '').trim()]));
      const signature = args.length <= slots.length && names.every(n => slots.includes(n)) && new Set(names).size === names.length && values.has('sql');
      const commandLiteral = /^(?:System\.Data\.)?CommandType\.StoredProcedure$/.test(values.get('commandType') || '');
      // Keep the optional infrastructure slots within the known source recipe.
      const optionalDefaults = ['transaction', 'commandTimeout'].every(n => !values.has(n) || values.get(n) === 'null') &&
        (!values.has('buffered') || /^(?:true|false)$/.test(values.get('buffered')));
      const modelCall = {...call, argumentCount:values.has('param') ? 2 : 1, argumentNames:values.has('param') ? ['sql', 'param'] : ['sql']};
      const procedureModel = signature && optionalDefaults && knownDapperCall(modelCall, facts, snapshot, {hasDapperBinary, projectAllowed});
      const enumUnshadowed = !snapshot.declaredTypes?.includes('CommandType') && !snapshot.aliases?.some(a => ['CommandType', 'System'].includes(a));
      // Local construction (R25) and injected connection fields (R34) are
      // separate recipes. Only the injected-field upgrade needs package/DI
      // proof; readonly literal/config text must not disqualify a local receiver.
      const connectionProven = facts.localConnectionSource !== false && (facts.localConnectionSource === true || dapperPackage || bound);
      const bindingProven = (bound || procedureModel) && connectionProven;
      const argumentsProven = signature && enumUnshadowed && commandLiteral && literal(values.get('sql')) === facts.sql && !facts.invalidArguments && !call.semantic?.argumentErrors;
      const proven = bindingProven && argumentsProven && sqlMainFlow(target, call, facts, sources, transportCalls);
      const reason = !bindingProven ? 'DAPPER_BINDING_UNVERIFIED' : !argumentsProven ? 'STORED_PROCEDURE_ARGUMENTS_UNVERIFIED' : 'SQL_EXECUTION_PATH_UNVERIFIED';
      const directName = literal(values.get('sql'));
      const procedure = procedureLink(efCandidate && directName !== facts.sql ? null : facts.sql, target.type.file, facts.sqlLine || call.line, link, missing, reason, proven);
      if (efCandidate && procedure.symbol && !proven) procedure.confidence = .65;
      links.push(procedure);
      continue;
    }
    const effect = facts?.commandText ? staticSqlTable(facts.sql) : null;
    if (!effect || /^(?:Query)/.test(call.name) && effect.op !== 'READ') {
      links.push({ ...missing('TABLE', facts?.storedProcedure ? 'STORED_PROCEDURE_TABLE_UNRESOLVED' : 'SQL_STATIC_TABLE_UNRESOLVED'), file:target.type.file, line:call.line });
      continue;
    }
    const executeRead = /^Execute(?:Async)?$/.test(call.name) && effect.op==='READ';
    const resolved = (bound || modeled) && !facts.uncertain && !executeRead;
    links.push(link('TABLE', target.type.file, call.line, effect.table, resolved ? modeled ? .92 : .94 : .65,
      ['STATIC_SQL_SINGLE_TABLE', bound ? 'DAPPER_SEMANTIC_CALL_TARGET' : modeled ? 'KNOWN_API_MODEL' : 'DAPPER_BINDING_UNVERIFIED',
        ...(modeled ? [KNOWN_API_MODEL_VERSION] : []),
        ...(executeRead ? ['DAPPER_EXECUTE_READ_EFFECT_UNVERIFIED'] : []),
        ...(facts.uncertain ? ['SQL_EXECUTION_PATH_UNVERIFIED'] : []), ...(resolved ? ['STATIC_DATA_PATH_RESOLVED'] : [])], {op:effect.op}));
  }
  return {links, handled};
}

function procedureLink(name, file, line, link, missing, bindingReason, proven = false) {
  // The TABLE slot may identify the procedure itself, never its body tables.
  const identifier='(?:[A-Za-z_]\\w*|\\[[A-Za-z_]\\w*\\])';
  return typeof name === 'string' && new RegExp('^(?:'+identifier+'\\.)?'+identifier+'$').test(name) ?
    link('TABLE', file, line, name.replace(/[\[\]]/g,''), proven ? .92 : .5,
      ['STORED_PROCEDURE_TARGET', ...(proven ? ['STORED_PROCEDURE_LITERAL_TARGET', 'KNOWN_API_MODEL', KNOWN_API_MODEL_VERSION, 'STATIC_DATA_PATH_RESOLVED'] : ['STORED_PROCEDURE_TABLE_UNRESOLVED', bindingReason])], {op:'EXECUTE',targetKind:'STORED_PROCEDURE'}) :
    {...missing('TABLE','STORED_PROCEDURE_TABLE_UNRESOLVED'),file,line};
}
