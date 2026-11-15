// Literal, finite Asp.Versioning reader expressions shared by route and DI recipes.
function argumentsOf(text) {
  const parts = []; let depth = 0, start = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') { i++; continue; }
    if (text[i] === '"') quoted = !quoted;
    if (quoted) continue;
    if (text[i] === '(') depth++;
    if (text[i] === ')') depth--;
    if (text[i] === ',' && depth === 0) { parts.push(text.slice(start,i).trim()); start = i + 1; }
    if (depth < 0) return null;
  }
  if (quoted || depth) return null;
  if (text.slice(start).trim()) parts.push(text.slice(start).trim());
  else if (parts.length) return null;
  return parts;
}
const qualified = '(?:(?:global::)?Asp\\.Versioning\\.)?';
export function literalApiVersionReaders(expression, depth = 0, compact = false) {
  if (depth > 16) return null;
  const creation = compact ? '^new\\s*' : '^new\\s+';
  const query = new RegExp(creation + qualified + 'QueryStringApiVersionReader\\s*\\(([\\s\\S]*)\\)$').exec(expression);
  if (query) {
    const args = argumentsOf(query[1]);
    if (!args) return null;
    const names = args.length ? args.map(a => { try { return /^"(?:\\.|[^"\\])*"$/.test(a) ? JSON.parse(a) : null; } catch { return null; } }) : ['api-version'];
    return names.every(n => typeof n === 'string' && /^[A-Za-z_][\w-]*$/.test(n)) ? names : null;
  }
  if (new RegExp(creation + qualified + 'UrlSegmentApiVersionReader\\s*\\(\\s*\\)$').test(expression)) return [];
  const combined = new RegExp('^' + qualified + 'ApiVersionReader\\s*\\.\\s*Combine\\s*\\(([\\s\\S]*)\\)$').exec(expression);
  if (!combined) return null;
  const args = argumentsOf(combined[1]);
  const values = args?.map(a => literalApiVersionReaders(a, depth + 1, compact));
  return args?.length && values.every(v => v !== null) ? values.flat() : null;
}
