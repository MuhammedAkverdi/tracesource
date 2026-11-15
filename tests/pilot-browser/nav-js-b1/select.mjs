import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
let scaffold = readFileSync('tests/pilot-browser/nav-js/witness.test.mjs','utf8').split("test('exact inline model:")[0];
scaffold = scaffold.replace('class Collection { constructor(nodes)', 'class Collection { #brand = true; constructor(nodes)')
  .replace('get length() { return this.nodes.length; }', "get length() { if (!this.#brand) throw new TypeError('collection brand'); return this.nodes.length; }");
scaffold=scaffold.replace("new URL('../../../pilot/browser/src/TraceBrowser/Trace/event-registry.js', import.meta.url)",JSON.stringify(resolve('pilot/browser/src/TraceBrowser/Trace/event-registry.js')));
scaffold=scaffold.replace('function fixture() {','function fixture(options = {}) {');
scaffold=scaffold.replace('return [this.node, document, context];',"return [this.node, document, vm.runInContext('window',context)];");
scaffold=scaffold.replace('[context, document, node]',"[vm.runInContext('window',context), document, node]");
scaffold=scaffold.replace("get localName() { return 'button'; }","get localName() { return this.tag ?? 'button'; }");
scaffold=scaffold.replace('get onchange() { return null; }','get onchange() { return this.changeHandler; }');
scaffold=scaffold.replace('vm.createContext(context);', `
  class Option extends Html {
    #brand = true;
    constructor(selected) { super(); this.tag='option'; this.s=selected; }
    get selected() { if (!this.#brand) throw new TypeError('option brand'); return options.selected ? options.selected(this.s) : this.s; } set selected(v) { this.s=v; }
    get defaultSelected() { return false; } set defaultSelected(v) {}
  }
  class Select extends Html {
    get value() { return options.value ? options.value(this.idx) : String(this.idx); } set value(v) { this.idx=Number(v); }
    get selectedIndex() { return options.index ? options.index(this.idx) : this.idx; } set selectedIndex(v) { this.idx=v; }
    get options() { return this.opts; }
  }
  class Form extends Html { reset() {} }
  class Template extends Html { get content() { return null; } }
  class Observer { constructor(fn) {} observe() {} takeRecords() { return []; } }
  for(const holder of [Node.prototype,Document.prototype]) {
    Object.defineProperty(holder,'firstChild',{get:()=>null,configurable:true});
    Object.defineProperty(holder,'nextSibling',{get:()=>null,configurable:true});
    Object.defineProperty(holder,'nodeType',{get:function(){return this===document?9:1},configurable:true});
  }
  Object.defineProperty(Element.prototype,'shadowRoot',{get:()=>null,configurable:true});
  Element.prototype.attachShadow=function(){return null};
  Object.defineProperty(Document.prototype,'domain',{get:()=> 'localhost',set:()=>{},configurable:true});
  Object.defineProperty(E.prototype,'button',{get:()=>0,configurable:true});
  Object.defineProperty(E.prototype,'key',{get:()=> 'ArrowDown',configurable:true});
  context.HTMLSelectElement=Select; context.HTMLOptionElement=Option; context.HTMLFormElement=Form;
  context.HTMLTemplateElement=Template; context.MutationObserver=Observer; context.KeyboardEvent=E; context.MouseEvent=E;
  Object.defineProperty(context,'length',{get:()=>0,configurable:true});
  Object.defineProperty(context,'opener',{get:()=>null,configurable:true});
  context.open=function(){};
  Object.setPrototypeOf(node,Select.prototype); node.tag='select'; node.idx=0; node.opts=new Collection([new Option(true),new Option(false)]);
  node.attrs={onchange:"location.href='/target?type='+this.value"};
  options.before?.({context,node,Select,Option,Collection});
  vm.createContext(context);
`);
scaffold=scaffold.replace(`node.handler = vm.runInContext("(function onclick(event) {\\nlocation.href='/target'\\n})", context);`, `node.changeHandler = vm.runInContext("(function onchange(event) {\\nlocation.href='/target?type='+this.value\\n})",context);`);
scaffold=scaffold.replaceAll('|1|click','|1|change').replace("true, 'click'","true, 'change'");
scaffold=scaffold.replace("true, 'change'), /^ACK/", "true, 'change', mac(`select-realms|${armId}|${key}`)), /^ACK/");
scaffold=scaffold.replace('reused = null) => {','reused = null, type = \'change\') => {').replace("new E('click', node, trusted)","new E(type, node, trusted)").replace("target.listeners.get('click')","target.listeners.get(type)");
scaffold=scaffold.replace('if (call) call();','if (call) call();\n    event.current=context; event.phase=3; for(const {fn,capture} of [...(context.listeners.get(type)??[])]) if(!capture) fn.call(context,event);');
scaffold=scaffold.replace('return { api, node, location, context, messages, prepare, dispatch };',"return { api, node, location, context, messages, prepare, dispatch, Select, window:vm.runInContext('window',context) };");
const { fixture, armId, mac }=await import('data:text/javascript;base64,'+Buffer.from(scaffold+'\nexport {fixture,armId,mac};').toString('base64'));
const rows=[];
function check(name,expected,options={},change=null,trusted=true) {
  let p, error=null, entry=false;
  try {
    p=fixture(options);const plans=p.prepare();
    const plan=plans?.find(x=>x.type==='change');
    if(!plan) throw Error('NO_PLAN');
    p.dispatch(null,true,null,'keydown');
    p.node.idx=1;p.node.opts.nodes[0].s=false;p.node.opts.nodes[1].s=true;
    p.dispatch(null,true,null,'input');
    change?.(p);
    p.dispatch(()=>p.api.navJsEnter(armId,plan.token,mac(`navjs-enter|${armId}|${plan.token}|href|/target`),'href','/target',()=>p.location,()=>p.node,()=>p.window),trusted);
    entry=p.messages.some(s=>s.startsWith('TRACENJ1|')&&s.includes('|ENTRY|'));
  } catch(e){error=e.message==='NO_PLAN'?e.message:e.name;}
  // Store only protocol payloads. Private headers and source/value never persist.
  const messages=(p?.messages??[]).filter(s=>s.startsWith('TRACEX1|')||s.startsWith('TRACENJ1|')).map(s=>({kind:s.startsWith('TRACEX1|')?'a2':'js',payload:s.split('|').slice(6).join('|')}));
  const realmGap=p ? JSON.parse(p.api.executionSnapshot(armId,mac('snapshot|'+armId))).selectProof.realmGap : null;
  rows.push({name,expectedEntry:expected,actualEntry:entry,passed:expected===entry,error,messages,realmGap});
  return p;
}
check('P select primitive baseline',true);
check('N synthetic select',false,{},null,false);
check('N own value getter',false,{},p=>Object.defineProperty(p.node,'value',{get:()=> 'fixture'}));
check('N patched value prototype',false,{},p=>Object.defineProperty(p.Select.prototype,'value',{get:()=> 'fixture',set:()=>{}}));
for(const [label,value] of [['undefined',undefined],['null',null],['number',0],['string','false'],['object',{}]])
  check('N selected boolean '+label,false,{selected:()=>value});
for(const [label,index] of [['undefined',()=>undefined],['null',()=>null],['string',n=>String(n)],['boxed',n=>new Number(n)],['fraction',n=>n+0.5]])
  check('N selectedIndex '+label,false,{index});
for(const [label,value] of [['undefined',undefined],['null',null],['number',1],['object',{}]])
  check('N value '+label,false,{value:()=>value});
const result={layer:'PRODUCTION_SELECT_CLOSURE_MODEL',tests:rows.length,passed:rows.filter(r=>r.passed).length,failed:rows.filter(r=>!r.passed).length,entryCounterexamples:rows.filter(r=>r.expectedEntry===false&&r.actualEntry).length,rows};
writeFileSync('.trace/nav-js-fix/select-results.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,rows:undefined}));
process.exitCode = result.failed ? 1 : 0;
