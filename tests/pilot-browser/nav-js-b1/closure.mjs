import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
// Reuse only deterministic DOM scaffolding, independently define expectations.
let scaffold = readFileSync('tests/pilot-browser/nav-js/witness.test.mjs', 'utf8').split("test('exact inline model:")[0];
// Model the native WebIDL receiver brand as well as its primitive result.
scaffold = scaffold.replace('class Collection { constructor(nodes)', 'class Collection { #brand = true; constructor(nodes)')
  .replace('get length() { return this.nodes.length; }', "get length() { if (!this.#brand) throw new TypeError('collection brand'); return this.nodes.length; }");
scaffold = scaffold.replace("new URL('../../../pilot/browser/src/TraceBrowser/Trace/event-registry.js', import.meta.url)", JSON.stringify(resolve('pilot/browser/src/TraceBrowser/Trace/event-registry.js')));
scaffold = scaffold.replace('function fixture() {', 'function fixture(options = {}) {');
scaffold = scaffold.replace('return [this.node, document, context];', "return [this.node, document, vm.runInContext('window',context)];");
scaffold = scaffold.replace('[context, document, node]', "[vm.runInContext('window',context), document, node]");
scaffold = scaffold.replace('vm.createContext(context);', 'options.before?.({ context, E, Target, Node, Element, Html, Collection, Document, Location, node, location }); vm.createContext(context);');
scaffold = scaffold.replace('return { api, node, location, context, messages, prepare, dispatch };', 'return { api, node, location, context, messages, prepare, dispatch, E, Html, Collection };');
const { fixture, entry } = await import('data:text/javascript;base64,' + Buffer.from(scaffold + '\nexport { fixture, entry };').toString('base64'));
const rows = [];
function run(name, expected, change, options = {}) {
  let actual = false, error = null, messages=[];
  try {
    const p = fixture(options), plans = p.prepare();
    if (plans?.length) {
      const token = plans[0].token;
      change?.(p, token);
      if (!options.manual) p.dispatch(() => entry(p, token));
      actual = p.messages.some(s => s.startsWith('TRACENJ1|') && s.includes('|ENTRY|'));
      messages=p.messages.filter(s=>s.startsWith('TRACEX1|')||s.startsWith('TRACENJ1|')).map(s=>({kind:s.startsWith('TRACEX1|')?'a2':'js',payload:s.split('|').slice(6).join('|')}));
    }
  } catch(e) { error = e.name; }
  rows.push({ name, expectedEntry: expected, actualEntry: actual, passed: actual === expected, error, messages });
}
run('P01 baseline', true);
run('P02 prototype decoration leaves own native descriptors intact', true, p => { Object.getPrototypeOf(p.location).fixture = 1; });
run('N01 synthetic click', false, (p,t) => p.dispatch(() => entry(p,t),false), {manual:true});
run('N02 Promise entry after dispatch', false, (p,t) => { p.dispatch(); p.api.executionSeal('trace-arm-'+'a'.repeat(32), 'bad'); }, {manual:true});
run('N03 other realm receiver', false, (p,t) => p.dispatch(() => entry(p,t,{receiver:()=>({})})), {manual:true});
run('N04 Proxy receiver', false, (p,t) => p.dispatch(() => entry(p,t,{receiver:()=>new Proxy(p.location,{})})), {manual:true});
run('N05 changed setAttribute source', false, p => p.node.attrs.onclick="location.href='/other'");
run('N06 changed function object', false, p => p.node.handler=function onclick(){});
run('N07 shadowed onclick', false, p => Object.defineProperty(p.node,'onclick',{value:p.node.handler}));
run('N08 patched onclick getter', false, p => Object.defineProperty(p.Html.prototype,'onclick',{get:()=>p.node.handler}));
run('N09 patched Window.event getter', false, p => Object.defineProperty(p.context,'event',{get:()=>null}));
run('N10 prototype identity changed', false, p => Object.setPrototypeOf(p.location,{}));
run('N11 select synthetic change with click plan', false, (p,t) => { p.node.attrs.onclick="location.href='/target?type='+this.value"; p.dispatch(()=>entry(p,t),false); }, {manual:true});
for (const [label, value] of [['undefined',undefined],['null',null],['number',1],['string','true'],['object',{}]]) {
  run('N trust '+label,false,null,{before:({E})=>Object.defineProperty(E.prototype,'isTrusted',{get:()=>value})});
}
for (const [label,value] of [['undefined',undefined],['null',null],['boolean',false],['object',{}],['number',1]])
  run('N code '+label,false,p=>p.node.attrs.onclick=value);
for (const [label,value] of [['string','1'],['boxed',new Number(1)],['boolean',true],['fraction',0.5],['undefined',undefined],['NaN',NaN],['negative',-1]])
  run('N collection length '+label,false,null,{before:({Collection})=>Object.defineProperty(Collection.prototype,'length',{get:()=>value})});
for (const kind of ['Promise','timer']) {
  const p=fixture(), token=p.prepare()[0].token;
  p.dispatch();
  await (kind==='Promise'?Promise.resolve():new Promise(r=>setTimeout(r,0)));
  entry(p,token);
  const actual=p.messages.some(s=>s.startsWith('TRACENJ1|'));
  rows.push({name:'N delayed '+kind,expectedEntry:false,actualEntry:actual,passed:!actual});
}
for (const reuse of [false,true]) {
  const p=fixture(),token=p.prepare()[0].token,e=p.dispatch(()=>entry(p,token));
  p.dispatch(null,true,reuse?e:null);
  const cancel=p.messages.some(s=>s.endsWith('|2|CANCEL'));
  rows.push({name:'N second interaction reuse='+reuse,expectedCancel:true,actualCancel:cancel,passed:cancel});
}
const result={layer:'PRODUCTION_CLOSURE_MODEL',tests:rows.length,passed:rows.filter(r=>r.passed).length,failed:rows.filter(r=>!r.passed).length,entryCounterexamples:rows.filter(r=>r.expectedEntry===false&&r.actualEntry).length,rows};
writeFileSync('.trace/nav-js-fix/closure-results.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,rows:undefined}));
process.exitCode = result.failed ? 1 : 0;
