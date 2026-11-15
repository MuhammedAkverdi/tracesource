// This supplement can only select a literal construction or invalidate a DI
// assumption. Roslyn still proves the interface, implementation and call target.
const id = token => token?.value?.replace(/^@/, '');
const text = tokens => tokens.map(id).join('');
function parameterType(tokens, name) {
  let start = 0, depth = 0;
  for (let i = 0; i <= tokens.length; i++) {
    const value = id(tokens[i]);
    if (['(', '<', '['].includes(value)) depth++;
    if ([')', '>', ']'].includes(value)) depth--;
    if (i === tokens.length || value === ',' && depth === 0) {
      const parameter = tokens.slice(start, i);
      while (id(parameter[0]) === '[') parameter.splice(0, end(parameter, 0, '[', ']') + 1 || parameter.length);
      if (id(parameter.at(-1)) === name) return parameter.slice(0, -1).map(t => t.value).join('');
      start = i + 1;
    }
  }
  return null;
}
function end(tokens, start, left = '{', right = '}') {
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    if (id(tokens[i]) === left) depth++;
    if (id(tokens[i]) === right && --depth === 0) return i;
  }
  return -1;
}
function region(tokens, column) {
  const start = tokens.findIndex(t => t.start >= column);
  const open = tokens.findIndex((t, i) => i >= start && ['{', '=>', ';'].includes(id(t)));
  if (open < 0) return [];
  const stop = id(tokens[open]) === '{' ? end(tokens, open) : tokens.findIndex((t, i) => i > open && id(t) === ';');
  return stop < 0 ? [] : tokens.slice(start, stop + 1);
}
function writes(tokens, name) {
  const result = [];
  for (let i = 0; i < tokens.length; i++) if (id(tokens[i]) === name) {
    let left = i - 1, right = i + 1;
    while (id(tokens[left]) === '.' && left >= 1) left -= 2;
    while (id(tokens[left]) === '(') left--;
    while ([')', '!'].includes(id(tokens[right]))) right++;
    if (id(tokens[right - 1]) === '!' && id(tokens[right]) === '=' && tokens[right - 1].end === tokens[right].start) continue;
    const after = id(tokens[right]), before = id(tokens[i - 1]);
    if (['ref', 'out', '&'].includes(id(tokens[left])) ||
        ['+', '-'].includes(after) && id(tokens[i + 2]) === after ||
        ['+', '-'].includes(before) && id(tokens[i - 2]) === before) result.push({ index: i, opaque: true });
    else if (after === '=' && !['=', '=>'].includes(id(tokens[right + 1]))) result.push({ index: i, opaque: right !== i + 1 });
    else if (['+', '-', '*', '/', '%', '&', '|', '^', '?'].includes(after) &&
        (id(tokens[i + 2]) === '=' || id(tokens[i + 3]) === '=')) result.push({ index: i, opaque: true });
    else {
      // Tuple/deconstruction assignments need not put '=' next to a target.
      for (let opening = i - 1; opening >= 0 && ![';', '{', '}'].includes(id(tokens[opening])); opening--) {
        if (id(tokens[opening]) !== '(') continue;
        const closing = end(tokens, opening, '(', ')');
        if (closing > i && ['=', 'in'].includes(id(tokens[closing + 1])) && id(tokens[closing + 2]) !== '=') {
          result.push({ index: i, opaque: true });
          break;
        }
      }
    }
  }
  return result;
}
function rhs(tokens, write) {
  const stop = tokens.findIndex((t, i) => i > write.index + 1 && id(t) === ';');
  return stop < 0 ? [] : tokens.slice(write.index + 2, stop);
}
function directStatement(tokens, index, opening) {
  let depth = 0;
  for (let i = opening; i < index; i++) {
    if (id(tokens[i]) === '{') depth++;
    if (id(tokens[i]) === '}') depth--;
  }
  const previous = id(tokens[index - 1]) === '.' && id(tokens[index - 2]) === 'this' ? index - 3 : index - 1;
  return depth === 1 && ['{', ';', '}'].includes(id(tokens[previous]));
}

export function supplementReceiverFlow(catalog, parsed, sources) {
  // Alias syntax and constructor parameter spellings are immutable in this
  // pass. Preserve the global fail-closed guards without rescanning every
  // source token for each receiver call.
  const aliasFiles = new Set(), globalAliases = new Set();
  for (const [file, tokens] of parsed) for (let i = 0; i < tokens.length; i++) {
    if (id(tokens[i]) === 'using' && id(tokens[i + 2]) === '=') {
      aliasFiles.add(file);
      if (id(tokens[i - 1]) === 'global') globalAliases.add(id(tokens[i + 1]));
    }
  }
  const globalAliasOwners = new Set(globalAliases.size ? catalog.types.filter(type => (type.diConstructors || []).some(c =>
    c.parameters.some(p => p.split(/\W/).some(part => globalAliases.has(part))))) : []);
  const qualifiedCounts = new Map();
  for (const type of catalog.types) if (type.qualifiedName === type.qualifiedName)
    qualifiedCounts.set(type.qualifiedName, (qualifiedCounts.get(type.qualifiedName) || 0) + 1);
  const writeCache = new WeakMap();
  const cachedWrites = (tokens, name) => {
    if (!writeCache.has(tokens)) writeCache.set(tokens, new Map());
    const names = writeCache.get(tokens);
    if (!names.has(name)) names.set(name, writes(tokens, name));
    return names.get(name);
  };
  const classes = new Map(catalog.types.map(type => [type, region(parsed.get(type.file) || [], type.column)]));
  function opaqueInterpolations(tokens, file) {
    return tokens.some(t => {
      if (!/^(?:\$+@?|@\$+)"/.test(t.value)) return false;
      if (/^\$+"{3}/.test((sources.get(file) || '').slice(t.start))) return true;
      const prefix = t.value.match(/^(?:\$@?|@\$)"/);
      if (!prefix) return true;
      // Only literal text, simple reads and constant format/alignment clauses
      // have no hidden writes. Nested quotes/raw strings fail closed.
      const body = t.value.slice(prefix[0].length, -1).replace(/\{\{|\}\}/g, '')
        .replace(/\{\s*(?:@?[A-Za-z_]\w*(?:\s*\.\s*@?[A-Za-z_]\w*)*|-?\d+)(?:\s*,\s*-?\d+)?(?:\s*:[^{}]*)?\s*\}/g, '');
      return /[{}]/.test(body);
    });
  }
  const opaqueOwners = new Set(catalog.types.filter(type => opaqueInterpolations(classes.get(type) || [], type.file)));
  function construction(expression, owner) {
    if (catalog.preprocessorUncertainFiles?.includes(owner.file) || aliasFiles.size) return null;
    if (id(expression[0]) !== 'new' || text(expression.slice(-2)) !== '()') return null;
    const name = text(expression.slice(1, -2));
    const targets = catalog.types.filter(t => t.qualifiedName === name || t.name === name &&
      (t.qualifiedName === owner.qualifiedName.slice(0, -owner.name.length) + name || owner.usings?.includes(t.qualifiedName.slice(0, -t.name.length - 1))));
    if (targets.length !== 1) return null;
    const type = targets[0];
    if (type.kind !== 'ClassDeclaration' || type.isAbstract || type.syntaxErrors || type.preprocessorUncertain ||
        type.diActivationUnverified || !type.semantic?.constructionSafe ||
        type.diConstructors.length && !type.diConstructors.some(c => c.public && c.simple && c.parameters.length === 0)) return null;
    return { implementation: type.qualifiedName, createdWithDefault: true };
  }
  for (const type of catalog.types) for (const method of type.methods || []) {
    const tokens = region(parsed.get(type.file) || [], method.column);
    const opening = tokens.findIndex(t => id(t) === '{');
    const opaqueMethod = opaqueInterpolations(tokens, type.file), lambdaParameters = new Set();
    const patterns = tokens.some(t => ['is', 'case', 'switch'].includes(id(t)));
    for (let i = 0; i < tokens.length; i++) if (id(tokens[i]) === '=>') {
      if (id(tokens[i - 1]) !== ')') lambdaParameters.add(id(tokens[i - 1]));
      else {
        let depth = 1, start = i - 2;
        for (; start >= 0; start--) {
          if (id(tokens[start]) === ')') depth++;
          if (id(tokens[start]) === '(' && --depth === 0) break;
        }
        for (const parameter of tokens.slice(start + 1, i - 1)) lambdaParameters.add(id(parameter));
      }
    }
    for (const call of method.calls) {
      const lazyMatch = /^(?:this\.)?(@?\w+)\.Value$/.exec(call.receiver || '');
      const match = lazyMatch && /^(?:System\.)?Lazy<.+>$/.test((type.fields || {})[lazyMatch[1].replace(/^@/, '')] || '')
        ? lazyMatch
        : /^(?:this\.)?(@?\w+)$/.exec(call.receiver || '');
      if (!match) {
        call.receiverFlow = { status: 'UNVERIFIED' };
        continue;
      }
      const name = match[1].replace(/^@/, '');
      // A declaration or parameter with the same name shadows an owner field.
      // Keep all writes (including nested lambdas/local functions), even later
      // writes: this is an invariant proof, not a guessed execution path.
      const localWrites = cachedWrites(tokens, name);
      const local = !call.receiver.startsWith('this.') && (method.parameterNames?.includes(name) || lambdaParameters.has(name) ||
        !Object.hasOwn(type.fields || {}, name) ||
        tokens.some((t, i) => id(t) === name && (['from', 'join', 'into', 'let', 'var'].includes(id(tokens[i - 1])) ||
          patterns && [')', '}', ']'].includes(id(tokens[i - 1])) && [')', '}', ']', ',', ':', 'when', 'and', 'or', '=>'].includes(id(tokens[i + 1])))) ||
        tokens.some((t, i) => id(t) === name && /^(?:var|[A-Za-z_]\w*|>|\])$/.test(id(tokens[i - 1]) || '') &&
          ['=', ';', ',', ')', '}', ']', ':', 'in', 'when', 'and', 'or'].includes(id(tokens[i + 1])) && !['return', 'ref', 'out', 'this'].includes(id(tokens[i - 1]))) ||
        localWrites.some(w => /^[\w@>\]]+$/.test(id(tokens[w.index - 1]) || '') && !['this', 'return'].includes(id(tokens[w.index - 1]))));
      if (local) {
        if (opaqueMethod) { call.receiverFlow = { status: 'UNVERIFIED' }; continue; }
        const write = localWrites[0];
        const declared = write && !write.opaque && id(tokens[write.index - 1]) !== '.';
        const source = sources.get(type.file) || '';
        const lines = source.split('\n');
        const callOffset = lines.slice(0, call.line - 1).reduce((sum, line) => sum + line.length + 1, 0) + call.column;
        const beforeCall = write && tokens[write.index].start < callOffset;
        const expression = declared && localWrites.length === 1 && opening >= 0 ? rhs(tokens, write) : [];
        // A declaration must be a direct statement in the outer method block.
        const declarationStart = write ? tokens.findLastIndex((t, i) => i < write.index && [';', '{', '}'].includes(id(t))) + 1 : -1;
        const proof = declared && beforeCall && directStatement(tokens, declarationStart, opening) ? construction(expression, type) : null;
        call.receiverFlow = proof ? { status: 'CONSTRUCTION', ...proof } : { status: 'UNVERIFIED' };
        continue;
      }
      if (!Object.hasOwn(type.fields || {}, name)) continue;
      const ownerTokens = classes.get(type) || [];
      const aliases = aliasFiles.has(type.file);
      const globalAlias = globalAliasOwners.has(type);
      if (type.semantic && !type.semantic.constructionSafe || aliases || globalAlias || type.syntaxErrors || catalog.preprocessorUncertainFiles?.includes(type.file) ||
          qualifiedCounts.get(type.qualifiedName) !== 1 || ownerTokens.some(t => id(t) === 'partial')) {
        call.receiverFlow = { status: 'UNVERIFIED' };
        continue;
      }
      const mutations = cachedWrites(ownerTokens, name);
      if (type.diPrimaryParameters?.some(p => p.name === name) && type.diConstructors.length === 1 &&
          type.diConstructors[0].simple && (type.semantic?.status === 'RESOLVED' || call.semantic?.sourceTargetBound || call.semantic?.sourceInterfaceBound ||
            method.semantic?.sourceIdentity && call.name==='Send' && /^(?:MediatR\.)?(?:IMediator|ISender)$/.test(call.receiverType || '')) && !mutations.length && !opaqueOwners.has(type)) {
        const primaryParam = type.diPrimaryParameters.find(p => p.name === name);
        const primaryUnverified = Boolean(primaryParam?.keyedUnverified || primaryParam?.keyedIsolationUnverified);
        call.receiverFlow = { status: 'DI', serviceKey: primaryParam?.serviceKey, ...(primaryUnverified ? { keyedUnverified: true } : {}) };
        continue;
      }
      const proof = (type.constructionProofs || []).filter(p => p.field === name);
      if (proof.length === 1 && mutations.length === 1 && !mutations[0].opaque) {
        call.receiverFlow = { status: 'SOURCE', field: name };
        continue;
      }
      if (opaqueOwners.has(type)) { call.receiverFlow = { status: 'UNVERIFIED' }; continue; }
      const write = mutations[0];
      // Only a sole, unconditional constructor-parameter assignment permits
      // the default DI lookup. Every setter/method/ref/out/lambda write blocks it.
      let injection = false;
      let injectionKey;
      let keyedUnverified = false;
      let creation = null;
      const privateDeclaration = index => {
        const start = ownerTokens.findLastIndex((t, i) => i < index && [';', '{', '}'].includes(id(t))) + 1;
        const header = ownerTokens.slice(start, index);
        return header.some(t => id(t) === 'private') && !header.some(t => ['static', 'const', '(', ')', '=', '=>'].includes(id(t))) &&
          directStatement(ownerTokens, start, ownerTokens.findIndex(t => id(t) === '{'));
      };
      if (mutations.length === 1 && !write.opaque && privateDeclaration(write.index)) {
        const start = ownerTokens.findLastIndex((t, i) => i < write.index && [';', '{', '}'].includes(id(t))) + 1;
        const body = ownerTokens.findIndex(t => id(t) === '{');
        if (directStatement(ownerTokens, start, body)) creation = construction(rhs(ownerTokens, write), type);
      }
      if (mutations.length === 1 && !write.opaque && type.diConstructors.length === 1 && type.diConstructors[0].public && type.diConstructors[0].simple) {
        const value = rhs(ownerTokens, write);
        for (let i = 0; i < write.index; i++) if (id(ownerTokens[i]) === type.name && id(ownerTokens[i + 1]) === '(') {
          const parametersEnd = end(ownerTokens, i + 1, '(', ')');
          let body = parametersEnd + 1;
          if (id(ownerTokens[body]) === ':' && id(ownerTokens[body + 1]) === 'base' && id(ownerTokens[body + 2]) === '(') {
            const baseEnd = end(ownerTokens, body + 2, '(', ')');
            if (baseEnd > 0) body = baseEnd + 1;
          }
          const exprBody = id(ownerTokens[body]) === '=>';
          const bodyEnd = exprBody ? ownerTokens.findIndex((t, j) => j > body && id(t) === ';') : end(ownerTokens, body);
          const validAssign = exprBody
            ? write.index > body && write.index < bodyEnd && (write.index === body + 1 || id(ownerTokens[write.index - 1]) === '.' && id(ownerTokens[write.index - 2]) === 'this' && write.index === body + 3)
            : id(ownerTokens[body]) === '{' && bodyEnd >= write.index && directStatement(ownerTokens, write.index, body);
          if (!validAssign) continue;
          if (ownerTokens.slice(body + 1, write.index).some(t => ['return', 'goto'].includes(t.value))) continue;
          const parameter = value.length === 1 ? id(value[0]) : null;
          const parameters = ownerTokens.slice(i + 2, parametersEnd);
          const ctorTokens = ownerTokens.slice(body, bodyEnd + 1);
          const fieldIndex = ownerTokens.findIndex((t, j) => id(t) === name && privateDeclaration(j) && ['=', ';', ','].includes(id(ownerTokens[j + 1])));
          const fieldDeclaration = fieldIndex >= 0;
          const declarationStart = ownerTokens.findLastIndex((t, j) => j < fieldIndex && [';', '{', '}'].includes(id(t))) + 1;
          const declaration = ownerTokens.slice(declarationStart, fieldIndex);
          while (['private', 'readonly', 'volatile', 'unsafe', 'new'].includes(id(declaration[0]))) declaration.shift();
          const inputType = parameter && parameterType(parameters, parameter);
          // Compare the declaration spellings in the same class scope. A
          // qualified semantic field name must not be re-resolved as a ctor
          // parameter: namespace/nested-type shadowing can change its meaning.
          const sameContract = inputType && inputType === declaration.map(t => t.value).join('');
          injection = fieldDeclaration && sameContract &&
            !writes(ctorTokens, parameter).some(w => id(ctorTokens[w.index - 1]) !== '.');
          if (injection) {
            const paramDecl = type.diConstructors[0].declarations.find(p => p.name === parameter);
            injectionKey = paramDecl?.serviceKey;
            keyedUnverified = Boolean(paramDecl?.keyedUnverified || paramDecl?.keyedIsolationUnverified);
          }
          if (fieldDeclaration) creation = construction(value, type);
        }
      }
      call.receiverFlow = creation ? { status: 'CONSTRUCTION', ...creation } : { status: injection ? 'DI' : 'UNVERIFIED', serviceKey: injectionKey, ...(keyedUnverified ? { keyedUnverified: true } : {}) };
    }
    // R22: a sole outer-block local initialized by a framework, predicate-free
    // selector over an invariant injected readonly IEnumerable<T>.
    for (const call of method.calls) {
      if (call.receiverFlow?.status !== 'UNVERIFIED' || opaqueMethod || opaqueOwners.has(type) || tokens.some(t => id(t) === 'yield')) continue;
      const name = /^(?:@?\w+)$/.test(call.receiver || '') ? call.receiver.replace(/^@/, '') : null;
      const assignments = name ? writes(tokens, name) : [];
      if (assignments.length !== 1 || assignments[0].opaque || method.parameterNames?.includes(name) || lambdaParameters.has(name)) continue;
      const write = assignments[0], expression = rhs(tokens, write);
      const declarationStart = tokens.findLastIndex((t, i) => i < write.index && [';', '{', '}'].includes(id(t))) + 1;
      if (opening < 0 || !directStatement(tokens, declarationStart, opening) ||
          !['var', call.receiverType, call.receiverType?.split('.').at(-1)].includes(text(tokens.slice(declarationStart, write.index)))) continue;
      const selection = method.calls.find(c => c.receiverFlow?.status === 'DI' && !c.receiverFlow.serviceKey &&
        /^(?:First|FirstOrDefault|Last|LastOrDefault)$/.test(c.name) && c.argumentCount === 0 &&
        c.semantic?.receiverFieldReadonly && !c.semantic.activationUncertain &&
        c.semantic.candidateCount === 0 && c.semantic.errorCodes?.length === 0 && !c.semantic.argumentErrors &&
        c.semantic.observedTarget?.type === 'System.Linq.Enumerable' && !c.semantic.observedTarget.file &&
        c.semantic.observedTarget.assembly === 'System.Linq' && c.semantic.observedTarget.extension &&
        c.semantic.observedTarget.parameterTypes?.length === 1 &&
        c.semantic.observedReceiver?.assembly === 'System.Runtime' && c.semantic.observedReceiver.kind === 'Interface' &&
        text(expression) === (c.receiver + '.' + c.name + '()').replace(/\s/g, ''));
      const contract = /^System\.Collections\.Generic\.IEnumerable<(.+)>$/.exec(selection?.semantic.observedReceiver.type || '')?.[1];
      const receiverContract = call.semantic?.observedReceiver?.type ||
        (call.semantic?.sourceTargetBound && !call.semantic.observedTarget?.extension ? call.semantic.observedTarget?.type : call.receiverType);
      if (!contract || contract !== receiverContract?.replace(/\?$/, '') || type.syntaxErrors) continue;
      const source = sources.get(type.file) || '', lines = source.split('\n');
      const offset = lines.slice(0, call.line - 1).reduce((sum, line) => sum + line.length + 1, 0) + call.column;
      const callIndex = tokens.findIndex(t => t.start >= offset);
      const stop = tokens.findIndex((t, i) => i > write.index && id(t) === ';');
      if (callIndex <= stop) continue;
      const prefix = text(tokens.slice(stop + 1, callIndex));
      const guarded = prefix === `if(${name}!=null){` || prefix === `if(${name}!=null){await` ||
        prefix === `if(${name}!=null)` || prefix === `if(${name}!=null)await`;
      // Roslyn locates a conditional-access invocation at its member binding
      // ('.M'), so the invariant local and '?' precede that span.
      const optional = [name + '?', 'await' + name + '?'].includes(prefix) && id(tokens[callIndex]) === '.';
      // No unrelated branch, loop, local function or earlier exit is promoted.
      if (!guarded && !optional && !['', 'await'].includes(prefix)) continue;
      if (text(tokens.slice(opening + 1, declarationStart)) !== '') continue;
      // Conditional member bindings have no semantic receiver expression. The
      // exact interface symbol above supplies the type even for Last selectors,
      // which the older syntax-only local inference does not recognize.
      call.receiverType = contract;
      call.receiverFlow = { status: 'DI_ENUMERABLE', contract, selection: selection.name,
        field: selection.receiver.replace(/^this\./, ''), nonNullGuard: guarded };
    }
  }
}
