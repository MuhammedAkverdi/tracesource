using System.Security.Cryptography;
using System.Text.Json;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Trace;
using Trace.Browser.Ui;

namespace Trace.Browser.Modes;

internal static partial class ObserveH1Mode
{
    private sealed class ClickInputItem
    {
        public string? Id { get; set; }
        public string? NavigateUrl { get; set; }
        public string? PrepareScript { get; set; }
        public string Selector { get; set; } = string.Empty;
        public string Interaction { get; set; } = "click";
        public string? Traceparent { get; set; }
    }

    internal sealed class ClickedElementInfo
    {
        public string? Name { get; set; }
        public string? Value { get; set; }
    }

    internal sealed class ExtraRecordInfo
    {
        public string? Selector { get; set; }
        public string? Interaction { get; set; }
    }

    internal sealed class JsTrackerSnapshot
    {
        public bool DocumentNavCausal { get; set; }
        public ClickedElementInfo? ClickedElement { get; set; }
        public List<string>? FormFields { get; set; }
        public List<ExtraRecordInfo>? ExtraRecords { get; set; }
    }

    private sealed class CapturedNetworkCandidate
    {
        public required string Method { get; init; }
        public required string Url { get; init; }
        public required long RequestTimestampUnixNano { get; init; }
        public string? Traceparent { get; init; }
        public bool InitiatedByClick { get; init; } = true;
        public string? InitiatorType { get; init; }
        public ClickedElementInfo? ClickedElement { get; init; }
        public IReadOnlyList<string>? FormFields { get; init; }
    }

    private sealed class CapturedClickOutput
    {
        public string? Id { get; init; }
        public string? PageUrl { get; init; }
        public required string Selector { get; init; }
        public required string Interaction { get; init; }
        public required long ClickTimestampUnixNano { get; init; }
        public string? Method { get; init; }
        public string? Url { get; init; }
        public string? Traceparent { get; init; }
        public ClickedElementInfo? ClickedElement { get; init; }
        public IReadOnlyList<string>? FormFields { get; init; }
        public IReadOnlyList<string>? IdleBackgroundPaths { get; init; }
        public string? Note { get; init; }
        public required IReadOnlyList<CapturedNetworkCandidate> NetworkCandidates { get; init; }
    }

    internal const string CausalTrackerScript = """
        (() => {
          if (window.__traceObserve) return;

          let currentContext = null;
          let clickSeq = 0;
          const contextsByTp = new Map();
          const clickHistory = [];
          const stampedRequestsInSystem = [];
          let lastContext = null;
          let insidePeriodicTimer = false;

          function isPeriodicOrBackgroundUrl(url) {
            if (!url || typeof url !== 'string') return false;
            return /(?:\/poll|\/heartbeat|\/ping|\/signalr|\/hub|\/eventsource|\/background)/i.test(url);
          }

          function findSingleActiveClickForUnstampedRequest(now) {
            if (insidePeriodicTimer) return null;
            if (clickHistory.length === 0) return null;
            const lastClick = clickHistory[clickHistory.length - 1];
            const elapsed = now - lastClick.timestamp;
            if (elapsed < 0 || elapsed > 2000) return null;
            for (let i = 0; i < clickHistory.length - 1; i++) {
              const other = clickHistory[i];
              if (Math.abs(lastClick.timestamp - other.timestamp) <= 2000) {
                lastClick.hasAmbiguousConcurrentClicks = true;
                return null;
              }
            }
            for (const s of stampedRequestsInSystem) {
              if (Math.abs(s.timestamp - lastClick.timestamp) <= 2000) return null;
            }
            return lastClick;
          }

          function getCurrentContext() {
            if (typeof globalThis !== 'undefined' && globalThis.__traceCurrentContext !== undefined) {
              return globalThis.__traceCurrentContext;
            }
            return currentContext;
          }

          function setCurrentContext(ctx) {
            currentContext = ctx;
            if (typeof globalThis !== 'undefined') {
              globalThis.__traceCurrentContext = ctx;
            }
          }

          function runInContext(ctx, fn, thisArg, args) {
            const prev = getCurrentContext();
            setCurrentContext(ctx);
            try {
              return fn.apply(thisArg, args);
            } finally {
              setCurrentContext(prev);
            }
          }

          function bindContext(fn, ctx) {
            if (typeof fn !== 'function') return fn;
            if (!ctx) return fn;
            if (fn.__traceCtx === ctx) return fn;
            const wrapped = function(...args) {
              const prev = getCurrentContext();
              setCurrentContext(ctx);
              try {
                return fn.apply(this, args);
              } finally {
                setCurrentContext(prev);
              }
            };
            wrapped.__traceCtx = ctx;
            return wrapped;
          }

          function persistSnapshot(ctx) {
            try {
              const target = ctx || getCurrentContext() || lastContext;
              if (!target) return;
              const root = target.root || target;
              if (typeof sessionStorage !== 'undefined' && sessionStorage) {
                sessionStorage.setItem('__traceObserveSnap', JSON.stringify({
                  documentNavCausal: root.documentNavCausal,
                  clickedElement: root.clickedElement,
                  formFields: root.formFields
                }));
              }
            } catch {}
          }

          function addFormFieldName(name, ctx) {
            const target = ctx || getCurrentContext() || lastContext;
            if (!target || typeof name !== 'string') return;
            const trimmed = name.trim();
            if (!trimmed || trimmed === '__RequestVerificationToken' || /password/i.test(trimmed)) return;
            const root = target.root || target;
            if (!root.formFields.includes(trimmed)) root.formFields.push(trimmed);
            persistSnapshot(root);
          }

          function recordElement(el, ctx) {
            const target = ctx || getCurrentContext() || lastContext;
            if (!target || !el || typeof el !== 'object') return;
            const root = target.root || target;
            const name = el.getAttribute?.('name') || el.name || '';
            const val = el.getAttribute?.('value') ?? el.value ?? '';
            if (name || val) {
              root.clickedElement = { name: String(name), value: String(val ?? '') };
              if (name) addFormFieldName(String(name), root);
              else if (val) addFormFieldName(String(val), root);
            }
            const form = el.form || el.closest?.('form');
            if (form) recordForm(form, null, root);
            persistSnapshot(root);
          }

          function recordForm(form, submitter, ctx) {
            const target = ctx || getCurrentContext() || lastContext;
            if (!target || !form) return;
            const root = target.root || target;
            root.documentNavCausal = true;
            if (submitter) recordElement(submitter, root);
            try {
              if (typeof FormData === 'function') {
                const fd = new FormData(form);
                for (const [k, v] of fd.entries()) {
                  if (v !== null && v !== undefined && String(v) !== '') addFormFieldName(k, root);
                }
              }
            } catch {}
            persistSnapshot(root);
          }

          // 1. Promise.prototype.then / catch / finally
          const PromiseCtor = (typeof window !== 'undefined' && window.Promise) || (typeof Promise !== 'undefined' ? Promise : null);
          if (PromiseCtor && PromiseCtor.prototype && !PromiseCtor.prototype.then.__tracePatched) {
            const origThen = PromiseCtor.prototype.then;
            PromiseCtor.prototype.then = function(onFulfilled, onRejected) {
              const ctx = getCurrentContext();
              const wrappedFulfilled = typeof onFulfilled === 'function' && ctx ? bindContext(onFulfilled, ctx) : onFulfilled;
              const wrappedRejected = typeof onRejected === 'function' && ctx ? bindContext(onRejected, ctx) : onRejected;
              return origThen.call(this, wrappedFulfilled, wrappedRejected);
            };
            PromiseCtor.prototype.then.__tracePatched = true;
            PromiseCtor.prototype.then.__traceOrig = origThen;

            const origCatch = PromiseCtor.prototype.catch;
            if (origCatch && !origCatch.__tracePatched) {
              PromiseCtor.prototype.catch = function(onRejected) {
                const ctx = getCurrentContext();
                const wrappedRejected = typeof onRejected === 'function' && ctx ? bindContext(onRejected, ctx) : onRejected;
                return origCatch.call(this, wrappedRejected);
              };
              PromiseCtor.prototype.catch.__tracePatched = true;
              PromiseCtor.prototype.catch.__traceOrig = origCatch;
            }

            const origFinally = PromiseCtor.prototype.finally;
            if (origFinally && !origFinally.__tracePatched) {
              PromiseCtor.prototype.finally = function(onFinally) {
                const ctx = getCurrentContext();
                const wrappedFinally = typeof onFinally === 'function' && ctx ? bindContext(onFinally, ctx) : onFinally;
                return origFinally.call(this, wrappedFinally);
              };
              PromiseCtor.prototype.finally.__tracePatched = true;
              PromiseCtor.prototype.finally.__traceOrig = origFinally;
            }
          }

          // 2. queueMicrotask
          const origQueueMicrotask = (typeof window !== 'undefined' && window.queueMicrotask) || (typeof queueMicrotask !== 'undefined' ? queueMicrotask : null);
          if (origQueueMicrotask) {
            const wrappedQueueMicrotask = function(cb) {
              const ctx = getCurrentContext();
              const wrappedCb = typeof cb === 'function' && ctx ? bindContext(cb, ctx) : cb;
              return origQueueMicrotask.call(this, wrappedCb);
            };
            if (typeof window !== 'undefined') window.queueMicrotask = wrappedQueueMicrotask;
          }

          // 3. requestAnimationFrame
          const origRaf = typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame : null;
          if (origRaf) {
            window.requestAnimationFrame = function(cb) {
              const ctx = getCurrentContext();
              const wrappedCb = typeof cb === 'function' && ctx ? bindContext(cb, ctx) : cb;
              return origRaf.call(this, wrappedCb);
            };
          }

          // 4. MutationObserver, ResizeObserver, IntersectionObserver: BAGLAM TASIMAZ
          const OrigMutationObserver = (typeof window !== 'undefined' && window.MutationObserver) || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
          if (OrigMutationObserver && typeof OrigMutationObserver === 'function' && !OrigMutationObserver.__tracePatched) {
            const WrappedMutationObserver = function(cb) {
              const uncontextedCb = typeof cb === 'function' ? function(...args) {
                return runInContext(null, cb, this, args);
              } : cb;
              return new OrigMutationObserver(uncontextedCb);
            };
            WrappedMutationObserver.prototype = OrigMutationObserver.prototype;
            WrappedMutationObserver.__tracePatched = true;
            if (typeof window !== 'undefined') window.MutationObserver = WrappedMutationObserver;
          }

          const OrigResizeObserver = (typeof window !== 'undefined' && window.ResizeObserver) || (typeof ResizeObserver !== 'undefined' ? ResizeObserver : null);
          if (OrigResizeObserver && typeof OrigResizeObserver === 'function' && !OrigResizeObserver.__tracePatched) {
            const WrappedResizeObserver = function(cb) {
              const uncontextedCb = typeof cb === 'function' ? function(...args) {
                return runInContext(null, cb, this, args);
              } : cb;
              return new OrigResizeObserver(uncontextedCb);
            };
            WrappedResizeObserver.prototype = OrigResizeObserver.prototype;
            WrappedResizeObserver.__tracePatched = true;
            if (typeof window !== 'undefined') window.ResizeObserver = WrappedResizeObserver;
          }

          const OrigIntersectionObserver = (typeof window !== 'undefined' && window.IntersectionObserver) || (typeof IntersectionObserver !== 'undefined' ? IntersectionObserver : null);
          if (OrigIntersectionObserver && typeof OrigIntersectionObserver === 'function' && !OrigIntersectionObserver.__tracePatched) {
            const WrappedIntersectionObserver = function(cb) {
              const uncontextedCb = typeof cb === 'function' ? function(...args) {
                return runInContext(null, cb, this, args);
              } : cb;
              return new OrigIntersectionObserver(uncontextedCb);
            };
            WrappedIntersectionObserver.prototype = OrigIntersectionObserver.prototype;
            WrappedIntersectionObserver.__tracePatched = true;
            if (typeof window !== 'undefined') window.IntersectionObserver = WrappedIntersectionObserver;
          }

          // 5. setTimeout and setInterval
          const origSetTimeout = typeof window !== 'undefined' && typeof window.setTimeout === 'function' ? window.setTimeout : (typeof setTimeout !== 'undefined' ? setTimeout : null);
          const origSetInterval = typeof window !== 'undefined' && typeof window.setInterval === 'function' ? window.setInterval : (typeof setInterval !== 'undefined' ? setInterval : null);

          if (typeof origSetTimeout === 'function') {
            window.setTimeout = function(fn, delay, ...args) {
              if (typeof fn !== 'function') return origSetTimeout.call(this, fn, delay, ...args);
              const numDelay = typeof delay === 'number' ? delay : (Number(delay) || 0);
              const ctx = getCurrentContext();
              // yalniz tek seferlik ve gecikme <= 1000 ms setTimeout baglami tasir (derinlik siniri 3)
              if (ctx && numDelay <= 1000 && (ctx.depth || 0) < 3) {
                const root = ctx.root || ctx;
                const childCtx = {
                  id: ctx.id,
                  traceparent: ctx.traceparent,
                  depth: (ctx.depth || 0) + 1,
                  root: root,
                  causalRequests: root.causalRequests,
                  formFields: root.formFields,
                  get clickedElement() { return (this.root || this)._clickedElement; },
                  set clickedElement(v) { (this.root || this)._clickedElement = v; },
                  get documentNavCausal() { return (this.root || this)._documentNavCausal; },
                  set documentNavCausal(v) { (this.root || this)._documentNavCausal = v; }
                };
                const wrappedCb = function(...cbArgs) {
                  return runInContext(childCtx, fn, this, cbArgs);
                };
                wrappedCb.__traceCtx = childCtx;
                return origSetTimeout.call(this, wrappedCb, delay, ...args);
              }
              const uncontextedCb = function(...cbArgs) {
                const prevPeriodic = insidePeriodicTimer;
                if (numDelay > 1000 || (ctx && (ctx.depth || 0) >= 3)) insidePeriodicTimer = true;
                try {
                  return runInContext(null, fn, this, cbArgs);
                } finally {
                  insidePeriodicTimer = prevPeriodic;
                }
              };
              return origSetTimeout.call(this, uncontextedCb, delay, ...args);
            };
          }

          if (typeof origSetInterval === 'function') {
            window.setInterval = function(fn, delay, ...args) {
              if (typeof fn !== 'function') return origSetInterval.call(this, fn, delay, ...args);
              const uncontextedCb = function(...cbArgs) {
                const prevPeriodic = insidePeriodicTimer;
                insidePeriodicTimer = true;
                try {
                  return runInContext(null, fn, this, cbArgs);
                } finally {
                  insidePeriodicTimer = prevPeriodic;
                }
              };
              return origSetInterval.call(this, uncontextedCb, delay, ...args);
            };
          }

          // 6. fetch
          const origFetch = typeof window !== 'undefined' ? window.fetch : (typeof fetch !== 'undefined' ? fetch : null);
          if (typeof origFetch === 'function') {
            window.fetch = function(input, init) {
              const ctx = getCurrentContext();
              const urlStr = typeof input === 'string' ? input : (input?.url || '');
              const methodStr = (init?.method || input?.method || 'GET').toUpperCase();
              if (ctx && ctx.traceparent) {
                const tp = ctx.traceparent;
                const nextInit = init ? { ...init } : {};
                const headers = new Headers(nextInit.headers || (input instanceof Request ? input.headers : undefined) || {});
                headers.set('traceparent', tp);
                nextInit.headers = headers;

                if (typeof nextInit.body === 'string') {
                  try {
                    const sp = new URLSearchParams(nextInit.body);
                    for (const [k, v] of sp.entries()) { if (v !== '') addFormFieldName(k, ctx); }
                  } catch {}
                }
                const root = ctx.root || ctx;
                const now = Date.now();
                root.causalRequests.push({
                  method: methodStr,
                  url: urlStr,
                  traceparent: tp,
                  timestamp: now,
                  initiatedByClick: true,
                  initiatorType: 'fetch',
                  evidenceType: 'OBSERVED',
                  note: 'bu çalıştırmada gözlendi'
                });
                stampedRequestsInSystem.push({ timestamp: now, traceparent: tp });
                return origFetch.call(this, input, nextInit);
              }
              const singleClick = findSingleActiveClickForUnstampedRequest(Date.now());
              if (singleClick && !isPeriodicOrBackgroundUrl(urlStr)) {
                const root = singleClick.ctx.root || singleClick.ctx;
                root.causalRequests.push({
                  method: methodStr,
                  url: urlStr,
                  traceparent: null,
                  timestamp: Date.now(),
                  initiatedByClick: true,
                  initiatorType: 'fetch',
                  evidenceType: 'OBSERVED_TIME_WINDOW',
                  note: 'zaman penceresiyle eşleşti'
                });
              }
              return origFetch.call(this, input, init);
            };
          }

          // 7. XMLHttpRequest
          const origXhrOpen = typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest.prototype.open : null;
          const origXhrSend = typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest.prototype.send : null;
          const origXhrAddEventListener = typeof XMLHttpRequest !== 'undefined' ? XMLHttpRequest.prototype.addEventListener : null;

          if (origXhrOpen && origXhrSend) {
            XMLHttpRequest.prototype.open = function(method, url, ...rest) {
              this.__traceMethod = String(method || 'GET').toUpperCase();
              this.__traceUrl = String(url || '');
              this.__traceContext = getCurrentContext();
              return origXhrOpen.call(this, method, url, ...rest);
            };

            XMLHttpRequest.prototype.send = function(body) {
              const ctx = getCurrentContext() || this.__traceContext;
              if (ctx && ctx.traceparent) {
                const tp = ctx.traceparent;
                try { this.setRequestHeader('traceparent', tp); } catch {}
                if (typeof body === 'string') {
                  try {
                    const sp = new URLSearchParams(body);
                    for (const [k, v] of sp.entries()) { if (v !== '') addFormFieldName(k, ctx); }
                  } catch {}
                }
                const root = ctx.root || ctx;
                const now = Date.now();
                root.causalRequests.push({
                  method: this.__traceMethod || 'GET',
                  url: this.__traceUrl || '',
                  traceparent: tp,
                  timestamp: now,
                  initiatedByClick: true,
                  initiatorType: 'xhr',
                  evidenceType: 'OBSERVED',
                  note: 'bu çalıştırmada gözlendi'
                });
                stampedRequestsInSystem.push({ timestamp: now, traceparent: tp });
                for (const evtName of ['onload', 'onreadystatechange', 'onerror', 'onloadend']) {
                  if (typeof this[evtName] === 'function' && !this[evtName].__traceCtx) {
                    this[evtName] = bindContext(this[evtName], ctx);
                  }
                }
              } else {
                const singleClick = findSingleActiveClickForUnstampedRequest(Date.now());
                if (singleClick && !isPeriodicOrBackgroundUrl(this.__traceUrl || '')) {
                  const root = singleClick.ctx.root || singleClick.ctx;
                  root.causalRequests.push({
                    method: this.__traceMethod || 'GET',
                    url: this.__traceUrl || '',
                    traceparent: null,
                    timestamp: Date.now(),
                    initiatedByClick: true,
                    initiatorType: 'xhr',
                    evidenceType: 'OBSERVED_TIME_WINDOW',
                    note: 'zaman penceresiyle eşleşti'
                  });
                }
              }
              return origXhrSend.call(this, body);
            };

            if (origXhrAddEventListener) {
              XMLHttpRequest.prototype.addEventListener = function(type, listener, ...args) {
                if (typeof listener === 'function') {
                  const ctx = getCurrentContext() || this.__traceContext;
                  const wrappedListener = ctx ? bindContext(listener, ctx) : listener;
                  return origXhrAddEventListener.call(this, type, wrappedListener, ...args);
                }
                return origXhrAddEventListener.call(this, type, listener, ...args);
              };
            }

            for (const evtName of ['onload', 'onreadystatechange', 'onerror', 'onloadend']) {
              const desc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, evtName);
              if (desc && desc.set) {
                const origSet = desc.set;
                Object.defineProperty(XMLHttpRequest.prototype, evtName, {
                  configurable: true,
                  enumerable: true,
                  get: desc.get,
                  set: function(fn) {
                    if (typeof fn === 'function') {
                      const ctx = getCurrentContext() || this.__traceContext;
                      return origSet.call(this, ctx ? bindContext(fn, ctx) : fn);
                    }
                    return origSet.call(this, fn);
                  }
                });
              }
            }
          }

          // 8. HTMLFormElement
          const origFormSubmit = typeof HTMLFormElement !== 'undefined' ? HTMLFormElement.prototype.submit : null;
          const origFormRequestSubmit = typeof HTMLFormElement !== 'undefined' ? HTMLFormElement.prototype.requestSubmit : null;

          if (origFormSubmit) {
            HTMLFormElement.prototype.submit = function(...args) {
              const ctx = getCurrentContext();
              if (ctx) recordForm(this, null, ctx);
              return origFormSubmit.apply(this, args);
            };
          }

          if (origFormRequestSubmit) {
            HTMLFormElement.prototype.requestSubmit = function(submitter, ...args) {
              const ctx = getCurrentContext();
              if (ctx) recordForm(this, submitter || null, ctx);
              return origFormRequestSubmit.call(this, submitter, ...args);
            };
          }

          // 9. Document events
          document.addEventListener('click', (e) => {
            const ctx = getCurrentContext();
            if (!ctx) return;
            const target = e.target?.closest?.('button, input, a, [name]') || e.target;
            if (target) {
              recordElement(target, ctx);
              const tag = (target.tagName || '').toUpperCase();
              const href = target.getAttribute?.('href') || '';
              if (tag === 'A' && href && !href.startsWith('#') && !href.toLowerCase().startsWith('javascript:')) {
                const root = ctx.root || ctx;
                root.documentNavCausal = true;
              }
              if (tag === 'BUTTON' || (tag === 'INPUT' && /^(?:submit|image)$/i.test(target.type || ''))) {
                const root = ctx.root || ctx;
                root.documentNavCausal = true;
              }
            }
          }, true);

          document.addEventListener('submit', (e) => {
            const ctx = getCurrentContext();
            if (!ctx) return;
            recordForm(e.target, e.submitter, ctx);
          }, true);

          // 9b. Gercek kullanici girisi (yalniz WebView2 icinde, yalniz isTrusted olaylar; betikli begin() etkilenmez)
          const traceHost = (typeof window !== 'undefined' && window.chrome && window.chrome.webview) ? window.chrome.webview : null;
          const pendingAcks = new Map();
          let replaying = false;
          let scriptedBegin = false;
          let lastRealAction = null;

          if (traceHost) {
            traceHost.addEventListener('message', (ev) => {
              const d = ev && ev.data;
              if (typeof d === 'string' && d.startsWith('ack:')) {
                const tp = d.slice(4);
                const go = pendingAcks.get(tp);
                if (go) { pendingAcks.delete(tp); go(); }
              }
            });
          }

          function newTraceparent() {
            const bytes = new Uint8Array(24);
            crypto.getRandomValues(bytes);
            const hex = Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('');
            return '00-' + hex.slice(0, 32) + '-' + hex.slice(32, 48) + '-01';
          }

          function selectorFor(el) {
            if (!el || !el.tagName) return '';
            const id = el.getAttribute && el.getAttribute('id');
            if (id && /^[A-Za-z_][\w-]*$/.test(id)) return '#' + id;
            const tag = el.tagName.toLowerCase();
            const classes = (el.getAttribute('class') || '').split(/\s+/).filter(c => /^[\w-]+$/.test(c));
            return tag + classes.map(c => '.' + c).join('');
          }

          function findActionTarget(node) {
            if (!node || !node.closest) return null;
            return node.closest('button, input, a[href], select, textarea, [role="button"], [onclick], label, summary') || node;
          }

          function causesNavigation(el, interaction) {
            if (!el || !el.tagName) return false;
            const tag = el.tagName.toUpperCase();
            if (interaction === 'submit') return true;
            if (tag === 'A') {
              const href = el.getAttribute('href') || '';
              if (!href || href.startsWith('#') || href.toLowerCase().startsWith('javascript:')) return false;
              if ((el.getAttribute('target') || '').toLowerCase() === '_blank' || el.hasAttribute('download')) return false;
              return true;
            }
            if (tag === 'INPUT' && /^(?:submit|image)$/i.test(el.type || '')) return !!el.form;
            if (tag === 'BUTTON' && el.form && !/^(?:button|reset)$/i.test(el.type || 'submit')) return true;
            return false;
          }

          function createRealContext(tp) {
            const now = Date.now();
            const ctx = {
              id: 'click_' + (++clickSeq),
              traceparent: tp,
              depth: 0,
              clickTimestamp: now,
              _documentNavCausal: false,
              _clickedElement: null,
              formFields: [],
              causalRequests: [],
              extraRecords: [],
              get clickedElement() { return this._clickedElement; },
              set clickedElement(v) { this._clickedElement = v; },
              get documentNavCausal() { return this._documentNavCausal; },
              set documentNavCausal(v) { this._documentNavCausal = v; }
            };
            ctx.root = ctx;
            contextsByTp.set(tp, ctx);
            lastContext = ctx;
            clickHistory.push({ id: ctx.id, traceparent: tp, selector: '', interaction: 'real', timestamp: now, ctx });
            try { sessionStorage?.removeItem('__traceObserveSnap'); } catch {}
            return ctx;
          }

          function postUserAction(ctx, selector, interaction, nav) {
            const root = ctx.root || ctx;
            traceHost.postMessage(JSON.stringify({
              kind: 'userAction',
              traceparent: ctx.traceparent,
              selector,
              interaction,
              nav,
              pageUrl: location.href,
              clickedElement: root.clickedElement || null,
              formFields: [...root.formFields],
              extraRecords: [...(ctx.extraRecords || [])],
              documentNavCausal: Boolean(root.documentNavCausal)
            }));
          }

          function onTrustedAction(e, interaction) {
            // begin() icindeki el.click() onay kutusunda tarayicinin urettigi 'change' olayi isTrusted olur: betikli eylemin baglamini ezmesin
            if (!traceHost || !e.isTrusted || replaying || scriptedBegin) return;
            const el = interaction === 'submit' ? e.target : findActionTarget(e.target);
            if (!el || !el.tagName) {
              try { traceHost.postMessage(JSON.stringify({ kind: 'uncapturedClick', selector: '', interaction, pageUrl: location.href, reason: 'target-missing', tsMs: Date.now() })); } catch {}
              return;
            }
            const selector = selectorFor(el);
            if (!selector) {
              try { traceHost.postMessage(JSON.stringify({ kind: 'uncapturedClick', selector: '', interaction, pageUrl: location.href, reason: 'selector-empty', tsMs: Date.now() })); } catch {}
              return;
            }

            // Enter ile gonderimde ayni tiklamanin submit olayi: yeni eylem acma, mevcut eyleme ek kayit olarak ekle
            if (interaction === 'submit' && lastRealAction && Date.now() - lastRealAction.at < 150 && lastRealAction.form === el) {
              lastRealAction.ctx.extraRecords.push({ selector, interaction: 'submit' });
              return;
            }

            const tp = newTraceparent();
            const ctx = createRealContext(tp);
            clickHistory[clickHistory.length - 1].selector = selector;
            const nav = causesNavigation(el, interaction);
            recordElement(el, ctx);
            if (interaction === 'submit') {
              recordForm(el, e.submitter || null, ctx);
            } else if (el.form && nav) {
              ctx.extraRecords.push({ selector: selectorFor(el.form), interaction: 'submit' });
            }
            if (nav) ctx.documentNavCausal = true;
            lastRealAction = { at: Date.now(), ctx, form: el.form || (interaction === 'submit' ? el : null) };
            postUserAction(ctx, selector, interaction, nav);

            if (nav) {
              // Belge istegine traceparent damgasi icin sunucunun (C#) bu eylemi kaydetmesini bekle, sonra ayni eylemi tekrarla
              e.preventDefault();
              e.stopImmediatePropagation();
              let done = false;
              const replay = () => {
                if (done) return;
                done = true;
                pendingAcks.delete(tp);
                replaying = true;
                try {
                  setCurrentContext(ctx);
                  if (interaction === 'submit') {
                    if (typeof el.requestSubmit === 'function') el.requestSubmit(e.submitter || undefined);
                    else el.submit();
                  } else {
                    el.click();
                  }
                } catch {} finally {
                  setCurrentContext(null);
                  replaying = false;
                }
              };
              pendingAcks.set(tp, replay);
              origSetTimeout.call(window, replay, 600);
            } else {
              setCurrentContext(ctx);
              origSetTimeout.call(window, () => { if (getCurrentContext() === ctx) setCurrentContext(null); }, 0);
            }
          }

          if (traceHost) {
            let lastTrustedDown = null;
            window.addEventListener('mousedown', (e) => {
              if (!e.isTrusted || replaying || scriptedBegin || (e.button !== 0 && e.button !== undefined)) return;
              const act = e.target && e.target.closest ? e.target.closest('button, input, a[href], select, textarea, [role="button"], [onclick], label, summary') : null;
              lastTrustedDown = act ? { seqBefore: clickSeq, selector: selectorFor(act), at: Date.now() } : null;
            }, true);
            window.addEventListener('mouseup', (e) => {
              if (!e.isTrusted || replaying || scriptedBegin || (e.button !== 0 && e.button !== undefined)) return;
              const downSnap = lastTrustedDown;
              lastTrustedDown = null;
              if (!downSnap || Date.now() - downSnap.at > 2000) return;
              origSetTimeout.call(window, () => {
                if (clickSeq === downSnap.seqBefore && !scriptedBegin && !replaying) {
                  try {
                    traceHost.postMessage(JSON.stringify({
                      kind: 'uncapturedClick',
                      selector: downSnap.selector || '',
                      interaction: 'click',
                      pageUrl: location.href,
                      reason: 'mouseup-without-click',
                      tsMs: Date.now()
                    }));
                  } catch {}
                }
              }, 250);
            }, true);
          }
          window.addEventListener('click', (e) => onTrustedAction(e, 'click'), true);
          window.addEventListener('submit', (e) => onTrustedAction(e, 'submit'), true);
          window.addEventListener('change', (e) => {
            const t = e.target;
            if (!t || !t.tagName) return;
            const tag = t.tagName.toUpperCase();
            if (tag === 'SELECT' || (tag === 'INPUT' && /^(?:checkbox|radio)$/i.test(t.type || ''))) onTrustedAction(e, 'change');
          }, true);

          // 10. window.__traceObserve interface
          window.__traceObserve = {
            begin(tp, selector, interaction) {
              const now = Date.now();
              const ctx = {
                id: 'click_' + (++clickSeq),
                traceparent: tp,
                depth: 0,
                clickTimestamp: now,
                _documentNavCausal: false,
                _clickedElement: null,
                formFields: [],
                causalRequests: [],
                get clickedElement() { return this._clickedElement; },
                set clickedElement(v) { this._clickedElement = v; },
                get documentNavCausal() { return this._documentNavCausal; },
                set documentNavCausal(v) { this._documentNavCausal = v; }
              };
              ctx.root = ctx;
              contextsByTp.set(tp, ctx);
              lastContext = ctx;
              clickHistory.push({ id: ctx.id, traceparent: tp, selector, interaction, timestamp: now, ctx });

              try { sessionStorage?.removeItem('__traceObserveSnap'); } catch {}
              const el = document.querySelector(selector);
              if (!el) {
                return null;
              }

              recordElement(el, ctx);
              const hrefBefore = location.href;

              scriptedBegin = true;
              runInContext(ctx, () => {
                try {
                  if (interaction === 'submit') {
                    const btn = el.querySelector('button[type="submit"],input[type="submit"],input[type="image"]');
                    if (btn) { recordElement(btn, ctx); btn.click(); }
                    else if (typeof el.requestSubmit === 'function') { recordForm(el, null, ctx); el.requestSubmit(); }
                    else { recordForm(el, null, ctx); el.submit(); }
                  } else if (interaction === 'change') {
                    if (typeof window.jQuery === 'function') window.jQuery(el).trigger('change');
                    else el.dispatchEvent(new Event('change', { bubbles: true }));
                  } else {
                    el.click();
                  }
                  if (location.href !== hrefBefore) {
                    ctx.documentNavCausal = true;
                  }
                  persistSnapshot(ctx);
                } catch {} finally {
                  scriptedBegin = false;
                }
              });

              return JSON.stringify(this.getSnapshot(tp));
            },
            getSnapshot(targetTp) {
              const target = (targetTp && contextsByTp.get(targetTp)) || lastContext;
              if (target) {
                const root = target.root || target;
                if (root.clickedElement || root.formFields.length > 0 || root.documentNavCausal) {
                  return {
                    documentNavCausal: Boolean(root.documentNavCausal),
                    clickedElement: root.clickedElement,
                    formFields: [...root.formFields],
                    extraRecords: [...(root.extraRecords || [])]
                  };
                }
              }
              try {
                const saved = sessionStorage?.getItem('__traceObserveSnap');
                if (saved) return JSON.parse(saved);
              } catch {}
              return {
                documentNavCausal: target ? Boolean(target.documentNavCausal) : false,
                clickedElement: target ? target.clickedElement : null,
                formFields: target ? [...target.formFields] : []
              };
            }
          };
        })();
        """;

    public static int Run(string[] args)
    {
        var url = GetOption(args, "--url") ?? "http://127.0.0.1:5000/";
        var clicksPath = GetOption(args, "--clicks");
        var outEventsPath = GetOption(args, "--out-events");
        var renderViewPath = GetOption(args, "--render-view");
        var screenshotPath = GetOption(args, "--screenshot");

        if (args.Any(a => string.Equals(a, "--interactive", StringComparison.OrdinalIgnoreCase)))
        {
            return RunInteractive(args, url);
        }

        if (WebView2Runtime.DetectVersion() is null)
        {
            ConsoleHost.WriteLine("TRACE_STOPPED");
            ConsoleHost.WriteLine("WEBVIEW2_RUNTIME_NOT_AVAILABLE");
            return 3;
        }

        var exitCode = 1;
        var application = new App { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        application.InitializeComponent();

        using var profile = SessionProfile.CreateEphemeral();
        using var sourceSession = new RuntimeWitnessMvcSourceSession();
        var window = new MainWindow(profile, sourceSession)
        {
            InitialUrl = url,
            Width = 1480,
            Height = 1120
        };

        window.ContentRendered += async (_, _) =>
        {
            try
            {
                exitCode = await ExecuteObserveWorkflowAsync(window, url, clicksPath, outEventsPath, renderViewPath, screenshotPath);
            }
            catch (Exception ex)
            {
                ConsoleHost.WriteLine("OBSERVE_H1_ERROR=" + ex.GetType().Name + ":" + ex.Message);
                exitCode = 1;
            }
            finally
            {
                window.Close();
                application.Shutdown(exitCode);
            }
        };

        application.Run(window);
        return exitCode;
    }

    private static async Task<int> ExecuteObserveWorkflowAsync(
        MainWindow window,
        string url,
        string? clicksPath,
        string? outEventsPath,
        string? renderViewPath,
        string? screenshotPath)
    {
        for (var i = 0; i < 80 && window.Web.CoreWebView2 is null; i++)
        {
            await Task.Delay(100);
        }

        if (window.Web.CoreWebView2 is not { } core)
        {
            ConsoleHost.WriteLine("OBSERVE_H1_CORE_WEBVIEW2_NULL");
            return 1;
        }

        await core.AddScriptToExecuteOnDocumentCreatedAsync(CausalTrackerScript);

        // Wait for initial page navigation to settle
        for (var i = 0; i < 60; i++)
        {
            await Task.Delay(150);
            try
            {
                var rs = await core.ExecuteScriptAsync("document.readyState");
                if (rs == "\"complete\"" && !string.IsNullOrEmpty(core.Source) && core.Source != "about:blank")
                {
                    break;
                }
            }
            catch
            {
            }
        }
        await core.ExecuteScriptAsync(CausalTrackerScript);

        if (!string.IsNullOrEmpty(clicksPath) && File.Exists(clicksPath))
        {
            var jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
            var clickItems = JsonSerializer.Deserialize<List<ClickInputItem>>(await File.ReadAllTextAsync(clicksPath), jsonOptions) ?? [];
            var outputs = new List<CapturedClickOutput>();

            var captureGate = new object();
            string? activeTraceparent = null;
            var capturing = false;
            var observingIdleWindow = false;
            var redirectInProgress = false;
            var firstCandidateIsDocument = false;
            var currentCandidates = new List<CapturedNetworkCandidate>();
            var idleBackgroundPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            TaskCompletionSource<bool>? firstResponseTcs = null;

            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, reqArgs) =>
            {
                var reqUri = reqArgs.Request.Uri ?? string.Empty;
                if (IsStaticAssetOrNoise(reqArgs.ResourceContext, reqUri))
                {
                    return;
                }

                var reqPath = NormalizeUrlPath(reqUri);

                lock (captureGate)
                {
                    if (!capturing)
                    {
                        if (observingIdleWindow &&
                            reqArgs.ResourceContext != CoreWebView2WebResourceContext.Document &&
                            !string.IsNullOrEmpty(reqPath))
                        {
                            idleBackgroundPaths.Add(reqPath);
                        }
                        return;
                    }

                    if (activeTraceparent is null || redirectInProgress) return;

                    var existingTp = TryGetHeader(reqArgs.Request.Headers, "traceparent");
                    var hasCausalFetchOrXhrTp = string.Equals(existingTp, activeTraceparent, StringComparison.OrdinalIgnoreCase);

                    if (!string.IsNullOrEmpty(reqPath) && idleBackgroundPaths.Contains(reqPath) && !hasCausalFetchOrXhrTp)
                    {
                        return;
                    }

                    if (reqArgs.ResourceContext == CoreWebView2WebResourceContext.Document)
                    {
                        if (currentCandidates.Count == 1 &&
                            (firstCandidateIsDocument ||
                             (string.Equals(currentCandidates[0].Method, "POST", StringComparison.OrdinalIgnoreCase) &&
                              string.Equals(reqArgs.Request.Method ?? "GET", "GET", StringComparison.OrdinalIgnoreCase))))
                        {
                            redirectInProgress = true;
                            return;
                        }
                        if (currentCandidates.Count == 0)
                        {
                            firstCandidateIsDocument = true;
                        }
                        reqArgs.Request.Headers.SetHeader("traceparent", activeTraceparent);
                    }
                    else
                    {
                        // Non-Document requests: carry causal traceparent, or if unstamped, allowed in single active click window
                        if (!hasCausalFetchOrXhrTp)
                        {
                            if (redirectInProgress || string.IsNullOrEmpty(activeTraceparent))
                            {
                                return;
                            }
                        }
                    }

                    var nowNano = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() * 1_000_000L;
                    currentCandidates.Add(new CapturedNetworkCandidate
                    {
                        Method = (reqArgs.Request.Method ?? "GET").ToUpperInvariant(),
                        Url = reqUri,
                        RequestTimestampUnixNano = nowNano,
                        Traceparent = (reqArgs.ResourceContext == CoreWebView2WebResourceContext.Document || hasCausalFetchOrXhrTp) ? activeTraceparent : null,
                        InitiatedByClick = true,
                        InitiatorType = reqArgs.ResourceContext == CoreWebView2WebResourceContext.Document ? "document" : "xhr_or_fetch"
                    });
                }
            };

            core.WebResourceResponseReceived += (_, resArgs) =>
            {
                var reqUri = resArgs.Request.Uri ?? string.Empty;
                if (IsStaticAssetOrNoise(CoreWebView2WebResourceContext.All, reqUri))
                {
                    return;
                }

                lock (captureGate)
                {
                    if (!capturing) return;
                    var statusCode = resArgs.Response.StatusCode;
                    if (statusCode is 301 or 302 or 303 or 307 or 308)
                    {
                        redirectInProgress = true;
                        return;
                    }
                    if (redirectInProgress)
                    {
                        firstResponseTcs?.TrySetResult(true);
                        return;
                    }
                    if (currentCandidates.Any(c => string.Equals(c.Url, reqUri, StringComparison.OrdinalIgnoreCase)))
                    {
                        capturing = false;
                        firstResponseTcs?.TrySetResult(true);
                    }
                }
            };

            // Observe initial pre-click idle window for periodic background requests
            await Task.Delay(300);
            lock (captureGate) { observingIdleWindow = true; }
            await Task.Delay(350);
            lock (captureGate) { observingIdleWindow = false; }

            foreach (var item in clickItems)
            {
                if (!string.IsNullOrWhiteSpace(item.NavigateUrl))
                {
                    var navTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                    void OnNavCompleted(object? s, CoreWebView2NavigationCompletedEventArgs e)
                    {
                        if (!e.IsSuccess && e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled)
                        {
                            return;
                        }
                        navTcs.TrySetResult(true);
                    }
                    core.NavigationCompleted += OnNavCompleted;
                    try
                    {
                        core.Navigate(item.NavigateUrl);
                        await Task.WhenAny(navTcs.Task, Task.Delay(10000));
                    }
                    finally
                    {
                        core.NavigationCompleted -= OnNavCompleted;
                    }
                    // Allow initial page mount scripts to settle, then observe idle window before clicking
                    await Task.Delay(600);
                    lock (captureGate) { observingIdleWindow = true; }
                    await Task.Delay(600);
                    lock (captureGate) { observingIdleWindow = false; }
                }

                await core.ExecuteScriptAsync(CausalTrackerScript);

                if (!string.IsNullOrWhiteSpace(item.PrepareScript))
                {
                    await core.ExecuteScriptAsync(item.PrepareScript);
                    await Task.Delay(200);
                }

                var pageUrlBeforeClick = core.Source;
                var traceId = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
                var spanId = Convert.ToHexString(RandomNumberGenerator.GetBytes(8)).ToLowerInvariant();
                var tp = !string.IsNullOrWhiteSpace(item.Traceparent)
                    ? item.Traceparent!
                    : $"00-{traceId}-{spanId}-01";

                var clickNano = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() * 1_000_000L;
                var responseTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

                lock (captureGate)
                {
                    currentCandidates.Clear();
                    activeTraceparent = tp;
                    firstResponseTcs = responseTcs;
                    redirectInProgress = false;
                    firstCandidateIsDocument = false;
                    observingIdleWindow = false;
                    capturing = true;
                }

                var escapedTp = JsonSerializer.Serialize(tp);
                var escapedSelector = JsonSerializer.Serialize(item.Selector);
                var escapedInteraction = JsonSerializer.Serialize(item.Interaction);
                var beginSnapRaw = await core.ExecuteScriptAsync($"window.__traceObserve ? window.__traceObserve.begin({escapedTp}, {escapedSelector}, {escapedInteraction}) : null");

                JsTrackerSnapshot? jsSnapshot = null;
                try
                {
                    if (!string.IsNullOrWhiteSpace(beginSnapRaw) && beginSnapRaw != "null")
                    {
                        var unquotedBegin = JsonSerializer.Deserialize<string>(beginSnapRaw);
                        if (!string.IsNullOrWhiteSpace(unquotedBegin))
                        {
                            jsSnapshot = JsonSerializer.Deserialize<JsTrackerSnapshot>(unquotedBegin, jsonOptions);
                        }
                    }
                }
                catch
                {
                }

                await Task.WhenAny(responseTcs.Task, Task.Delay(5000));
                await Task.Delay(350);

                try
                {
                    var rawSnap = await core.ExecuteScriptAsync("window.__traceObserve ? JSON.stringify(window.__traceObserve.getSnapshot()) : null");
                    if (!string.IsNullOrWhiteSpace(rawSnap) && rawSnap != "null")
                    {
                        var unquoted = JsonSerializer.Deserialize<string>(rawSnap);
                        if (!string.IsNullOrWhiteSpace(unquoted))
                        {
                            var postSnap = JsonSerializer.Deserialize<JsTrackerSnapshot>(unquoted, jsonOptions);
                            if (postSnap is not null && (postSnap.ClickedElement is not null || (postSnap.FormFields?.Count ?? 0) > (jsSnapshot?.FormFields?.Count ?? 0)))
                            {
                                jsSnapshot = postSnap;
                            }
                        }
                    }
                }
                catch
                {
                }

                List<CapturedNetworkCandidate> snapshot;
                List<string> idleList;
                lock (captureGate)
                {
                    capturing = false;
                    activeTraceparent = null;
                    redirectInProgress = false;
                    snapshot = currentCandidates.Select(c => new CapturedNetworkCandidate
                    {
                        Method = c.Method,
                        Url = c.Url,
                        RequestTimestampUnixNano = c.RequestTimestampUnixNano,
                        Traceparent = c.Traceparent,
                        InitiatedByClick = c.InitiatedByClick,
                        InitiatorType = c.InitiatorType,
                        ClickedElement = jsSnapshot?.ClickedElement,
                        FormFields = jsSnapshot?.FormFields
                    }).ToList();
                    idleList = [.. idleBackgroundPaths];
                }

                var primary = snapshot.Count == 1 ? snapshot[0] : null;
                outputs.Add(new CapturedClickOutput
                {
                    Id = item.Id,
                    PageUrl = pageUrlBeforeClick,
                    Selector = item.Selector,
                    Interaction = item.Interaction,
                    ClickTimestampUnixNano = clickNano,
                    Method = primary?.Method,
                    Url = primary?.Url,
                    Traceparent = primary?.Traceparent,
                    ClickedElement = jsSnapshot?.ClickedElement,
                    FormFields = jsSnapshot?.FormFields,
                    IdleBackgroundPaths = idleList.Count > 0 ? idleList : null,
                    Note = snapshot.Count == 0 ? "bu tıklama sunucuya istek göndermedi" : null,
                    NetworkCandidates = snapshot
                });
            }

            if (!string.IsNullOrEmpty(outEventsPath))
            {
                var outDir = Path.GetDirectoryName(Path.GetFullPath(outEventsPath));
                if (!string.IsNullOrEmpty(outDir)) Directory.CreateDirectory(outDir);
                var writeOpts = new JsonSerializerOptions
                {
                    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
                    WriteIndented = true
                };
                await File.WriteAllTextAsync(outEventsPath, JsonSerializer.Serialize(outputs, writeOpts) + "\n");
            }
        }

        if (!string.IsNullOrEmpty(renderViewPath) && File.Exists(renderViewPath))
        {
            var viewJson = await File.ReadAllTextAsync(renderViewPath);
            var view = JsonSerializer.Deserialize<EvidenceView>(viewJson);
            if (view is not null)
            {
                window.RenderObservedView(view, $"{view.StatusLevel} / {view.StatusReason}");
                window.UpdateLayout();
                await Application.Current.Dispatcher.InvokeAsync(() => { }, DispatcherPriority.Render);
                await Task.Delay(350);
            }
        }

        if (!string.IsNullOrEmpty(screenshotPath))
        {
            await SaveCompositeScreenshotAsync(window, core, screenshotPath);
        }

        ConsoleHost.WriteLine("OBSERVE_H1_OK");
        return 0;
    }

    internal static string? TryGetHeader(CoreWebView2HttpRequestHeaders headers, string name)
    {
        try
        {
            return headers.Contains(name) ? headers.GetHeader(name) : null;
        }
        catch
        {
            return null;
        }
    }

    internal static string NormalizeUrlPath(string uri)
    {
        if (string.IsNullOrWhiteSpace(uri)) return string.Empty;
        if (Uri.TryCreate(uri, UriKind.Absolute, out var parsed))
        {
            return parsed.AbsolutePath.TrimEnd('/').ToLowerInvariant();
        }
        var clean = uri.Split('?', '#')[0].TrimEnd('/');
        return clean.ToLowerInvariant();
    }

    internal static async Task SaveCompositeScreenshotAsync(MainWindow window, CoreWebView2 core, string screenshotPath, string? label = null)
    {
        var outDir = Path.GetDirectoryName(Path.GetFullPath(screenshotPath));
        if (!string.IsNullOrEmpty(outDir)) Directory.CreateDirectory(outDir);

        window.UpdateLayout();
        await Application.Current.Dispatcher.InvokeAsync(() => { }, DispatcherPriority.Render);

        var width = Math.Max(1, (int)Math.Round(window.ActualWidth));
        var height = Math.Max(1, (int)Math.Round(window.ActualHeight));

        var windowRtb = new RenderTargetBitmap(width, height, 96, 96, PixelFormats.Pbgra32);
        windowRtb.Render(window);

        using var webPreviewStream = new MemoryStream();
        await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, webPreviewStream);
        webPreviewStream.Position = 0;

        var webBitmap = new BitmapImage();
        webBitmap.BeginInit();
        webBitmap.CacheOption = BitmapCacheOption.OnLoad;
        webBitmap.StreamSource = webPreviewStream;
        webBitmap.EndInit();
        webBitmap.Freeze();

        var webTopLeft = window.Web.TransformToAncestor(window).Transform(new Point(0, 0));
        var webRect = new Rect(webTopLeft.X, webTopLeft.Y, window.Web.ActualWidth, window.Web.ActualHeight);

        var compositeVisual = new DrawingVisual();
        using (var dc = compositeVisual.RenderOpen())
        {
            dc.DrawImage(windowRtb, new Rect(0, 0, width, height));
            if (webRect.Width > 0 && webRect.Height > 0)
            {
                dc.DrawImage(webBitmap, webRect);
            }
            if (!string.IsNullOrEmpty(label))
            {
                var text = new FormattedText(label, System.Globalization.CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
                    new Typeface("Segoe UI"), 16, Brushes.White, 1.0);
                dc.DrawRectangle(Brushes.Firebrick, null, new Rect(0, 0, Math.Min(width, text.Width + 16), text.Height + 8));
                dc.DrawText(text, new Point(8, 4));
            }
        }

        var finalRtb = new RenderTargetBitmap(width, height, 96, 96, PixelFormats.Pbgra32);
        finalRtb.Render(compositeVisual);

        var encoder = new PngBitmapEncoder();
        encoder.Frames.Add(BitmapFrame.Create(finalRtb));
        await using var fs = new FileStream(screenshotPath, FileMode.Create, FileAccess.Write, FileShare.Read);
        encoder.Save(fs);
    }

    internal static bool IsStaticAssetOrNoise(CoreWebView2WebResourceContext context, string uri)
    {
        if (context is CoreWebView2WebResourceContext.Stylesheet
            or CoreWebView2WebResourceContext.Image
            or CoreWebView2WebResourceContext.Media
            or CoreWebView2WebResourceContext.Font
            or CoreWebView2WebResourceContext.Script
            or CoreWebView2WebResourceContext.Websocket
            or CoreWebView2WebResourceContext.EventSource
            or CoreWebView2WebResourceContext.Ping)
        {
            return true;
        }

        var cleanUri = uri.Split('?', '#')[0];
        if (cleanUri.Contains("/lib/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.Contains("/js/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.Contains("/css/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.Contains("/bundle/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.Contains("/media/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.Contains("/themes/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.Contains("/components/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.Contains("/icons/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.Contains("/images/", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".css", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".js", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".png", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".webp", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".avif", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".gif", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".svg", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".ico", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".woff", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".woff2", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".ttf", StringComparison.OrdinalIgnoreCase) ||
            cleanUri.EndsWith(".map", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return false;
    }

    internal static string? GetOption(string[] args, string name)
    {
        for (var i = 0; i < args.Length - 1; i++)
        {
            if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
            {
                return args[i + 1];
            }
        }
        return null;
    }
}
