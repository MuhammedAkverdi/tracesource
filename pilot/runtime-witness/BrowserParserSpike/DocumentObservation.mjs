// Offline CDP feasibility prototype. This NEVER issues a parser/source receipt.
// Response content and tree values are bounded, transient, and never logged.
import { locatedDocument, mapLocatedTarget, mapLocatedOpening } from './LocatedParser.mjs';
import { decoderWitness } from './DecoderWitness.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { snapshotDocument, pathStructure } from './DOMSnapshotTree.mjs';
import { parserAdmission } from './ParserAdmission.mjs';
const world = 'trace-g8-parser-observation';
const observerSource = `(() => {
  const touched = new WeakSet(); let mutations = 0, initialInsertions = 0, overflow = false;
  const valueTouched = new WeakSet(), changes = [];
  let parsed = false;
  let touchBudget = 0;
  const deepTouch = n => {
    if (++touchBudget > 8192) { overflow = true; return; }
    touched.add(n); for (const c of n.childNodes) deepTouch(c);
  };
  const consume = records => {
    touchBudget = 0;
    try {
    for (const r of records) {
      if (++mutations > 8192) { overflow = true; return; }
      if (r.type !== 'childList') { touched.add(r.target); valueTouched.add(r.target); continue; }
      if (parsed || r.removedNodes.length) changes.push({target:r.target,
        previous:r.previousSibling,next:r.nextSibling,added:Array.from(r.addedNodes),removed:Array.from(r.removedNodes)});
      for (const n of r.removedNodes) deepTouch(n);
      if (r.removedNodes.length || parsed) touched.add(r.target);
      if (parsed || r.removedNodes.length || touched.has(r.target)) for (const n of r.addedNodes) deepTouch(n);
      else initialInsertions += r.addedNodes.length;
    }
    } catch { overflow = true; }
  };
  const observer = new MutationObserver(consume);
  observer.observe(document, {subtree:true,childList:true,attributes:true,characterData:true});
  document.addEventListener('readystatechange', () => {
    if (document.readyState !== 'loading') { consume(observer.takeRecords()); parsed = true; }
  });
  const serialize = root => {
    let count = 0;
    const visit = n => {
      if (++count > 8192) throw Error('G8_TREE_LIMIT');
      if (n.nodeType === 10) return [10,n.nodeName,'',[],[],null,n.publicId,n.systemId];
      const attrs = n.attributes ? Array.from(n.attributes,a=>[a.name,a.value]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0) : [];
      return [n.nodeType,n.nodeName,n.nodeValue||'',attrs,Array.from(n.childNodes,visit),
        n.nodeName==='TEMPLATE'?visit(n.content):null];
    };
    return visit(root);
  };
  const isTouched = n => touched.has(n) || Array.from(n.childNodes).some(isTouched) ||
    (n.nodeName==='TEMPLATE' && isTouched(n.content));
  const path = n => {const result=[];while(n.parentNode){result.unshift(Array.from(n.parentNode.childNodes).indexOf(n));n=n.parentNode;}return result;};
  const ancestorTouched = n => {for(let p=n.parentNode;p;p=p.parentNode)if(touched.has(p))return true;return false;};
  const scopedTouched = target => {
    const critical = new Set(), branches = new Map();
    let budget=0;
    const collect=n=>{if(++budget>8192)throw Error('G8_TREE_LIMIT');critical.add(n);for(const c of n.childNodes)collect(c);};
    collect(target);
    for(let n=target;n.parentNode;n=n.parentNode){
      const p=n.parentNode;critical.add(p);branches.set(p,n);
      for(let s=p.firstChild;s&&s!==n;s=s.nextSibling)collect(s);
    }
    for(const n of critical)if(valueTouched.has(n))return true;
    for(const r of changes){
      // Edits inside a target/earlier sibling subtree are always relevant.
      if(critical.has(r.target)&&!branches.has(r.target))return true;
      const branch=branches.get(r.target);if(!branch)continue;
      if(r.added.some(n=>critical.has(n))||r.removed.some(n=>critical.has(n)))return true;
      // Sibling insertion/removal strictly after this ancestor's path branch
      // cannot affect the path. Unknown/detached anchors fail closed.
      let later=false;
      for(let s=branch;s;s=s.nextSibling)if(s===r.previous){later=true;break;}
      if(!later)return true;
    }
    return false;
  };
  const read = (html,selector) => {
    consume(observer.takeRecords());
    const replay = new DOMParser().parseFromString(html,'text/html');
    const actual = document.querySelectorAll(selector), expected = replay.querySelectorAll(selector);
    const unique = actual.length===1 && expected.length===1;
    return { replay:serialize(replay), live:serialize(document), unique, targetEqual:unique &&
      JSON.stringify(serialize(actual[0]))===JSON.stringify(serialize(expected[0])),
      pathEqual:unique && JSON.stringify(path(actual[0]))===JSON.stringify(path(expected[0])),
      targetPath:unique ? path(actual[0]) : null,
      targetTouched:unique && isTouched(actual[0]), overflow, mutations, initialInsertions,
      ancestorTouched:unique && ancestorTouched(actual[0]),
      targetPathTouched:unique && scopedTouched(actual[0]),
      charset:document.characterSet, ready:document.readyState,
      htmlOnly:!document.querySelector('svg,math') };
  };
  Object.defineProperty(globalThis,'__traceG8Observation',{value:read,configurable:false,writable:false});
  let armed = null, sealed = null;
  // Installed at document start in the private world. The window capture
  // listener reads the raw target before the application's document/bubble
  // handlers. A script-dispatched event cannot close this fence.
  window.addEventListener('click', event => {
    if (!armed || !event.isTrusted) return;
    if (sealed) { sealed.invalid = true; return; }
    try {
      const raw = event.composedPath()[0];
      const actual = document.querySelectorAll(armed.selector);
      sealed = {token:armed.token, invalid:actual.length!==1 || actual[0]!==raw,
        eventType:event.type, trusted:event.isTrusted, snapshot:read(armed.html,armed.selector)};
    } catch { sealed = {token:armed.token,invalid:true}; }
  }, true);
  Object.defineProperty(globalThis,'__traceG8ArmInput',{value:(token,html,selector)=>{
    if (armed || typeof token!=='string' || token.length!==64) return false;
    armed = {token,html,selector}; return true;
  },configurable:false,writable:false});
  Object.defineProperty(globalThis,'__traceG8ReadInput',{value:token=>
    sealed && sealed.token===token ? sealed : null,configurable:false,writable:false});
})();`;

function cdpTree(root) {
  let count = 0;
  function visit(n) {
    if (++count > 8192 || n.shadowRoots?.length || n.contentDocument || n.pseudoElements?.length)
      throw Error('G8_BROWSER_TREE_PROFILE_UNSUPPORTED');
    const attrs = [];
    for (let i = 0; i < (n.attributes?.length ?? 0); i += 2) attrs.push([n.attributes[i], n.attributes[i + 1]]);
    attrs.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    if (n.nodeType === 10) return [10, n.nodeName, '', [], [], null, n.publicId, n.systemId];
    if (n.childNodeCount && !n.children) throw Error('G8_BROWSER_TREE_INCOMPLETE');
    return [n.nodeType, n.nodeName, n.nodeValue || '', attrs, (n.children ?? []).map(visit),
      n.templateContent ? visit(n.templateContent) : null];
  }
  return visit(root);
}

export class DocumentObservation {
  #cdp; #contexts = new Map(); #responses = []; #navigation; #error;
  #installed = false; #closed = false; #events = 0; #revision = 0; #baseline;
  #allContexts = new Map(); #scripts = []; #parseScripts;
  #frames = new Map();
  #targetPath; #networkFailures = new Set();
  #input;
  constructor(cdp,{targetPath=false}={}) { this.#cdp = cdp; this.#targetPath = targetPath === true; }
  async install() {
    if (this.#installed) throw Error('G8_BROWSER_INSTALL_REPLAY');
    this.#installed = true;
    this.#cdp.on('Runtime.executionContextCreated', ({ context }) => {
      if (!this.#closed) {
        if (this.#allContexts.size >= 64) this.#error ??= 'G8_BROWSER_CONTEXT_LIMIT';
        else this.#allContexts.set(context.id, context);
      }
      if (!this.#closed && context.name === world) {
        if (this.#contexts.size >= 8) this.#error ??= 'G8_BROWSER_CONTEXT_LIMIT';
        else this.#contexts.set(context.id, context.auxData?.frameId);
      }
    });
    this.#cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => {
      this.#contexts.delete(executionContextId); this.#allContexts.delete(executionContextId);
    });
    this.#cdp.on('Runtime.executionContextsCleared', () => { this.#contexts.clear(); this.#allContexts.clear(); });
    this.#cdp.on('Debugger.scriptParsed', event => {
      if (this.#closed || this.#parseScripts !== undefined) return;
      if (this.#scripts.length >= 128) this.#error ??= 'G8_BROWSER_SCRIPT_LIMIT';
      else this.#scripts.push(event.executionContextId);
    });
    this.#cdp.on('Network.responseReceived', e => {
      if (!this.#closed && e.type === 'Document') {
        if (this.#responses.length >= 8) this.#error ??= 'G8_BROWSER_RESPONSE_LIMIT';
        else this.#responses.push(e);
      }
    });
    this.#cdp.on('Page.frameNavigated', ({ frame }) => {
      if (this.#closed) return;
      if (this.#frames.size >= 16 && !this.#frames.has(frame.id)) this.#error ??= 'G8_BROWSER_FRAME_LIMIT';
      else this.#frames.set(frame.id, frame.loaderId);
    });
    this.#cdp.on('Network.loadingFailed', e => {
      if (!this.#targetPath) this.#error ??= 'G8_BROWSER_NETWORK_FAILED';
      else if (this.#networkFailures.size >= 8192) this.#error ??= 'G8_BROWSER_NETWORK_LIMIT';
      else this.#networkFailures.add(e.requestId);
    });
    for (const name of ['childNodeInserted', 'childNodeRemoved', 'attributeModified', 'attributeRemoved', 'characterDataModified'])
      this.#cdp.on('DOM.' + name, () => { this.#events++; this.#revision++; });
    await this.#cdp.send('Network.enable', { maxTotalBufferSize: 512_000, maxResourceBufferSize: 256_000 });
    await this.#cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await this.#cdp.send('Network.setBypassServiceWorker', { bypass: true });
    // DOMSnapshot/parse5 paths count whitespace nodes. The frontend DOM agent
    // must enumerate the same nodes before binding an index to backendNodeId.
    await this.#cdp.send('DOM.enable',this.#targetPath ? {includeWhitespace:'all'} : {});
    await this.#cdp.send('Debugger.enable');
    await this.#cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: observerSource, worldName: world });
  }
  // Call before the navigation, then bind the actual Page.navigate result.
  begin() {
    if (!this.#installed || this.#closed) throw Error('G8_BROWSER_OBSERVER_UNAVAILABLE');
    this.#responses = []; this.#error = null; this.#navigation = null; this.#contexts.clear(); this.#events = 0; this.#baseline = undefined;
    this.#scripts = []; this.#parseScripts = undefined;
    this.#frames.clear();
    this.#networkFailures.clear();
    this.#input = undefined;
  }
  bind(navigation) {
    if (!navigation.loaderId || !navigation.frameId || navigation.errorText || this.#navigation)
      throw Error('G8_BROWSER_NAVIGATION_UNAVAILABLE');
    this.#navigation = navigation;
  }
  async #evaluate(expression, contextId) {
    const r = await this.#cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true });
    if (r.exceptionDetails) throw Error('G8_BROWSER_OBSERVER_EVALUATION_FAILED');
    return r.result.value;
  }
  async armInput(selector, compareOwnedBytes) {
    if (this.#closed || this.#error || !this.#targetPath || this.#input) throw Error('G8_BROWSER_INPUT_PROFILE_UNSUPPORTED');
    const baseline = await this.observe(selector, compareOwnedBytes);
    const contexts = [...this.#contexts].filter(([,frame])=>frame===this.#navigation?.frameId);
    const responses = this.#responses.filter(r=>r.frameId===this.#navigation?.frameId && r.loaderId===this.#navigation?.loaderId);
    if (contexts.length!==1 || responses.length!==1 || !baseline.snapshotPathEqual || !baseline.snapshotNodeBound)
      throw Error('G8_BROWSER_INPUT_BASELINE_UNAVAILABLE');
    const body = await this.#cdp.send('Network.getResponseBody',{requestId:responses[0].requestId});
    const bytes = Buffer.from(body.body,body.base64Encoded?'base64':'utf8');
    try {
      const html = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      const token = randomBytes(32).toString('hex');
      if (!await this.#evaluate(`__traceG8ArmInput(${JSON.stringify(token)},${JSON.stringify(html)},${JSON.stringify(selector)})`,contexts[0][0]))
        throw Error('G8_BROWSER_INPUT_ARM_FAILED');
      const located = locatedDocument(bytes,{allowUtf8Bom:true,targetPath:true});
      this.#input = {baseline,token,tree:located.tree,profile:located.profileSupported,
        context:contexts[0][0],frame:this.#navigation.frameId,loader:this.#navigation.loaderId};
    } finally { bytes.fill(0); }
  }
  async observeInput() {
    // Prototype only. The product still must join this dispatch to A3's sealed
    // input subject and the SAME typed native Ticket; no receipt is issued here.
    const input = this.#input;
    if (!input || this.#closed || this.#error) throw Error('G8_BROWSER_INPUT_NOT_ARMED');
    const result = {...input.baseline,inputDispatchSealed:false,confirmedClaims:0,productCapability:'DISABLED'};
    const sealed = await this.#evaluate(`__traceG8ReadInput(${JSON.stringify(input.token)})`,input.context);
    const s = sealed?.snapshot;
    result.inputDispatchSealed = sealed?.invalid===false && sealed.trusted===true && sealed.eventType==='click';
    result.boundDocumentLoader = this.#frames.get(input.frame)===input.loader && this.#contexts.get(input.context)===input.frame;
    result.snapshotPathEqual = result.inputDispatchSealed && s?.unique===true && s.pathEqual===true &&
      JSON.stringify(pathStructure(s.live,s.targetPath))===JSON.stringify(pathStructure(input.tree,s.targetPath));
    result.targetTouched = s?.targetPathTouched!==false;
    result.ancestorTouched = result.targetTouched;
    result.observationComplete = result.inputDispatchSealed && s?.ready==='complete' && s.htmlOnly===true && s.overflow===false;
    result.charsetEqual = s?.charset==='UTF-8';
    result.mutationProfileSupported = result.mutationProfileSupported && input.profile;
    result.readStable = result.inputDispatchSealed && result.charsetEqual;
    result.mutationCoverage = 'TARGET_PATH_NAVIGATION_TO_TRUSTED_INPUT_DISPATCH';
    result.parserAdmission = parserAdmission(result);
    result.candidateObserved = result.parserAdmission.state==='OBSERVED' && result.offsetCandidateObserved===true;
    return result;
  }
  async observe(selector, compareOwnedBytes) {
    const result = { state: 'UNVERIFIED', parserLineage: 'UNVERIFIED', productCapability: 'DISABLED',
      confirmedClaims: 0, code: 'G8_BROWSER_OFFSETS_AND_CONSUMPTION_UNVERIFIED' };
    let bytes, ownedBytes;
    try {
      if (this.#closed || this.#error || !this.#navigation) throw Error(this.#error ?? 'G8_BROWSER_OBSERVER_UNAVAILABLE');
      const { frameId, loaderId } = this.#navigation;
      if (this.#frames.get(frameId) !== loaderId) throw Error('G8_BROWSER_DOCUMENT_GENERATION_CHANGED');
      const matches = this.#responses.filter(r => r.frameId === frameId && r.loaderId === loaderId);
      const contexts = [...this.#contexts].filter(([, frame]) => frame === frameId);
      if (matches.length !== 1 || contexts.length !== 1) throw Error('G8_BROWSER_OWNER_AMBIGUOUS');
      const { response, requestId } = matches[0];
      if (this.#networkFailures.has(requestId)) throw Error('G8_BROWSER_NETWORK_FAILED');
      if (response.status !== 200 || response.mimeType !== 'text/html' || response.protocol !== 'http/1.1' ||
          response.fromDiskCache || response.fromServiceWorker || response.fromPrefetchCache)
        throw Error('G8_BROWSER_RESPONSE_PROFILE_UNSUPPORTED');
      const headers = {};
      for (const [key,value] of Object.entries(response.headers)) {
        const normalized = key.toLowerCase();
        if (Object.hasOwn(headers,normalized)) throw Error('G8_DECODER_TRANSPORT_AMBIGUOUS');
        headers[normalized] = value;
      }
      if (headers['content-encoding'])
        throw Error('G8_BROWSER_DECODER_PROFILE_UNSUPPORTED');
      const body = await this.#cdp.send('Network.getResponseBody', { requestId });
      bytes = Buffer.from(body.body, body.base64Encoded ? 'base64' : 'utf8');
      if (bytes.length > 256_000)
        throw Error('G8_BROWSER_BODY_PROFILE_UNSUPPORTED');
      // Transient exact comparison, no persisted body/hash. A caller comparison
      // is an observation seam and cannot certify the browser decoder input.
      const observed = await compareOwnedBytes(bytes);
      if (observed?.ownedBytes instanceof Uint8Array && observed.ownedBytes.length <= 256_000) {
        ownedBytes = Buffer.from(observed.ownedBytes);
        observed.ownedBytes.fill(0);
      }
      const encoding = await this.#evaluate('document.characterSet',contexts[0][0]);
      const decoder = decoderWitness(ownedBytes ?? bytes,headers['content-type'],encoding);
      const html = decoder.decoded.text;
      result.decoder = decoder.observation;
      // CDP text may omit the BOM. Compare the original producer's strict
      // decoding with CDP's response text, preserving original-byte offsets.
      // This does not turn CDP text into a socket/consumption certificate.
      result.decodedBodyEqual = ownedBytes !== undefined && !body.base64Encoded && html === body.body;
      result.originalBytesObserved = ownedBytes !== undefined;
      // Hashes exist only transiently, never on the wire/report. CDP's decoded
      // text omits an UTF8 BOM; strict decoder authority reconstructs that prefix.
      const cdpBytes = body.base64Encoded ? bytes : Buffer.concat([
        ownedBytes?.subarray(0,decoder.observation.bomBytes ?? 0) ?? Buffer.alloc(0), bytes]);
      result.responseBodyHashEqual = ownedBytes !== undefined &&
        createHash('sha256').update(ownedBytes).digest().equals(createHash('sha256').update(cdpBytes).digest());
      if (cdpBytes !== bytes) cdpBytes.fill(0);
      const located = locatedDocument(ownedBytes ?? bytes, { allowUtf8Bom: true,targetPath:this.#targetPath });
      const producer = {
        bodyEqual: observed?.bodyEqual === true,
        sourceObserved: observed?.sourceObserved === true,
        nativeCompleted: observed?.nativeCompleted === true,
        ledgerState: observed?.ledgerState === 'OBSERVED' ? 'OBSERVED' : 'UNVERIFIED',
        ledgerCode: observed?.ledgerCode === 'G8_COMPLETION_MANAGED_HISTORY_ONLY' ?
          'G8_COMPLETION_MANAGED_HISTORY_ONLY' : 'G8_COMPLETION_UNVERIFIED',
        emitterOwnership: observed?.emitterOwnership === 'OBSERVED' && observed?.emitterCode === 'G8_COMPLETION_EMITTER_SAME_OWNER_ONLY' ?
          'OBSERVED' : 'UNVERIFIED',
        hostCertificate: 'UNVERIFIED',
        // Fixture telemetry only; this boolean cannot certify sourceClosure.
        buildTransactionObserved: observed?.buildTransactionObserved === true,
        sourceRanges: Number.isSafeInteger(observed?.sourceRanges) && observed.sourceRanges >= 0 && observed.sourceRanges <= 8192 ? observed.sourceRanges : 0
      };
      result.producer = producer;
      const snapshot = await this.#evaluate(`__traceG8Observation(${JSON.stringify(html)},${JSON.stringify(selector)})`, contexts[0][0]);
      const revision = this.#revision;
      const document = await this.#cdp.send('DOM.getDocument', { depth: -1, pierce: false });
      const domSnapshot = snapshotDocument(await this.#cdp.send('DOMSnapshot.captureSnapshot',
        { computedStyles:[], includePaintOrder:false, includeDOMRects:false }),frameId);
      result.documentEqual = JSON.stringify(cdpTree(document.root)) === JSON.stringify(snapshot.replay);
      result.locatedDocumentEqual = JSON.stringify(located.tree) === JSON.stringify(snapshot.replay);
      result.locatedProfileSupported = located.profileSupported;
      // Drain observer again after CDP enumeration to reject a raced mutation.
      const final = await this.#evaluate(`__traceG8Observation(${JSON.stringify(html)},${JSON.stringify(selector)})`, contexts[0][0]);
      if (this.#frames.get(frameId) !== loaderId || this.#contexts.get(contexts[0][0]) !== frameId)
        throw Error('G8_BROWSER_DOCUMENT_GENERATION_CHANGED');
      result.targetEqual = final.targetEqual; result.pathEqual = final.pathEqual;
      result.targetTouched = final.targetTouched; result.unique = final.unique;
      result.ancestorTouched = final.ancestorTouched;
      if (this.#targetPath) {
        result.targetTouched = final.targetPathTouched;
        result.ancestorTouched = final.targetPathTouched;
      }
      result.boundDocumentLoader = this.#frames.get(frameId) === loaderId &&
        matches[0].loaderId === loaderId && this.#contexts.get(contexts[0][0]) === frameId;
      result.snapshotPathEqual = final.unique && final.pathEqual &&
        JSON.stringify(pathStructure(domSnapshot.tree,final.targetPath)) ===
        JSON.stringify(pathStructure(located.tree,final.targetPath));
      let snapshotNode = domSnapshot.root, liveNode = document.root;
      if (final.unique) for (const index of final.targetPath) {
        snapshotNode = snapshotNode?.children?.[index]; liveNode = liveNode?.children?.[index];
      }
      result.snapshotNodeBound = final.unique && Number.isSafeInteger(snapshotNode?.backendNodeId) &&
        snapshotNode.backendNodeId > 0 && snapshotNode.backendNodeId === liveNode?.backendNodeId;
      result.initialInsertions = final.initialInsertions; result.observedMutationRecords = final.mutations;
      result.cdpMutationEvents = this.#events;
      result.readStable = revision === this.#revision && snapshot.mutations === final.mutations;
      result.charsetEqual = final.charset === 'UTF-8';
      result.observationComplete = final.ready === 'complete' && final.htmlOnly && !final.overflow;
      // Freeze parse-time script observation on the first complete read. Later
      // edits are scoped by the persistent document-start MutationObserver.
      if (this.#parseScripts === undefined && result.observationComplete) {
        this.#parseScripts = this.#scripts.filter(id => {
          const context = this.#allContexts.get(id);
          return !context || context.auxData?.frameId !== frameId || context.name !== world;
        }).length;
      }
      result.parseTimeScripts = this.#parseScripts ?? this.#scripts.length;
      result.mutationProfileSupported = located.profileSupported && (this.#targetPath || result.parseTimeScripts === 0);
      result.mutationCoverage = result.mutationProfileSupported ?
        (this.#targetPath ? 'TARGET_PATH_DOCUMENT_START_OBSERVER' : 'SCRIPT_FREE_DOCUMENT_START_OBSERVER') : 'UNVERIFIED';
      this.#baseline ??= (this.#targetPath ? result.snapshotPathEqual : result.documentEqual) && result.readStable && result.observationComplete;
      result.initialDocumentEqual = this.#baseline;
      if (final.unique && final.pathEqual && result.locatedDocumentEqual) {
        try {
          result.locatedTarget = (this.#targetPath ? mapLocatedOpening : mapLocatedTarget)(located,final.targetPath,observed?.emitterRanges,observed?.byteLength);
          let node = document.root;
          for (const index of final.targetPath) node = node?.children?.[index];
          if (!Number.isSafeInteger(node?.backendNodeId) || node.backendNodeId <= 0)
            throw Error('G8_LOCATED_RAW_NODE_UNAVAILABLE');
          result.locatedTarget.backendNodeId = node.backendNodeId;
          result.offsetCandidateObserved = true;
          // Observation only: these rows are carried from the SAME completed
          // native ticket. No plain row can issue a host certificate/admission.
          const rows = observed?.helperRows;
          result.helperOutputCoverage = Array.isArray(rows) && rows.length <= 8192 ?
            [...new Set(rows.filter(h => result.locatedTarget.owners.some(o => o.occurrence === h.occurrence && o.page === h.page && o.site === h.site))
              .map(h => ['NO_HELPERS','IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY','SLOT_FLAGS_AND_OUTPUT_IDENTITIES_ONLY'].includes(h.mutationCoverage) ?
                h.mutationCoverage : 'UNVERIFIED'))] : ['UNVERIFIED'];
      result.helperSetObserved = Array.isArray(rows) && rows.length > 0 && rows.length <= 8192 &&
            result.locatedTarget.owners.every(owner => {
              const matching = rows.filter(h => h.occurrence === owner.occurrence && h.page === owner.page && h.site === owner.site);
              if (matching.length !== 1) return false;
              const h = matching[0];
              return h.state === 'OBSERVED' && h.code === 'G8_COMPLETION_HELPER_SAME_EMITTER_ONLY' &&
                Number.isSafeInteger(h.executionCount) && (h.mutationCoverage === 'NO_HELPERS' ? h.executionCount === 0 :
                  ['IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY','SLOT_FLAGS_AND_OUTPUT_IDENTITIES_ONLY'].includes(h.mutationCoverage) &&
                    h.executionCount > 0 && h.executionCount <= 1024);
            });
        } catch(e) {
          delete result.locatedTarget;
          result.offsetCode = /^G8_[A-Z0-9_]+$/.test(e.message) ? e.message : 'G8_LOCATED_MAPPING_FAILED';
          result.offsetCandidateObserved = false;
        }
      } else result.offsetCandidateObserved = false;
      result.parserAdmission = parserAdmission(result);
      result.candidateObserved = result.parserAdmission.state === 'OBSERVED' && producer.sourceObserved === true &&
        producer.emitterOwnership === 'OBSERVED' &&
        producer.nativeCompleted === true && producer.ledgerState === 'OBSERVED' && this.#baseline && result.unique &&
        result.targetEqual && result.pathEqual && !result.targetTouched && !result.ancestorTouched && result.readStable &&
        result.charsetEqual && result.observationComplete && result.mutationProfileSupported && result.helperSetObserved === true;
      result.offsetCandidateObserved &&= result.candidateObserved;
      if (!result.offsetCandidateObserved) delete result.locatedTarget;
      if (!result.candidateObserved) result.code = final.overflow ? 'G8_BROWSER_MUTATION_LIMIT' :
        result.targetTouched ? 'G8_BROWSER_TARGET_MUTATED' : result.ancestorTouched ? 'G8_BROWSER_ANCESTOR_MUTATED' :
        result.parserAdmission.state !== 'OBSERVED' ? result.parserAdmission.code : 'G8_BROWSER_OBSERVATION_MISMATCH';
      return result;
    } catch (e) {
      result.code = /^G8_[A-Z0-9_]+$/.test(e.message) ? e.message : 'G8_BROWSER_OBSERVATION_FAILED';
      result.candidateObserved = false; result.offsetCandidateObserved = false; delete result.locatedTarget; return result;
    } finally { bytes?.fill(0); ownedBytes?.fill(0); }
  }
  close() { this.#closed = true; this.#input = undefined; this.#contexts.clear(); this.#allContexts.clear(); this.#frames.clear(); this.#responses = []; this.#scripts = []; }
}
