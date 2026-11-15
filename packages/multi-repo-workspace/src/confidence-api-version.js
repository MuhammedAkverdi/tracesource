// Source-declared URL versions and bounded, project-scoped query readers.
import { queryVersionValues } from './confidence-api-query.js';
const versionToken = /\{[A-Za-z_]\w*:apiVersion\}/gi;
const normalizeVersion = value => {
  const match = /^(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?$/.exec(value ?? '');
  return match ? `${match[1]}.${match[2] || '0'}` : null;
};

export function apiVersionModel(controller = [], action = []) {
  const declarations = controller.filter(a => a.name === 'ApiVersion');
  const mapped = action.filter(a => ['MapToApiVersion', 'ApiVersion'].includes(a.name));
  const all = [...declarations, ...mapped];
  const neutral = [...controller, ...action].some(a => a.name === 'ApiVersionNeutral');
  const values = attrs => attrs.map(a => normalizeVersion(a.value ?? a.versionValue));
  const declared = values(declarations), selected = values(mapped);
  return {
    active: neutral || all.length > 0,
    neutral,
    invalid: all.some(a => !normalizeVersion(a.value ?? a.versionValue)) || neutral && all.length > 0 ||
      selected.some(v => declared.length && !declared.includes(v)),
    versions: selected.length ? selected : declared
  };
}

export function hasUrlApiVersion(route) {
  return /\{[A-Za-z_]\w*:apiVersion\}/i.test(route);
}

export function apiVersionRequestVerified(action, url) {
  if (!action.apiVersion?.active || action.apiVersion.neutral || hasUrlApiVersion(action.route)) return true;
  const values = queryVersionValues(url, action.queryVersionPolicy)?.map(normalizeVersion);
  return Boolean(values?.length === 1 && values[0] && action.apiVersion.versions.includes(values[0]));
}

export function apiVersionRoute(action, url) {
  const model = action.apiVersion;
  const tokens = [...action.route.matchAll(versionToken)];
  if (model?.invalid) return null;
  if (!tokens.length) {
    if (!model?.active || model.neutral) return action.route;
    if (action.type?.syntaxErrors || action.type?.preprocessorUncertain) return null;
    const values = queryVersionValues(url, action.queryVersionPolicy);
    // A known reader that does not consume this query cannot discriminate controllers.
    // Retain all path candidates; callers cap an unverified single candidate below .90.
    if (values?.length === 0 && url.includes('?')) return action.route;
    // Absence, conflicting duplicate values and undeclared versions never imply a default.
    return apiVersionRequestVerified(action, url) ? action.route : null;
  }
  if (tokens.length !== 1 || !model?.active || model.invalid || action.type?.syntaxErrors || action.type?.preprocessorUncertain) return null;
  // Match the literal prefix/suffix of the version segment; other parameters
  // remain the responsibility of the shared route/constraint matcher.
  const segments = action.route.split('/'), index = segments.findIndex(s => hasUrlApiVersion(s));
  const segment = segments[index], token = tokens[0][0];
  const value = url.split(/[?#]/)[0].split('/')[index];
  const prefix = segment.slice(0, segment.indexOf(token)), suffix = segment.slice(segment.indexOf(token) + token.length);
  if (!value || !value.toLowerCase().startsWith(prefix.toLowerCase()) || !value.toLowerCase().endsWith(suffix.toLowerCase())) return null;
  const literal = value.slice(prefix.length, suffix.length ? -suffix.length : undefined);
  const normalized = normalizeVersion(literal);
  if (!normalized || !model.neutral && !model.versions.includes(normalized)) return null;
  return action.route.replace(token, literal);
}
