import { sourceCalls, literal, startupText, unconditionalCall } from './confidence-hosting.js';

function chainedCorsCalls(text, mapping) {
  const policies = [];
  let end = mapping.end;
  for (;;) {
    const next = /^\s*\.\s*([A-Za-z_]\w*)\s*\(/.exec(text.slice(end));
    if (!next) return policies;
    const call = sourceCalls(text.slice(end), [next[1]])[0];
    if (!call) return policies;
    if (call.name === 'RequireCors') policies.push({ ...call, at: end + call.at });
    end += call.end;
  }
}

export function corsHeaderSafelisted(name, value) {
  if (typeof value !== 'string' || value.length > 128) return false;
  if (['accept-language','content-language'].includes(name)) return /^[0-9A-Za-z *,\-.;=]*$/.test(value);
  if (!['accept','content-type'].includes(name) || /[\x00-\x08\x0A-\x1F\x7F"():<>?@\[\]{}\\]/.test(value)) return false;
  return name === 'accept' || ['application/x-www-form-urlencoded','multipart/form-data','text/plain'].includes(value.split(';')[0].trim().toLowerCase());
}

export function appliedCorsPolicy(sources, project, webOrigins, request, parseOrigin) {
  const blocked = reason => ({ allowed: false, blocked: true, requiresPreflight: true, reason });
  if (request.targetOrigin && webOrigins?.length && webOrigins.every(o => (o.browserKey || o.key) === request.targetOrigin))
    return { allowed: true, blocked: false, requiresPreflight: false, reason: 'SAME_ORIGIN_REQUEST' };
  const text = startupText(sources, project);
  const middleware = sourceCalls(text, ['UseCors']), registration = sourceCalls(text, ['AddCors']).filter(c => unconditionalCall(text,c.at));
  if (!registration.length || middleware.length !== 1) return blocked('CORS_UNCONFIGURED');
  const use = middleware[0];
  if (!unconditionalCall(text, use.at)) return blocked('CORS_REGISTRATION_UNVERIFIED');
  const routing = sourceCalls(text, ['UseRouting'])[0];
  const endpoints = sourceCalls(text, ['UseEndpoints', 'MapControllers', 'MapDefaultControllerRoute', 'MapControllerRoute', 'MapAreaControllerRoute'])[0];
  const action = request.action;
  const corsMetadata = attributes => (attributes || []).filter(a => ['EnableCors','DisableCors'].includes(a.name));
  const methodMetadata = corsMetadata(action?.method?.attributes);
  const metadata = methodMetadata.length ? methodMetadata : corsMetadata(action?.type?.attributes);
  if (metadata.length > 1) return blocked('CORS_POLICY_AMBIGUOUS');
  const mappings = sourceCalls(text, ['MapControllers','MapDefaultControllerRoute','MapControllerRoute','MapAreaControllerRoute']);
  let endpointPolicies;
  if (action?.minimal) {
    // Bind policy conventions to this exact registration's handler source span.
    // A RequireCors on another MapGet/MapPost must never authorize this endpoint.
    const registration = action.minimalRegistration;
    const source = sources.get(registration?.file) || '';
    const selected = sourceCalls(source, [registration?.kind]).filter(m => m.at < registration.handlerColumn && m.end > registration.handlerColumn);
    if (selected.length !== 1) return blocked('CORS_ENDPOINT_MAPPING_UNVERIFIED');
    const policies = chainedCorsCalls(source, selected[0]);
    if (policies.some(c => !unconditionalCall(source,c.at))) return blocked('CORS_REGISTRATION_UNVERIFIED');
    // Group metadata requires its own binding; do not infer a policy from a sibling.
    if (registration.groups?.length && sourceCalls(source,['RequireCors']).some(c => !policies.some(p => p.at === c.at))) return blocked('CORS_ENDPOINT_MAPPING_UNVERIFIED');
    endpointPolicies = policies;
  } else {
    // MapControllers conventions apply to the controller data source; conventional
    // route conventions apply only to endpoints produced by that exact route.
    endpointPolicies = mappings.filter(m => m.name === 'MapControllers').flatMap(m => chainedCorsCalls(text,m));
    if (endpointPolicies.some(c => !unconditionalCall(text,c.at))) return blocked('CORS_REGISTRATION_UNVERIFIED');
    if (action?.conventional) {
      const registration = action.registration;
      const source = sources.get(registration?.file) || '';
      const start = source.split('\n').slice(0, (registration?.line || 1) - 1).join('\n').length + (registration?.line > 1 ? 1 : 0) + (registration?.column || 0);
      const selected = sourceCalls(source, [registration?.kind]).filter(m => m.at >= start && m.end === start + registration.spanLength);
      if (selected.length !== 1) return blocked('CORS_ENDPOINT_MAPPING_UNVERIFIED');
      if (!unconditionalCall(source, selected[0].at)) return blocked('CORS_REGISTRATION_UNVERIFIED');
      endpointPolicies.push(...chainedCorsCalls(source, selected[0]));
    } else if (!action && mappings.some(m => m.name !== 'MapControllers' && chainedCorsCalls(text,m).length)) {
      return blocked('CORS_ENDPOINT_MAPPING_UNVERIFIED');
    }
  }
  if ((routing && use.at < routing.at) || (endpoints && use.at > endpoints.at)) return blocked('CORS_MIDDLEWARE_ORDER_UNVERIFIED');
  // WebApplicationBuilder.ConfigureApplication wraps the user pipeline with routing
  // when endpoints exist and the user did not explicitly add UseRouting.
  if ((metadata.length || endpointPolicies.length) && !routing && !/WebApplication\.CreateBuilder\s*\(/.test(text)) return blocked('CORS_ENDPOINT_ROUTING_UNVERIFIED');
  if (endpointPolicies.length > 1) return blocked('CORS_POLICY_AMBIGUOUS');
  if (!endpointPolicies.length && metadata[0]?.name === 'DisableCors') return blocked('CORS_DISABLED');

  const policies = new Map();
  for (const add of registration) for (const policy of sourceCalls(add.text, ['AddPolicy', 'AddDefaultPolicy'])) {
    const name = policy.name === 'AddDefaultPolicy' ? '' : literal(policy.args[0]);
    const body = policy.args.at(-1);
    if (name === null || !body || /\b(?:if|switch|for|foreach|while|return)\b/.test(body)) continue;
    if (policies.has(name)) policies.set(name, null); else policies.set(name, body);
  }
  const selected = [];
  if (use.args.length && /=>/.test(use.args[0])) selected.push(use.args[0]);
  else {
    const middlewareName = use.args.length ? literal(use.args[0]) : '';
    if (middlewareName === null) return blocked('CORS_POLICY_UNVERIFIED');
    if (policies.has(middlewareName)) selected.push(policies.get(middlewareName));
  }
  // Endpoint metadata overrides the middleware/default policy.
  const namedMetadata = metadata[0]?.name === 'EnableCors' && metadata[0].value != null;
  if (metadata.some(a => a.hasArguments && a.value === null)) return blocked('CORS_POLICY_UNVERIFIED');
  if (namedMetadata || endpointPolicies.length) {
    selected.length = 0;
    const name = endpointPolicies.length ? (!endpointPolicies[0].args.length ? '' : endpointPolicies[0].args.length === 1 ? literal(endpointPolicies[0].args[0]) : null) : metadata[0].value;
    if (name === null || !policies.has(name)) return blocked('CORS_POLICY_UNAPPLIED');
    selected.push(policies.get(name));
  }
  if (selected.length !== 1 || !selected[0]) return blocked('CORS_POLICY_UNAPPLIED');
  const calls = sourceCalls(selected[0], ['AllowAnyOrigin', 'AllowCredentials', 'DisallowCredentials', 'WithOrigins', 'AllowAnyMethod', 'WithMethods', 'AllowAnyHeader', 'WithHeaders']);
  const has = name => calls.some(c => c.name === name);
  const values = name => calls.filter(c => c.name === name).flatMap(c => c.args.map(literal));
  const allowCredentials = calls.filter(c => ['AllowCredentials', 'DisallowCredentials'].includes(c.name)).at(-1)?.name === 'AllowCredentials';
  if (has('AllowAnyOrigin') && allowCredentials) return blocked('CORS_POLICY_INVALID');
  if (request.credentials === null) return blocked('CORS_CREDENTIALS_UNVERIFIED');
  if (request.credentials === 'include' && has('AllowAnyOrigin')) return blocked('CORS_CREDENTIALS_WILDCARD_ORIGIN');
  if (request.credentials === 'include' && !allowCredentials) return blocked('CORS_CREDENTIALS_NOT_ALLOWED');
  if (!request.responseOnly && !has('AllowAnyMethod') && !values('WithMethods').includes(request.verb.toUpperCase())) return blocked('CORS_METHOD_NOT_ALLOWED');
  if (request.customHeaders && !has('AllowAnyHeader')) {
    const names = request.headerNames, allowed = values('WithHeaders').map(v => v?.toLowerCase());
    if (!Array.isArray(names) || !names.length || names.some(name => typeof name !== 'string' || !allowed.includes(name.toLowerCase()))) return blocked('CORS_HEADERS_UNVERIFIED');
  }
  if (request.hasJson && !has('AllowAnyHeader') && !values('WithHeaders').some(v => v?.toLowerCase() === 'content-type')) return blocked('CORS_HEADERS_UNVERIFIED');
  const policyCallNames = [...selected[0].matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map(m => m[1]);
  const literalPolicy = sourceCalls(selected[0], policyCallNames).length === calls.length;
  const assumeOrigin = !has('AllowAnyOrigin') && !webOrigins?.length && request.originDeploymentAssumable && literalPolicy &&
    (has('AllowAnyHeader') || has('WithHeaders'));
  if (!has('AllowAnyOrigin') && (!webOrigins?.length || webOrigins.some(o => o.wildcard)) && !assumeOrigin) return blocked('CORS_WEB_ORIGIN_INDETERMINATE');
function parseConfiguredOrigin(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m = /^(https?):\/\/(\[[0-9a-f:.]+\]|[^/ :?#@]+)(?::(\d+))?(\/.*)?$/i.exec(trimmed);
  if (!m || /[*+]/.test(m[2])) return null;
  try { new URL(trimmed); } catch { return null; }
  if (m[4] && m[4] !== '') return null; // Trailing slash or path present -> ASP.NET Core does not trim, never matches browser Origin
  const scheme = m[1].toLowerCase();
  const host = m[2].toLowerCase();
  const port = m[3] ? parseInt(m[3], 10) : (scheme === 'https' ? 443 : 80);
  if (port < 1 || port > 65535) return null;
  const isDefaultPort = (scheme === 'https' && port === 443) || (scheme === 'http' && port === 80);
  if (m[3] && isDefaultPort) return null; // Explicit default port does not match browser Origin which omits default port
  return `${scheme}://${host}${isDefaultPort ? '' : `:${port}`}`;
}

  const origins = values('WithOrigins').map(v => parseConfiguredOrigin(v)).filter(Boolean);
  if (!has('AllowAnyOrigin') && (!origins.length || assumeOrigin && values('WithOrigins').some(v => !parseConfiguredOrigin(v)))) return blocked('CORS_ORIGIN_FORBIDDEN');
  if (!has('AllowAnyOrigin') && !assumeOrigin && !webOrigins.every(o => origins.includes(o.browserKey || o.key))) return blocked('CORS_ORIGIN_FORBIDDEN');
  return { allowed: true, blocked: false, requiresPreflight: true, reason: has('AllowAnyOrigin') ? 'CORS_ALLOW_ANY_ORIGIN' : assumeOrigin ? 'CORS_ORIGIN_DEPLOYMENT_ASSUMED' : 'CORS_ORIGIN_MATCH' };
}

