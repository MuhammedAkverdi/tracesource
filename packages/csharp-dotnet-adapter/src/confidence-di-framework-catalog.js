// Bounded registration effects, never evidence of a constructed application service.
// Every entry names its package and the only contract families it may affect.
const entry = (pkg, families, extra = {}) => Object.freeze({ package: pkg, families: Object.freeze(families), ...extra });
const asp = (families, extra) => entry('Microsoft.AspNetCore.App', families, extra);

// Options have an effect-bounded value grammar, independent of property names.
// Calls on captured objects, source constructors/getters and executable literals
// cannot enter through a configuration assignment.
function boundedOptionValue(value, types, parameter, constants, seen = new Set()) {
  const literal = /^(?:true|false|null|-?[0-9]+(?:\.[0-9]+)?(?:[fFdDmMlLuU]+)?|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])')$/;
  if (literal.test(value)) return true;
  const type = '(?:global::)?[A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*';
  const shadowed = name => types.some(t => [t.name, t.qualifiedName].includes(name.replace(/^global::/, '')) && t.kind !== 'EnumDeclaration');
  const forbidden = name => name.replace(/^global::/, '').split('.').some(p => [parameter, 'services', 'Services', 'sp', 'IServiceCollection', 'ServiceDescriptor'].includes(p));
  if (constants.has(value)) return !forbidden(value) && !seen.has(value) &&
    boundedOptionValue(constants.get(value), types, parameter, constants, new Set([...seen, value]));
  const construction = new RegExp('^new(' + type + ')\\(([\\s\\S]*)\\)$').exec(value);
  if (construction) {
    if (shadowed(construction[1]) || shadowed(construction[1].split('.').at(-1)) || forbidden(construction[1])) return false;
    if (!construction[2]) return true;
    // Split arguments while respecting nested constructors and quoted literals.
    const values = []; let from = 0, depth = 0, quote = null;
    for (let i = 0; i < construction[2].length; i++) {
      const ch = construction[2][i];
      if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(') depth++;
      else if (ch === ')' && --depth < 0) return false;
      else if (ch === ',' && depth === 0) { values.push(construction[2].slice(from, i)); from = i + 1; }
    }
    values.push(construction[2].slice(from));
    return !quote && depth === 0 && values.every(v => boundedOptionValue(v, types, parameter, constants, seen));
  }
  // A dotted enum/constant is declarative; source classes may expose getters.
  return /^(?:(?:global::)?[A-Z]\w*|bool|byte|sbyte|short|ushort|int|uint|long|ulong|float|double|decimal|char|string)\./.test(value) &&
    new RegExp('^' + type + '\\.[A-Za-z_]\\w*$').test(value) && !forbidden(value) &&
    !shadowed(value.split('.').slice(0, -1).join('.')) && !shadowed(value.replace(/^global::/, '').split('.')[0]);
}
export const DI_FRAMEWORK_CATALOG = Object.freeze({
  AddControllers: asp(['Microsoft.AspNetCore.Mvc.*']),
  AddControllersWithViews: asp(['Microsoft.AspNetCore.Mvc.*']),
  AddRazorPages: asp(['Microsoft.AspNetCore.Mvc.*']),
  AddMvc: asp(['Microsoft.AspNetCore.Mvc.*'], { parents: ['AddApiVersioning'] }),
  AddApiVersioning: entry('Asp.Versioning.Mvc', ['Asp.Versioning.*'], { packages: /^(?:Asp\.Versioning(?:\.[\w.]+)?|Microsoft\.AspNetCore\.Mvc\.Versioning)$/ }),
  AddApiExplorer: entry('Asp.Versioning.Mvc.ApiExplorer', ['Asp.Versioning.*'], { parents: ['AddApiVersioning', 'AddMvc'] }),
  AddEndpointsApiExplorer: asp(['Microsoft.AspNetCore.Mvc.ApiExplorer.*']),
  AddSwaggerGen: entry('Swashbuckle.AspNetCore', ['Swashbuckle.AspNetCore.*']),
  AddHttpContextAccessor: asp(['Microsoft.AspNetCore.Http.IHttpContextAccessor']),
  AddMemoryCache: asp(['Microsoft.Extensions.Caching.Memory.IMemoryCache']),
  AddDistributedMemoryCache: asp(['Microsoft.Extensions.Caching.Distributed.IDistributedCache']),
  AddResponseCaching: asp(['Microsoft.AspNetCore.ResponseCaching.*']),
  AddResponseCompression: asp(['Microsoft.AspNetCore.ResponseCompression.*']),
  AddProblemDetails: asp(['Microsoft.AspNetCore.Http.IProblemDetailsService']),
  AddHealthChecks: asp(['Microsoft.Extensions.Diagnostics.HealthChecks.*']),
  AddCheck: asp(['Microsoft.Extensions.Diagnostics.HealthChecks.*'], { parents: ['AddHealthChecks', 'AddCheck'] }),
  AddCors: asp(['Microsoft.AspNetCore.Cors.*']),
  AddAuthentication: asp(['Microsoft.AspNetCore.Authentication.*']),
  AddJwtBearer: entry('Microsoft.AspNetCore.Authentication.JwtBearer', ['Microsoft.AspNetCore.Authentication.*'], { parents: ['AddAuthentication', 'AddJwtBearer', 'AddCookie'] }),
  AddCookie: asp(['Microsoft.AspNetCore.Authentication.*'], { parents: ['AddAuthentication', 'AddJwtBearer', 'AddCookie'] }),
  AddAuthorization: asp(['Microsoft.AspNetCore.Authorization.*']),
  AddAntiforgery: asp(['Microsoft.AspNetCore.Antiforgery.*']),
  AddSession: asp(['Microsoft.AspNetCore.Session.*']),
  AddLogging: asp(['Microsoft.Extensions.Logging.*']),
  AddOptions: asp(['Microsoft.Extensions.Options.IOptions<>', 'Microsoft.Extensions.Options.IOptionsSnapshot<>', 'Microsoft.Extensions.Options.IOptionsMonitor<>']),
  Configure: asp(['Microsoft.Extensions.Options.IConfigureOptions<>']),
  AddDataProtection: asp(['Microsoft.AspNetCore.DataProtection.*']),
  AddLocalization: asp(['Microsoft.Extensions.Localization.*']),
  AddSignalR: asp(['Microsoft.AspNetCore.SignalR.*']),
  // These keep their existing, narrower client and transport recipes.
  AddHttpClient: entry('Microsoft.Extensions.Http', ['$client']),
  AddHttpMessageHandler: entry('Microsoft.Extensions.Http', ['$handler']),
  AddAutoMapper: entry('AutoMapper', ['AutoMapper.IMapper', 'AutoMapper.IConfigurationProvider'], { scanning: true }),
  AddValidatorsFromAssembly: entry('FluentValidation.DependencyInjectionExtensions', ['FluentValidation.IValidator<>'], { packages: /^FluentValidation(?:\.[\w.]+)?$/, scanning: true }),
  AddValidatorsFromAssemblies: entry('FluentValidation.DependencyInjectionExtensions', ['FluentValidation.IValidator<>'], { packages: /^FluentValidation(?:\.[\w.]+)?$/, scanning: true }),
  AddValidatorsFromAssemblyContaining: entry('FluentValidation.DependencyInjectionExtensions', ['FluentValidation.IValidator<>'], { packages: /^FluentValidation(?:\.[\w.]+)?$/, scanning: true }),
  AddMediatR: entry('MediatR', ['MediatR.IMediator', 'MediatR.ISender', 'MediatR.IPublisher', 'MediatR.IRequestHandler<,>', 'MediatR.INotificationHandler<>', 'MediatR.IPipelineBehavior<,>'], { scanning: true }),
  AddFluentValidationAutoValidation: entry('FluentValidation.AspNetCore', ['FluentValidation.AspNetCore.*']),
});

// Deliberately finite callback grammar. A captured collection, arbitrary helper,
// source lookalike, factory or executable literal is never a catalog effect.
export function boundedFrameworkArguments(name, args, parameters, types, constants = new Map()) {
  const literal = /^(?:true|false|null|[0-9]+(?:\.[0-9]+)?|"(?:\\.|[^"\\])*")$/;
  const type = '(?:global::)?[A-Za-z_]\\w*(?:\\.[A-Za-z_]\\w*)*';
  const assembly = new RegExp('^typeof\\(' + type + '\\)\\.Assembly$');
  const typeofType = new RegExp('^typeof\\(' + type + '\\)$');
  const assemblyArray = p => /^new\[\]\{.*\}$/.test(p) && p.slice(6, -1).split(',').every(a => assembly.test(a));
  const callbackExpression = p => p.replace(/^(\w+)=>\{([^{}]+);\}$/, '$1=>$2');
  if (['AddHttpClient', 'AddHttpMessageHandler'].includes(name)) return false;
  // COV64 / COV72B: literal stock filter and non-routing authorization/anonymous
  // conventions do not mutate application DI contracts. Captures stay opaque.
  if ((name === 'AddRazorPages' && !args.length ||
       name === 'Configure' && args.length === 1 && /^(?:global::)?(?:Microsoft\.AspNetCore\.Mvc\.RazorPages\.)?RazorPagesOptions$/.test(args[0])) &&
      parameters.length === 1) {
    const callback = /^\(?([A-Za-z_]\w*)\)?=>(?:\{([\s\S]*);\}|([^{};]+))$/.exec(parameters[0]);
    if (callback) {
      const [, param, block, single] = callback;
      const statements = (block ?? single).split(';');
      const callRe = /^(?:(ConfigureFilter)\(new(?:global::)?Microsoft\.AspNetCore\.Mvc\.IgnoreAntiforgeryTokenAttribute\(\)\)|(AuthorizePage|AuthorizeFolder)\("(?:\\.|[^"\\])*"(?:,"(?:\\.|[^"\\])*")?\)|(AuthorizeAreaPage|AuthorizeAreaFolder)\("(?:\\.|[^"\\])*","(?:\\.|[^"\\])*"(?:,"(?:\\.|[^"\\])*")?\)|(AllowAnonymousToPage|AllowAnonymousToFolder)\("(?:\\.|[^"\\])*"\)|(AllowAnonymousToAreaPage|AllowAnonymousToAreaFolder)\("(?:\\.|[^"\\])*","(?:\\.|[^"\\])*"\))$/;
      const validConventionStatement = s => {
        const prefix = param + '.Conventions.';
        if (!s.startsWith(prefix)) return false;
        let rest = s.slice(prefix.length);
        if (!rest) return false;
        while (rest.length) {
          const open = rest.indexOf('(');
          if (open <= 0) return false;
          let depth = 0, quote = null, end = -1;
          for (let i = open; i < rest.length; i++) {
            const ch = rest[i];
            if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
            if (ch === '"' || ch === "'") quote = ch;
            else if (ch === '(') depth++;
            else if (ch === ')' && --depth === 0) { end = i; break; }
          }
          if (end < 0) return false;
          const m = callRe.exec(rest.slice(0, end + 1));
          if (!m) return false;
          const methodName = m[1] || m[2] || m[3] || m[4] || m[5];
          if (types.some(t => methodName === 'ConfigureFilter' && t.name === 'IgnoreAntiforgeryTokenAttribute' ||
              t.methods?.some(fn => fn.name === methodName))) return false;
          rest = rest.slice(end + 1);
          if (rest.startsWith('.')) {
            rest = rest.slice(1);
            if (!rest) return false;
          } else if (rest.length) return false;
        }
        return true;
      };
      if (statements.length > 0 && statements.every(s => validConventionStatement(s))) return true;
    }
  }
  if (name === 'AddMediatR') {
    if (args.length || parameters.length !== 1) return false;
    if (assembly.test(parameters[0])) return true;
    let parameter = parameters[0];
    const config = /^(\w+)=>\{(.+)\}$/.exec(parameter);
    if (config) {
      const behaviors = [...config[2].matchAll(/(\w+)\.AddOpenBehavior\(typeof\(([\w.]+)<,>\)\);/g)];
      if (behaviors.some(m => m[1] !== config[1] || types.filter(t => [t.name, t.qualifiedName].includes(m[2]) && t.bases?.some(b => /(?:^|\.)IPipelineBehavior</.test(b))).length !== 1) ||
          types.some(t => t.methods?.some(m => m.name === 'AddOpenBehavior'))) return false;
      parameter = parameter.replace(/\w+\.AddOpenBehavior\(typeof\([\w.]+<,>\)\);/g, '');
    }
    const expression = callbackExpression(parameter);
    const scan = /^(\w+)=>\1\.RegisterServicesFromAssemblies\((.*)\)$/.exec(expression);
    return (/^(\w+)=>\1\.(?:RegisterServicesFromAssembly\(typeof\([\w.:]+\)\.Assembly\)|RegisterServicesFromAssemblyContaining<[\w.:]+>\(\))$/.test(expression) ||
      !!scan && scan[2].split(',').every(a => assembly.test(a))) &&
      !types.some(t => t.methods?.some(m => /^RegisterServicesFromAssembly/.test(m.name)));
  }
  if (/^AddValidatorsFromAssembl/.test(name)) {
    return name === 'AddValidatorsFromAssemblyContaining' ? args.length === 1 && !parameters.length :
      !args.length && parameters.length === 1 && (assembly.test(parameters[0]) || name === 'AddValidatorsFromAssemblies' && assemblyArray(parameters[0]));
  }
  if (name === 'AddAutoMapper') {
    return !args.length && parameters.length > 0 && parameters.every(p => typeofType.test(p) || assembly.test(p) ||
      /^(\w+)=>\1\.AddProfile<[\w.:]+>\(\)$/.test(callbackExpression(p)) && !types.some(t => t.methods?.some(m => m.name === 'AddProfile')));
  }
  if (args.length && !['Configure', 'AddOptions', 'AddCheck'].includes(name)) return false;
  if (['Configure', 'AddOptions'].includes(name) && args.length > 1 || name === 'Configure' && args.length !== 1) return false;
  if (name === 'Configure' && !parameters.length) return false;
  return parameters.every(p => {
    if (literal.test(p) || typeofType.test(p)) return true;
    const callback = /^(\w+)=>(?:\{([\s\S]*);\}|([\s\S]*))$/.exec(p);
    if (!callback) return false;
    const [, param, block, expression] = callback;
    const assignments = (block ?? expression).split(';');
    return assignments.every(s => {
      const a = new RegExp('^' + param + '\\.([A-Za-z_]\\w*)=([\\s\\S]+)$').exec(s);
      return a && boundedOptionValue(a[2], types, param, constants);
    });
  });
}

export function frameworkFamilyMatches(contract, family) {
  if (family.startsWith('$')) return false;
  const head = contract.replace(/^global::/, '').replace(/<.*>$/, '');
  if (family.endsWith('.*')) return head.startsWith(family.slice(0, -1));
  const familyHead = family.replace(/<.*>$/, '');
  return head === familyHead || !head.includes('.') && head === familyHead.split('.').at(-1);
}
