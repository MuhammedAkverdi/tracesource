// TRACE V12.7 NAV — Yol 3 form submit ve navigasyon nedensellik grameri (ilk dilim).
//
// Bu modül yalnız KARAR GRAMERİDİR: DOM'a dokunmaz, ağ yapmaz, gizli girdi tutmaz.
// Belge başında kurulan closure tanığı ham fact'leri toplar; host bu saf fonksiyonla
// karar verir. Girdi kuralları ve desteklenmeyenler docs/design/NAV-CAUSALITY-DESIGN.md.
//
// Girdi fact sözleşmesi (eksik/yanlış tip = fail-closed):
//   kind: 'LINK_NAV' | 'FORM_NATIVE'
//   isTopFrame, isTrusted, defaultPrevented, witnessComplete, shadowClosed, epochStable, streamGap, ambiguous: boolean
//   link: { hrefPath, hrefSecure, hrefTampered, target, download, crossOrigin, hashOnly }
//   form: { actionPath, actionSecure, method, enctype, target, crossOrigin,
//           submitter: null | { sameForm, disabled, formAction, formMethod, formEnctype, formTarget },
//           implicitSubmitControlCount: integer }
// Çıktı: { status, method, path }  (CONFIRMED dışında method/path null).
//
// Ham URL, query, gövde, form değeri veya PII bu modüle girmez/saklanmaz; yalnız
// normalize edilmiş güvenli yol ve opaque digest taşınır.
(function (root, factory) {
  'use strict';
  const api = factory();
  if (root) root.__traceNavCausality = api;
  if (typeof module !== 'undefined' && module && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const URLCtor = URL;
  const apply = Reflect.apply;
  const descriptor = Object.getOwnPropertyDescriptor;
  const urlGetters = {};
  for (const name of ['protocol', 'origin', 'pathname', 'search', 'hash']) {
    const getter = descriptor(URLCtor.prototype, name)?.get;
    urlGetters[name] = typeof getter === 'function' ? value => apply(getter, value, []) : () => null;
  }
  const test = Function.prototype.call.bind(RegExp.prototype.test);
  const upper = Function.prototype.call.bind(String.prototype.toUpperCase);
  const StringCtor = String;

  const STATUS = Object.freeze({
    CONFIRMED: 'NAV_CAUSALITY_CONFIRMED',
    WITNESS: 'UNVERIFIED_NAV_WITNESS_DISCONTINUITY',
    SHADOW: 'UNVERIFIED_NAV_SHADOW_DOM',
    GAP: 'UNVERIFIED_NAV_STREAM_GAP',
    FRAME: 'UNVERIFIED_NAV_FRAME_UNSUPPORTED',
    TRUST: 'UNVERIFIED_NAV_TRUST_REQUIRED',
    EPOCH: 'UNVERIFIED_NAV_EPOCH_CHANGED',
    CANCELLED: 'UNVERIFIED_NAV_DEFAULT_ACTION_CANCELLED',
    TAMPER: 'UNVERIFIED_NAV_HREF_TAMPERED',
    TARGET: 'UNVERIFIED_NAV_TARGET_UNSUPPORTED',
    DOWNLOAD: 'UNVERIFIED_NAV_DOWNLOAD_UNSUPPORTED',
    CROSS_ORIGIN: 'UNVERIFIED_NAV_CROSS_ORIGIN',
    HASH_ONLY: 'UNVERIFIED_NAV_HASH_ONLY',
    METHOD: 'UNVERIFIED_NAV_METHOD_UNSUPPORTED',
    ENCTYPE: 'UNVERIFIED_NAV_ENCTYPE_UNSUPPORTED',
    SUBMITTER: 'UNVERIFIED_NAV_SUBMITTER_MISMATCH',
    IMPLICIT: 'UNVERIFIED_NAV_IMPLICIT_SUBMIT_AMBIGUOUS',
    ROUTE: 'UNVERIFIED_NAV_ROUTE_UNSAFE',
    AMBIGUOUS: 'UNVERIFIED_NAV_AMBIGUOUS',
    MALFORMED: 'UNVERIFIED_NAV_MALFORMED',
    NO_GO: 'NO_GO_DEFAULT_NAVIGATION_AUTHORITY'
  });

  const SAFE_PATH = /^\/(?:[A-Za-z][A-Za-z0-9._~-]{0,127})(?:\/[A-Za-z0-9][A-Za-z0-9._~-]{0,127})*\/?$/;
  const DIGEST = /^[a-f0-9]{64}$/;

  const isBool = value => typeof value === 'boolean';
  const isSelf = value => value === null || value === '' || value === '_self';

  // Yalnız same-origin http(s) yol kabul edilir. Ham URL bu fonksiyona girer,
  // dışarı yalnız güvenli yol + opaque digest çıkar; query/hash atılır.
  function normalizePath(href) {
    if (typeof href !== 'string' || href.length === 0 || href.length > 2048) return null;
    let url;
    try { url = new URLCtor(href); } catch (_) { return null; }
    let protocol, origin, path, search, hash;
    try {
      protocol = urlGetters.protocol(url); origin = urlGetters.origin(url); path = urlGetters.pathname(url);
      search = urlGetters.search(url); hash = urlGetters.hash(url);
    } catch (_) { return null; }
    if (protocol !== 'http:' && protocol !== 'https:') return null;
    if (typeof origin !== 'string' || origin === 'null') return null;
    if (typeof path !== 'string' || path.length === 0 || !test(SAFE_PATH, path)) return null;
    if (typeof search !== 'string' || typeof hash !== 'string') return null;
    return { path: path, hasQuery: search !== '', hasHash: hash !== '', origin: origin, digest: null };
  }

  function ok(digest) { return { status: STATUS.CONFIRMED, method: digest.method, path: digest.path }; }
  function no(status) { return { status: status, method: null, path: null }; }

  function decideLink(facts) {
    const link = facts.link;
    if (link === null || typeof link !== 'object') return no(STATUS.MALFORMED);
    if (!isBool(link.hrefSecure) || !isBool(link.hrefTampered) || !isBool(link.download) || !isBool(link.crossOrigin) || !isBool(link.hashOnly)) return no(STATUS.MALFORMED);
    if (!isSelf(link.target)) return no(STATUS.TARGET);
    if (link.download === true) return no(STATUS.DOWNLOAD);
    if (link.crossOrigin === true) return no(STATUS.CROSS_ORIGIN);
    if (link.hashOnly === true) return no(STATUS.HASH_ONLY);
    if (link.hrefTampered === true) return no(STATUS.TAMPER);
    if (link.hrefSecure !== true) return no(STATUS.ROUTE);
    if (typeof link.hrefPath !== 'string' || !SAFE_PATH.test(link.hrefPath)) return no(STATUS.ROUTE);
    return ok({ method: 'GET', path: link.hrefPath });
  }

  function decideForm(facts) {
    const form = facts.form;
    if (form === null || typeof form !== 'object') return no(STATUS.MALFORMED);
    if (!isBool(form.actionSecure) || !isBool(form.crossOrigin)) return no(STATUS.MALFORMED);
    if (!isSelf(form.target)) return no(STATUS.TARGET);
    if (form.crossOrigin === true) return no(STATUS.CROSS_ORIGIN);
    if (form.actionSecure !== true) return no(STATUS.ROUTE);
    if (typeof form.actionPath !== 'string' || !SAFE_PATH.test(form.actionPath)) return no(STATUS.ROUTE);
    if (form.enctype !== null && form.enctype !== 'application/x-www-form-urlencoded') return no(STATUS.ENCTYPE);
    if (form.method !== null && typeof form.method !== 'string') return no(STATUS.MALFORMED);
    let method = form.method === null || form.method === '' ? 'GET' : upper(form.method);
    if (method !== 'GET' && method !== 'POST') return no(STATUS.METHOD);
    let path = form.actionPath;

    if (form.submitter !== null) {
      const s = form.submitter;
      if (s === null || typeof s !== 'object') return no(STATUS.SUBMITTER);
      if (!isBool(s.sameForm) || !isBool(s.disabled)) return no(STATUS.MALFORMED);
      if (!isBool(s.formActionCrossOrigin)) return no(STATUS.MALFORMED);
      if (s.sameForm !== true || s.disabled === true) return no(STATUS.SUBMITTER);
      if (!isSelf(s.formTarget)) return no(STATUS.TARGET);
      if (s.formMethod !== null && typeof s.formMethod !== 'string') return no(STATUS.MALFORMED);
      const sMethod = s.formMethod === null || s.formMethod === '' ? null : upper(s.formMethod);
      if (sMethod !== null) {
        if (sMethod !== 'GET' && sMethod !== 'POST') return no(STATUS.METHOD);
        method = sMethod;
      }
      if (s.formEnctype !== null && s.formEnctype !== '' &&
        s.formEnctype !== 'application/x-www-form-urlencoded') return no(STATUS.ENCTYPE);
      if (s.formActionCrossOrigin === true) return no(STATUS.CROSS_ORIGIN);
      if (s.formAction !== null && typeof s.formAction !== 'string') return no(STATUS.MALFORMED);
      if (s.formAction !== null && s.formAction !== '') {
        if (!isBool(s.formActionCrossOrigin)) return no(STATUS.MALFORMED);
        if (!isBool(s.formActionSecure) || s.formActionSecure !== true) return no(STATUS.ROUTE);
        if (typeof s.formActionPath !== 'string' || !SAFE_PATH.test(s.formActionPath)) return no(STATUS.ROUTE);
        path = s.formActionPath;
      }
    } else {
      // Enter/implicit submit: formun tek submit kontrolü olmalı; aksi hâlde hangi
      // butonun gönderdiği kanıtlanamaz.
      if (form.implicitSubmitControlCount !== 1) return no(STATUS.IMPLICIT);
    }
    return ok({ method: method, path: path });
  }

  function decide(facts) {
    try {
      if (facts === null || typeof facts !== 'object') return no(STATUS.MALFORMED);
      if (facts.kind !== 'LINK_NAV' && facts.kind !== 'FORM_NATIVE') return no(STATUS.MALFORMED);
      for (const key of ['witnessComplete', 'shadowClosed', 'streamGap', 'ambiguous', 'isTopFrame', 'isTrusted', 'epochStable', 'defaultPrevented'])
        if (!isBool(facts[key])) return no(STATUS.MALFORMED);
      // Fail-closed sırası: önce tanık/bütünlük, sonra yer/kimlik, sonra iptal, sonra gramer.
      if (facts.witnessComplete !== true) return no(STATUS.WITNESS);
      if (facts.shadowClosed === true) return no(STATUS.SHADOW);
      if (facts.streamGap === true) return no(STATUS.GAP);
      if (facts.ambiguous === true) return no(STATUS.AMBIGUOUS);
      if (facts.isTopFrame !== true) return no(STATUS.FRAME);
      if (facts.isTrusted !== true) return no(STATUS.TRUST);
      if (facts.epochStable !== true) return no(STATUS.EPOCH);
      if (facts.defaultPrevented !== true && facts.defaultPrevented !== false) return no(STATUS.MALFORMED);
      if (facts.defaultPrevented === true) return no(STATUS.CANCELLED);
      return facts.kind === 'LINK_NAV' ? decideLink(facts) : decideForm(facts);
    } catch (_) { return no(STATUS.MALFORMED); }
  }

  return Object.freeze({ STATUS: STATUS, normalizePath: normalizePath, decide: decide });
});
