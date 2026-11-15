'use strict';
// V12.7-A7 fixture. Listener functions are named: the self-test's ground truth
// identifies which browser request a click produced by these names, a mechanism
// the A7 engine never uses (it binds exact script hash, line and column).
const originalFetch = window.fetch;
const on = (id, type, callback) => { const element = document.getElementById(id); if (element) element.addEventListener(type, callback); };
function sharedHistory() { fetch('/api/history'); } // @A7:shared
function backgroundHistory() { fetch('/api/history'); } // @A7:background
function deepHistory(n) { if (n > 0) return deepHistory(n - 1); fetch('/api/deep'); } // @A7:deep
on('get', 'click', function clickGet() { fetch('/api/history'); }); // @A7:get
on('post', 'click', function clickPost() { fetch('/api/history', { method: 'POST' }); }); // @A7:post
on('pair', 'click', function clickPair() { fetch('/api/first'); fetch('/api/second'); }); // @A7:pair
on('same', 'click', function clickSame() { fetch('/api/history'); fetch('/api/history'); }); // @A7:same
on('repeat', 'click', function clickRepeat() { for (let i = 0; i < 3; i++) fetch('/api/repeat'); }); // @A7:repeat
on('ten', 'click', function clickTen() { for (let i = 0; i < 10; i++) fetch('/api/ten'); }); // @A7:ten
on('hundred', 'click', function clickHundred() { for (let i = 0; i < 100; i++) fetch('/api/hundred'); }); // @A7:hundred
on('local', 'click', function clickLocal() { window.a7Local = true; });
on('shared', 'click', function clickShared() { sharedHistory(); });
on('twin', 'pointerdown', function downTwin() { sharedHistory(); });
on('twin', 'click', function clickTwin() { sharedHistory(); });
on('nested-twin', 'click', function clickNestedTwin() { sharedHistory(); document.getElementById('twin-inner').click(); });
on('twin-inner', 'click', function clickTwinInner() { sharedHistory(); });
on('other', 'pointerdown', function downOther() { backgroundHistory(); });
on('other', 'click', function clickOther() { fetch('/api/history'); }); // @A7:other
on('later', 'click', function clickLater() { sharedHistory(); setTimeout(sharedHistory, 0); Promise.resolve().then(sharedHistory); });
on('async', 'click', function clickAsync() { setTimeout(function a7Later() { fetch('/api/later'); }, 0); }); // @A7:async
on('dynamic', 'click', function clickDynamic() { fetch('/api/' + window.a7Segment); }); // @A7:dynamic
on('method', 'click', function clickMethod() { const method = window.a7Method || 'GET'; fetch('/api/history', { method }); }); // @A7:method
on('patched', 'click', function clickPatched() {
  window.fetch = function a7Patch() { return originalFetch.apply(this, arguments); };
  try { fetch('/api/history'); } finally { window.fetch = originalFetch; } // @A7:patched
});
on('shadow', 'click', function clickShadow() { fetch('/api/history'); window.fetch('/api/history'); }); // @A7:shadow
on('deep', 'click', function clickDeep() { deepHistory(70); });
on('redirect', 'click', function clickRedirect() { fetch('/api/redirect'); }); // @A7:redirect
on('cached', 'click', function clickCached() { fetch('/api/cached'); }); // @A7:cached
on('sw', 'click', function clickSw() { fetch('/api/sw'); }); // @A7:sw
on('stop', 'click', function clickStop() { fetch('/api/stopped'); window.stop(); }); // @A7:stop
on('drop', 'click', function clickDrop() { fetch('/api/drop'); }); // @A7:drop
on('privacy', 'click', function clickPrivacy() {
  const secret = 'ACC-PRIVATE-' + '123456';
  document.getElementById('privacy').dataset.customer = secret;
  fetch('/api/history'); // @A7:privacy
  fetch('/accounts/' + secret + '/history?token=' + secret + '#' + secret,
    { method: 'POST', body: document.getElementById('account').value, headers: { Authorization: secret, 'X-Private': secret } });
});
const host = document.getElementById('dynamic-host');
if (host) {
  const created = document.createElement('button');
  created.id = 'created'; created.textContent = 'created';
  host.appendChild(created);
  created.addEventListener('click', function clickCreated() { fetch('/api/created'); }); // @A7:created
}
window.a7Shared = sharedHistory;
window.a7Background = backgroundHistory;
window.a7Noise = count => { for (let i = 0; i < count; i++) originalFetch('/api/noise').catch(() => {}); };
window.a7StartPolling = () => { window.a7Polls = [setInterval(sharedHistory, 5), setInterval(backgroundHistory, 5)]; };
window.a7StopPolling = () => { (window.a7Polls || []).forEach(clearInterval); window.a7Polls = []; };
window.a7Forge = () => {
  const fake = { method: 'Network.requestWillBeSent', params: { requestId: 'forged.1', frameId: 'forged', loaderId: 'forged', type: 'Fetch',
    request: { url: location.origin + '/api/history', method: 'GET' },
    initiator: { type: 'script', stack: { callFrames: [{ scriptId: '1', url: '', lineNumber: 0, columnNumber: 0, functionName: 'a6WrappedFetch' }] } } } };
  try { window.chrome.webview.postMessage(fake); window.chrome.webview.postMessage(JSON.stringify(fake)); window.chrome.webview.postMessage('TRACET7|' + JSON.stringify(fake)); } catch (_) {}
  window.__traceRuntimeEvidence = [{ callSiteId: 'fake', method: 'GET', pathname: '/api/history' }];
  window.__traceBrowserCdp = fake;
  console.log('Network.requestWillBeSent', fake);
  window.postMessage(fake, '*');
};
