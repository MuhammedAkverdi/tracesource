import { projectRoot } from './confidence-conventions.js';
import { csharpCode, sourceCalls } from './confidence-hosting.js';

// Authorization/filter conventions do not change page route identity. Everything
// else on RazorPagesOptions.Conventions requires evidence beyond default routing.
const nonRouting = new Set(['AuthorizePage','AuthorizeFolder','AuthorizeAreaPage','AuthorizeAreaFolder',
  'AllowAnonymousToPage','AllowAnonymousToFolder','AllowAnonymousToAreaPage','AllowAnonymousToAreaFolder','ConfigureFilter']);

export function razorPagePolicies(sources) {
  const policies = new Map();
  for (const [file, text] of sources) {
    if (!file.endsWith('.cs')) continue;
    const project = projectRoot(sources,file), reasons = policies.get(project) || new Set(), code = csharpCode(text);
    if (/\bRootDirectory\s*(?:=|\+=|\?\?=)/.test(code)) reasons.add('RAZOR_PAGE_ROOT_UNVERIFIED');
    if (/\b(?:IPageRouteModelConvention|IPageApplicationModelConvention|AddPageRoute|AddAreaPageRoute|AddFolderRouteModelConvention|AddPageRouteModelConvention|AddAreaFolderRouteModelConvention|AddAreaPageRouteModelConvention)\b/.test(code)) reasons.add('RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED');
    // Preserve offsets while making generic Configure<RazorPagesOptions> calls
    // visible to the balanced invocation reader.
    const optionConfigOffsets = new Set();
    const normalized = text.replace(/\b(Configure|PostConfigure)\s*<\s*(?:Microsoft\.AspNetCore\.Mvc\.RazorPages\.)?RazorPagesOptions\s*>/g,
      (m,name,at)=>{optionConfigOffsets.add(at);return name+' '.repeat(m.length-name.length);});
    const configs = sourceCalls(normalized,['AddRazorPages','AddRazorPagesOptions','Configure','PostConfigure'])
      .filter(call=>!['Configure','PostConfigure'].includes(call.name)||optionConfigOffsets.has(call.at));
    if (/\bI(?:Post)?ConfigureOptions\s*<\s*(?:Microsoft\.AspNetCore\.Mvc\.RazorPages\.)?RazorPagesOptions\s*>/.test(code)) reasons.add('RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED');
    for (const call of configs) {
      if (!call.args.length) continue;
      const body = csharpCode(call.args.join(','));
      // A method group or opaque callback cannot prove the default page root.
      if (!/=>/.test(body)) { reasons.add('RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'); continue; }
      const parameter = /^\s*\(?\s*(\w+)\s*\)?\s*=>/.exec(body)?.[1];
      if (!parameter) { reasons.add('RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'); continue; }
      const uses = body.slice(body.indexOf('=>')+2);
      const parameterUses = [...uses.matchAll(new RegExp('\\b'+parameter+'\\b','g'))];
      if (!parameterUses.length || /=>/.test(uses)) reasons.add('RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED');
      for (const m of parameterUses) {
        const member = /^\s*\.\s*Conventions\s*\.\s*(\w+)\s*\(/.exec(uses.slice(m.index+parameter.length));
        if (!member || !nonRouting.has(member[1])) reasons.add('RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED');
      }
      for (const m of uses.matchAll(/\.\s*(\w+)\s*\(/g)) {
        if (!/\bnew\s+(?:global::)?(?:[A-Za-z_]\w*(?:<[^>]+>)?\s*\.\s*)*[A-Za-z_]\w*\s*$/.test(uses.slice(0, m.index)) && !nonRouting.has(m[1])) {
          reasons.add('RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED');
        }
      }
    }
    if (reasons.size) policies.set(project,reasons);
  }
  return policies;
}
