import vm from 'node:vm';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHmac,createHash} from 'node:crypto';
import {judgeTwinCase} from '../../../../tests/bank-twin/twin-metrics.mjs';
// Reuse only the existing fake DOM definitions, executing the unchanged witness.
// This is a model test, not a browser-native trust/default-action assertion.
const testSource=readFileSync('tests/pilot-browser/nav-causality.test.js','utf8');
const helpers=testSource.slice(testSource.indexOf("const CAP ="),testSource.indexOf('// FACT alan sırası:'));
const sandbox={vm,createHmac,URL,Buffer,grammarSource:readFileSync('pilot/browser/src/TraceBrowser/Trace/nav-causality.js','utf8'),
  witnessSource:readFileSync('pilot/browser/src/TraceBrowser/Trace/nav-witness.js','utf8')};
vm.createContext(sandbox);
vm.runInContext(helpers+`;globalThis.fixture={page,arm,clickAnchor,FakeAnchor,FakeEvent,FakeForm,FakeSubmitEvent,FakeButton,fieldOf,ARM_ID,ARM_KEY,DOC};`,sandbox);
const f=sandbox.fixture, results=[];
const record=(name,expected,actual)=>results.push({name,expected,actual,ok:JSON.stringify(expected)===JSON.stringify(actual)});
// Capture a second-realm/unhooked method before witness installation.
const originalPreventDefault=f.FakeEvent.prototype.preventDefault;
const p=f.page({deferred:true}); f.arm(p,f.ARM_ID,'LINK_NAV');
const anchor=new f.FakeAnchor('http://localhost:5000/target');
const event=new f.FakeEvent('click',{target:anchor,path:[anchor]});
p.document.dispatchEvent(event); originalPreventDefault.call(event); p._tasks.splice(0).forEach(fn=>fn());
record('late unhooked cancellation correction',true,p._messages.some(m=>m.includes('|CANCEL|')));
record('late unhooked cancellation browser state',true,event.defaultPrevented);
record('capture FACT remains provisional; CANCEL revokes it', '0', f.fieldOf(p,2));
const secondId='trace-arm-'+'e5'.repeat(16);
f.arm(p,secondId,'LINK_NAV'); f.clickAnchor(p,anchor);
const sequences=p._messages.filter(m=>m.includes('|'+secondId+'|')).map(m=>Number(m.split('|')[5]));
record('same-document second arm starts sequence 1',[1,2,3],sequences);
const q=f.page(); f.arm(q,f.ARM_ID,'LINK_NAV');
vm.runInContext(`Array.prototype.join=function(){return 'LINK_NAV|1|0|1|0|1|0|1|/forged|0|1|0|0|0|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-';}`,q);
f.clickAnchor(q,new f.FakeAnchor('http://localhost:5000/target'));
record('page Array.join cannot forge route','/target',f.fieldOf(q,8));
// Metric attacks with exact synthetic independently observed endpoint.
const corpus=JSON.parse(readFileSync('tests/bank-twin/corpus.json','utf8'));
const c=corpus.cases.find(c=>c.id==='BT-001');
const digest=createHash('sha256').update('/accounts/1').digest('hex');
const step=()=>({type:'click',status:'executed',trustedInputDispatched:true,clickObservationValid:true,observedTrustedClicks:1,infrastructure:[],post:true,
  expectedInteractionId:'test',captureId:'c'.repeat(32),requests:[{interactionId:'test',captureId:'c'.repeat(32),browserRequest:'1'.repeat(32),browserFrame:'2'.repeat(32),browserLoader:'3'.repeat(32),initiatorType:'other',redirect:false,method:'GET',path:'/accounts/1',pathId:digest,type:'Document',staticAsset:false}],trace:{expectedInteractionId:'test',captureId:'c'.repeat(32),observed:true,panelLiveInteraction:'CONFIRMED',
    execution:{runtimeHandlerExecution:'CONFIRMED',isSealed:true},navigationCausality:{interactionId:'test',documentGeneration:'doc:0',state:'CONFIRMED',facts:[{factId:'test:1',status:'NAVIGATION_CAUSALITY_CONFIRMED',method:'GET',pathId:digest}]},
    navigationCdp:{interactionId:'test',documentGeneration:'doc:0',state:'VERIFIED',verifications:[{factId:'test:1',status:'BROWSER_NAV_CDP_VERIFIED',browserRequest:'1'.repeat(32),browserFrame:'2'.repeat(32),browserLoader:'3'.repeat(32)}]}}});
for(const [name,mutate] of [
  ['canonical positive',s=>{}],
  ['diagnostic JS status',s=>s.trace.navigationCausality.facts[0].status='NAV_CAUSALITY_CONFIRMED'],
  ['unsealed root',s=>s.trace.execution.isSealed=false],
  ['missing native verification',s=>s.trace.navigationCdp.state='UNVERIFIED'],
  ['missing independent request',s=>s.requests=[]],
  ['XHR used as native Document oracle',s=>s.requests[0].type='XHR'],
  ['Fetch used as native Document oracle',s=>s.requests[0].type='Fetch'],
  ['no observed trusted click',s=>s.observedTrustedClicks=0],
  ['absent trusted-click oracle',s=>{s.clickObservationValid=false;s.observedTrustedClicks=null;}],
  ['mixed step origin',s=>{}]
]) {
  const s=step(); mutate(s);
  let steps=[s];
  if(name==='mixed step origin'){const other=step();s.requests=[];delete other.trace.navigationCausality;delete other.trace.navigationCdp;steps=[s,other];}
  const r=judgeTwinCase(c,steps);
  const expected=name==='canonical positive';
  record('metric '+name,expected,r.navigation.verified);
  results.at(-1).wrongConfirmed=r.wrongConfirmed;results.at(-1).contradictions=r.contradictions;
}
const output={kind:'MODEL_AND_METRIC_PROBES',candidate:'SOURCE_LINKED_FIXTURE',results,violations:results.filter(r=>!r.ok).length};
writeFileSync((process.env.TRACE_NAV_CORPUS_OUT ?? '.trace/nav-forms-a2') + '/history/probes.json',JSON.stringify(output,null,2)+'\n');
console.log(JSON.stringify({cases:results.length,violations:output.violations,failed:results.filter(r=>!r.ok).map(r=>({name:r.name,actual:r.actual,wrongConfirmed:r.wrongConfirmed}))}));

process.exitCode=output.violations?1:0;
