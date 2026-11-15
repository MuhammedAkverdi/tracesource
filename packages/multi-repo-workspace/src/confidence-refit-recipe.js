import { projectRoot } from './confidence-conventions.js';
import { cleanCsharp, csharpCode, startupText, unconditionalCall } from './confidence-hosting.js';
import { hasLiteralDiPackage } from '../../csharp-dotnet-adapter/src/confidence-di-source-context.js';

// A bounded source/package recipe; no generated implementation or remote body
// is inferred from this evidence.
export function refitPackageRecipe(refit, action, sources, catalog) {
  const { type, method } = refit;
  if (type.kind !== 'InterfaceDeclaration' || type.syntaxErrors || type.preprocessorUncertain ||
      catalog.types.filter(t => t.name === type.name).length !== 1 ||
      catalog.types.some(t => ['Refit', 'Get', 'Post', 'Put', 'Delete', 'Patch', 'Head', 'Options', 'GetAttribute', 'PostAttribute', 'PutAttribute', 'DeleteAttribute', 'PatchAttribute', 'HeadAttribute', 'OptionsAttribute'].includes(t.name) ||
        t.methods?.some(m => m.name === 'AddRefitClient')) ||
      type.aliases?.some(a => /^(?:Refit|Get|Post|Put|Delete|Patch|Head|Options)(?:Attribute)?$/.test(a))) return false;
  const attributes = method.attributes.filter(a => /^(?:Get|Post|Put|Delete|Patch|Head|Options)$/.test(a.name));
  if (attributes.length !== 1 || typeof attributes[0].value !== 'string' ||
      type.methods.filter(m => m.name === method.name && m.parameterCount === method.parameterCount).length !== 1) return false;
  if (!/\busing\s+Refit\s*;/.test(cleanCsharp(sources.get(type.file) || ''))) return false;
  const project = projectRoot(sources, action.type.file);
  if (catalog.diUnverifiedClientContracts?.includes(project + ':' + type.qualifiedName)) return false;
  const projectFile = [...sources].find(([f]) => f.endsWith('.csproj') && projectRoot(sources, f) === project);
  if (!projectFile || projectRoot(sources, type.file) !== project) return false;
  const xml = projectFile[1].replace(/<!--[\s\S]*?-->/g, '');
  const packages = [...xml.matchAll(/<PackageReference\b[^>]*\bInclude\s*=\s*["']([^"']+)["'][^>]*>/g)];
  // HttpClientFactory carries Refit transitively; package bytes are unnecessary
  // for this bounded source contract and registration recipe.
  if (packages.filter(m => m[1] === 'Refit.HttpClientFactory').length !== 1 ||
      packages.filter(m => m[1] === 'Refit').length > 1 ||
      !packages.some(m => m[1] === 'Refit') && !hasLiteralDiPackage(xml, /^Refit\.HttpClientFactory$/, /^[78]\.\d+\.\d+$/) ||
      /\bCondition\s*=/.test(xml)) return false;
  const startup = startupText(sources, project), code = csharpCode(startup);
  const projectCode = [...sources].filter(([f]) => f.endsWith('.cs') && projectRoot(sources, f) === project)
    .map(([,s]) => csharpCode(s)).join('\n');
  if ([...projectCode.matchAll(/\bAddRefitClient\s*<\s*([\w.]+)\s*>\s*\(/g)]
    .filter(m => [type.name, type.qualifiedName].includes(m[1])).length !== 1) return false;
  const registrations = [...code.matchAll(/\bAddRefitClient\s*<\s*([\w.]+)\s*>\s*\(/g)]
    .filter(m => [type.name, type.qualifiedName].includes(m[1]));
  if (registrations.length !== 1 || !unconditionalCall(startup, registrations[0].index)) return false;
  const at = registrations[0].index;
  return /\b(?:builder\.)?Services\s*\.\s*$/.test(code.slice(0, at)) &&
    /^AddRefitClient\s*<[^>]+>\s*\(\s*\)/.test(cleanCsharp(startup).slice(at));
}
