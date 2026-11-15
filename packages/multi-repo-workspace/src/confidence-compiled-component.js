import { posix } from 'node:path';
// R55: a closed effect model. An unfamiliar call is evidence of uncertainty.
const frameworkTokens = new Set(['b03f5f7f11d50a3a', 'adb9793829ddae60', '7cec85d7bea7798e', 'cc7b13ffcd2ddd51']);
const framework = c => frameworkTokens.has(c.token) && /^(?:System(?:\.|$)|Microsoft\.AspNetCore\.)/.test(c.assembly);
const mvc = c => framework(c) && c.owner === 'Microsoft.AspNetCore.Mvc.ViewComponent';
const effectLiteral = text => /<form\b[^>]*\baction\s*=|<script\b[^>]*\bsrc\s*=|\b(?:data-url|href)\s*=|\bfetch\s*\(|\$\.ajax\s*\(|\blocation\.href\s*=/i.test(text);
const allowed = c => framework(c) && (
  mvc(c) && ['.ctor', 'View', 'Content', 'get_ViewData', 'get_ViewBag', 'get_HttpContext', 'get_Request', 'get_User'].includes(c.name) ||
  c.owner === 'System.Object' && c.name === '.ctor' ||
  c.owner === 'System.String' && !/System.Object|!\d|IEnumerable|IEnumerator/.test(c.signature || '') && ['Concat', 'Join', 'IsNullOrEmpty', 'IsNullOrWhiteSpace', 'Equals', 'op_Equality', 'op_Inequality', 'get_Length', 'ToUpperInvariant', 'ToLowerInvariant', 'Trim', 'Replace', 'Contains', 'StartsWith', 'EndsWith'].includes(c.name) ||
  /^System\.Collections\.Generic\.(?:List|KeyValuePair)`?\d*<(?:System\.(?:String|Int32|Int64|Boolean|Char)(?:,|>))+$/.test(c.owner) &&
    (c.name !== '.ctor' || !c.owner.startsWith('System.Collections.Generic.List') || /^System.Void\((?:System.Int32)?\)$/.test(c.signature || '')) &&
    ['.ctor', 'Add', 'get_Item', 'get_Count', 'Contains', 'ContainsKey', 'TryGetValue', 'GetEnumerator', 'get_Current', 'MoveNext'].includes(c.name) ||
  c.owner === 'System.Linq.Enumerable' && ['Empty', 'Range'].includes(c.name) ||
  /^System\.Runtime\.CompilerServices\.(?:AsyncTaskMethodBuilder|TaskAwaiter|ConfiguredTaskAwaitable)/.test(c.owner) &&
    ['Create', 'Start', 'get_Task', 'SetStateMachine', 'SetResult', 'SetException', 'AwaitUnsafeOnCompleted', 'get_IsCompleted', 'GetResult', 'GetAwaiter'].includes(c.name) ||
  /^System\.Threading\.Tasks\.Task(?:`\d+<.*>)?$/.test(c.owner) && ['FromResult', 'get_CompletedTask', 'GetAwaiter', 'ConfigureAwait'].includes(c.name) ||
  /^Microsoft\.AspNetCore\.Mvc\.View(?:Features\.ViewDataDictionary|Components\.(?:ContentViewComponentResult|ViewViewComponentResult))/.test(c.owner) &&
    ['.ctor', 'get_Item', 'set_Item', 'set_Content', 'set_ViewName', 'set_ViewData', 'get_Model', 'set_Model'].includes(c.name) ||
  c.owner === 'Microsoft.AspNetCore.Http.HttpContext' && ['get_User', 'get_Request'].includes(c.name) ||
  c.owner === 'Microsoft.AspNetCore.Http.HttpRequest' && ['get_Path', 'get_Method', 'get_Query', 'get_Headers', 'get_QueryString'].includes(c.name) ||
  c.owner === 'System.Security.Claims.ClaimsPrincipal' && ['get_Identity', 'IsInRole', 'FindFirst', 'HasClaim'].includes(c.name) ||
  c.owner === 'System.Security.Principal.IIdentity' && ['get_Name', 'get_IsAuthenticated', 'get_AuthenticationType'].includes(c.name)
);

export function classifyCompiledComponent(type, assembly) {
  const entries = type.methods.filter(m => m.publicAction && ['Invoke', 'InvokeAsync'].includes(m.name));
  const bodies = entries.map(m => m.il);
  // Constructor initializers can have effects too; never silently skip them.
  if (type.componentIl?.['.ctor']) bodies.push(type.componentIl['.ctor']);
  if (type.componentIl?.['.cctor']) bodies.push(type.componentIl['.cctor']);
  let unknown = !type.componentDiscoverable || entries.length !== 1 || !bodies.length || bodies.some(b => !b?.complete) || !type.componentIl?.['.ctor'] ||
    entries.some(m => m.returnType === 'void' || m.name === 'InvokeAsync' && !/^System\.Threading\.Tasks\.Task</.test(m.returnType || ''));
  const calls = bodies.flatMap(b => b?.calls || []), strings = bodies.flatMap(b => b?.strings || []);
  const effects = [], dependencies = type.constructorDependencies || [];
  let renders = false, needsView = false;
  for (const c of calls) {
    if (mvc(c) && ['View', 'Content'].includes(c.name)) { renders = true; needsView ||= c.name === 'View'; }
    // A named/dynamic view requires stack-value and selection proof beyond this bounded reader.
    if (mvc(c) && c.name === 'View' && c.signature?.includes('(System.String')) unknown = true;
    if (framework(c) && /^Microsoft\.AspNetCore\.Mvc\.ViewComponents\.(?:Content|View)ViewComponentResult$/.test(c.owner) && c.name === '.ctor') {
      renders = true; needsView ||= c.owner.endsWith('.ViewViewComponentResult');
    }
    if (framework(c) && c.owner === 'Microsoft.AspNetCore.Mvc.ViewComponents.ViewViewComponentResult' && c.name === 'set_ViewName') unknown = true;
    if (framework(c) && c.owner === 'System.Net.Http.HttpClient' && /^(?:Get|Post|Put|Delete|Send|Patch)/.test(c.name)) {
      effects.push({kind:'HTTP_CLIENT', owner:c.owner, method:c.name}); continue;
    }
    if (/^(?:Refit\.|Microsoft\.EntityFrameworkCore\.|(?:Microsoft|System)\.Data\.SqlClient\.|Dapper\.)/.test(c.owner)) {
      effects.push({kind:c.owner.startsWith('Refit.')?'REFIT':'REPOSITORY', owner:c.owner, method:c.name}); continue;
    }
    if (dependencies.includes(c.owner)) { effects.push({kind:'SERVICE', owner:c.owner, method:c.name}); continue; }
    if (!allowed(c)) unknown = true;
  }
  const name = type.attributes?.find(a => a.name === 'ViewComponent')?.named?.Name || type.name.replace(/ViewComponent$/, '');
  const razorTypes = new Set((assembly?.razorItems || []).filter(i => new RegExp('/Components/' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/Default\\.cshtml$', 'i').test(i.path || '')).map(i => i.type));
  const views = (assembly?.componentViews || []).filter(v => razorTypes.has(v.type) || v.type?.endsWith('_Components_' + name + '_Default'));
  if (needsView && views.length !== 1) unknown = true;
  for (const v of views) for (const body of Object.values(v.bodies || {})) {
    if (!body.complete) unknown = true;
    strings.push(...body.strings || []);
    for (const c of body.calls || []) {
      const write = framework(c) && /^(?:Microsoft\.AspNetCore\.Mvc\.Razor\.RazorPage(?:Base|`\d+<.*>)?)$/.test(c.owner) && ['WriteLiteral', '.ctor'].includes(c.name);
      if (!write && !allowed(c)) unknown = true;
    }
  }
  if (strings.some(effectLiteral)) effects.push({kind:'UNRESOLVED', code:'COMPILED_COMPONENT_VIEW_EFFECT_UNVERIFIED'});
  const local = renders && !unknown && effects.length === 0 && dependencies.length === 0;
  return { effect:local?'LOCAL_RENDER':effects.length?'EXTERNAL_OR_SERVICE':'UNKNOWN', confidence:local?.90:.65,
    code:local?'COMPILED_COMPONENT_PROVEN':'COMPILED_COMPONENT_EFFECT_UNKNOWN', effects, calls, strings, viewCount:views.length };
}

export function compiledComponentCandidates(types, name, project) {
  return types.filter(t => t.metadataOnly && t.compiledComponent && t.componentDiscoverable && !t.isAbstract &&
    !t.attributes?.some(a => a.name === 'NonViewComponent') &&
    (t.isViewComponent || t.attributes?.some(a => a.name === 'ViewComponent')) &&
    t.metadataProjects?.some(p => posix.dirname(p) === project || p === project) &&
    (t.attributes?.find(a => a.name === 'ViewComponent')?.named?.Name || t.name.replace(/ViewComponent$/, '')).toLowerCase() === name.toLowerCase());
}
