import { packageRecipeKnown, DI_PACKAGE_RECIPES } from './confidence-di-package-recipes.js';

// R52: a closed source recipe for AutoMapper 12 registration. This is a
// purity witness, not a general interpreter for profiles or configuration code.
const mapperPackage = { packages: /^AutoMapper$/, versions: /^12\.\d+\.\d+$/ };
const short = s => s?.replace(/^global::/, '').split('.').at(-1);
const mapperContract = s => /^(?:AutoMapper\.)?IMapper$/.test(s || '');
export function applySourceMapperRecipes({ catalog, sources, semantics, parsed, project, canonical, close, parts, spelling, result, operations, frameworkCalls, unknownProjects, hasAliases }) {
  const xmlAlias = text => /<Using\b[^>]*\bAlias\s*=|<Alias\b[^>]*>/i.test((text || '').replace(/<!--[\s\S]*?-->/g, ''));
  if (hasAliases || [...sources].some(([f, text]) => /\.(?:csproj|props|targets)$/.test(f) && xmlAlias(text)) ||
      catalog.semanticProjects?.some(p => xmlAlias(p.evaluatedXml)) ||
      catalog.types.some(t => ['IMapper', 'MapperConfiguration', 'Profile'].includes(t.name) ||
      t.bases?.some(b => /(?:^|\.)(?:ITypeConverter|IValueResolver|IMemberValueResolver|IMappingAction)(?:<|$)/.test(b)) ||
      t.methods?.some(m => ['AddProfile', 'CreateMapper', 'CreateMap', 'ReverseMap', 'ForMember', 'MapFrom', 'Ignore', 'ProjectTo'].includes(m.name)))) return;
  // Loaded core metadata does not prove that the DI extension's registration
  // was modeled. Retain the same bounded source proof with loaded references.
  const supported = file => catalog.semanticProjects?.some(p => project(p.file) === project(file) &&
    ['AVAILABLE', 'TARGET_FRAMEWORK_UNAVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(p.status)) &&
    (packageRecipeKnown(catalog, sources, project, file, mapperPackage) ||
     packageRecipeKnown(catalog, sources, project, file, { ...DI_PACKAGE_RECIPES.methods.AddAutoMapper, versions: /^12\.\d+\.\d+$/ }));
  const resolve = (name, owner) => catalog.types.filter(t => t.qualifiedName === canonical(name, owner.file, owner.column));
  function plainData(type, seen = new Set()) {
    if ((!type.sourceMapperData && !type.sourceMapperAutoMembers) || type.syntaxErrors || type.preprocessorUncertain || type.isAbstract ||
        !['ClassDeclaration', 'StructDeclaration', 'RecordDeclaration', 'RecordStructDeclaration'].includes(type.kind)) return false;
    const ts = parsed.get(type.file) || [], from = ts.findIndex(t => t.start >= type.column);
    const nameAt = ts.findIndex((t, i) => i >= from && spelling([t]) === type.name);
    if (from < 0 || nameAt < 0) return false;
    const primary = ts[nameAt + 1]?.value === '(' ? nameAt + 1 : -1;
    const primaryEnd = primary < 0 ? nameAt : close(ts, primary);
    if (primaryEnd < 0 || primary >= 0 && !/^Record/.test(type.kind)) return false;
    let opening = primaryEnd + 1;
    if (ts[opening]?.value === ':') {
      // An interface cannot add a base constructor. Require the actual Roslyn
      // bases, complete body-free source contracts and matching own properties;
      // a class base/default implementation never borrows this data witness.
      const bases = type.semantic?.bases;
      const interfaces = bases?.filter(b => !['object', 'System.Object'].includes(b));
      if (!type.sourceMapperAutoMembers || !interfaces?.length || bases.some(b => !b) || interfaces.some(b => {
        const resolved = resolve(b, type);
        if (resolved.length !== 1 || resolved[0].kind !== 'InterfaceDeclaration' || !resolved[0].sourceMapperData ||
            resolved[0].syntaxErrors || resolved[0].preprocessorUncertain || resolved[0].bases?.length) return true;
        const contract = resolved[0];
        return contract.properties.some(p => {
          const expected = contract.semantic?.properties?.find(s => s.name === p.name)?.type;
          const actual = type.semantic?.properties?.find(s => s.name === p.name)?.type;
          return !expected || !actual || expected !== actual;
        });
      })) return false;
      while (opening < ts.length && !['{', ';'].includes(ts[opening].value)) opening++;
    }
    if (!['{', ';'].includes(ts[opening]?.value) || ts.slice(from, opening).some(t => ['static', 'abstract', 'partial'].includes(t.value))) return false;
    const ending = ts[opening].value === '{' ? close(ts, opening) : opening;
    if (ending < 0 || ts.slice(opening + 1, ending).some(t => ['virtual', 'override', 'abstract', 'extern', 'partial'].includes(t.value))) return false;
    const parameters = primary < 0 ? [] : parts(ts.slice(primary + 1, primaryEnd));
    if (parameters.some(p => p.some(t => t.value === '='))) return false;
    const primaryProperties = parameters.map(p => ({ name: spelling(p.slice(-1)), type: spelling(p.slice(0, -1)) }));
    if (seen.has(type)) return true;
    const next = new Set([...seen, type]);
    return [...type.properties, ...primaryProperties].every(p => {
      const name = p.type.replace(/\?$/, '');
      const actual = type.semantic?.properties?.find(s => s.name === p.name)?.type?.replace(/\?$/, '');
      if (/^(?:bool|byte|sbyte|short|ushort|int|uint|long|ulong|float|double|decimal|char|string)$/.test(name)) return true;
      if (/^(?:System\.)?(?:Boolean|Byte|SByte|Int16|UInt16|Int32|UInt32|Int64|UInt64|Single|Double|Decimal|Char|String|Guid|DateTime|DateTimeOffset|TimeSpan)$/.test(name)) {
        const keywords = { Boolean:'bool', Byte:'byte', SByte:'sbyte', Int16:'short', UInt16:'ushort', Int32:'int', UInt32:'uint', Int64:'long', UInt64:'ulong', Single:'float', Double:'double', Decimal:'decimal', Char:'char', String:'string' };
        return !catalog.types.some(t => t.name === short(name)) && (actual === 'System.' + short(name) || actual === keywords[short(name)] && actual !== undefined);
      }
      const element = /^(?:(?:System\.Collections\.Generic\.)?List)<([\w.]+)>$/.exec(name)?.[1];
      if (element && (catalog.types.some(t => t.name === 'List') || !/^System\.Collections\.Generic\.List<.+>$/.test(actual || ''))) return false;
      if (element && /^(?:bool|int|long|decimal|string)$/.test(element)) return true;
      const nested = resolve(element || name, type);
      return nested.length === 1 && plainData(nested[0], next);
    });
  }
  const inScope = (a, b) => project(a.file) === project(b.file) || a.compositionFiles?.some(f => project(f) === project(b.file)) ||
    b.compositionFiles?.some(f => project(f) === project(a.file));
  function profile(type) {
    if (!type || type.kind !== 'ClassDeclaration' || type.isAbstract || type.syntaxErrors || type.preprocessorUncertain ||
        type.bases.length !== 1 || !/^(?:AutoMapper\.)?Profile$/.test(type.bases[0]) ||
        !type.usings.includes('AutoMapper') || sources.get(type.file).includes('#')) return null;
    const ts = parsed.get(type.file) || [], from = ts.findIndex(t => t.start >= type.column);
    const open = ts.findIndex((t, i) => i >= from && t.value === '{'), end = close(ts, open);
    if (open < 0 || end < 0 || ts.slice(from, open).some(t => t.value === 'partial' || t.value === '[') ||
        catalog.types.filter(t => t.qualifiedName === type.qualifiedName).length !== 1) return null;
    const body = ts.slice(open + 1, end).map(t => t.value).join('');
    if (!body) return [];
    const constructor = new RegExp('^public' + type.name + '\\(\\)(?:\\{([\\s\\S]*)\\}|=>([\\s\\S]*;))$').exec(body);
    if (!constructor) return null;
    let rest = constructor[1] ?? constructor[2]; const pairs = [];
    while (rest) {
      const start = /^CreateMap<([\w.]+),([\w.]+)>\(\)/.exec(rest);
      if (!start) return null;
      const fromTypes = resolve(start[1], type), toTypes = resolve(start[2], type);
      if (fromTypes.length !== 1 || toTypes.length !== 1 || ![...fromTypes, ...toTypes].every(t => plainData(t))) return null;
      const pair = [fromTypes[0].qualifiedName, toTypes[0].qualifiedName]; pairs.push(pair);
      rest = rest.slice(start[0].length);
      while (rest.startsWith('.')) {
        if (rest.startsWith('.ReverseMap()')) { pairs.push([pair[1], pair[0]]); rest = rest.slice(13); continue; }
        const member = /^\.ForMember\(([A-Za-z_]\w*)=>\1\.([A-Za-z_]\w*),([A-Za-z_]\w*)=>\3\.(Ignore\(\)|MapFrom\(([A-Za-z_]\w*)=>(\5\.[A-Za-z_]\w*|null|true|false|-?\d+(?:\.\d+)?|"(?:\\.|[^"\\])*")\))\)/.exec(rest);
        if (!member || !toTypes[0].properties.some(p => p.name === member[2])) return null;
        // A member access must read an auto property of the mapped source.
        if (member[6]?.startsWith(member[5] + '.') && !fromTypes[0].properties.some(p => p.name === member[6].split('.')[1])) return null;
        rest = rest.slice(member[0].length);
      }
      if (!rest.startsWith(';')) return null;
      rest = rest.slice(1);
    }
    return pairs;
  }
  const instances = result.filter(r => mapperContract(r.contract));
  const scans = frameworkCalls.filter(c => c.name === 'AddAutoMapper');
  const candidates = [...instances, ...scans];
  for (const r of candidates) {
    const binding = semantics.calls?.find(c => c.file === r.file && c.line === sources.get(r.file).slice(0, r.column).split('\n').length &&
      c.column === r.column - (sources.get(r.file).lastIndexOf('\n', r.column - 1) + 1) && c.spanLength === r.spanLength);
    if (!supported(r.file) || unknownProjects.has(project(r.file)) || !r.compositionFiles?.length && !r.activationRoot ||
        sources.get(r.file).includes('#') || catalog.preprocessorUncertainFiles?.includes(r.file) ||
        r.uncertain && (!r.compositionFiles?.length || binding?.activationUncertain !== false) || r.serviceKey != null || candidates.filter(x => inScope(x, r)).length !== 1 ||
        operations.some(x => x !== r && mapperContract(x.contract) && inScope(x, r))) continue;
    let profiles;
    if (r.name === 'AddAutoMapper') {
      const args = r.args.filter(a => !/^[A-Za-z_]\w*=>\{\}$/.test(a));
      if (!args.length || args.some(a => !/^typeof\([\w.]+\)(?:\.Assembly)?$/.test(a))) continue;
      const markers = args.flatMap(a => resolve(/^typeof\(([\w.]+)\)/.exec(a)[1], r));
      if (markers.length !== args.length) continue;
      const projects = new Set(markers.map(t => project(t.file)));
      if ([...sources].some(([f, text]) => f.endsWith('.cs') && projects.has(project(f)) && text.includes('#'))) continue;
      profiles = catalog.types.filter(t => projects.has(project(t.file)) && t.bases?.some(b => short(b) === 'Profile'));
      // Indirect/custom profile inheritance cannot be silently omitted.
      if (catalog.types.some(t => projects.has(project(t.file)) && t.bases?.some(b => profiles.some(p => short(b) === p.name)))) continue;
    } else {
      if (r.registrationKind !== 'AddSingleton' || !r.usings?.includes('AutoMapper') ||
          catalog.types.some(t => t.methods?.some(m => m.name === 'AddSingleton'))) continue;
      const ts = parsed.get(r.file).filter(t => t.start >= r.column && t.end <= r.column + r.spanLength);
      const expr = ts.map(t => t.value).join('');
      const m = /^[\w.]+\.AddSingleton<(?:AutoMapper\.)?IMapper>\(new(?:AutoMapper\.)?MapperConfiguration\(([A-Za-z_]\w*)=>([\s\S]*)\)\.CreateMapper\(\)\)$/.exec(expr);
      if (!m) continue;
      const statement = m[2].startsWith('{') ? m[2].slice(1, -1) : m[2] + ';';
      const pattern = new RegExp(m[1] + '\\.AddProfile<([\\w.]+)>\\(\\);', 'g');
      if (!statement || statement.replace(pattern, '')) continue;
      profiles = [...statement.matchAll(pattern)].flatMap(x => resolve(x[1], r));
      if (profiles.length !== [...statement.matchAll(pattern)].length) continue;
    }
    if (!profiles.length || new Set(profiles).size !== profiles.length) continue;
    const pairs = profiles.map(profile), flat = pairs.flat();
    if (pairs.some(p => p === null) || !flat.length) continue;
    const pairKeys = flat.map(([a, b]) => a + '\0' + b);
    if (new Set(pairKeys).size !== pairKeys.length) {
      const affected = [project(r.file), ...(r.compositionFiles || []).map(project)];
      catalog.mapperPairAmbiguousProjects = [...new Set([...(catalog.mapperPairAmbiguousProjects || []), ...affected])];
      continue;
    }
    const witness = { pairs: flat, profiles: profiles.map(p => p.qualifiedName) };
    if (r.name === 'AddAutoMapper') {
      const descriptor = { file: r.file, column: r.column, line: sources.get(r.file).slice(0, r.column).split('\n').length,
        implementation: null, registrationKind: 'AddAutoMapper',
        compositionFiles: r.compositionFiles, factory: true, factoryKnownType: true, factoryDependencies: [],
        uncertain: false, bindingUnverified: false, mutationUnverified: false, sourceMapperR52: witness };
      result.push({ ...descriptor, contract: 'AutoMapper.IMapper' });
      // AutoMapper 12 installs the configuration provider as well as IMapper.
      // It shares the complete profile-purity proof; never synthesize it over
      // an explicit provider descriptor or a source declaration of that type.
      if (!catalog.types.some(t => t.qualifiedName === 'AutoMapper.IConfigurationProvider') &&
          !operations.some(x => /^(?:AutoMapper\.)?IConfigurationProvider$/.test(x.contract || '') && inScope(x, r))) {
        result.push({ ...descriptor, contract: 'AutoMapper.IConfigurationProvider', lifetime: 'Singleton' });
      }
    } else {
      Object.assign(r, { contract: 'AutoMapper.IMapper', factory: true, factoryKnownType: true, factoryDependencies: [],
        uncertain: false, bindingUnverified: false, mutationUnverified: false, sourceMapperR52: witness });
    }
  }
}
