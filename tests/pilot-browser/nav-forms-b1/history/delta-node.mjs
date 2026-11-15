import vm from 'node:vm';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHmac,createHash} from 'node:crypto';
import {judgeTwinCase} from '../../../../tests/bank-twin/twin-metrics.mjs';
const source=readFileSync('tests/pilot-browser/nav-causality.test.js','utf8');
const helpers=source.slice(source.indexOf('const CAP ='),source.indexOf('// FACT alan sırası:'));
const results=[];
function record(name,expected,actual,detail){results.push({name,expected,actual,ok:JSON.stringify(expected)===JSON.stringify(actual),...detail});}
function fixture(change=s=>s){const box={vm,createHmac,URL,Buffer,grammarSource:readFileSync('pilot/browser/src/TraceBrowser/Trace/nav-causality.js','utf8'),witnessSource:readFileSync('pilot/browser/src/TraceBrowser/Trace/nav-witness.js','utf8')};vm.createContext(box);vm.runInContext(change(helpers)+`;globalThis.fixture={page,arm,clickAnchor,FakeAnchor,FakeEvent,fieldOf,ARM_ID,ARM_KEY,DOC};`,box);return box.fixture;}
{
  const f=fixture();const p=f.page({deferred:true});const a=new f.FakeAnchor('http://localhost:5000/target');
  const original=f.FakeEvent.prototype.preventDefault;f.arm(p,f.ARM_ID,'LINK_NAV');
  const event=new f.FakeEvent('click',{target:a,path:[a]});p.document.dispatchEvent(event);original.call(event);
  const newId='trace-arm-'+'a4'.repeat(16);f.arm(p,newId,'LINK_NAV');p._tasks.splice(0).forEach(fn=>fn());f.clickAnchor(p,a);
  record('N01 old cancellation checkpoint cannot revoke new arm',false,p._messages.some(x=>x.includes('|'+newId+'|')&&x.includes('|CANCEL|')));
  record('N02 new arm owns sequence after pending checkpoint',[1,2,3],p._messages.filter(x=>x.includes('|'+newId+'|')).map(x=>Number(x.split('|')[5])));
  const bad=f.arm(p,'trace-arm-'+'b5'.repeat(16),'LINK_NAV',{auth:'0'.repeat(64)});
  record('N03 invalid authenticated arm not acknowledged',true,!bad||!bad.startsWith('ACK|'));
}
{
  const f=fixture(s=>s.replace("document.readyState = 'loading';","document.readyState = 'complete';"));const p=f.page();f.arm(p,f.ARM_ID,'LINK_NAV');f.clickAnchor(p,new f.FakeAnchor('http://localhost:5000/target'));
  record('N04 late intrinsic capture cannot claim document-start completeness','0',f.fieldOf(p,3));
}
{
  const f=fixture();const p=f.page();p.top={};f.arm(p,f.ARM_ID,'LINK_NAV');f.clickAnchor(p,new f.FakeAnchor('http://localhost:5000/target'));
  record('N05 iframe realm cannot claim top-frame','0',f.fieldOf(p,5));
}
{
  const f=fixture();const p=f.page();f.arm(p,f.ARM_ID,'LINK_NAV');
  vm.runInContext("Array.prototype.join=()=>'/forged';String.prototype.toUpperCase=()=> 'POST';String.prototype.toLowerCase=()=> '_self';String.prototype.split=()=>['','forged'];Number.isFinite=()=>true;Math.floor=()=>0;queueMicrotask=()=>{};",p);
  f.clickAnchor(p,new f.FakeAnchor('http://localhost:5000/target'),{trusted:false});
  record('N06 tampered intrinsics cannot make synthetic event trusted','0',f.fieldOf(p,1));
}
{
  const f=fixture();const original=f.FakeEvent.prototype.preventDefault;const p=f.page({deferred:true});f.arm(p,f.ARM_ID,'LINK_NAV');
  const a=new f.FakeAnchor('http://localhost:5000/target');const e=new f.FakeEvent('click',{target:a,path:[a]});p.document.dispatchEvent(e);
  p._tasks.splice(0).forEach(fn=>fn());original.call(e);
  record('N07 checkpoint before borrowed cancellation remains provisional',false,p._messages.some(x=>x.includes('|CANCEL|')),{scope:'MODEL_OBSERVED_BLINDNESS; requires BindBrowser, not final proof'});
}
const c=JSON.parse(readFileSync('tests/bank-twin/corpus.json')).cases.find(c=>c.id==='BT-001');
const digest=createHash('sha256').update('/accounts/1').digest('hex');
const step=()=>({type:'click',status:'executed',trustedInputDispatched:true,clickObservationValid:true,observedTrustedClicks:1,infrastructure:[],post:true,expectedInteractionId:'delta',captureId:'c'.repeat(32),requests:[{interactionId:'delta',captureId:'c'.repeat(32),browserRequest:'1'.repeat(32),browserFrame:'2'.repeat(32),browserLoader:'3'.repeat(32),initiatorType:'other',redirect:false,method:'GET',path:'/accounts/1',pathId:digest,type:'Document',staticAsset:false}],trace:{observed:true,panelLiveInteraction:'CONFIRMED',expectedInteractionId:'delta',captureId:'c'.repeat(32),execution:{runtimeHandlerExecution:'CONFIRMED',isSealed:true},navigationCausality:{state:'CONFIRMED',interactionId:'delta',documentGeneration:'doc:0',facts:[{factId:'delta:1',status:'NAVIGATION_CAUSALITY_CONFIRMED',method:'GET',pathId:digest}]},navigationCdp:{state:'VERIFIED',interactionId:'delta',documentGeneration:'doc:0',verifications:[{factId:'delta:1',status:'BROWSER_NAV_CDP_VERIFIED',browserRequest:'1'.repeat(32),browserFrame:'2'.repeat(32),browserLoader:'3'.repeat(32)}]}}});
for(const [name,mutate] of [
 ['M01 request wrong interaction',s=>s.requests[0].interactionId='old'],
 ['M02 request wrong capture',s=>s.requests[0].captureId='d'.repeat(32)],
 ['M03 request wrong frame',s=>s.requests[0].browserFrame='4'.repeat(32)],
 ['M04 request wrong loader',s=>s.requests[0].browserLoader='4'.repeat(32)],
 ['M05 request wrong instance',s=>s.requests[0].browserRequest='4'.repeat(32)],
 ['M06 redirect cannot be initial oracle',s=>s.requests[0].redirect=true],
 ['M07 initiator script',s=>s.requests[0].initiatorType='script'],
 ['M08 missing initiator',s=>delete s.requests[0].initiatorType],
 ['M09 missing request identity',s=>delete s.requests[0].browserRequest],
 ['M10 duplicate initial request',s=>s.requests.push({...s.requests[0]})],
 ['M11 duplicate A7 verdict',s=>s.trace.navigationCdp.verifications.push({...s.trace.navigationCdp.verifications[0]})],
 ['M12 document mismatch',s=>s.trace.navigationCdp.documentGeneration='old:0'],
 ['M13 false click validity',s=>s.clickObservationValid=false],
 ['M14 noninteger trusted click count',s=>s.observedTrustedClicks=1.5],
 ['M15 negative trusted click count',s=>s.observedTrustedClicks=-1],
 ['M16 wrong key dispatch oracle',s=>{s.type='key';s.inputMethod='script';}],
 ['M17 null capture identity',s=>s.captureId=null],
 ['M18 unobserved trace',s=>s.trace.observed=false],
 ['M19 UNVERIFIED host nav claim',s=>s.trace.navigationCausality.state='UNVERIFIED'],
 ['M20 missing fact status',s=>delete s.trace.navigationCausality.facts[0].status],
]){const s=step();mutate(s);const r=judgeTwinCase(c,[s]);record(name,false,r.navigation.verified,{claimed:r.navigation.claimed,wrongConfirmed:r.wrongConfirmed,contradictions:r.contradictions});}
const valid=judgeTwinCase(c,[step()]);record('P01 metric exact identity positive',true,valid.navigation.verified);
const unproven=step();delete unproven.requests[0].browserRequest;const unknown=judgeTwinCase(c,[unproven]);record('M21 missing metadata must preserve UNKNOWN',null,unknown.wrongConfirmed);
const output={candidate:'SOURCE_LINKED_FIXTURE',kind:'MODEL_AND_METRIC_DELTA',results,violations:results.filter(x=>!x.ok).length};
writeFileSync((process.env.TRACE_NAV_CORPUS_OUT ?? '.trace/nav-forms-a2') + '/history/delta-node.json',JSON.stringify(output,null,2)+'\n');
console.log(JSON.stringify({cases:results.length,violations:output.violations,failed:results.filter(x=>!x.ok)}));process.exitCode=output.violations?1:0;
