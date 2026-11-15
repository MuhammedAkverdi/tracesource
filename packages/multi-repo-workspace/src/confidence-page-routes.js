import { posix } from 'node:path';

// Shared by discovery and the mapper. A route is an identity candidate only;
// registration, PageModel and render/handler evidence are verified by the mapper.
export function razorPageIdentity(file, text, project = '.') {
  const visible = text.replace(/@\*[\s\S]*?\*@/g, s => s.replace(/[^\r\n]/g, ' '));
  const directives = [...visible.matchAll(/^[ \t]*@page\b([^\r\n]*)/gm)];
  if (!directives.length) return { reason: 'RAZOR_PAGE_DIRECTIVE_MISSING' };
  if (directives.length !== 1) return { reason: 'RAZOR_PAGE_DIRECTIVE_AMBIGUOUS' };
  const directive = directives[0], template = /^[ \t]*(?:"([^"\r\n]*)")?[ \t]*$/.exec(directive[1]);
  if (!template || visible.slice(0, directive.index).trim()) return { reason: 'RAZOR_PAGE_DIRECTIVE_UNVERIFIED' };
  const identity = /^(?:Areas\/([^/]+)\/)?Pages\/(.+)\.cshtml$/.exec(posix.relative(project, file));
  if (!identity) return { reason: 'RAZOR_PAGE_ROOT_UNVERIFIED' };
  const pagePath = '/' + identity[2], pageArea = identity[1] || '';
  const defaultRoute = '/' + [pageArea, identity[2]].filter(Boolean).join('/');
  const suffix = template[1];
  const base = /^(?:\/|~\/)/.test(suffix || '') ? suffix.replace(/^~/, '')
    : defaultRoute.replace(/\/Index$/i, '') + (suffix ? '/' + suffix : '');
  const routes = new Set([base || '/']);
  if (suffix === undefined && /\/Index$/i.test(defaultRoute)) routes.add(defaultRoute);
  for (const route of [...routes]) if (/\/\{\w+(?::(?:int|long|guid))?\?\}$/.test(route)) {
    routes.delete(route);
    routes.add(route.replace('?}', '}'));
    routes.add(route.replace(/\/\{[^}]+\}$/, '') || '/');
  }
  // Discovery cannot supply values for required parameters. Keep the identity
  // unresolved rather than inventing values or sending a template as a URL.
  const page = [...routes].find(route => !/[{}]/.test(route));
  return { pagePath, pageArea, routes: [...routes], page, reason: page ? null : 'RAZOR_PAGE_ROUTE_VALUES_UNVERIFIED' };
}
