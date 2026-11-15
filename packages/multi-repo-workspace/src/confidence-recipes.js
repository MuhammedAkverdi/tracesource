import { cleanCsharp, csharpCode, sourceCalls, startupText, unconditionalCall } from './confidence-hosting.js';

function sourceMediatorRegistration(catalog, owner, project) {
  const root = project(owner.file);
  const registrations = (catalog.diFrameworkRegistrations || []).filter(c => c.name === 'AddMediatR' &&
    (c.activationRoot && project(c.file) === root || c.compositionFiles?.some(f => project(f) === root)));
  if (registrations.length !== 1) return null;
  const r = registrations[0];
  if ((r.activationRoot && project(r.file) === root ? 1 : 0) + (r.compositionFiles || []).filter(f => project(f) === root).length !== 1) return null;
  return { args: r.args, text: r.args.join(','), file: r.file };
}

export function registeredMediatR(call, owner, catalog, sources, project) {
  if (!/^(?:MediatR\.)?(?:IMediator|ISender)$/.test(call.receiverType || '') ||
      !call.receiverType.startsWith('MediatR.') && !owner.usings?.includes('MediatR') ||
      catalog.types.some(t => ['IMediator', 'ISender', 'IRequestHandler', 'IRequest'].includes(t.name))) return false;
  const root = project(owner.file);
  if ((catalog.diFrameworkRegistrations || []).some(c => c.name === 'AddMediatR' &&
      (c.activationRoot && project(c.file) === root || c.compositionFiles?.some(f => project(f) === root)))) return !!sourceMediatorRegistration(catalog, owner, project) && !catalog.diUnverifiedProjects?.includes(root) &&
    !catalog.types.some(t => t.methods.some(m => m.name === 'AddMediatR'));
  const packages = [...sources].filter(([f]) => f.endsWith('.csproj') && project(f) === root);
  if (!packages.some(([, xml]) => {
    const text = xml.replace(/<!--[\s\S]*?-->/g, '');
    return !/\bCondition\s*=/.test(text) && /<PackageReference\b[^>]*\bInclude\s*=\s*["']MediatR["']/.test(text);
  })) return false;
  const startup = startupText(sources, root), registrations = sourceCalls(startup, ['AddMediatR']);
  return registrations.length === 1 && unconditionalCall(startup, registrations[0].at) &&
    !catalog.types.some(t => t.methods.some(m => m.name === 'AddMediatR'));
}

// Roslyn supplies the declaration offset. Mask literals before balancing braces.
export function recipeBody(sources, target) {
  const text = cleanCsharp((sources.get(target.type.file) || '').slice(target.method.column));
  const code = csharpCode(text), start = code.indexOf('{');
  if (start < 0 || code.slice(0, start).includes('=>') && !target.minimal && !target.type.minimalApi) return '';
  let depth = 1, end = start + 1;
  for (; end < code.length && depth; end++) {
    if (code[end] === '{') depth++;
    if (code[end] === '}') depth--;
  }
  return depth ? '' : text.slice(start + 1, end - 1);
}

export function mediatorDispatchProven({ call, target, handlers, catalog, sources, resolve, project }) {
  const packageMediator = registeredMediatR(call, target.type, catalog, sources, project);
  if (handlers.length !== 1 || call.name !== 'Send' || ![1, 2].includes(call.argumentCount) ||
      call.argumentCount === 2 && (!packageMediator || call.semantic?.argumentTypes?.[1] !== 'System.Threading.CancellationToken') ||
      call.semantic?.argumentErrors || call.semantic?.candidateCount || call.semantic?.errorCodes?.length || catalog.customControllerActivation ||
      catalog.diUnverifiedProjects?.includes(project(target.type.file))) return false;
  const body = recipeBody(sources, target), code = csharpCode(body);
  // Interpolation contains executable expressions that the literal masker hides.
  if (/(?:\$@?|@\$)"|"{3}/.test(body)) return false;
  const argument = /^\s*[\w.]+\.Send\s*\(\s*([A-Za-z_]\w*)\s*\)\s*$/.exec(call.expression || '')?.[1];
  const inlineRequest = packageMediator && call.constructedType;
  if (inlineRequest && (call.receiverFlow?.status!=='DI' || call.receiverFlow.serviceKey || call.receiverFlow.keyedUnverified)) return false;
  if (!argument && !inlineRequest) return false;
  let commands;
  if (inlineRequest) commands = resolve(inlineRequest, target.type);
  else {
  const escaped = argument.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declarations = [...code.matchAll(new RegExp('\\b(?:var|[\\w.]+)\\s+' + escaped + '\\s*=\\s*new\\s+([\\w.]+)\\s*\\{', 'g'))];
  if (declarations.length !== 1 || !unconditionalCall(body, declarations[0].index) ||
      [...code.matchAll(new RegExp('\\b' + escaped + '\\s*=(?!=)', 'g'))].length !== 1 ||
      new RegExp('\\b(?:ref|out)\\s+' + escaped + '\\b').test(code)) return false;
  commands = resolve(declarations[0][1], target.type);
  }
  if (commands.length !== 1 || commands[0].syntaxErrors || commands[0].preprocessorUncertain) return false;
  const command = commands[0], handler = handlers[0];
  if (handler.type.syntaxErrors || handler.type.preprocessorUncertain) return false;
  const request = (command.bases || []).map(b => /(?:^|\.)IRequest<(.+)>$/.exec(b)).filter(Boolean);
  if (request.length !== 1) return false;
  const matchingTypes = catalog.types.filter(t => t.kind !== 'InterfaceDeclaration' && (t.bases || []).some(b => {
    const m = /(?:^|\.)IRequestHandler<([^,]+),\s*(.+)>$/.exec(b);
    return m && resolve(m[1], t).includes(command) && m[2].trim() === request[0][1].trim();
  }));
  if (matchingTypes.length !== 1 || matchingTypes[0] !== handler.type) return false;
  if (handler.type.isAbstract || /\b(?:virtual|override)\b/.test(csharpCode(sources.get(handler.type.file) || '').slice(handler.method.column).split('{')[0]) ||
      catalog.types.some(t => t !== handler.type && (t.bases || []).some(b => resolve(b, t).includes(handler.type)))) return false;
  const rootProject = project(target.type.file);
  const registrations = (catalog.registrations || []).filter(r => project(r.file) === rootProject || r.compositionFiles?.some(f => project(f) === rootProject));
  const compositionProjects = new Set([rootProject, ...registrations.map(r => project(r.file))]);
  // Behaviors can suppress or replace the dispatch; they require their own proof.
  const behaviors = catalog.types.filter(t => (t.bases || []).some(b => /(?:^|\.)IPipelineBehavior\s*</.test(b)));
  const transparent = type => type && type.pipelineConstructionSafe && type.bases.length===1 && !type.syntaxErrors && !type.preprocessorUncertain && !type.isAbstract &&
    type.typeParameters?.length===2 && type.bases[0].replace(/\s+/g,'').replace(/^MediatR\./,'')===`IPipelineBehavior<${type.typeParameters.join(',')}>` &&
    type.methods.filter(m => m.name === 'Handle').length === 1 && type.methods.find(m => m.name === 'Handle').mediatorContinuation &&
    !catalog.types.some(t => ['IPipelineBehavior', 'RequestHandlerDelegate', 'ArgumentNullException','Console','Task','CancellationToken'].includes(t.name) || t.usingAliases?.some(a=>['RequestHandlerDelegate','ArgumentNullException','Console','Task','MediatR','CancellationToken','System'].includes(a.alias))) && !type.aliases?.length;
  if (registrations.some(r => /IPipelineBehavior\s*</.test(r.contract)) || behaviors.some(t => !transparent(t))) return false;
  if (packageMediator) {
    if (registrations.some(r => /(?:^|\.)(?:IMediator|ISender)$/.test(r.contract) ||
      /(?:^|\.)IRequestHandler<([^,]+)/.exec(r.contract)?.[1] && resolve(/(?:^|\.)IRequestHandler<([^,]+)/.exec(r.contract)[1], r).includes(command))) return false;
    // Only a literal source type's assembly can establish scan membership.
    const startup = startupText(sources, project(target.type.file));
    const registration = sourceMediatorRegistration(catalog, target.type, project) || sourceCalls(startup, ['AddMediatR'])[0];
    const behaviorCalls = [...registration.text.matchAll(/\b(\w+)\.AddOpenBehavior\s*\(\s*typeof\s*\(\s*([\w.]+)<\s*,\s*>\s*\)\s*\)\s*;/g)];
    if (behaviorCalls.some(m => {
      const types = catalog.types.filter(t => t.qualifiedName === m[2] || t.name === m[2]);
      return m[1]!==/^\s*(\w+)\s*=>/.exec(registration.args[0]||'')?.[1] || types.length !== 1 || !behaviors.includes(types[0]) || !transparent(types[0]);
    })) return false;
    const scanRecipe = registration.args[0]?.replace(/\b\w+\.AddOpenBehavior\s*\(\s*typeof\s*\(\s*[\w.]+<\s*,\s*>\s*\)\s*\)\s*;/g, '').replace(/\s+/g, '') || '';
    if (registration.args.length !== 1 || !/^(?:typeof\([\w.]+\)\.Assembly|(\w+)=>(?:\{)?\1\.(?:RegisterServicesFromAssemblyContaining<[\w.]+>\(\)|RegisterServicesFromAssembly\(typeof\([\w.]+\)\.Assembly\));?\}?)$/.test(scanRecipe)) return false;
    const scanTypes = [...registration.text.matchAll(/RegisterServicesFromAssemblyContaining\s*<\s*([\w.]+)\s*>\s*\(\s*\)|typeof\s*\(\s*([\w.]+)\s*\)\s*\.Assembly/g)]
      .flatMap(m => resolve(m[1] || m[2], target.type));
    return scanTypes.length === 1 && project(scanTypes[0].file) === project(handler.type.file) &&
      !/\b(?:AddBehavior|AddStreamBehavior|AddRequestPreProcessor|AddRequestPostProcessor)\b/.test(registration.text);
  }
  const handlerDi = registrations.filter(r => {
    const m = /(?:^|\.)IRequestHandler<([^,]+),\s*(.+)>$/.exec(r.contract);
    return m && resolve(m[1], r).includes(command) && m[2].trim() === request[0][1].trim();
  });
  const valid = r => !r.uncertain && !r.bindingUnverified && !r.serviceKey && !r.factory && !r.activationMethod;
  const mediatorTypes = resolve(call.receiverType, target.type);
  const mediatorDi = registrations.filter(r => resolve(r.contract, r).some(t => mediatorTypes.includes(t)));
  if (mediatorTypes.length !== 1 || mediatorDi.length !== 1 || !valid(mediatorDi[0]) ||
      handlerDi.length !== 1 || !valid(handlerDi[0]) || !resolve(handlerDi[0].implementation, handlerDi[0]).includes(handler.type)) return false;
  const implementations = resolve(mediatorDi[0].implementation, mediatorDi[0]);
  if (implementations.length !== 1 || implementations[0].syntaxErrors || implementations[0].preprocessorUncertain) return false;
  const sends = implementations[0].methods.filter(m => m.name === 'Send');
  if (sends.length !== 1 || sends[0].parameterCount !== 1) return false;
  const dispatch = recipeBody(sources, { type: implementations[0], method: sends[0] }).replace(/\s+/g, '');
  // Deliberately exact source recipe: construct the closed handler contract,
  // resolve that contract, then invoke that contract's Handle with this request.
  const shape = /^var(\w+)=typeof\(IRequestHandler<,>\)\.MakeGenericType\((\w+)\.GetType\(\),typeof\(TResponse\)\);var(\w+)=(\w+)\.GetService\(\1\);(?:if\(\3==null\)thrownewInvalidOperationException\([^;]*\);)?var(\w+)=\1\.GetMethod\("Handle"\);returnawait\(Task<TResponse>\)\5!?\.Invoke\(\3,newobject\[\]\{\2\}\)!?;$/;
  const proof = shape.exec(dispatch);
  if (!proof || sends[0].parameterNames?.[0] !== proof[2] ||
      !['IServiceProvider', 'System.IServiceProvider'].includes(implementations[0].fields?.[proof[4]])) return false;
  const dispatchCode = csharpCode(sources.get(implementations[0].file) || '');
  const field = proof[4], implementation = implementations[0];
  if (!new RegExp('\\breadonly\\s+(?:System\\.)?IServiceProvider\\s+' + field + '\\s*;').test(dispatchCode) ||
      !new RegExp('\\bpublic\\s+' + implementation.name + '\\s*\\(\\s*(?:System\\.)?IServiceProvider\\s+(\\w+)\\s*\\)\\s*\\{\\s*(?:this\\.)?' + field + '\\s*=\\s*\\1\\s*;\\s*\\}').test(dispatchCode)) return false;
  const handlerContract = resolve(handlerDi[0].contract, handlerDi[0]);
  if (handlerContract.length !== 1 || handlerContract[0].methods.filter(m => m.name === 'Handle').length !== 1) return false;
  // A source replacement for reflection/DI primitives invalidates the recipe.
  return !catalog.types.some(t => ['IServiceProvider', 'Task', 'Type', 'InvalidOperationException'].includes(t.name)) &&
    !/\busing\s+(?:IServiceProvider|Task|Type|InvalidOperationException)\s*=/.test(dispatchCode);
}

export function minimalBodyRecipe(candidate, route, catalog, sources, backend) {
  if (route.uncertain || route.minimalRegistration?.groups?.length || candidate.type.syntaxErrors ||
      !['POST', 'PUT', 'DELETE', 'GET'].includes(candidate.verb) || /\{/.test(candidate.route)) return false;
  if ((catalog.minimalRoutes || []).filter(r => r.route === candidate.route).length !== 1) return false;
  // Existing scalar/route argument recipes retain their narrower call checks.
  const parameters = candidate.method.parameterTypes || [];
  const resolved = parameters.map(p => catalog.types.filter(t => [t.name, t.qualifiedName].includes(p)));
  if (resolved.some((ts, i) => ts.length !== 1 && !(ts.length === 0 && /^(?:MediatR\.)?(?:IMediator|ISender)$/.test(parameters[i])))) return false;
  const dto = resolved.flat().filter(t => t.kind === 'ClassDeclaration');
  if (dto.length !== 1 || parameters.length < 2) return false;
  if (dto[0].syntaxErrors || dto[0].preprocessorUncertain || dto[0].methods.some(m => ['BindAsync', 'TryParse'].includes(m.name))) return false;
  const services = candidate.method.calls.filter(c => !['Results', 'TypedResults'].includes(c.receiver));
  if (!services.length || catalog.types.some(t => ['Results', 'TypedResults'].includes(t.name) || t.aliases?.some(a => ['Results', 'TypedResults'].includes(a)))) return false;
  const file = sources.get(candidate.type.file) || '';
  if (/\busing\s+(?:Results|TypedResults|Microsoft)\s*=/.test(file)) return false;
  const registration = route.minimalRegistration;
  if (file.slice(registration.handlerColumn).split('=>')[0].includes('[')) return false;
  const body = recipeBody(sources, candidate);
  if (/(?:\$@?|@\$)"|"{3}/.test(body)) return false;
  const code = csharpCode(body);
  if ((candidate.method.parameterNames || []).some(p => new RegExp('\\b' + p + '\\s*=(?!=)|\\b(?:ref|out)\\s+' + p + '\\b').test(code))) return false;
  const maps = sourceCalls(file, [registration.kind]).filter(c => c.at < registration.handlerColumn && c.end > registration.handlerColumn);
  if (maps.length !== 1 || !unconditionalCall(file, maps[0].at)) return false;
  // The normal resolver validates each service call and all downstream effects.
  // A candidate-only mediator is deliberately insufficient for binding promotion.
  const links = [];
  try { backend(candidate, links); } catch { return false; }
  return links.some(l => l.kind === 'SERVICE') && links.every(l => l.confidence >= .9);
}
