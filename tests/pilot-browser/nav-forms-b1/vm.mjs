import {writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {page,arm,submitForm,fieldOf,FakeForm,FakeButton,FakeSubmitEvent,ARM_ID,originalPreventDefault} from './vm-harness.mjs';
const grammar=createRequire(import.meta.url)('../../../pilot/browser/src/TraceBrowser/Trace/nav-causality.js');
const rows=[];
function decode(c){const f=i=>fieldOf(c,i),b=i=>f(i)==='1'?true:f(i)==='0'?false:null;return {kind:f(0),isTrusted:b(1),defaultPrevented:c._messages.some(m=>m.includes('|CANCEL|'))?true:b(2),witnessComplete:b(3),shadowClosed:b(4),isTopFrame:b(5),ambiguous:b(6),epochStable:b(7),streamGap:!f(0),form:{actionPath:f(14),actionSecure:f(14)!=='-',method:f(15),enctype:b(16)?'application/x-www-form-urlencoded':'multipart/form-data',target:b(17)?'_self':'_blank',crossOrigin:b(18),submitter:b(19)===true?{formTarget:null,sameForm:b(20),disabled:b(21),formMethod:f(22)==='-'?null:f(22),formEnctype:b(23)?null:'multipart/form-data',formAction:f(24)==='-'?null:f(24),formActionPath:f(24),formActionSecure:f(24)!=='-',formActionCrossOrigin:b(25)}:b(19)===false?null:undefined,implicitSubmitControlCount:Number(f(26))}};}
function run(name,expected,change=()=>{},attributes={},options={}){const c=page({deferred:true});arm(c,ARM_ID,'FORM_NATIVE');const form=new FakeForm('http://localhost:5000/target',{method:'get',elements:[{type:'submit',disabled:false}]});const button=new FakeButton(form,attributes);const ev=new FakeSubmitEvent({target:form,submitter:button,...options});change(c,form,button,ev);if(!c._messages.some(m=>m.includes('|FACT|')))submitForm(c,form,ev);c._tasks.splice(0).forEach(fn=>fn());const decision=grammar.decide(decode(c));const actual=decision.status===grammar.STATUS.CONFIRMED;rows.push({name,expectedConfirmed:expected,actualConfirmed:actual,status:decision.status,method:decision.method,path:decision.path,passed:expected===actual,wrongModelConfirmed:!expected&&actual});}
run('native GET',true);run('native POST',true,(_,f)=>f._method='post');
run('same-origin formaction',true,()=>{},{formaction:'/override'});
run('formmethod override',true,()=>{},{formmethod:'post'});
run('normal requestSubmit script',false,(_,f)=>f.requestSubmit());
run('normal submit script',false,(_,f)=>f.submit());
run('scripted after capture',false,(c,f,b,e)=>{submitForm(c,f,e);f.requestSubmit();});
run('preventDefault plus fetch-equivalent cancellation',false,(_,f,b,e)=>e.preventDefault());
run('borrowed preventDefault late checkpoint',false,(c,f,b,e)=>{submitForm(c,f,e);Reflect.apply(originalPreventDefault,e,[]);});
run('two form objects same submitter id',false,(c,f,b,e)=>{b._attrs.id='duplicate';submitForm(c,f,e);const g=new FakeForm('http://localhost:5000/target');submitForm(c,g,new FakeSubmitEvent({target:g,submitter:new FakeButton(g,{id:'duplicate'})}));});
run('submitter wrong actual form',false,(_,f,b)=>b._form=new FakeForm('http://localhost:5000/target'));
run('disabled submitter',false,()=>{},{disabled:true});
run('formtarget blank',false,()=>{},{formtarget:'_blank'});
run('formtarget iframe',false,()=>{},{formtarget:'named-frame'});
run('form target iframe',false,(_,f)=>f._target='named-frame');
run('cross-origin formaction',false,()=>{},{formaction:'http://invalid.example/target'});
run('multipart override',false,()=>{},{formenctype:'multipart/form-data'});
run('synthetic submit',false,()=>{},{},{trusted:false});
run('implicit Enter multiple controls no submitter',false,(_,f)=>f.elements.push({type:'submit'}),{},{submitter:null});
run('implicit missing control',false,(_,f)=>f.elements=[],{},{submitter:null});
run('implicit one control',true,()=>{},{},{submitter:null});
const c=page({deferred:true});arm(c,ARM_ID,'FORM_NATIVE');const f=new FakeForm('http://localhost:5000/target',{elements:[{type:'submit'}]});submitForm(c,f,new FakeSubmitEvent({target:f,submitter:new FakeButton(f)}));const first=c._messages.length;arm(c,'trace-arm-'+ 'e5'.repeat(16),'FORM_NATIVE');c._tasks.splice(0).forEach(fn=>fn());submitForm(c,f,new FakeSubmitEvent({target:f,submitter:new FakeButton(f)}));rows.push({name:'same-document sequential arm starts seq 1',passed:c._messages[first].split('|')[5]==='1',expectedConfirmed:null});
const summary={candidate:'SOURCE_LINKED_FIXTURE',layer:'VM_ONLY',cases:rows.length,negative:rows.filter(r=>r.expectedConfirmed===false).length,passed:rows.filter(r=>r.passed).length,wrongModelConfirmed:rows.filter(r=>r.wrongModelConfirmed).length,rows};writeFileSync((process.env.TRACE_NAV_CORPUS_OUT ?? '.trace/nav-forms-a2') + '/vm.json',JSON.stringify(summary,null,2)+'\n');console.log(JSON.stringify({...summary,rows:undefined}));process.exitCode=rows.every(r=>r.passed)?0:1;
