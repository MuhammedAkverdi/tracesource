import{t as e}from"./rolldown-runtime-D9-fqq9M.js";import"./modulepreload-polyfill-P2Xu9kJm.js";e(((e,t)=>{t.exports={}}))(),Object.freeze([`module`,`type`,`callable`,`member`,`endpoint`,`data_access`,`data_entity`,`data_table`,`ui_element`]),Object.freeze([`contains`,`declares`,`calls`,`implements`,`extends`,`routes_to`,`maps_to`,`reads`,`writes`,`references`]),Object.freeze([`CONFIRMED`,`UNVERIFIED`,`UNKNOWN`,`TRACE_STOPPED`]),Object.freeze([`csharp`,`egl`,`java`,`javascript`,`kotlin`,`typescript`]),Object.freeze({SCHEMA_INVALID:`ERR_IR_SCHEMA_INVALID`,NODE_INVALID:`ERR_IR_NODE_INVALID`,EDGE_INVALID:`ERR_IR_EDGE_INVALID`,DUPLICATE_NODE:`ERR_IR_DUPLICATE_NODE`,DUPLICATE_EDGE:`ERR_IR_DUPLICATE_EDGE`,DANGLING_EDGE:`ERR_IR_DANGLING_EDGE`,HASH_MISMATCH:`ERR_IR_HASH_MISMATCH`,GIT_INVALID:`ERR_IR_GIT_INVALID`,PATH_ESCAPE:`ERR_IR_PATH_ESCAPE`,TAMPERED:`ERR_IR_TAMPERED`,UNCONFIRMED_EVIDENCE_MISSING:`ERR_IR_UNCONFIRMED_EVIDENCE_MISSING`,SECRET_DETECTED:`ERR_IR_SECRET_DETECTED`,LANGUAGE_INVALID:`ERR_IR_LANGUAGE_INVALID`,KIND_INVALID:`ERR_IR_KIND_INVALID`,VERIFICATION_STATE_INVALID:`ERR_IR_VERIFICATION_STATE_INVALID`}),Object.freeze([`authorization`,`cookie`,`cookies`,`credential`,`credentials`,`password`,`passwd`,`secret`,`secrets`,`token`,`accesstoken`,`refreshtoken`,`apikey`,`privatekey`,`clientsecret`,`connectionstring`,`databasepassword`,`databaseurl`,`dbpassword`]);var t=null,n=null,r=null,i=null,a=0;function o(e,t){let n=document.getElementById(`header-status`);n.textContent=e,n.className=`status `+e.toLowerCase().replace(`_`,`-`),t?n.title=t:n.removeAttribute(`title`)}function s(e){document.getElementById(`graph`).classList.add(`hidden`),document.getElementById(`meta`).classList.add(`hidden`);let t=document.getElementById(`message`);t.textContent=e,t.classList.remove(`hidden`)}function c(){l(),o(`EXTENSION_RELOAD_REQUIRED`,``),s(`TRACE extension context invalidated. Close and reopen DevTools.`)}function l(){r!==null&&(clearInterval(r),r=null),i!==null&&(clearTimeout(i),i=null)}function u(e){let t=document.getElementById(`next-interaction-btn`);t&&(t.classList.toggle(`armed`,e),t.textContent=e?`CANCEL NEXT INTERACTION`:`TRACE NEXT INTERACTION`)}function d(e){return`(() => {
    try {
      if (typeof window !== 'undefined' && window.top && window.top !== window) {
        return JSON.stringify({ status: 'UNSUPPORTED_FRAME_CONTEXT' });
      }
      const previous = window.__traceNextInteractionListener;
      if (previous) document.removeEventListener('click', previous, true);
      const docId = document.__traceDocId || (document.__traceDocId = 'doc-' + Math.random().toString(36).slice(2));
      const state = { nonce: ${JSON.stringify(e)}, status: 'ARMED', docId, result: null };
      const listener = (event) => {
        document.removeEventListener('click', listener, true);
        window.__traceNextInteractionListener = null;
        if (event.target && event.target.ownerDocument && event.target.ownerDocument !== document) {
          state.status = 'FRAME_REJECTED';
          state.result = { error: 'UNSUPPORTED_FRAME_CONTEXT' };
          return;
        }
        const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
        const clicked = path.find(item => item instanceof Element) || null;
        if (clicked && clicked.ownerDocument && clicked.ownerDocument !== document) {
          state.status = 'FRAME_REJECTED';
          state.result = { error: 'UNSUPPORTED_FRAME_CONTEXT' };
          return;
        }
        const traceable = clicked && typeof clicked.closest === 'function'
          ? (clicked.closest('[data-trace-id]') || clicked)
          : clicked;
        const traceId = traceable && typeof traceable.getAttribute === 'function'
          ? traceable.getAttribute('data-trace-id')
          : null;
        state.status = 'CAPTURED';
        state.result = {
          tag: traceable && traceable.tagName ? traceable.tagName.toLowerCase() : null,
          traceId: typeof traceId === 'string' ? traceId : null
        };
      };
      window.__traceNextInteractionState = state;
      window.__traceNextInteractionListener = listener;
      document.addEventListener('click', listener, true);
      return JSON.stringify({ status: 'ARMED', nonce: state.nonce, docId });
    } catch (_) {
      return JSON.stringify({ status: 'FAILED' });
    }
  })()`}function f(e){return`(() => {
    const state = window.__traceNextInteractionState;
    if (!state || state.nonce !== ${JSON.stringify(e)}) return JSON.stringify({ status: 'MISSING' });
    if (state.docId && document.__traceDocId && state.docId !== document.__traceDocId) {
      delete window.__traceNextInteractionState;
      delete window.__traceNextInteractionListener;
      return JSON.stringify({ status: 'FRAME_REJECTED', error: 'DOCUMENT_INSTANCE_MISMATCH' });
    }
    if (state.status === 'FRAME_REJECTED') {
      const res = state.result;
      delete window.__traceNextInteractionState;
      delete window.__traceNextInteractionListener;
      return JSON.stringify({ status: 'FRAME_REJECTED', error: res?.error || 'UNSUPPORTED_FRAME_CONTEXT' });
    }
    if (state.status !== 'CAPTURED') return JSON.stringify({ status: state.status });
    const result = state.result;
    delete window.__traceNextInteractionState;
    delete window.__traceNextInteractionListener;
    return JSON.stringify({ status: 'CAPTURED', result });
  })()`}function p(){l(),u(!1);try{chrome.devtools.inspectedWindow.eval(`(() => {
      const listener = window.__traceNextInteractionListener;
      if (listener) document.removeEventListener('click', listener, true);
      delete window.__traceNextInteractionListener;
      delete window.__traceNextInteractionState;
      return true;
    })()`)}catch{}}function m(){if(r!==null){p(),o(`NO_SELECTION`,``),s(`Next interaction cancelled. Elements $0 selection remains available.`);return}let e=`trace-next-${++a}`;chrome.devtools.inspectedWindow.eval(d(e),(a,c)=>{if(c||!a){o(`TRACE_STOPPED`,`NEXT_INTERACTION_INSTALL_FAILED`),s(`Unable to arm the inspected page.`);return}let d;try{d=JSON.parse(a)}catch{}if(d?.status===`UNSUPPORTED_FRAME_CONTEXT`){o(`TRACE_STOPPED`,`UNSUPPORTED_FRAME_CONTEXT`),s(`TRACE_STOPPED / UNSUPPORTED_FRAME_CONTEXT`);return}u(!0),o(`ARMED`,``),s(`Perform one real click in the inspected application.`),i=setTimeout(()=>{p(),o(`TRACE_STOPPED`,`NEXT_INTERACTION_TIMEOUT`),s(`TRACE_STOPPED / NEXT_INTERACTION_TIMEOUT`)},3e4),r=setInterval(()=>{chrome.devtools.inspectedWindow.eval(f(e),(e,r)=>{if(r||!e)return;let i;try{i=JSON.parse(e)}catch{return}if(i.status===`FRAME_REJECTED`){l(),u(!1),o(`TRACE_STOPPED`,i.error||`UNSUPPORTED_FRAME_CONTEXT`),s(`TRACE_STOPPED / `+(i.error||`UNSUPPORTED_FRAME_CONTEXT`));return}if(i.status===`CAPTURED`){if(l(),u(!1),t={tagName:i.result?.tag||`unknown`},n=i.result?.traceId??null,!n){o(`TRACE_STOPPED`,`NO_TRACE_ID`),s(`TRACE_STOPPED / NO_TRACE_ID`);return}if(!/^[a-f0-9]{64}$/u.test(n)){o(`TRACE_STOPPED`,`INVALID_TRACE_ID`),s(`TRACE_STOPPED / INVALID_TRACE_ID`);return}x()}})},100)})}function h(){o(`AUTH_REQUIRED`,``),document.getElementById(`auth-view`).classList.remove(`hidden`),document.getElementById(`content`).classList.add(`hidden`),document.getElementById(`lock-btn`).classList.add(`hidden`)}function g(){document.getElementById(`auth-view`).classList.add(`hidden`),document.getElementById(`content`).classList.remove(`hidden`)}typeof document<`u`&&(document.getElementById(`unlock-btn`).addEventListener(`click`,()=>{let e=document.getElementById(`token-input`).value.trim();/^[a-f0-9]{64}$/.test(e)?chrome.storage.session.set({traceToken:e},()=>{document.getElementById(`token-input`).value=``,g(),document.getElementById(`lock-btn`).classList.remove(`hidden`),S()}):alert(`Invalid token format`)}),document.getElementById(`lock-btn`).addEventListener(`click`,()=>{chrome.storage.session.remove(`traceToken`,()=>{h()})}));function _(e){return e?e.substring(0,8)+`...`+e.substring(e.length-8):``}function v(e){if(!e)return``;if(e.type===`UI_ELEMENT`)return`Trace ID: ${_(e.traceId)}`;if(e.type===`UI_SOURCE`)return`${e.file}:${e.line}:${e.column}`;if(e.type===`EXPRESSION`||e.type===`HOOK`)return e.name;if(e.type===`HTTP`)return`${e.method} ${e.pathname}`;if(e.type===`CONTRACT`)return`${e.contractId}\n${e.operationSignature}`;if(e.type===`CONTROLLER`||e.type===`SERVICE`||e.type===`CALLABLE`)return`${e.file}:${e.line}:${e.column}\n${e.name||e.identity}`;if(e.type===`REPOSITORY`)return e.file&&e.line&&e.column?`${e.file}:${e.line}:${e.column}\n${e.identity}`:e.identity;if(e.type===`ENTITY`)return e.className??e.name;if(e.type===`TABLE`){let t=e.tableName??e.name;return e.schema&&(t=`${e.schema}.${t}`),e.catalog&&(t=`${e.catalog}.${t}`),t}return``}function y(e,t){let n=e?.bridge?.bindings;if(!Array.isArray(n))return null;if(Array.isArray(e.bridge.interactionGraphs)){let n=e.bridge.interactionGraphs.filter(e=>e.traceId===t);return n.length===1?n[0]:{level:`TRACE_STOPPED`,stopReason:n.length>1?`AMBIGUOUS_PILOT_INTERACTION`:`NO_AUTHENTICATED_TRACE_ID`,nodes:[{type:`UI_ELEMENT`,traceId:t,verificationState:`UNVERIFIED`}],edges:[],commitLabel:`source evidence`}}let r=n.filter(e=>e.verificationState===`CONFIRMED`&&Array.isArray(e.consumer?.traceElements)&&e.consumer.traceElements.some(e=>e.traceId===t));if(r.length!==1)return{level:`TRACE_STOPPED`,stopReason:r.length>1?`AMBIGUOUS_PILOT_INTERACTION`:`NO_EXACT_PILOT_INTERACTION_BINDING`,nodes:[{type:`UI_ELEMENT`,traceId:t,verificationState:`CONFIRMED`}],edges:[],commitLabel:`multi-repo`};let i=r[0],a=i.consumer.traceElements.find(e=>e.traceId===t),o=/^([A-Z]+) (\/\S*)$/u.exec(i.contract.operationSignature||``);if(!a?.sourceAnchor||!o)return{level:`TRACE_STOPPED`,stopReason:`MALFORMED_PILOT_INTERACTION_BINDING`,nodes:[{type:`UI_ELEMENT`,traceId:t,verificationState:`CONFIRMED`}],edges:[],commitLabel:`multi-repo`};let s=i.provider.sourceAnchor||{};return{level:`TRACE_STOPPED`,stopReason:`DOWNSTREAM_DOTNET_SERVICE_DATA_LINK_UNSUPPORTED`,nodes:[{type:`UI_ELEMENT`,traceId:t,verificationState:`CONFIRMED`},{type:`UI_SOURCE`,...a.sourceAnchor,verificationState:`CONFIRMED`},{type:`HTTP`,method:o[1],pathname:o[2],repoId:i.consumer.repoId,verificationState:`CONFIRMED`},{type:`CONTRACT`,contractId:i.contract.contractId,operationSignature:i.contract.operationSignature,verificationState:`CONFIRMED`},{type:`CONTROLLER`,file:s.file,line:s.line,column:s.column,identity:i.provider.handlerId,repoId:i.provider.repoId,verificationState:`CONFIRMED`}],edges:[{type:`MAPS_TO`,verificationState:`CONFIRMED`},{type:`CALLS`,verificationState:`CONFIRMED`},{type:`BINDS_EXACT_CONTRACT`,verificationState:`CONFIRMED`},{type:`ROUTES_TO`,verificationState:`CONFIRMED`}],commitLabel:`${i.consumer.repoId}:${i.consumer.repoCommit.slice(0,8)} → ${i.provider.repoId}:${i.provider.repoCommit.slice(0,8)}`}}function b(e,r){document.getElementById(`message`).classList.add(`hidden`),document.getElementById(`meta`).classList.remove(`hidden`),document.getElementById(`graph`).classList.remove(`hidden`),document.getElementById(`meta-tag`).textContent=`<${t?.tagName||`unknown`}>`,document.getElementById(`meta-id`).textContent=_(n),document.getElementById(`meta-commit`).textContent=r||`unknown`;let i=document.getElementById(`graph`);i.replaceChildren();let a=0;for(let t of e.nodes){if(a>0){let t=e.edges[a-1],n=document.createElement(`div`);n.className=`edge`,n.textContent=`  ${t.type}`,i.appendChild(n)}let n=document.createElement(`div`);n.className=`node`;let r=v(t),o=document.createElement(`div`);o.className=`node-header`;let s=document.createElement(`span`);s.textContent=t.type;let c=document.createElement(`span`);c.textContent=t.verificationState||(e.level===`CONFIRMED`?`CONFIRMED`:`UNVERIFIED`),o.appendChild(s),o.appendChild(c);let l=document.createElement(`div`);l.className=`node-content`,l.textContent=r,n.appendChild(o),n.appendChild(l),i.appendChild(n),a++}if(e.level===`TRACE_STOPPED`){let t=document.createElement(`div`);t.className=`edge`,t.textContent=`  ?`,i.appendChild(t);let n=document.createElement(`div`);n.className=`node`;let r=document.createElement(`div`);r.className=`node-header`;let a=document.createElement(`span`);a.textContent=`TRACE STOPPED`;let o=document.createElement(`span`);o.textContent=`STOPPED`,r.appendChild(a),r.appendChild(o);let s=document.createElement(`div`);s.className=`node-content`,s.textContent=`Reason: `+e.stopReason,n.appendChild(r),n.appendChild(s),i.appendChild(n)}}function x(){o(`TRACE_STOPPED`,`UNVERIFIED_BACKEND_INTERACTION_REQUIRED`),s(`UNVERIFIED_BACKEND_INTERACTION_REQUIRED — Use TRACE Browser for current operation evidence.`)}function S(){try{chrome.devtools.inspectedWindow.eval(`(() => {
        const el = $0;
        if (!el) return null;
        let traceId = el.getAttribute('data-trace-id');
        if (traceId === null || traceId === undefined) return JSON.stringify({ tag: el.tagName.toLowerCase(), traceId: null });
        return JSON.stringify({ tag: el.tagName.toLowerCase(), traceId: traceId });
      })()`,(e,r)=>{if(r||!e){t=null,n=null,o(`NO_SELECTION`,``),s(`Select an element to view trace evidence.`);return}let i;try{i=JSON.parse(e)}catch{t=null,n=null,o(`NO_SELECTION`,``),s(`Select an element to view trace evidence.`);return}if(t={tagName:i.tag},n=i.traceId,n===null){o(`NO_TRACE_ID`,``),s(`No trace ID attribute present.`);return}x()})}catch{c()}}function C(){chrome.storage.session.get([`traceToken`],e=>{if(chrome.runtime.lastError)return c();e.traceToken?(g(),document.getElementById(`lock-btn`).classList.remove(`hidden`),S()):h()})}typeof chrome<`u`&&chrome.devtools?.panels?.elements?.onSelectionChanged&&chrome.devtools.panels.elements.onSelectionChanged.addListener(S),typeof chrome<`u`&&chrome.devtools?.network?.onNavigated&&chrome.devtools.network.onNavigated.addListener(()=>{r!==null&&(p(),o(`TRACE_STOPPED`,`PAGE_NAVIGATED`),s(`TRACE_STOPPED / PAGE_NAVIGATED`))}),typeof document<`u`&&(document.getElementById(`next-interaction-btn`).addEventListener(`click`,m),document.getElementById(`refresh-btn`).addEventListener(`click`,()=>{chrome.storage.session.get([`traceToken`],e=>{!chrome.runtime.lastError&&e.traceToken?S():h()})}),typeof chrome<`u`&&chrome.storage?.session&&C()),typeof window<`u`&&(window.__TRACE_DEVTOOLS__={renderGraph:b,renderStatus:o,formatNodeContent:v,buildPilotTraceResult:y,armNextInteraction:m,nextInteractionInstallExpression:d});