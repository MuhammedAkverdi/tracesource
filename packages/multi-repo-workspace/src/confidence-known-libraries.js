// R16: a bounded, offline library model, never downloaded code or runtime proof.
// Match the host AND a versioned distribution file. Unknown URLs stay opaque.
const version = String.raw`\d+\.\d+(?:\.\d+)?`;
const definitions = [
  ['jquery', 'jquery', 'jquery', String.raw`(?:dist/)?jquery(?:\.slim)?(?:\.min)?\.js`],
  ['jquery-ui', 'jqueryui', 'jquery-ui-dist', String.raw`jquery-ui(?:\.min)?\.js`],
  ['jquery-validate', 'jquery-validate', 'jquery-validation', String.raw`(?:dist/)?jquery\.validate(?:\.min)?\.js`],
  ['jquery-unobtrusive', 'jquery-validation-unobtrusive', 'jquery-validation-unobtrusive', String.raw`(?:dist/)?jquery\.validate\.unobtrusive(?:\.min)?\.js`],
  ['bootstrap', 'bootstrap', 'bootstrap', String.raw`(?:dist/)?js/bootstrap(?:\.bundle)?(?:\.min)?\.js`],
  ['popper', 'popper.js', 'popper.js', String.raw`(?:dist/)?umd/popper(?:\.min)?\.js`],
  ['popper', 'popper.js', '@popper/core', String.raw`dist/umd/popper(?:\.min)?\.js`],
  ['moment', 'moment.js', 'moment', String.raw`(?:min/)?moment(?:-with-locales)?(?:\.min)?\.js`],
  ['chart', 'Chart.js', 'chart.js', String.raw`(?:dist/)?[Cc]hart(?:\.umd|\.bundle)?(?:\.min)?\.js`],
  ['select2', 'select2', 'select2', String.raw`(?:dist/)?js/select2(?:\.full)?(?:\.min)?\.js`],
  ['datatables', 'datatables', 'datatables.net', String.raw`(?:js/)?(?:jquery\.)?dataTables(?:\.min)?\.js`],
  ['sweetalert2', 'sweetalert2', 'sweetalert2', String.raw`(?:dist/)?sweetalert2(?:\.all)?(?:\.min)?\.js`],
];
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patterns = [
  ['jquery', 'code.jquery.com', new RegExp(`^/jquery-${version}(?:\\.slim)?(?:\\.min)?\\.js$`)],
  ['jquery-ui', 'code.jquery.com', new RegExp(`^/ui/${version}/jquery-ui(?:\\.min)?\\.js$`)],
  ['jquery', 'ajax.googleapis.com', new RegExp(`^/ajax/libs/jquery/${version}/jquery(?:\\.min)?\\.js$`)],
  ...definitions.flatMap(([name, cdnjs, npm, file]) => [
    [name, 'cdnjs.cloudflare.com', new RegExp(`^/ajax/libs/${escape(cdnjs)}/${version}/${file}$`)],
    [name, 'cdn.jsdelivr.net', new RegExp(`^/npm/${escape(npm)}@${version}/${file}$`)],
  ]),
];

export function knownExternalLibrary(value) {
  // Do not let URL normalization hide traversal, escaping or ambiguous suffixes.
  if (!/^https?:\/\//.test(value) || /[\\%?#\s]/.test(value) || value.split('/').some(p => p === '.' || p === '..')) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || url.port) return null;
  return patterns.find(([, host, path]) => url.hostname === host && path.test(url.pathname))?.[0] ?? null;
}

export const externalScriptUrl = value => /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value);
