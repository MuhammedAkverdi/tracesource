using System.Text.Json;

namespace Trace.Browser.Trace;

/// <summary>
/// The page-side NEXT INTERACTION listener.
///
/// V10: it finds the clicked element from composedPath, walks to the nearest
/// [data-trace-id] ancestor (build-time instrumentation) and reads that attribute.
///
/// BANK HOTFIX 010: server-rendered pages (ASP.NET MVC Razor, static HTML) carry no
/// build-time attribute. For them the listener also receives the server's runtime
/// locators and resolves a click to a traceId only when, in the live page:
/// the nearest bound element carries the exact source-authored tag and attributes,
/// it is unique in the document, no other interactive element sits between it and
/// the click, and every script on the handler path is byte-identical to the
/// snapshot (hashed inside the page). Anything else is an exact stop code.
///
/// BANK V12.6: independently of the traceId path, the listener normalizes the raw
/// click target to its unique supported actionable ancestor (bounded climb) and
/// matches that element exactly against the server's static structural locators.
/// 0 matches, &gt;1 matches or a non-unique live element fail closed; nothing is
/// ranked, scored or compared by text. A structural match is not source proof.
///
/// V12.7-A2 FIX1: this script no longer installs its listener through the page's
/// (possibly framework-patched) addEventListener and keeps no window global. It
/// hands the listener to the document-start closure (executionStage), and only
/// the host's authenticated arm call (<see cref="Arm"/>) makes the closure
/// install it with the native EventTarget method captured at document start.
/// The closure binds the exact root Event and removes the listener after one
/// click. The arm key and authenticators appear only in the separate strict
/// arm/seal/cancel scripts, never in a function the page could obtain.
///
/// Only `tag`, `traceId`, a stop code and counters/booleans cross the page boundary.
/// DOM text, innerHTML, input and password values, form values, cookies,
/// localStorage, sessionStorage and any header or body are never read; script
/// bytes are hashed in the page and only "verified: yes/no" leaves it.
/// </summary>
internal static class CaptureScript
{
    // Structural capture only; no DOM text, URL query or attribute values.
    public const string ConfidenceScript = """
    (() => {
      if (window.top !== window) return;
      const post = window.chrome.webview.postMessage.bind(window.chrome.webview);
      const query = document.querySelectorAll.bind(document);
      const now = Date.now.bind(Date);
      const key = '__TRACE_OBSERVATION_KEY__';
      let lastClick = -Infinity;
      let pendingForm = null;
      // This immutable checker exposes only a boolean, never the private message key.
      // Form ownership and action/method are sampled at the click and checked again
      // when the browser reports a form navigation, before the old DOM disappears.
      Object.defineProperty(window, '__TRACE_FORM_CHECK__', {value: (method, path, clickStarted) => {
        try {
          const p = pendingForm;
          if (!p || clickStarted !== p.started || now() < p.started || now() >= p.started + 2000 ||
              !p.el.isConnected || p.el.closest('form') !== p.form || p.el.form !== p.form) return false;
          const action = new URL(p.form.action, location.href);
          return action.origin === location.origin && action.pathname === p.path && action.pathname === path &&
            p.form.method.toUpperCase() === p.method && p.method === method;
        } catch { return false; }
      }});
      const unique = s => { try { return query(s).length === 1; } catch { return false; } };
      const ident = s => /^[a-z_][\w-]*$/i.test(s);
      const choose = el => {
        if (ident(el.id || '') && unique('#' + el.id)) return '#' + el.id;
        const tag = el.tagName.toLowerCase();
        for (const c of Array.from(el.classList).filter(ident).sort()) if (unique(tag + '.' + c)) return tag + '.' + c;
        for (const a of Array.from(el.attributes)) if (/^data-[a-z][\w-]*$/i.test(a.name) && unique(tag + '[' + a.name + ']')) return tag + '[' + a.name + ']';
        return tag;
      };
      const capture = event => {
        if (!event.isTrusted) return;
        const started = now();
        if (event.type !== 'click' && started - lastClick < 2000) return;
        if (event.type === 'click') { lastClick = started; pendingForm = null; }
        const target = event.composedPath().find(n => n instanceof Element);
        const el = target && target.closest('button,a,form,input,select,textarea,[role="button"],[onclick],[data-trace-id]');
        if (!el) return;
        const selector = choose(el);
        if (selector.length > 512 || location.pathname.length > 1024) return;
        const matches = query(selector);
        const observed = event.type === 'click' && el.isConnected === true && matches.length === 1 && matches[0] === el;
        if (observed) {
          try {
            const form = el.closest('form');
            if (form && el.form === form) {
              const action = new URL(form.action, location.href);
              if (action.origin === location.origin && ['GET','POST'].includes(form.method.toUpperCase()))
                pendingForm = {el,form,started,path:action.pathname,method:form.method.toUpperCase()};
            }
          } catch { /* No ownership observation. */ }
        }
        const samePageGetForm = !!(observed && pendingForm && pendingForm.method === 'GET' && pendingForm.path === location.pathname);
        post({source:'trace-map-interaction',key,page:location.pathname,selector,event:event.type,observed,started,samePageGetForm});
      };
      for (const name of ['click','change','submit','dblclick']) document.addEventListener(name,capture,true);
    })();
    """;

    /// <summary>Marks messages this listener posts, so unrelated page traffic is ignored.</summary>
    public const string MessageSource = "trace-next-interaction";

    /// <summary>Stop codes the page may report; anything else becomes NO_TRACE_ID.</summary>
    public static readonly IReadOnlySet<string> PageStopCodes = new HashSet<string>(StringComparer.Ordinal)
    {
        "NO_TRACE_ID",
        "LIVE_PAGE_NOT_STATICALLY_INSTRUMENTED",
        "LIVE_ELEMENT_NOT_UNIQUE",
        "LIVE_ELEMENT_BINDING_AMBIGUOUS",
        "LIVE_SCRIPT_IDENTITY_UNVERIFIED",
        "NESTED_INTERACTIVE_ELEMENT"
    };

    /// <summary>BANK V12.6: bounded climb from the raw click target to an actionable ancestor.</summary>
    public const int MaxAncestorDepth = 8;

    /// <summary>BANK V12.6: structural outcomes the page may report; anything else is dropped.</summary>
    public static readonly IReadOnlySet<string> StructuralStates = new HashSet<string>(StringComparer.Ordinal)
    {
        "STRUCTURAL_MATCH_PROVEN",
        "LIVE_STATIC_BINDING_NOT_FOUND",
        "LIVE_STATIC_BINDING_AMBIGUOUS",
        "LIVE_ACTIONABLE_TARGET_NOT_FOUND",
        "LIVE_ACTIONABLE_TARGET_AMBIGUOUS",
        "LIVE_STATIC_LOCATORS_UNAVAILABLE",
        "LIVE_STATIC_MATCH_FAILED"
    };

    /// <summary>
    /// Arms exactly one click. The listener removes itself on the first click, so a
    /// second click cannot be captured without re-arming (V10 section 8).
    /// </summary>
    public static string Install(string nonce, string armId, UiBindingSet? bindings = null, bool requireTrusted = true)
    {
        var quotedNonce = JsonSerializer.Serialize(nonce);
        var quotedArmId = JsonSerializer.Serialize(armId);
        var quotedSource = JsonSerializer.Serialize(MessageSource);
        // Already validated and re-serialized from allow-listed fields only.
        var bindingsJson = (bindings ?? UiBindingSet.Empty).Json;
        var staticJson = (bindings ?? UiBindingSet.Empty).StaticJson;
        var trustedOnly = requireTrusted ? "true" : "false";

        return $$"""
        (() => {
          'use strict';
          try {
            if (typeof window === 'undefined' || !window.chrome || !window.chrome.webview) {
              return '{"status":"LIVE_BROWSER_BRIDGE_NOT_CONNECTED"}';
            }
            if (window.top && window.top !== window) {
              return '{"status":"UNSUPPORTED_FRAME_CONTEXT"}';
            }
            // V12.7-A2 FIX1: the document-start closure owns TRACE's listeners. No
            // window or document property is read, written or deleted here.
            const registry = window.__traceEventRegistryV2;
            if (!registry || typeof registry.executionStage !== 'function') {
              return '{"status":"EXECUTION_REGISTRY_UNAVAILABLE"}';
            }
            const armId = {{quotedArmId}};
            const state = { nonce: {{quotedNonce}} };
            const bindings = {{bindingsJson}};
            // BANK V12.6: validated static structural locators (server authority).
            const staticLocators = {{staticJson}};
            const post = (payload) => {
              try { window.chrome.webview.postMessage(payload); } catch (_) {}
            };

            const sha256Hex = (bytes) => {
              const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
              const length = bytes.length;
              const total = ((length + 9 + 63) >> 6) << 6;
              const message = new Uint8Array(total);
              message.set(bytes);
              message[length] = 0x80;
              const view = new DataView(message.buffer);
              view.setUint32(total - 8, Math.floor(length / 0x20000000));
              view.setUint32(total - 4, (length << 3) >>> 0);
              const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
              const W = new Uint32Array(64);
              const rotr = (x, n) => (x >>> n) | (x << (32 - n));
              for (let offset = 0; offset < total; offset += 64) {
                for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4);
                for (let i = 16; i < 64; i++) {
                  const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
                  const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
                  W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
                }
                let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
                for (let i = 0; i < 64; i++) {
                  const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
                  const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
                  h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
                }
                H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
              }
              return Array.from(H, x => x.toString(16).padStart(8, '0')).join('');
            };

            // Live scripts on the handler path must be the snapshot bytes. Hashed here;
            // only the set of verified requirement keys is kept.
            const requirementKey = (s) => s.kind + ':' + (s.path || '') + ':' + s.sha256;
            const verified = new Set();
            // Counts only: why a requirement could not be verified.
            const scriptStats = { required: 0, verified: 0, tagMissing: 0, fetchFailed: 0, hashMismatch: 0, inlineMismatch: 0 };
            const verification = (async () => {
              const required = new Map();
              for (const binding of bindings) for (const s of binding.locator.scripts) required.set(requirementKey(s), s);
              scriptStats.required = required.size;
              if (required.size === 0) return;
              const scripts = Array.from(document.scripts);
              const inlineHashes = new Map();
              const inlineHash = (s) => {
                if (!inlineHashes.has(s)) inlineHashes.set(s, sha256Hex(new TextEncoder().encode(s.textContent || '')));
                return inlineHashes.get(s);
              };
              for (const [key, s] of required) {
                if (s.kind === 'INLINE_SCRIPT') {
                  if (scripts.some(el => !el.src && inlineHash(el) === s.sha256)) verified.add(key);
                  else scriptStats.inlineMismatch += 1;
                  continue;
                }
                const wanted = '/' + s.path.toLowerCase();
                let tagFound = false;
                let fetched = false;
                for (const el of scripts) {
                  let url = null;
                  try { url = el.src ? new URL(el.src, location.href) : null; } catch (_) { url = null; }
                  if (!url || url.origin !== location.origin || url.pathname.toLowerCase() !== wanted) continue;
                  tagFound = true;
                  try {
                    const response = await fetch(url.href, { credentials: 'same-origin', cache: 'force-cache' });
                    if (!response.ok) continue;
                    fetched = true;
                    if (sha256Hex(new Uint8Array(await response.arrayBuffer())) === s.sha256) { verified.add(key); break; }
                  } catch (_) {}
                }
                if (verified.has(key)) continue;
                if (!tagFound) scriptStats.tagMissing += 1;
                else if (!fetched) scriptStats.fetchFailed += 1;
                else scriptStats.hashMismatch += 1;
              }
              scriptStats.verified = verified.size;
            })();

            const matchesLocator = (el, locator) => {
              if (!el || !el.tagName || el.tagName.toLowerCase() !== locator.tag) return false;
              if (locator.kind === 'ELEMENT_ID' && el.id !== locator.id) return false;
              for (const name of Object.keys(locator.attributes)) {
                if (el.getAttribute(name) !== locator.attributes[name]) return false;
              }
              return true;
            };
            const liveCount = (locator) => {
              if (locator.kind === 'ELEMENT_ID') {
                return document.querySelectorAll('[id="' + CSS.escape(locator.id) + '"]').length;
              }
              return Array.from(document.querySelectorAll(locator.tag + '[onclick]'))
                .filter(el => el.getAttribute('onclick') === locator.attributes.onclick).length;
            };
            const interactive = (el) => {
              const tag = el.tagName ? el.tagName.toLowerCase() : '';
              return ['a', 'button', 'input', 'select', 'textarea', 'label', 'summary'].includes(tag) ||
                el.hasAttribute('onclick') || el.getAttribute('role') === 'button';
            };

            // ------------------------------------------------------- BANK V12.6
            const MAX_ANCESTOR_DEPTH = {{MaxAncestorDepth}};
            const boundIds = new Set(staticLocators
              .filter(item => item.locator.binding !== null && item.locator.binding !== 'INLINE_ONCLICK')
              .map(item => item.locator.attributes.id));
            const lowerTag = (el) => (el && el.tagName ? el.tagName.toLowerCase() : '');
            // Supported actionable elements only; a generic element is never guessed.
            const actionable = (el, isTarget = false) => {
              const tag = lowerTag(el);
              if (tag === '' || tag === 'html' || tag === 'body') return false;
              if (tag === 'button' || tag === 'select' || tag === 'textarea') return true;
              if (tag === 'form') return isTarget;
              if (tag === 'input') {
                const type = (el.getAttribute('type') || '').toLowerCase();
                return type !== 'hidden';
              }
              if (tag === 'a') return el.hasAttribute('href');
              if (el.hasAttribute('onclick')) return true;
              const id = el.getAttribute('id');
              return id !== null && boundIds.has(id);
            };
            const onclickHashes = new Map();
            const onclickHash = (el) => {
              if (!onclickHashes.has(el)) {
                onclickHashes.set(el, sha256Hex(new TextEncoder().encode((el.getAttribute('onclick') || '').replace(/\r\n?/g, '\n'))));
              }
              return onclickHashes.get(el);
            };
            const matchesStatic = (el, locator) => {
              if (lowerTag(el) !== locator.tag) return false;
              for (const name of Object.keys(locator.attributes)) {
                if (el.getAttribute(name) !== locator.attributes[name]) return false;
              }
              if (locator.href && !el.hasAttribute('href')) return false;
              if (locator.onclickSha256 !== null && (!el.hasAttribute('onclick') || onclickHash(el) !== locator.onclickSha256)) return false;
              if (locator.ancestry !== null) {
                let current = el.parentElement;
                for (const tag of locator.ancestry.tags) {
                  if (!current || lowerTag(current) !== tag) return false;
                  current = current.parentElement;
                }
                if (!current || lowerTag(current) !== locator.ancestry.anchorTag || current.getAttribute('id') !== locator.ancestry.anchorId) return false;
              }
              return true;
            };
            const liveStaticCount = (locator) => {
              const candidates = locator.attributes.id !== undefined
                ? document.querySelectorAll('[id="' + CSS.escape(locator.attributes.id) + '"]')
                : document.getElementsByTagName(locator.tag);
              let count = 0;
              for (const el of candidates) if (matchesStatic(el, locator)) count++;
              return count;
            };
            // Exact, fail closed: 0 / >1 static matches or a non-unique live element
            // never produce a structural match. Tags, counts and the server's opaque
            // locatorId only.
            const structuralMatch = (clicked) => {
              const result = { state: null, rawTarget: lowerTag(clicked) || null, actionableTarget: null, ancestorDepth: null,
                locatorId: null, action: null, binding: null, staticMatches: 0, liveMatches: 0 };
              let found = null;
              let depth = 0;
              let extra = false;
              let d = 0;
              for (let el = clicked; el && el.nodeType === 1; el = el.parentElement, d++) {
                if (!actionable(el, el === clicked)) continue;
                if (found === null) {
                  if (d > MAX_ANCESTOR_DEPTH) break;
                  found = el;
                  depth = d;
                } else {
                  extra = true;
                  break;
                }
              }
              if (found === null) { result.state = 'LIVE_ACTIONABLE_TARGET_NOT_FOUND'; return result; }
              result.actionableTarget = lowerTag(found);
              result.ancestorDepth = depth;
              if (extra) { result.state = 'LIVE_ACTIONABLE_TARGET_AMBIGUOUS'; return result; }
              if (staticLocators.length === 0) { result.state = 'LIVE_STATIC_LOCATORS_UNAVAILABLE'; return result; }
              const matched = staticLocators.filter(item => matchesStatic(found, item.locator));
              result.staticMatches = Math.min(matched.length, 1000);
              if (matched.length === 0) { result.state = 'LIVE_STATIC_BINDING_NOT_FOUND'; return result; }
              if (matched.length > 1) { result.state = 'LIVE_STATIC_BINDING_AMBIGUOUS'; return result; }
              result.liveMatches = Math.min(liveStaticCount(matched[0].locator), 1000);
              if (result.liveMatches !== 1) { result.state = 'LIVE_STATIC_BINDING_AMBIGUOUS'; return result; }
              result.state = 'STRUCTURAL_MATCH_PROVEN';
              result.locatorId = matched[0].locatorId;
              result.action = matched[0].locator.action;
              result.binding = matched[0].locator.binding;
              return result;
            };

            // Called once by the document-start closure for the bound click, after it
            // removed TRACE's listeners.
            const listener = (event) => {
              if ({{trustedOnly}} && event.isTrusted !== true) return;
              if (event.target && event.target.ownerDocument && event.target.ownerDocument !== document) {
                post({ source: {{quotedSource}}, nonce: state.nonce, status: 'FRAME_REJECTED', error: 'UNSUPPORTED_FRAME_CONTEXT' });
                return;
              }
              const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
              const clicked = path.find(item => item instanceof Element) || null;
              // Structural positions only. No id/name/text/value/URL leaves the page.
              const targetPath = [];
              for (let el = clicked; el && el.nodeType === 1 && targetPath.length < 16; el = el.parentElement) {
                let position = 0;
                for (let sibling = el.previousElementSibling; sibling; sibling = sibling.previousElementSibling) position++;
                targetPath.push(position);
              }
              if (clicked && clicked.ownerDocument && clicked.ownerDocument !== document) {
                post({ source: {{quotedSource}}, nonce: state.nonce, status: 'FRAME_REJECTED', error: 'UNSUPPORTED_FRAME_CONTEXT' });
                return;
              }
              const submitter = event.submitter instanceof Element ? event.submitter : null;
              const withId = (clicked && typeof clicked.closest === 'function' ? clicked.closest('[data-trace-id]') : null) ||
                             (submitter && typeof submitter.closest === 'function' ? submitter.closest('[data-trace-id]') : null);
              let located = null;
              let nested = false;
              for (let el = clicked; el && el.nodeType === 1; el = el.parentElement) {
                if (el === withId) break;
                const matches = bindings.filter(binding => matchesLocator(el, binding.locator));
                if (matches.length > 0) { located = { el, matches }; break; }
                if (el !== clicked && interactive(el)) nested = true;
              }
              if (!located && submitter) {
                for (let el = submitter; el && el.nodeType === 1; el = el.parentElement) {
                  if (el === withId) break;
                  const matches = bindings.filter(binding => matchesLocator(el, binding.locator));
                  if (matches.length > 0) { located = { el, matches }; break; }
                  if (el !== submitter && interactive(el)) nested = true;
                }
              }
              const counters = {
                availableBindings: bindings.length,
                staticLocators: staticLocators.length,
                traceIdElements: document.querySelectorAll('[data-trace-id]').length,
                runtimeLocatorElements: bindings.filter(binding => liveCount(binding.locator) > 0).length,
                clickedHadTraceId: !!(clicked && typeof clicked.hasAttribute === 'function' && clicked.hasAttribute('data-trace-id')) ||
                                   !!(submitter && typeof submitter.hasAttribute === 'function' && submitter.hasAttribute('data-trace-id')),
                ancestorHadTraceId: (!!withId && withId !== clicked && withId !== submitter),
                clickedLocatorMatch: !!located && (located.el === clicked || located.el === submitter),
                buildIdentityPresent: typeof window.__traceBuildIdentity !== 'undefined' && window.__traceBuildIdentity !== null
              };
              let structural = null;
              try { structural = structuralMatch(clicked); } catch (_) { structural = { state: 'LIVE_STATIC_MATCH_FAILED' }; }
              const send = (fields) => post(Object.assign({ source: {{quotedSource}}, nonce: state.nonce, status: 'CAPTURED', counters, targetPath, structural }, fields));
              const tagOf = (el) => (el && el.tagName ? el.tagName.toLowerCase() : null);

              if (!located) {
                // V10 path: the nearest build-time instrumented element.
                const traceable = withId || clicked || submitter;
                const traceId = traceable && typeof traceable.getAttribute === 'function' ? traceable.getAttribute('data-trace-id') : null;
                if (typeof traceId === 'string') { send({ tag: tagOf(traceable), traceId, binding: 'BUILD_ATTRIBUTE' }); return; }
                const instrumented = counters.traceIdElements > 0 || counters.runtimeLocatorElements > 0;
                send({ tag: tagOf(traceable), traceId: null, reason: instrumented ? 'NO_TRACE_ID' : 'LIVE_PAGE_NOT_STATICALLY_INSTRUMENTED' });
                return;
              }
              const tag = tagOf(located.el);
              if (located.matches.length !== 1) { send({ tag, traceId: null, reason: 'LIVE_ELEMENT_BINDING_AMBIGUOUS' }); return; }
              if (nested) { send({ tag, traceId: null, reason: 'NESTED_INTERACTIVE_ELEMENT' }); return; }
              const binding = located.matches[0];
              if (liveCount(binding.locator) !== 1) { send({ tag, traceId: null, reason: 'LIVE_ELEMENT_NOT_UNIQUE' }); return; }
              const scriptsVerified = binding.locator.scripts.every(s => verified.has(requirementKey(s)));
              counters.scriptsVerified = scriptsVerified;
              counters.scriptStats = scriptStats;
              if (!scriptsVerified) { send({ tag, traceId: null, reason: 'LIVE_SCRIPT_IDENTITY_UNVERIFIED' }); return; }
              send({ tag, traceId: binding.traceId, binding: 'RUNTIME_LOCATOR' });
            };
            // Returns true when focus moved into a frame: the closure then removes
            // TRACE's listeners and this arm ends as FRAME_REJECTED.
            const frameListener = () => {
              const frame = document.activeElement;
              if (!(frame instanceof HTMLIFrameElement)) return false;
              let sameOrigin = false;
              try { sameOrigin = !!frame.contentDocument; } catch (_) {}
              post({ source: {{quotedSource}}, nonce: state.nonce, status: 'FRAME_REJECTED',
                error: sameOrigin ? 'LIVE_UNSUPPORTED_FRAME_CONTEXT' : 'LIVE_UNSUPPORTED_FRAME_ORIGIN' });
              return true;
            };
            // Finish bounded script verification before reporting ready. A Razor
            // form may navigate immediately after its click; posting the exact
            // result must therefore be synchronous inside the capture listener.
            Promise.race([verification, new Promise(resolve => setTimeout(resolve, 10000))]).then(() => {
              let staged = false;
              try { staged = registry.executionStage(armId, listener, frameListener) === true; } catch (_) { staged = false; }
              post({ source: {{quotedSource}}, nonce: state.nonce, status: staged ? 'LISTENER_READY' : 'LISTENER_FAILED' });
            }).catch(() => post({ source: {{quotedSource}}, nonce: state.nonce, status: 'LISTENER_FAILED' }));
            return '{"status":"INSTALLING"}';
          } catch (_) {
            return '{"status":"LIVE_DOM_LISTENER_NOT_ATTACHED"}';
          }
        })()
        """;
    }

    /// <summary>
    /// V12.7-A2 FIX1: the host's authenticated arm. Strict, and it calls nothing but
    /// the non-configurable, frozen document-start API, so no page function runs
    /// while the arm key and authenticator are in scope. The closure returns an
    /// HMAC acknowledgement that the host verifies; a page imitation cannot.
    /// </summary>
    public static string Arm(ExecutionAuthority authority, bool selectRealmClean = false) =>
        Control("executionArm", authority.ArmId, "window", JsonSerializer.Serialize(authority.ArmKeyForScript), JsonSerializer.Serialize(authority.ArmAuth),
            authority.RequireTrusted ? "true" : "false", JsonSerializer.Serialize(authority.EventType),
            selectRealmClean ? JsonSerializer.Serialize(authority.SelectRealmAuth) : "null");

    /// <summary>Seals the interaction after its dispatch completed (a later renderer task).</summary>
    public static string Seal(ExecutionAuthority authority) => Control("executionSeal", authority.ArmId, "window", JsonSerializer.Serialize(authority.SealAuth));

    /// <summary>Disarms on timeout, navigation, lock or a second press of the button.</summary>
    public static string Cancel(ExecutionAuthority authority) => Control("executionDisarm", authority.ArmId, "window", JsonSerializer.Serialize(authority.DisarmAuth));

    /// <summary>V12.7 NAV: host-authenticated navigation witness arm for the exact A2 arm identity.</summary>
    public static string NavArm(HostCapability capability, ExecutionAuthority authority, string kind)
    {
        var (document, epoch) = authority.AckIdentity;
        return NavControl("arm", authority.ArmId, JsonSerializer.Serialize(authority.ArmKeyForScript), JsonSerializer.Serialize(kind),
            JsonSerializer.Serialize(capability.Mac("navarm|" + authority.ArmId + "|" + authority.ArmKeyForScript + "|" + kind)),
            JsonSerializer.Serialize(document ?? ""), epoch.ToString(System.Globalization.CultureInfo.InvariantCulture));
    }

    /// <summary>V12.7 NAV: disarms the navigation witness of this arm.</summary>
    public static string NavDisarm(HostCapability capability, ExecutionAuthority authority) =>
        NavControl("disarm", authority.ArmId, JsonSerializer.Serialize(capability.Mac("navdisarm|" + authority.ArmId)));

    private static string NavControl(string method, string armId, params string[] arguments)
    {
        var list = string.Join(", ", new[] { JsonSerializer.Serialize(armId) }.Concat(arguments));
        return $$"""
        (() => {
          'use strict';
          try {
            const witness = window.__traceNavWitness;
            if (!witness || typeof witness.{{method}} !== 'function') return 'REFUSED|WITNESS_UNAVAILABLE';
            const result = witness.{{method}}({{list}});
            return typeof result === 'string' ? result : null;
          } catch (_) {
            return 'REFUSED|ERROR';
          }
        })()
        """;
    }

    /// <summary>Local testbed only: the closure's diagnostic JSON for one interaction.</summary>
    public static string Snapshot(ExecutionAuthority authority, string window = "window") =>
        Control("executionSnapshot", authority.ArmId, window, JsonSerializer.Serialize(authority.SnapshotAuth));

    private static string Control(string method, string armId, string window, params string[] arguments)
    {
        var list = string.Join(", ", new[] { JsonSerializer.Serialize(armId) }.Concat(arguments));
        return $$"""
        (() => {
          'use strict';
          try {
            const registry = {{window}}.__traceEventRegistryV2;
            if (!registry || typeof registry.{{method}} !== 'function') return 'REFUSED|REGISTRY_UNAVAILABLE';
            const result = registry.{{method}}({{list}});
            return typeof result === 'string' ? result : null;
          } catch (_) {
            return 'REFUSED|ERROR';
          }
        })()
        """;
    }
}

/// <summary>Counters and booleans only; never page content.</summary>
internal sealed record CaptureCounters(
    int AvailableBindings,
    int TraceIdElements,
    int RuntimeLocatorElements,
    bool ClickedHadTraceId,
    bool AncestorHadTraceId,
    bool ClickedLocatorMatch,
    bool BuildIdentityPresent,
    bool? ScriptsVerified,
    string? ScriptStats = null,
    int StaticLocators = 0)
{
    public static CaptureCounters? Parse(JsonElement? value)
    {
        if (value is not { ValueKind: JsonValueKind.Object } obj) return null;
        static int Count(JsonElement? item) =>
            item is { ValueKind: JsonValueKind.Number } n && n.TryGetInt32(out var v) && v >= 0 ? Math.Min(v, 1_000_000) : 0;
        static bool Flag(JsonElement? item) => item is { ValueKind: JsonValueKind.True };
        var verified = Js.Get(obj, "scriptsVerified");
        var stats = Js.Get(obj, "scriptStats");
        string? scriptStats = stats is { ValueKind: JsonValueKind.Object }
            ? $"gerekli {Count(Js.Get(stats, "required"))}, dogrulanan {Count(Js.Get(stats, "verified"))}, script etiketi yok {Count(Js.Get(stats, "tagMissing"))}, indirilemedi {Count(Js.Get(stats, "fetchFailed"))}, script hash farkli {Count(Js.Get(stats, "hashMismatch"))}, inline hash farkli {Count(Js.Get(stats, "inlineMismatch"))}"
            : null;
        return new CaptureCounters(
            Count(Js.Get(obj, "availableBindings")),
            Count(Js.Get(obj, "traceIdElements")),
            Count(Js.Get(obj, "runtimeLocatorElements")),
            Flag(Js.Get(obj, "clickedHadTraceId")),
            Flag(Js.Get(obj, "ancestorHadTraceId")),
            Flag(Js.Get(obj, "clickedLocatorMatch")),
            Flag(Js.Get(obj, "buildIdentityPresent")),
            verified is { ValueKind: JsonValueKind.True } ? true : verified is { ValueKind: JsonValueKind.False } ? false : null,
            scriptStats,
            Count(Js.Get(obj, "staticLocators")));
    }

    public string Describe() =>
        $"data-trace-id: {TraceIdElements} | statik baglama: {AvailableBindings} | statik yapisal locator: {StaticLocators} | sayfada eslesen: {RuntimeLocatorElements} | tiklanan: {(ClickedHadTraceId || ClickedLocatorMatch ? "EVET" : "HAYIR")}" +
        $" | ust eleman: {(AncestorHadTraceId ? "EVET" : "HAYIR")} | build kimligi: {(BuildIdentityPresent ? "EVET" : "HAYIR")}" +
        (!BuildIdentityPresent ? " (LIVE_STATIC_BUILD_ID_UNAVAILABLE)" : string.Empty) +
        (ScriptsVerified is { } verified ? $" | canli script dogrulama: {(verified ? "EVET" : "HAYIR")}" : string.Empty) +
        (ScriptStats is { } stats ? $" ({stats})" : string.Empty);
}

/// <summary>What the page-side listener reported. Nothing else may be added here.</summary>
internal sealed record CaptureMessage(string Status, string? Nonce, string? Tag, string? TraceId, string? Error,
    string? Reason = null, string? Binding = null, CaptureCounters? Counters = null, string? TargetPath = null,
    StructuralMatch? Structural = null)
{
    /// <summary>
    /// Parses a host message, keeping only the permitted fields. Any other property
    /// the page may have attached is dropped rather than carried along.
    /// </summary>
    public static CaptureMessage? Parse(string json)
    {
        JsonElement root;
        try
        {
            root = JsonDocument.Parse(json).RootElement;
        }
        catch (JsonException)
        {
            return null;
        }

        if (Js.AsString(Js.Get(root, "source")) != CaptureScript.MessageSource) return null;

        var reason = Js.AsString(Js.Get(root, "reason"));
        var binding = Js.AsString(Js.Get(root, "binding"));
        var tag = StructuralMatch.SafeTag(Js.AsString(Js.Get(root, "tag")));
        var positions = Js.Get(root, "targetPath");
        string? targetPath = null;
        if (positions is { ValueKind: JsonValueKind.Array } list && list.GetArrayLength() <= 16 && list.GetArrayLength() > 0 &&
            list.EnumerateArray().All(item => item.ValueKind == JsonValueKind.Number && item.TryGetInt32(out var number) && number is >= 0 and <= 100000))
        {
            targetPath = string.Join('.', list.EnumerateArray().Select(item => item.GetInt32()));
        }
        return new CaptureMessage(
            Status: Js.AsString(Js.Get(root, "status")) ?? "UNKNOWN",
            Nonce: Js.AsString(Js.Get(root, "nonce")),
            Tag: tag,
            TraceId: Js.AsString(Js.Get(root, "traceId")),
            Error: Js.AsString(Js.Get(root, "error")),
            Reason: reason is not null && CaptureScript.PageStopCodes.Contains(reason) ? reason : null,
            Binding: binding is "BUILD_ATTRIBUTE" or "RUNTIME_LOCATOR" ? binding : null,
            Counters: CaptureCounters.Parse(Js.Get(root, "counters")),
            TargetPath: targetPath,
            Structural: StructuralMatch.Parse(Js.Get(root, "structural")));
    }
}

/// <summary>
/// BANK V12.6: the page's structural match report, grammar-checked field by field.
/// It is a claim from the page, never authority: the controller accepts
/// STRUCTURAL_MATCH_PROVEN only for a locatorId, action and binding present in the
/// server set it armed with. Tags, bounded counts, enums and the opaque id only.
/// </summary>
internal sealed record StructuralMatch(string State, string? RawTarget, string? ActionableTarget, int? AncestorDepth,
    string? LocatorId, string? Action, string? Binding, int StaticMatches, int LiveMatches)
{
    public const string Proven = "STRUCTURAL_MATCH_PROVEN";
    public const string NotAuthoritative = "LIVE_STATIC_LOCATOR_NOT_AUTHORITATIVE";

    private static readonly HashSet<string> Actions = new(StringComparer.Ordinal) { "BUTTON", "SUBMIT_INPUT", "BUTTON_INPUT", "LINK", "BOUND_ELEMENT" };
    private static readonly HashSet<string> Bindings = new(StringComparer.Ordinal) { "INLINE_ONCLICK", "JQUERY_DIRECT", "JQUERY_DELEGATED", "DOM_DIRECT" };

    public bool IsProven => State == Proven;

    public static string? SafeTag(string? tag) =>
        tag is not { Length: >= 1 and <= 32 } || tag[0] is < 'a' or > 'z' ||
        tag.Skip(1).Any(character => character is not (>= 'a' and <= 'z' or >= '0' and <= '9' or '-'))
            ? null
            : tag;

    public static StructuralMatch? Parse(JsonElement? value)
    {
        if (value is not { ValueKind: JsonValueKind.Object } obj) return null;
        var state = Js.AsString(Js.Get(obj, "state"));
        if (state is null || !CaptureScript.StructuralStates.Contains(state)) return null;
        static int Count(JsonElement? item) =>
            item is { ValueKind: JsonValueKind.Number } n && n.TryGetInt32(out var v) && v >= 0 ? Math.Min(v, 1000) : 0;
        var depthValue = Js.Get(obj, "ancestorDepth");
        int? depth = depthValue is { ValueKind: JsonValueKind.Number } d && d.TryGetInt32(out var parsed) &&
                     parsed >= 0 && parsed <= CaptureScript.MaxAncestorDepth ? parsed : null;
        var locatorId = Js.AsString(Js.Get(obj, "locatorId"));
        var action = Js.AsString(Js.Get(obj, "action"));
        var binding = Js.AsString(Js.Get(obj, "binding"));
        var match = new StructuralMatch(
            state,
            SafeTag(Js.AsString(Js.Get(obj, "rawTarget"))),
            SafeTag(Js.AsString(Js.Get(obj, "actionableTarget"))),
            depth,
            TraceId.IsValid(locatorId) ? locatorId : null,
            action is not null && Actions.Contains(action) ? action : null,
            binding is not null && Bindings.Contains(binding) ? binding : null,
            Count(Js.Get(obj, "staticMatches")),
            Count(Js.Get(obj, "liveMatches")));
        // A proven match must be complete and exactly unique on both sides.
        if (match.IsProven && (match.LocatorId is null || match.Action is null || match.ActionableTarget is null ||
                               match.AncestorDepth is null || match.StaticMatches != 1 || match.LiveMatches != 1))
        {
            return match with { State = NotAuthoritative, LocatorId = null };
        }
        return match;
    }

    /// <summary>Server authority check against the exact set the arm was installed with.</summary>
    public StructuralMatch Authorize(UiBindingSet? armed)
    {
        if (!IsProven) return this;
        if (armed is null || LocatorId is null || !armed.StaticLocators.TryGetValue(LocatorId, out var expected) ||
            expected.Action != Action || expected.Binding != Binding)
        {
            return this with { State = NotAuthoritative, LocatorId = null };
        }
        return this;
    }

    public string Describe() =>
        $"ham hedef: {RawTarget ?? "-"} | eylem hedefi: {ActionableTarget ?? "-"} | ust seviye: {(AncestorDepth is { } depth ? depth.ToString(System.Globalization.CultureInfo.InvariantCulture) : "-")}" +
        $" | statik eslesme: {StaticMatches} | canli eslesme: {LiveMatches}" +
        (IsProven ? $" | locator: {LocatorId![..12]} ({Action}{(Binding is { } b ? ", " + b : string.Empty)})" : string.Empty);
}
