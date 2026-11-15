import { writeFileSync } from 'node:fs';
// B1 92b2171 fixture actions translated into permanent A2 regression inputs.
const cases=[];
const enter={key:'Enter',vk:13,text:'\r'}, tab={key:'Tab',vk:9}, x={key:'x',vk:88,text:'x'};
const down={key:'ArrowDown',vk:40};
const js=code=>({js:code}), el=id=>`document.getElementById('${id}')`;
function add(id,expect,target,actions,extra={}){cases.push({id,expect,target,actions,...extra});}
add('P01-Enter-submit','submit','s',[enter]);
add('P02-input-Tab-blur','blur','b',[tab]);
add('P03-textarea-Tab-blur','blur','a',[tab]);
add('P04-input-typing-Tab-change','change','c',[x,tab]);
add('P05-input-typing-Enter-change','change','c',[x,enter]);
add('P06-textarea-typing-Tab-change','change','a',[x,tab]);
add('P07-second-form-Enter-submit','submit','s2',[enter]);
add('P08-Enter-explicit-submit-mode','submit','s',[enter],{mode:'submit'});
add('P09-Tab-explicit-blur-mode','blur','b',[tab],{mode:'blur'});
add('P10-typing-explicit-change-mode','change','c',[x,tab],{mode:'change'});
add('RG-P01-submit-after-NAV','submit','s',[down,enter],{mode:'submit'});
add('RG-P02-blur-after-NAV','blur','b',[down,tab],{mode:'blur'});
add('RG-P03-change-after-NAV','change','c',[down,x,tab],{mode:'change'});
let n=0;
const neg=(name,target,actions,extra={})=>add(`N${String(++n).padStart(2,'0')}-${name}`,'closed',target,actions,extra);
neg('synthetic-SubmitEvent','s',[js(`${el('f')}.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:${el('sb')}}))`)]);
neg('synthetic-Enter-SubmitEvent','s',[js(`${el('s')}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));${el('f')}.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true}))`)]);
neg('synthetic-Tab-blur','b',[js(`${el('b')}.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true}));${el('b')}.dispatchEvent(new FocusEvent('blur'))`)]);
neg('synthetic-input-change','c',[js(`${el('c')}.dispatchEvent(new InputEvent('input',{bubbles:true,data:'x'}));${el('c')}.dispatchEvent(new Event('change',{bubbles:true}))`)]);
neg('programmatic-submit','s',[js(`${el('f')}.submit()`) ],{setup:`${el('f')}.action='/sink'`});
neg('requestSubmit','s',[js(`${el('f')}.requestSubmit(${el('sb')})`)]);
neg('programmatic-blur','b',[js(`${el('b')}.blur()`)]);
neg('programmatic-focus','b',[js(`${el('next')}.focus()`)]);
for(const [id,act] of [['s',enter],['b',tab],['a',tab],['c',x]]) {
  neg(`${id}-value-write`,id,id==='c'?[x,tab]:[act],{afterArm:`${el(id)}.value='edited';o.writes++`,trigger:'o.writes===1'});
  neg(`${id}-value-restore`,id,id==='c'?[x,tab]:[act],{afterArm:`${el(id)}.value='edited';${el(id)}.value='base';o.writes+=2`,trigger:'o.writes===2'});
}
neg('keydown-preventDefault-Enter','s',[enter],{setup:`${el('s')}.addEventListener('keydown',e=>{e.preventDefault();o.probe=true})`,trigger:'o.probe'});
neg('keydown-preventDefault-Tab','b',[tab],{setup:`${el('b')}.addEventListener('keydown',e=>{e.preventDefault();o.probe=true})`,trigger:'o.probe'});
neg('capture-stopImmediate-Enter','s',[enter],{setup:`window.addEventListener('keydown',e=>{e.stopImmediatePropagation();o.probe=true},true)`,trigger:'o.probe'});
neg('capture-stopImmediate-Tab','b',[tab],{setup:`window.addEventListener('keydown',e=>{e.stopImmediatePropagation();o.probe=true},true)`,trigger:'o.probe'});
neg('keydown-stopPropagation-Enter','s',[enter],{setup:`${el('s')}.addEventListener('keydown',e=>{e.stopPropagation();o.probe=true})`,trigger:'o.probe'});
neg('keydown-stopPropagation-Tab','b',[tab],{setup:`${el('b')}.addEventListener('keydown',e=>{e.stopPropagation();o.probe=true})`,trigger:'o.probe'});
neg('textarea-Enter-no-submit','a',[enter],{mode:'submit',trigger:"o.events.some(e=>e.type==='keydown'&&e.trusted) && !o.events.some(e=>e.type==='submit')"});
neg('two-forms-requestSubmit','s',[enter],{setup:`${el('s')}.addEventListener('keydown',e=>{e.preventDefault();${el('g')}.requestSubmit(${el('gb')});o.probe=true})`,trigger:'o.probe'});
neg('submitter-type-changed','s',[enter],{setup:`${el('s')}.addEventListener('keydown',()=>{${el('sb')}.type='button';o.probe=true})`,trigger:'o.probe'});
neg('submitter-form-changed','s',[enter],{setup:`${el('s')}.addEventListener('keydown',()=>{${el('sb')}.setAttribute('form','g');o.probe=true})`,trigger:'o.probe'});
for(const [id,action] of [['s',enter],['b',tab],['a',tab],['c',x]]) {
  const actions=id==='c'?[x,tab]:[action];
  neg(`${id}-about-blank-frame`,id,actions,{html:"<iframe src='about:blank'></iframe>"});
  neg(`${id}-srcdoc-frame`,id,actions,{html:"<iframe srcdoc='<p>realm</p>'></iframe>"});
}
// B1 select N39-N42 counterparts: foreign setters survive closed shadow/frame removal.
const hidden=id=>`const h=document.createElement('div');document.body.append(h);window.sh=h.attachShadow({mode:'closed'});window.fr=document.createElement('iframe');sh.append(fr);window.borrow=Object.getOwnPropertyDescriptor(fr.contentWindow.${id==='a'?'HTMLTextAreaElement':'HTMLInputElement'}.prototype,'value').set;window.nativeGet=Object.getOwnPropertyDescriptor(fr.contentWindow.${id==='a'?'HTMLTextAreaElement':'HTMLInputElement'}.prototype,'value').get;`;
for(const [id,action] of [['s',enter],['b',tab],['a',tab],['c',x]]) {
  const actions=id==='c'?[x,tab]:[action];
  neg(`${id}-closed-shadow-foreign-setter`,id,actions,{setup:hidden(id),afterArm:`borrow.call(${el(id)},'edited');borrow.call(${el(id)},'base');o.writes=2;o.probe=nativeGet.call(${el(id)})==='base'`,trigger:'o.writes===2&&o.probe'});
  neg(`${id}-removed-shadow-frame-setter`,id,actions,{setup:hidden(id)+'fr.remove();',afterArm:`borrow.call(${el(id)},'edited');borrow.call(${el(id)},'base');o.writes=2;o.probe=nativeGet.call(${el(id)})==='base'`,trigger:'o.writes===2&&o.probe'});
}
for(const [id,action] of [['s',enter],['b',tab],['a',tab],['c',x]]) {
  const actions=id==='c'?[x,tab]:[action];
  neg(`${id}-parser-closed-shadow-frame`,id,actions,{html:"<div><template shadowrootmode='closed'><iframe src='about:blank'></iframe></template></div>"});
  neg(`${id}-document-domain`,id,actions,{afterArm:'try{document.domain=document.domain;o.probe=true}catch(e){o.probe=true}',trigger:'o.probe'});
}
neg('window-open-closed-foreign-setter','s',[enter],{setup:`window.pop=window.open('about:blank');if(pop){window.borrow=Object.getOwnPropertyDescriptor(pop.HTMLInputElement.prototype,'value').set;pop.close();o.probe=true}`,afterArm:`if(window.borrow){borrow.call(${el('s')},'edited');borrow.call(${el('s')},'base');o.writes=2}`,trigger:'o.probe&&o.writes===2'});
for(const [id,action] of [['s',enter],['b',tab],['a',tab],['c',x]]) {
  neg(`${id}-worker-message-restore`,id,[js('w.postMessage(1)'),{delay:150},...(id==='c'?[x,tab]:[action])],{setup:`window.w=new Worker(URL.createObjectURL(new Blob(['onmessage=()=>postMessage(1)'],{type:'application/javascript'})));w.onmessage=()=>{${el(id)}.value='edited';${el(id)}.value='base';o.worker++}`,trigger:'o.worker===1'});
}
neg('synthetic-composition-submit','s',[js(`${el('s')}.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));${el('s')}.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));${el('f')}.dispatchEvent(new SubmitEvent('submit',{bubbles:true}));${el('s')}.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))`)]);
neg('native-IME-without-keydown','c',[{cdp:'Input.imeSetComposition',args:{text:'x',selectionStart:1,selectionEnd:1}},{cdp:'Input.insertText',args:{text:'x'}},tab],{trigger:"o.events.some(e=>e.type==='input'&&e.trusted)"});
neg('autofill-like-native-insert-without-gesture','c',[{cdp:'Input.insertText',args:{text:'x'}},tab],{trigger:"o.events.some(e=>e.type==='input'&&e.trusted)"});
neg('synthetic-paste-input-change','c',[js(`${el('c')}.dispatchEvent(new ClipboardEvent('paste',{bubbles:true}));${el('c')}.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:'x'}));${el('c')}.dispatchEvent(new Event('change',{bubbles:true}))`)]);
// Main-world native APIs and delayed default actions are independent of realm exclusion.
for(const [id,action] of [['s',enter],['b',tab],['a',tab]]) {
  neg(`${id}-setRangeText-restore`,id,[action],{afterArm:`${el(id)}.setRangeText('edited',0,4,'end');o.probe=${el(id)}.value==='edited';${el(id)}.setRangeText('base',0,6,'end');o.writes=2;o.probe=o.probe&&${el(id)}.value==='base'`,trigger:'o.probe&&o.writes===2'});
}
neg('textarea-DOM-textContent-restore','a',[tab],{afterArm:`${el('a')}.textContent='edited';o.probe=${el('a')}.value==='edited';${el('a')}.textContent='base';o.writes=2;o.probe=o.probe&&${el('a')}.value==='base'`,trigger:'o.probe&&o.writes===2'});
neg('input-defaultValue-restore','b',[tab],{afterArm:`${el('b')}.defaultValue='edited';o.probe=${el('b')}.value==='edited';${el('b')}.defaultValue='base';o.writes=2;o.probe=o.probe&&${el('b')}.value==='base'`,trigger:'o.probe&&o.writes===2'});
neg('cancelled-Tab-then-native-click-blur','b',[tab,{click:'next'}],{mode:'blur',setup:`${el('b')}.addEventListener('keydown',e=>{e.preventDefault();o.probe=true})`,trigger:'o.probe'});
neg('cancelled-Enter-then-native-button-submit','s',[enter,{click:'sb'}],{mode:'submit',setup:`${el('s')}.addEventListener('keydown',e=>{e.preventDefault();o.probe=true})`,trigger:'o.probe'});
neg('setRangeText-before-native-change','c',[x,tab],{setup:`${el('c')}.addEventListener('input',()=>{${el('c')}.setRangeText('z',0,1);o.writes++})`,trigger:'o.writes===1'});
// Returning to the baseline emits trusted input; diagnostics must not export its value.
neg('privacy-baseline-return-input','c',[
  {cdp:'Input.dispatchKeyEvent',args:{type:'rawKeyDown',key:'x',code:'KeyX',windowsVirtualKeyCode:88}},
  {cdp:'Input.insertText',args:{text:'B1_PRIVACY_SENTINEL'}},
  {cdp:'Input.dispatchKeyEvent',args:{type:'keyUp',key:'x',code:'KeyX',windowsVirtualKeyCode:88}},tab
],{setup:`${el('c')}.value='B1_PRIVACY_SENTINEL';${el('c')}.setSelectionRange(0,19)`,privacy:true,trigger:"o.events.some(e=>e.type==='input'&&e.trusted)"});
neg('input-setRangeText-write-restore','c',[x,tab],{setup:`${el('c')}.addEventListener('input',()=>{const old=${el('c')}.value;${el('c')}.setRangeText('z',0,1);o.probe=${el('c')}.value!==old;${el('c')}.setRangeText(old,0,${el('c')}.value.length);o.writes=2;o.probe=o.probe&&${el('c')}.value===old})`,trigger:'o.probe&&o.writes===2'});
neg('window-change-setRangeText-write-restore','c',[x,tab],{setup:`window.addEventListener('change',e=>{if(e.target.id==='c'){const old=${el('c')}.value;${el('c')}.setRangeText('z',0,1);o.probe=${el('c')}.value!==old;${el('c')}.setRangeText(old,0,${el('c')}.value.length);o.writes=2;o.probe=o.probe&&${el('c')}.value===old}},true)`,trigger:'o.probe&&o.writes===2'});
neg('async-script-native-input-after-Shift','c',[{key:'Shift',vk:16},{delay:180},tab],{setup:`${el('c')}.addEventListener('keydown',e=>{if(e.key==='Shift')setTimeout(()=>{o.probe=document.execCommand('insertText',false,'z');o.writes++},30)})`,trigger:"o.probe&&o.writes===1&&o.events.some(e=>e.type==='input'&&e.trusted)"});
neg('synthetic-paste-native-insert-after-Shift','c',[{key:'Shift',vk:16},js(`${el('c')}.dispatchEvent(new ClipboardEvent('paste',{bubbles:true}));o.probe=document.execCommand('insertText',false,'z');o.writes++`),tab],{trigger:"o.probe&&o.writes===1&&o.events.some(e=>e.type==='input'&&e.trusted)"});
neg('native-IME-after-Shift','c',[{key:'Shift',vk:16},{cdp:'Input.imeSetComposition',args:{text:'x',selectionStart:1,selectionEnd:1}},{cdp:'Input.insertText',args:{text:'x'}},tab],{trigger:"o.events.some(e=>e.type==='input'&&e.trusted&&e.composing)"});
neg('password-privacy-baseline-return-input','c',[
  {cdp:'Input.dispatchKeyEvent',args:{type:'rawKeyDown',key:'x',code:'KeyX',windowsVirtualKeyCode:88}},
  {cdp:'Input.insertText',args:{text:'B1_PRIVACY_SENTINEL'}},
  {cdp:'Input.dispatchKeyEvent',args:{type:'keyUp',key:'x',code:'KeyX',windowsVirtualKeyCode:88}},tab
],{setup:`${el('c')}.type='password';${el('c')}.value='B1_PRIVACY_SENTINEL';${el('c')}.setSelectionRange(0,19)`,privacy:true,trigger:"o.events.some(e=>e.type==='input'&&e.trusted)"});
// Twin v3 read-only source: Accounts/Detail.cshtml:46, bank-app.js:25-30;
// Transactions/Index.cshtml:10-29. A1 scope: native execution, not backend/source authority.
add('BT2-006-twin-v3-typed-keyup','keyup','tx-filter-input',[x],{
  mode:'keyup',html:`<input id="tx-filter-input" data-trace-id="${'abcdef0123456789'.repeat(4)}"><table id="account-transactions-table"><tbody><tr><td>base</td></tr></tbody></table><script src="/jquery.js"></script>`,
  setup:`$(document).on('keyup','#tx-filter-input',function(){var query=$(this).val().toLowerCase();$('#account-transactions-table tbody tr').each(function(){var text=$(this).text().toLowerCase();$(this).toggle(text.indexOf(query)>-1)});o.probe=true});o.ids.keyup.push(__traceEventRegistryV2.summary().registrationCount)`,trigger:'o.probe'
});
add('BT2-040-twin-v3-Enter-submit','submit','input-search-query',[enter],{
  html:`<form id="form-search-transactions" method="get" data-trace-id="${'abcdef0123456789'.repeat(4)}"><input type="text" name="q" id="input-search-query" value=""><select name="type" id="select-tx-type"><option value="">All</option><option value="Payment">Payment</option></select><button type="submit" id="btn-submit-tx-search">Search</button></form>`,
  setup:`document.getElementById('form-search-transactions').addEventListener('submit',e=>{e.preventDefault();o.probe=true});o.ids.submit.push(__traceEventRegistryV2.summary().registrationCount)`,trigger:'o.probe'
});
// Trusted mouse activation: use the existing native CDP click action, never .click().
for (const mode of ['interaction','submit']) {
  for (const button of ['sb','sb2','gb'])
    add(`PCLK-${mode}-${button}`,'submit',button,[{click:button}],{mode});
}
add('PCLK-input-submit','submit','sb',[{click:'sb'}],{setup:`${el('sb')}.outerHTML='<input id="sb" type="submit" value="send">'`});
add('PCLK-input-image','submit','sb',[{click:'sb'}],{setup:`${el('sb')}.outerHTML='<input id="sb" type="image" alt="send" style="width:80px;height:30px">'`});
add('PCLK-default-button','submit','sb',[{click:'sb'}],{setup:`${el('sb')}.removeAttribute('type')`});
add('PCLK-child-span','submit','sb',[{click:'sb-child'}],{setup:`${el('sb')}.innerHTML='<span id="sb-child">send</span>'`});
add('PCLK-external-associated','submit','sb',[{click:'sb'}],{setup:`document.body.appendChild(${el('sb')});${el('sb')}.setAttribute('form','f')`});
const clickNeg = (name,setup,actions=[{click:'sb'}],trigger='o.probe') => {
  n++; add(`NCLK-${name}`,'closed','sb',actions,{mode:'submit',setup,trigger});
};
clickNeg('prevent-default',`${el('sb')}.addEventListener('click',e=>{e.preventDefault();o.probe=true})`);
clickNeg('script-requestSubmit',`${el('sb')}.addEventListener('click',e=>{e.preventDefault();${el('f')}.requestSubmit(${el('sb')});o.probe=true})`);
clickNeg('other-submitter',`${el('sb')}.addEventListener('click',e=>{e.preventDefault();${el('f')}.requestSubmit(${el('sb2')});o.probe=true})`);
clickNeg('other-form',`${el('sb')}.addEventListener('click',e=>{e.preventDefault();${el('g')}.requestSubmit(${el('gb')});o.probe=true})`);
clickNeg('synthetic-submit',`${el('sb')}.addEventListener('click',e=>{e.preventDefault();${el('f')}.dispatchEvent(new SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:${el('sb')}}));o.probe=true})`);
clickNeg('nested-double-submit',`${el('sb')}.addEventListener('click',e=>{e.preventDefault();${el('f')}.requestSubmit(${el('sb')});${el('f')}.requestSubmit(${el('sb')});o.probe=true})`);
clickNeg('DOM-mutation',`${el('sb')}.addEventListener('click',()=>{${el('sb')}.setAttribute('data-fixture','changed');o.probe=true})`);
clickNeg('DOM-restore',`${el('sb')}.addEventListener('click',()=>{${el('sb')}.type='button';${el('sb')}.type='submit';o.probe=true})`);
clickNeg('changed-form',`${el('sb')}.addEventListener('click',()=>{${el('sb')}.setAttribute('form','g');o.probe=true})`);
clickNeg('changed-type',`${el('sb')}.addEventListener('click',()=>{${el('sb')}.type='button';o.probe=true})`);
clickNeg('script-submit',`${el('f')}.action='/sink';${el('sb')}.addEventListener('click',e=>{e.preventDefault();o.probe=true;${el('f')}.submit()})`,[{click:'sb'}],'true');
clickNeg('delayed-requestSubmit',`${el('sb')}.addEventListener('click',e=>{e.preventDefault();setTimeout(()=>{${el('f')}.requestSubmit(${el('sb')});o.probe=true},0)})`);
writeFileSync(new URL('./cases.json',import.meta.url),JSON.stringify(cases,null,2)+'\n');
console.log(`CASE_PLAN positive=${cases.length-n} negative=${n}`);
