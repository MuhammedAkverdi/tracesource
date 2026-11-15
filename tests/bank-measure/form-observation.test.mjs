import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../../pilot/browser/src/TraceBrowser/Trace/CaptureScript.cs',import.meta.url),'utf8');
const script=source.match(/ConfidenceScript = """([\s\S]*?)""";/u)[1];

function fixture({inside=true,owner=true,method='post',action='/save/12?PRIVATE_QUERY=hidden',trusted=true,unique=true}={}) {
  const listeners={},messages=[];
  class Element {closest(selector){return selector==='form' ? (inside?form:null) : this;}}
  const form={action,method};
  const el=Object.assign(new Element(),{id:'save',tagName:'BUTTON',classList:[],attributes:[],isConnected:true,form:owner?form:{}});
  for(const obj of [el,form]) for(const name of ['value','elements','textContent','innerHTML','outerHTML'])
    Object.defineProperty(obj,name,{get(){throw new Error('PRIVATE_FORM_DATA_READ');}});
  const window={chrome:{webview:{postMessage:m=>messages.push(m)}}};window.top=window;
  const location={pathname:'/home',href:'http://127.0.0.1:1234/home',origin:'http://127.0.0.1:1234'};
  vm.runInNewContext(script,{window,Element,URL,location,document:{querySelectorAll:()=>unique?[el]:[el,el],addEventListener:(n,f)=>{listeners[n]=f;}}});
  listeners.click({type:'click',isTrusted:trusted,composedPath:()=>[el]});
  const started=messages[0]?.started ?? Date.now();
  return {form,el,messages,listeners,check:(m='POST',p='/save/12',s=started)=>window.__TRACE_FORM_CHECK__(m,p,s),started};
}

test('live form owner checker returns only boolean for matching Document method and path',()=>{
  const f=fixture();assert.equal(f.check(),true);
  assert.equal(typeof f.check(),'boolean');
  assert.deepEqual(Object.keys(f.messages[0]).sort(),['source','key','page','selector','event','observed','started','samePageGetForm'].sort());
  const text=JSON.stringify(f.messages);assert(!text.includes('PRIVATE_QUERY'));assert(!text.includes('hidden'));assert(!text.includes('/save/12'));
});
test('same-page GET form emits only a boolean for the native navigation join',()=>{
  assert.equal(fixture({method:'get',action:'/home'}).messages[0].samePageGetForm,true);
  for(const options of [{method:'post',action:'/home'},{method:'get',action:'/other'},{method:'get',action:'/home',inside:false},{method:'get',action:'/home',owner:false}])
    assert.equal(fixture(options).messages[0].samePageGetForm,false);
});
for(const [name,options] of [
  ['external button with form attribute',{inside:false}],['ancestor form differs from DOM owner',{owner:false}],
  ['GET form versus POST request',{method:'get'}],['different form action',{action:'/other'}],
  ['cross-origin form',{action:'http://127.0.0.1:9999/save/12'}],['synthetic click',{trusted:false}],['nonunique element',{unique:false}],
  ['dialog form',{method:'dialog'}]
]) test(name+' leaves form ownership unobserved',()=>assert.equal(fixture(options).check(),false));
test('matching GET form is observable but wrong request method/path/window is rejected',()=>{
  const f=fixture({method:'get'});assert.equal(f.check('GET'),true);assert.equal(f.check(),false);
  assert.equal(f.check('GET','/other'),false);assert.equal(f.check('GET','/save/12',f.started-1),false);
  assert.equal(f.check('GET','/save/12',f.started+2000),false);
});
test('DOM mutation and later unrelated click invalidate pending owner; no form values are read',()=>{
  for(const mutate of [f=>{f.form.action='/other';},f=>{f.form.method='get';},f=>{f.el.form={};},f=>{f.el.isConnected=false;}]) {
    const f=fixture();mutate(f);assert.equal(f.check(),false);
  }
  const f=fixture();f.listeners.click({type:'click',isTrusted:true,composedPath:()=>[]});assert.equal(f.check(),false);
});
