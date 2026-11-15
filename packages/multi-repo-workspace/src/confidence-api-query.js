// Bounded Asp.Versioning query-reader recipe. Unknown configuration cannot select a version.
import { cleanCsharp, csharpCode, sourceCalls, startupText, unconditionalCall } from './confidence-hosting.js';
import { projectRoot } from './confidence-conventions.js';
import { sourceProjectClosure } from './confidence-projects.js';
import { literalApiVersionReaders } from '../../csharp-dotnet-adapter/src/confidence-api-version-readers.js';

export function queryVersionPolicy(sources, project, types = []) {
  const roots = new Set([project, ...sourceProjectClosure(sources)(project)]);
  const files = [...sources].filter(([f]) => f.endsWith('.cs') && roots.has(projectRoot(sources, f)));
  const visible = types.filter(t => !t.metadataOnly && roots.has(projectRoot(sources, t.file)));
  const identities = /^(?:ApiVersionReader|QueryStringApiVersionReader|UrlSegmentApiVersionReader|IApiVersionReader|ApiVersioningOptions)$/;
  if (visible.some(t => identities.test(t.name) || (t.bases || []).some(b => /(?:^|\.)IApiVersionReader$/.test(b)) ||
      t.methods.some(m => m.name === 'AddApiVersioning'))) return null;
  const all = files.map(([,s]) => cleanCsharp(s)).join('\n');
  // Additional options registration, aliases, conditional compilation or helper mutation is outside this recipe.
  if (/^\s*#|\busing\s+\w+\s*=|\b(?:Configure|PostConfigure)\s*<\s*(?:Asp\.Versioning\.)?ApiVersioningOptions\b/m.test(csharpCode(all))) return null;
  const startup = startupText(sources, project);
  const calls = sourceCalls(startup, ['AddApiVersioning']);
  if (calls.length !== 1 || sourceCalls(all, ['AddApiVersioning']).length !== 1 || !unconditionalCall(startup, calls[0].at)) return null;
  const call = calls[0];
  let names = ['api-version'];
  if (call.args.length) {
    if (call.args.length !== 1) return null;
    const lambda = /^\s*(?:\(\s*(\w+)\s*\)|(\w+))\s*=>\s*([\s\S]+?)\s*$/.exec(call.args[0]);
    if (!lambda) return null;
    const parameter = lambda[1] || lambda[2];
    const body = lambda[3].trim(), block = /^\{([\s\S]*)\}$/.exec(body);
    // Expression lambdas execute exactly one literal reader assignment. Extra
    // statements, chained assignments or helper calls remain outside the recipe.
    if (!block && (/[;{}]/.test(csharpCode(body)) || !new RegExp('^' + parameter + '\\s*\\.\\s*ApiVersionReader\\s*=').test(body))) return null;
    const statements = block ? block[1] : body + ';';
    const assignments = new RegExp('\\b' + parameter + '\\s*\\.\\s*(\\w+)\\s*=\\s*([^;]+);', 'g');
    const seen = new Set();
    let invalid = false;
    const remainder = statements.replace(assignments, (_, property, value) => {
      if (seen.has(property)) invalid = true;
      seen.add(property);
      value = value.trim();
      if (property === 'ApiVersionReader') names = literalApiVersionReaders(value);
      else if (property === 'DefaultApiVersion') {
        if (!/^new\s+(?:(?:global::)?Asp\.Versioning\.)?ApiVersion\s*\(\s*\d+\s*,\s*\d+\s*\)$/.test(value)) invalid = true;
      } else if (!['AssumeDefaultVersionWhenUnspecified', 'ReportApiVersions'].includes(property) || !/^(true|false)$/.test(value)) invalid = true;
      return '';
    });
    if (invalid || remainder.trim() || names === null) return null;
  }
  // A second assignment anywhere in this source scope could override the callback.
  const readerWrites = [...csharpCode(all).matchAll(/\bApiVersionReader\s*=/g)].length;
  if (readerWrites !== [...csharpCode(call.text).matchAll(/\bApiVersionReader\s*=/g)].length) return null;
  return { names: [...new Set(names.map(n => n.toLowerCase()))] };
}

export function queryVersionValues(url, policy) {
  if (!policy) return null;
  const query = url.indexOf('?');
  if (query < 0) return [];
  // URI escapes must be complete; URLSearchParams otherwise silently repairs malformed input.
  const raw = url.slice(query + 1).split('#')[0];
  if (/%(?![0-9a-f]{2})/i.test(raw)) return null;
  return [...new URLSearchParams(raw)].filter(([name]) => policy.names.includes(name.toLowerCase())).map(([,value]) => value);
}
