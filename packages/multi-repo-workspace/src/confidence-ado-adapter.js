import {declarationText, scopedUsings} from '../../csharp-dotnet-adapter/src/confidence-declaration-facts.js';

// Deliberately bounded: a direct SqlDataAdapter(sql, connection).Fill(table)
// local. Fill executes SQL, so it must never become a harmless platform call.
export function inferAdoAdapterFacts(catalog, sources) {
  for (const type of catalog.types) {
    if (type.syntaxErrors || type.metadataOnly) continue;
    const source = sources.get(type.file) || '', masked = declarationText(source);
    for (const method of type.methods) {
      const open = masked.indexOf('{', method.column);
      if (open < 0 || masked.slice(method.column, open).includes('=>') || method.localFunctions?.length) continue;
      let end = open + 1, depth = 1;
      for (; end < masked.length && depth; end++) { if (masked[end] === '{') depth++; if (masked[end] === '}') depth--; }
      if (depth) continue;
      const body = masked.slice(open, end);
      if (/=>|\bdelegate\b/.test(body)) continue;
      for (const match of body.matchAll(/\b(?:var|(?:[\w.]+\.)?SqlDataAdapter)\s+([A-Za-z_]\w*)\s*=\s*new\s+((?:[\w.]+\.)?SqlDataAdapter)\s*\(/g)) {
        const [,name,rawType] = match;
        const identities = rawType.includes('.') ? [rawType] : scopedUsings(source, open + match.index).directives.filter(d => !d.static).map(d => d.name + '.' + rawType);
        const identity = identities.filter(n => ['System.Data.SqlClient.SqlDataAdapter','Microsoft.Data.SqlClient.SqlDataAdapter'].includes(n));
        if (identity.length !== 1 || method.parameterNames?.includes(name) || method.localVariables?.filter(n => n === name).length !== 1 ||
            catalog.types.some(t => !t.metadataOnly && ['SqlDataAdapter','SqlCommand','DataTable','DataSet','System','Microsoft'].includes(t.name) || t.aliases?.some(a => ['SqlDataAdapter','SqlCommand','DataTable','DataSet','System','Microsoft'].includes(a)))) continue;
        const start = open + match.index + match[0].length, close = masked.indexOf(')', start);
        if (close < 0 || close >= end || !/^[\s\w,]*$/.test(masked.slice(start, close))) continue;
        const rawArgs=source.slice(start,close);
        const args = /^\s*"([^"\\\r\n]*)"\s*,\s*([A-Za-z_]\w*)\s*$/.exec(rawArgs);
        let sql=args?.[1],selectAssignment=null,commandUse=start-open;
        if(!args) {
          let command=/^\s*([A-Za-z_]\w*)\s*$/.exec(rawArgs)?.[1];
          if(!rawArgs.trim()){
            const assignments=[...body.matchAll(new RegExp('\\b'+name+'\\s*\\.\\s*SelectCommand\\s*=\\s*([A-Za-z_]\\w*)\\s*;','g'))];
            if(assignments.length!==1)continue;
            selectAssignment=assignments[0];command=selectAssignment[1];
            // Source-only linear initialization; conditional assignment or an
            // earlier Fill cannot prove the command used by the adapter.
            if(selectAssignment.index<close-open||/[{}]|\b(?:if|for|foreach|while|switch|try|return|throw|goto)\b/.test(body.slice(close-open+1,selectAssignment.index)))continue;
            commandUse=selectAssignment.index+selectAssignment[0].lastIndexOf(command);
          }
          if(!command||method.parameterNames?.includes(command)||method.localVariables?.filter(n=>n===command).length!==1)continue;
          const bindings=[...body.matchAll(new RegExp('\\b(?:var|(?:[\\w.]+\\.)?SqlCommand)\\s+('+command+')\\s*=\\s*new\\s+((?:[\\w.]+\\.)?SqlCommand)\\s*\\(','g'))];
          if(bindings.length!==1||bindings[0].index>=(selectAssignment?.index??match.index))continue;
          const binding=bindings[0],commandType=binding[2],expected=identity[0].replace(/SqlDataAdapter$/,'SqlCommand');
          const commandTypes=commandType.includes('.')?[commandType]:scopedUsings(source,open+binding.index).directives.filter(d=>!d.static).map(d=>d.name+'.'+commandType);
          if(commandTypes.filter(n=>['System.Data.SqlClient.SqlCommand','Microsoft.Data.SqlClient.SqlCommand'].includes(n)).length!==1||!commandTypes.includes(expected))continue;
          const commandStart=open+binding.index+binding[0].length,commandEnd=masked.indexOf(')',commandStart);
          sql=/^\s*"([^"\\\r\n]*)"\s*(?:,\s*[A-Za-z_]\w*\s*)?$/.exec(source.slice(commandStart,commandEnd))?.[1];
          const declaration=binding.index+binding[0].indexOf(command),argument=selectAssignment?commandUse:start-open+rawArgs.indexOf(command);
          if(sql===undefined||[...body.matchAll(new RegExp('\\b'+command+'\\b','g'))].some(u=>u.index!==declaration&&u.index!==argument&& !/^\s*\.\s*Dispose\s*\(/.test(body.slice(u.index+command.length))))continue;
        }
        const declared = match.index + match[0].indexOf(name);
        const disposals=[...body.matchAll(new RegExp('\\busing\\s*\\(\\s*('+name+')\\s*\\)\\s*\\{','g'))].map(m=>m.index+m[0].indexOf(name));
        if ([...body.matchAll(new RegExp('\\b' + name + '\\b', 'g'))].some(use => use.index !== declared &&
            use.index!==selectAssignment?.index&&!disposals.includes(use.index)&&
            (use.index < match.index || selectAssignment&&use.index<selectAssignment.index||!/^\s*\.\s*(?:Fill|Dispose)\s*\(/.test(body.slice(use.index + name.length))))) continue;
        for (const call of method.calls.filter(c => c.receiver === name && c.name === 'Fill' && c.argumentCount === 1 && !c.semantic?.target?.file)) {
          // The SQL effect remains explicitly unverified even when a runtime
          // overload or connection binding cannot be established from source.
          call.adoAdapter = {sql, constructorLine:source.slice(0, open + match.index).split('\n').length};
        }
      }
    }
  }
}
