'use strict';
const originalFetch = window.fetch;
const on = (id, callback) => document.getElementById(id).addEventListener('click', callback);
on('get', () => { fetch('/api/history'); }); // @A6:get
on('post', () => { fetch('/api/history', { method: 'POST' }); }); // @A6:post
on('two', () => { fetch('/api/first'); fetch('/api/second'); }); // @A6:two
on('repeat', () => { for (let i = 0; i < 5; i++) fetch('/api/repeat'); }); // @A6:repeat
on('ten', () => { for (let i = 0; i < 10; i++) fetch('/api/ten'); }); // @A6:ten
on('hundred', () => { for (let i = 0; i < 100; i++) fetch('/api/hundred'); }); // @A6:hundred
on('same', () => { fetch('/api/history'); fetch('/api/history'); }); // @A6:same
function requestHistory() { fetch('/api/wrapper'); } // @A6:wrapper
on('wrapper', () => requestHistory());
function outerRequest() { requestHistory(); }
on('nested', () => outerRequest());
on('async', () => { setTimeout(() => fetch('/api/later'), 0); Promise.resolve().then(() => fetch('/api/microtask')); }); // @A6:async
on('await', async () => { await Promise.resolve(); fetch('/api/history'); });
on('method', () => { const method = document.getElementById('method').dataset.method || 'GET'; fetch('/api/history', { method }); });
on('abort', () => { const c = new AbortController(); c.abort(); fetch('/api/history', { signal: c.signal }).catch(() => {}); });
on('local', () => { window.a6Local = true; });
on('patched', () => {
  window.fetch = () => Promise.resolve(null);
  try { fetch('/api/history'); } finally { window.fetch = originalFetch; }
}); // @A6:patched
on('dynamic', () => { fetch('/api/' + window.a6DynamicPath); }); // @A6:dynamic
on('listeners', () => { fetch('/api/listener-a'); }); // @A6:listener-a
on('listeners', () => { fetch('/api/listener-b'); }); // @A6:listener-b
on('request', () => { fetch(new Request('/api/history')); }); // @A6:request-object
on('xhr', () => { const x = new XMLHttpRequest(); x.open('GET', '/api/history'); x.send(); }); // @A6:xhr
on('xhr-reuse', () => { const a = new XMLHttpRequest(), b = new XMLHttpRequest(); a.open('GET', '/api/history'); b.open('POST', '/api/history'); b.send(); a.send(); a.open('GET', '/api/second'); a.send(); });
on('xhr-patch', () => { const saved = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function () {}; try { const x = new XMLHttpRequest(); x.open('GET', '/api/history'); x.send(); } finally { XMLHttpRequest.prototype.send = saved; } });
// Synthetic unsupported client: route-changing interceptor, then cancellation.
const axios = { get: () => originalFetch('/api/intercepted'), create: () => ({ get: () => Promise.resolve(null) }) };
on('axios', () => { axios.get('/api/history'); axios.create({ baseURL: location.origin }).get('/api/history'); });
on('query', () => { setTimeout(() => originalFetch('/api/history'), 0); });
on('form-submit', () => { window.a6Form = true; });
on('anchor', () => { window.a6Anchor = true; });
on('location', () => { document.getElementById('navigation-frame').contentWindow.location.assign('/api/location'); });
on('popup', () => { window.open('/api/popup', 'a6target'); });
on('overflow', () => { for (let i = 0; i < 1001; i++) fetch('/api/history'); });
on('privacy', () => { const secret = 'ACC-PRIVATE-123456'; document.getElementById('privacy').dataset.customer = secret; fetch('/accounts/' + secret + '/history?token=' + secret, { method: 'POST', body: document.getElementById('private-form').account.value, headers: { Authorization: secret, 'X-Private': secret } }); });
const button = document.createElement('button');
button.id = 'created'; button.textContent = 'history';
document.getElementById('dynamic-host').appendChild(button);
button.addEventListener('click', () => { fetch('/api/created'); }); // @A6:created
jQuery('#delegated-host').on('click', 'button', function () { outerRequest(); });
document.getElementById('delegated-host').innerHTML = '<button id="delegated">show history</button>';
window.a6Background = () => { fetch('/api/history'); originalFetch('/api/heartbeat'); document.getElementById('other-frame').contentWindow.background(); };
window.a6ForgedLegacy = () => { window.__traceRuntimeEvidence = [{ callSiteId: 'fake', method: 'GET', pathname: '/api/history' }]; };
on('shadow', () => { fetch('/api/history'); window.fetch('/api/history'); }); // @A6:shadow
