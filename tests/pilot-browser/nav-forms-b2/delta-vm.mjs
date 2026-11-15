import {readFileSync,writeFileSync} from 'node:fs';
import vm from 'node:vm';
// Fresh prototype inventory per case; edits affect the synthetic fixture only.
let src=readFileSync('tests/pilot-browser/nav-forms-b1/vm-harness.mjs','utf8').replace('function page({ deferred = false } = {})','function page({ deferred = false, before } = {})').replace('vm.createContext(context);','if(before) before(context); vm.createContext(context);');
const rows=[];
async function test(name,expectedConfirmed,{before,change,attrs={},method='get',path='/target',count=1}={}){
 const h=await import('data:text/javascript;base64,'+Buffer.from(src+'\n// '+name).toString('base64'));
 const c=h.page({deferred:true,before});h.arm(c,h.ARM_ID,'FORM_NATIVE');
 const form=new h.FakeForm('http://localhost:5000'+path,{method,elements:[{type:'submit',disabled:false}]});
 const button=new h.FakeButton(form,attrs);const event=new h.FakeSubmitEvent({target:form,submitter:button});
 let error=null;try{change?.(c,form,button,event);h.submitForm(c,form,event);c._tasks.splice(0).forEach(fn=>fn());}catch(e){error=e.constructor.name;}
 const messages=c._messages.map(m=>m.split('|').slice(6).join('|'));
 rows.push({name,expectedConfirmed,messages,error,method:attrs.formmethod?.toUpperCase()??method.toUpperCase(),path:attrs.formaction??path});
}
const getter=(type,key,get)=>c=>Object.defineProperty(c[type].prototype,key,{configurable:true,get});
await test('D01 prevented getter throws',false,{before:getter('Event','defaultPrevented',()=>{throw new Error('fixture')})});
await test('D02 prevented getter undefined',false,{before:getter('Event','defaultPrevented',()=>undefined)});
await test('D03 prevented getter null',false,{before:getter('Event','defaultPrevented',()=>null)});
await test('D04 boolean value object',false,{before:getter('Event','defaultPrevented',()=>new Boolean(false))});
await test('D05 disabled getter throws',false,{before:getter('HTMLButtonElement','disabled',()=>{throw new Error('fixture')})});
await test('D06 disabled getter deleted before install',false,{before:c=>delete c.HTMLButtonElement.prototype.disabled});
await test('D07 submitter getter deleted before install',false,{before:c=>delete c.SubmitEvent.prototype.submitter});
await test('D08 submitter getter undefined',false,{before:getter('SubmitEvent','submitter',()=>undefined)});
await test('D09 submitter getter null multiple controls',false,{before:getter('SubmitEvent','submitter',()=>null),change:(_,f)=>f.elements.push({type:'submit',disabled:false})});
await test('D10 Proxy submitter throws reads',false,{change:(_,f,b,e)=>e._submitter=new Proxy(b,{get(){throw new Error('fixture')}})});
await test('D11 Proxy boolean object',false,{before:getter('HTMLButtonElement','disabled',()=>new Proxy({},{get(){throw new Error('fixture')}}))});
await test('D12 foreign realm fake submitter',false,{change:(_,f,b,e)=>e._submitter=vm.runInNewContext('({localName:"button",disabled:false})')});
await test('D13 disabled getter null',false,{before:getter('HTMLButtonElement','disabled',()=>null)});
await test('D14 disabled getter undefined',false,{before:getter('HTMLButtonElement','disabled',()=>undefined)});
await test('D15 implicit control disabled undefined',false,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'submit'}]}});
await test('D16 implicit control disabled null',false,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'submit',disabled:null}]}});
await test('D17 implicit control disabled getter throws',false,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'submit',get disabled(){throw new Error('fixture')}}]}});
await test('D18 form target getter deleted',false,{before:c=>delete c.HTMLFormElement.prototype.target});
for(const [id,value] of [['D21 implicit disabled object',{}],['D22 implicit disabled Proxy',new Proxy({},{})],['D23 implicit disabled string','false'],['D24 implicit disabled number',0],['D25 implicit disabled foreign Boolean',vm.runInNewContext('new Boolean(false)')]])
 await test(id,false,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'submit',disabled:value}]}});
await test('D26 implicit disabled true',false,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'submit',disabled:true}]}});
await test('P01 native GET',true);
await test('P02 native POST',true,{method:'post'});
await test('P03 same origin method/action override',true,{attrs:{formmethod:'post',formaction:'/override'}});
await test('P04 explicit self target',true,{attrs:{formtarget:'_self'}});
await test('P05 null submitter single control',true,{change:(_,f,b,e)=>e._submitter=null});
await test('P06 prototype deletion after capture',true,{change:c=>delete c.HTMLButtonElement.prototype.disabled});
for(const [id,path] of [['BT2-020','/accounts/1/settings'],['BT2-024','/cards/1/limit'],['BT2-025','/cards/1/freeze'],['BT2-026','/transfers/create'],['BT2-027','/transfers/quick']])
 await test('K6 '+id+' POST source-shaped replay',true,{method:'post',path});
await test('K6 BT2-040 GET implicit source-shaped replay',true,{path:'/transactions',change:(_,f,b,e)=>e._submitter=null});
const positive=rows.find(r=>r.name.startsWith('P01'));
rows.push({...positive,name:'D19 FACT before BEGIN',expectedConfirmed:false,messages:[positive.messages[1],positive.messages[0],positive.messages[2]]});
rows.push({...positive,name:'D20 END before FACT',expectedConfirmed:false,messages:[positive.messages[0],positive.messages[2],positive.messages[1]]});
rows.push({...positive,name:'D27 BEGIN LINK versus FACT FORM',expectedConfirmed:false,messages:positive.messages.map((m,i)=>i===0?m.replace('FORM_NATIVE','LINK_NAV'):m)});
rows.push({...positive,name:'D28 BEGIN FORM versus FACT LINK',expectedConfirmed:false,messages:positive.messages.map((m,i)=>i===1?m.replace('FORM_NATIVE','LINK_NAV'):m)});
rows.push({...positive,name:'D29 CANCEL kind conflict',expectedConfirmed:false,messages:[...positive.messages,'CANCEL|LINK_NAV']});
rows.push({...positive,name:'D30 CANCEL before FACT',expectedConfirmed:false,messages:[positive.messages[0],'CANCEL|FORM_NATIVE',positive.messages[1],positive.messages[2]]});
writeFileSync('.trace/nav-forms-a3/witness-cases.json',JSON.stringify(rows,null,2)+'\n');
console.log(JSON.stringify({cases:rows.length,negative:rows.filter(r=>!r.expectedConfirmed).length,positive:rows.filter(r=>r.expectedConfirmed).length}));
// Supplemental A3 cases are separate: the historical 42-case contract stays exact.
rows.length=0;
for(const [id,value] of [['array',[]],['function',()=>false],['bigint',0n],['symbol',Symbol('fixture')],['NaN',NaN]])
 await test('E implicit disabled '+id,false,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'submit',disabled:value}]}});
for(const [id,value] of [['undefined',undefined],['null',null],['object',{}],['number',0],['boolean',false],['String object',new String('submit')]])
 await test('E implicit type '+id,false,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'submit',disabled:false},{type:value,disabled:false}]}});
await test('E implicit type getter throws',false,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{get type(){throw new Error('fixture')},disabled:false}]}});
await test('E implicit form elements accessor absent',false,{before:c=>delete c.HTMLFormElement.prototype.elements,change:(_,f,b,e)=>e._submitter=null});
await test('E implicit control type accessor absent',false,{before:c=>delete c.HTMLInputElement.prototype.type,change:(_,f,b,e)=>e._submitter=null});
await test('E implicit control disabled accessor absent',false,{before:c=>delete c.HTMLInputElement.prototype.disabled,change:(_,f,b,e)=>e._submitter=null});
await test('E implicit collection length accessor absent',false,{before:c=>delete c.HTMLCollection.prototype.length,change:(_,f,b,e)=>e._submitter=null});
await test('E implicit collection item absent',false,{before:c=>delete c.HTMLCollection.prototype.item,change:(_,f,b,e)=>e._submitter=null});
await test('E implicit disabled captured getter throws',false,{before:getter('HTMLInputElement','disabled',()=>{throw new Error('fixture')}),change:(_,f,b,e)=>e._submitter=null});
for(const [id,value] of [['undefined',undefined],['null',null],['string','1'],['object',{}],['negative',-1],['fraction',1.5],['oversized',10001],['infinite',Infinity]])
 await test('E implicit collection length '+id,false,{before:getter('HTMLCollection','length',()=>value),change:(_,f,b,e)=>e._submitter=null});
await test('E implicit collection length changes',false,{before:c=>{let n=0;Object.defineProperty(c.HTMLCollection.prototype,'length',{configurable:true,get:()=>++n})},change:(_,f,b,e)=>e._submitter=null});
await test('E implicit missing collection entry',false,{before:c=>c.HTMLCollection.prototype.item=()=>null,change:(_,f,b,e)=>e._submitter=null});
await test('E implicit collection entry Proxy',false,{before:c=>c.HTMLCollection.prototype.item=()=>new Proxy({},{get(){throw new Error('fixture')}}),change:(_,f,b,e)=>e._submitter=null});
await test('E implicit unknown control tag',false,{before:getter('Element','localName',function(){return this._tag==='input'?'unknown':this._tag}),change:(_,f,b,e)=>e._submitter=null});
await test('E implicit native disabled true own shadow false',false,{change:(c,f,b,e)=>{e._submitter=null;const control=new c.HTMLInputElement({type:'submit',disabled:true});Object.defineProperty(control,'disabled',{value:false});f.elements=[control]}});
await test('E implicit own elements shadow ignored',true,{change:(c,f,b,e)=>{e._submitter=null;Object.defineProperty(f,'elements',{value:[]})}});
await test('E implicit captured control getters survive deletion',true,{change:(c,f,b,e)=>{e._submitter=null;delete c.HTMLInputElement.prototype.type;delete c.HTMLInputElement.prototype.disabled}});
await test('E implicit native enabled despite own disabled shadow',true,{change:(c,f,b,e)=>{e._submitter=null;const control=new c.HTMLInputElement({type:'submit',disabled:false});Object.defineProperty(control,'disabled',{value:true});f.elements=[control]}});
await test('E implicit one enabled plus known disabled',true,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'submit',disabled:false},{type:'submit',disabled:true}]}});
await test('E implicit irrelevant text disabled unknown',true,{change:(_,f,b,e)=>{e._submitter=null;f.elements=[{type:'text'},{type:'submit',disabled:false}]}});
await test('E form method getter absent',false,{before:c=>delete c.HTMLFormElement.prototype.method});
await test('E form method getter object',false,{before:getter('HTMLFormElement','method',()=>({toString:()=> 'GET'}))});
await test('E form action getter absent',false,{before:c=>delete c.HTMLFormElement.prototype.action});
await test('E submitter boolean false',false,{before:getter('SubmitEvent','submitter',()=>false)});
await test('E late prevented getter unknown',false,{before:c=>{let n=0;Object.defineProperty(c.Event.prototype,'defaultPrevented',{configurable:true,get:()=>++n===1?false:undefined})}});
await test('E late prevented getter throws',false,{before:c=>{let n=0;Object.defineProperty(c.Event.prototype,'defaultPrevented',{configurable:true,get:()=>{if(++n>1)throw new Error('fixture');return false}})}});
const modify=(source,name,index,value)=>({...source,name,expectedConfirmed:false,messages:source.messages.map(m=>{
 if(!m.startsWith('FACT|'))return m;const parts=m.split('|');parts[index+1]=value;return parts.join('|');})});
for(const index of [1,2,3,4,5,6,7,16,17,18,19,20,21,23,25])
 for(const token of ['false','true','2','0.0','{}','False'])rows.push(modify(positive,`H bool ${index} token ${token}`,index,token));
const implicit=JSON.parse(readFileSync('.trace/nav-forms-a3/witness-cases.json')).find(r=>r.name.startsWith('P05'));
for(const token of ['-','','null','undefined','true','false','{}','+1',' 1','1 ','1.0','1e0','-1','0','2','10001'])
 rows.push(modify(implicit,`H implicit count token ${token}`,26,token));
writeFileSync('.trace/nav-forms-a3/extra-witness-cases.json',JSON.stringify(rows,null,2)+'\n');
console.log(JSON.stringify({extraCases:rows.length,negative:rows.filter(r=>!r.expectedConfirmed).length,positive:rows.filter(r=>r.expectedConfirmed).length}));
