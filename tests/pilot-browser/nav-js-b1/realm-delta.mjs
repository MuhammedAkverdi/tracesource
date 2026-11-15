import { readFileSync,writeFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const out='.trace/nav-js-fix2';
async function prefix(file,marker,names) {
 const source=readFileSync(file,'utf8'),offset=source.indexOf(marker);
 assert.ok(offset>=0);
 return import('data:text/javascript;base64,'+Buffer.from(source.slice(0,offset)+'\nexport {'+names+'};').toString('base64'));
}
const click=await prefix('tests/pilot-browser/nav-js-b1/closure.mjs',"run('P01 baseline'",'run,rows,fixture,entry');
const select=await prefix('tests/pilot-browser/nav-js-b1/select.mjs',"check('P select primitive baseline'",'check,rows,fixture,armId,mac');
const coercion={valueOf(){throw Error('UNEXPECTED_COERCION');},toString(){throw Error('UNEXPECTED_COERCION');}};
for(const [label,value]of [['negative zero',-0],['Infinity',Infinity],['negative Infinity',-Infinity],
 ['boxed primitive',new String('1')],['coercion override',coercion],
 ['array-like',{0:'1',length:1}],['foreign boxed string',vm.runInNewContext("new String('1')")],
 ['foreign array',vm.runInNewContext("['1']")],['revoked Proxy',(()=>{const p=Proxy.revocable({},{});p.revoke();return p.proxy;})()]])
 select.check('N B2 value '+label,false,{value:()=>value});
select.check('N B2 own value getter installed after input throws',false,{},p=>Object.defineProperty(p.node,'value',{get(){throw Error('fixture');}}));
for(const [label,value]of [['foreign boxed number',vm.runInNewContext('new Number(1)')],['boxed string',new String('1')],
 ['coercion override',coercion],['array-like',{0:1,length:1}],['numeric string','1'],['maximum finite',Number.MAX_VALUE],['unsafe integer',Number.MAX_SAFE_INTEGER+1]])
 click.run('N B2 inventory '+label,false,null,{before:({Collection})=>Object.defineProperty(Collection.prototype,'length',{get:()=>value})});
click.run('N B2 inventory length getter throw',false,null,{before:({Collection})=>Object.defineProperty(Collection.prototype,'length',{get(){throw Error('fixture');}})});
select.check('N B2 selected foreign boxed boolean',false,{selected:()=>vm.runInNewContext('new Boolean(true)')});
select.check('N B2 index negative zero after input',false,{index:()=>-0});
select.check('N B2 index coercion override',false,{index:()=>coercion});
select.check('P B2 initial index negative zero',true,{index:n=>n===0?-0:n});
select.check('P B2 foreign primitive string',true,{value:()=>vm.runInNewContext("'1'")});
select.check('P B2 numeric-looking primitive string',true,{value:()=> '1'});
select.check('N B2 value Infinity changes prototype',false,{value:()=>Infinity});
for(const [label,value]of [['undefined',undefined],['null',null],['NaN',NaN],['Infinity',Infinity],['string one','1'],['boxed one',new Number(1)],['boolean',true],['negative zero',-0],['coercion override',coercion]])
 select.check('N B2 realm hidden iframe nodeType '+label,false,{before:({context})=>{
   const frame=new context.HTMLElement();frame.tag='iframe';
   Object.defineProperty(context.Node.prototype,'nodeType',{get(){return this===frame?value:this===context.document?9:1;},configurable:true});
   Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?frame:null;},configurable:true});
 }});
select.check('N B2 realm iframe native positive exclusion',false,{before:({context})=>{
 const frame=new context.HTMLElement();frame.tag='iframe';
 Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?frame:null;},configurable:true});
}});
for(const [label,value]of [['undefined',undefined],['null',null],['boxed iframe',new String('iframe')],['coercion override',coercion],['NaN',NaN],['foreign boxed iframe',vm.runInNewContext("new String('iframe')")]])
 select.check('N B2 realm hidden iframe localName '+label,false,{before:({context})=>{
 const frame=new context.HTMLElement();frame.tag='iframe';
 Object.defineProperty(context.Element.prototype,'localName',{get(){return this===frame?value:(this.tag??'button');},configurable:true});
 Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?frame:null;},configurable:true});
 }});
select.check('N B2 realm nodeType getter throw',false,{before:({context})=>{
 const frame=new context.HTMLElement();frame.tag='iframe';
 Object.defineProperty(context.Node.prototype,'nodeType',{get(){if(this===frame)throw Error('fixture');return this===context.document?9:1;},configurable:true});
 Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?frame:null;},configurable:true});
}});
for(const [label,value]of [['boxed false',new Boolean(false)],['undefined',undefined],['numeric zero',0],['foreign false',vm.runInNewContext('new Boolean(false)')]])
 select.check('N B2 template hasAttribute '+label,false,{before:({context})=>{
 const template=new context.HTMLTemplateElement();template.tag='template';
 context.Element.prototype.hasAttribute=function(){return value;};
 Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?template:null;},configurable:true});
 }});
for(const [label,value]of [['array-like',{length:0}],['Proxy length throws',new Proxy([],{get(t,key){if(key==='length')throw Error('fixture');return Reflect.get(t,key);}})],
 ['revoked array Proxy',(()=>{const p=Proxy.revocable([],{});p.revoke();return p.proxy;})()]])
 select.check('N B2 mutation records '+label,false,{before:({context})=>{context.MutationObserver.prototype.takeRecords=()=>value;}});
select.check('N B2 foreign document receiver',false,{before:({context,node})=>{
 const foreign=vm.runInNewContext('({})');
 Object.defineProperty(context.Node.prototype,'ownerDocument',{get(){return this===node?foreign:context.document;},configurable:true});
}});
for(const [label,value]of [['string zero','0'],['negative Infinity',-Infinity],['boxed zero',new Number(0)]])
 select.check('N B2 frameCount '+label,false,{before:({context})=>Object.defineProperty(context,'length',{get:()=>value,configurable:true})});
select.check('P B2 frameCount negative zero',true,{before:({context})=>Object.defineProperty(context,'length',{get:()=>-0,configurable:true})});
// A3: validate the entire traversal witness, including native null termination,
// all DOM categories, retained roots and lifetime persistence after a repair.
const invalidNodes=[['undefined',undefined],['false',false],['zero',0],['string','node'],
 ['symbol',Symbol('node')],['bigint',1n],['boxed',new Number(1)],['object',{}],
 ['Proxy',new Proxy({}, {})]];
for(const [label,value] of [['zero',0],['negative',-1],['unknown constant',13],['fraction',1.5],
 ['negative Infinity',-Infinity],['symbol',Symbol('type')],['bigint',1n],['object',{}]])
 select.check('N A3 nodeType '+label,false,{before:({context})=>{
  const child=new context.HTMLElement();child.tag='div';
  Object.defineProperty(context.Node.prototype,'nodeType',{get(){return this===child?value:this===context.document?9:1;},configurable:true});
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?child:null;},configurable:true});
 }});
for(const getter of ['firstChild','nextSibling']) for(const [label,value] of invalidNodes)
 select.check('N A3 '+getter+' '+label,false,{before:({context})=>{
  const child=new context.HTMLElement();child.tag='div';
  Object.defineProperty(context.Node.prototype,'nodeType',{get(){
   if(this!==context.document && !(this instanceof context.Node)) throw Error('node brand');
   return this===context.document?9:1;
  },configurable:true});
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?(getter==='firstChild'?value:child):null;},configurable:true});
  Object.defineProperty(context.Node.prototype,'nextSibling',{get(){return this===child && getter==='nextSibling'?value:null;},configurable:true});
 }});
for(const getter of ['firstChild','nextSibling','localName'])
 select.check('N A3 '+getter+' throw',false,{before:({context})=>{
  const child=new context.HTMLElement();child.tag='div';
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){if(getter==='firstChild')throw Error('fixture');return this===context.document?child:null;},configurable:true});
  if(getter!=='firstChild')Object.defineProperty(getter==='localName'?context.Element.prototype:context.Node.prototype,getter,{get(){if(this===child)throw Error('fixture');return getter==='localName'?(this.tag??'button'):null;},configurable:true});
 }});
for(const [label,value] of [['number',1],['boolean',true],['symbol',Symbol('tag')],['Proxy',new Proxy({}, {})]])
 select.check('N A3 localName '+label,false,{before:({context})=>{
  const child=new context.HTMLElement();child.tag='div';
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?child:null;},configurable:true});
  Object.defineProperty(context.Element.prototype,'localName',{get(){return this===child?value:(this.tag??'button');},configurable:true});
 }});
for(const type of [1,2,3,4,5,6,7,8,9,10,11,12])
 select.check('P A3 known DOM constant '+type,true,{before:({context})=>{
  const child=new context.HTMLElement();child.tag='div';
  Object.defineProperty(context.Node.prototype,'nodeType',{get(){return this===child?type:this===context.document?9:1;},configurable:true});
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?child:null;},configurable:true});
 }});
for(const source of ['shadowRoot','template content']) for(const [label,value] of [...invalidNodes,['null',null]]) {
 if(source==='shadowRoot' && value===null)continue;
 select.check('N A3 '+source+' '+label,false,{before:({context})=>{
  const child=new context.HTMLTemplateElement();child.tag=source==='shadowRoot'?'div':'template';child.attrs={};
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?child:null;},configurable:true});
  Object.defineProperty(source==='shadowRoot'?context.Element.prototype:context.HTMLTemplateElement.prototype,
   source==='shadowRoot'?'shadowRoot':'content',{get(){return this===child?value:null;},configurable:true});
 }});
}
for(const source of ['shadowRoot','template content'])
 select.check('P A3 '+source+' fragment',true,{before:({context})=>{
  const child=new context.HTMLTemplateElement(),fragment=new context.Node();child.tag=source==='shadowRoot'?'div':'template';child.attrs={};
  Object.defineProperty(context.Node.prototype,'nodeType',{get(){return this===fragment?11:this===context.document?9:1;},configurable:true});
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?child:null;},configurable:true});
  Object.defineProperty(source==='shadowRoot'?context.Element.prototype:context.HTMLTemplateElement.prototype,
   source==='shadowRoot'?'shadowRoot':'content',{get(){return this===child?fragment:null;},configurable:true});
 }});
for(const getter of ['contentWindow','contentDocument']) for(const mode of ['null','undefined','throw'])
 select.check('N A3 '+getter+' access '+mode,false,{before:({context,node})=>{
  class Frame extends context.HTMLElement {}
  Object.defineProperty(Frame.prototype,getter,{get(){if(mode==='throw')throw Error('fixture');return mode==='null'?null:undefined;},configurable:true});
  context.HTMLIFrameElement=Frame;node.fixtureFrame=new Frame();
 }},p=>{try{p.node.fixtureFrame[getter];}catch(_){}});
for(const getter of ['firstChild','nextSibling'])
 select.check('N A3 '+getter+' cycle',false,{before:({context})=>{
  const child=new context.HTMLElement();child.tag='div';
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document || (this===child && getter==='firstChild')?child:null;},configurable:true});
  Object.defineProperty(context.Node.prototype,'nextSibling',{get(){return this===child && getter==='nextSibling'?child:null;},configurable:true});
 }});
for(const mode of ['array length throws','record getter throws'])
 select.check('N A3 mutation callback '+mode,false,{before:({context,node})=>{
  const callbacks=[];
  context.MutationObserver=class { constructor(fn){callbacks.push(fn);} observe(){} takeRecords(){return [];} };
  node.fixtureCallbacks=callbacks;
 }},p=>{
  const records=mode==='array length throws'?new Proxy([],{get(t,key){if(key==='length')throw Error('fixture');return Reflect.get(t,key);}}):[{}];
  assert.doesNotThrow(()=>p.node.fixtureCallbacks.at(-1)(records));
 });
for(const stage of ['creation','input']) for(const mode of ['unknown type','getter throw']) {
 let broken=stage==='creation';
 const p=select.check('N A3 sticky '+stage+' '+mode,false,{before:({context})=>{
  const child=new context.HTMLElement();child.tag='div';
  Object.defineProperty(context.Node.prototype,'nodeType',{get(){if(this===child && broken){if(mode==='getter throw')throw Error('fixture');return undefined;}return this===context.document?9:1;},configurable:true});
  Object.defineProperty(context.Node.prototype,'firstChild',{get(){return this===context.document?child:null;},configurable:true});
 }},()=>{broken=true;});
 broken=false;
 assert.equal(JSON.parse(p.api.executionSnapshot(select.armId,select.mac('snapshot|'+select.armId))).selectProof.realmGap,true);
 p.api.executionDisarm(select.armId,select.mac('disarm|'+select.armId));
 const next='trace-arm-'+'d'.repeat(32),key='b'.repeat(64);
 p.api.executionStage(next,()=>{},()=>false);
 assert.match(p.api.executionArm(next,key,select.mac(`arm|${next}|${key}|1|change`),true,'change',select.mac(`select-realms|${next}|${key}`)),/^ACK/);
 assert.equal(JSON.parse(p.api.executionSnapshot(next,select.mac('snapshot|'+next))).selectProof.realmGap,true);
 assert.equal(JSON.parse(p.api.executionSnapshot(next,select.mac('snapshot|'+next))).selectProof.tainted,true);
}
const f04=select.rows.filter(r=>r.name.startsWith('N B2 realm hidden iframe'));
assert.equal(f04.length,15);
assert.ok(f04.every(r=>r.realmGap===true && !r.actualEntry));
assert.deepEqual(select.rows.filter(r=>r.name.startsWith('N A3 ') && (r.realmGap!==true || r.actualEntry)).map(r=>r.name),[]);
const rows=[...click.rows.map(r=>({...r,eventType:'click'})),...select.rows.map(r=>({...r,eventType:'change'}))];
const result={layer:'B2_A3_REALM_WITNESS_DELTA',tests:rows.length,negative:rows.filter(r=>!r.expectedEntry).length,
 passed:rows.filter(r=>r.passed).length,failed:rows.filter(r=>!r.passed).length,
 entryCounterexamples:rows.filter(r=>!r.expectedEntry&&r.actualEntry).length,rows};
writeFileSync(out+'/new-witness.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,rows:undefined}));
process.exitCode=result.failed?1:0;
