import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { knownExternalLibrary } from '../packages/multi-repo-workspace/src/confidence-known-libraries.js';

const root = new URL('./fixtures/conf-map-cov18/', import.meta.url);
const originals = new Map(readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => {
    const path = `${entry.parentPath}/${entry.name}`;
    return [path.slice(fileURLToPath(root).length).replaceAll('\\', '/'), readFileSync(path, 'utf8')];
  }));
const layout = 'App/Views/Shared/_Layout.cshtml';
const app = 'App/wwwroot/js/app.js';
const cdn = 'https://code.jquery.com/jquery-3.7.1.min.js';
function run(selector, change = () => {}) {
  const sources = new Map(originals);
  change(sources);
  return createConfidenceMapper(sources, { semantic: false, efModel: null })({
    id: 'cov18', page: '/probe', selector, interaction: 'click',
  });
}
function high(result) {
  assert.ok(result.links.some(l => l.kind === 'ENDPOINT' && l.confidence >= .9), JSON.stringify(result));
  assert.ok(result.coreConfidence >= .9, JSON.stringify(result));
}
for (const selector of ['#btn-x', '#btn-y']) {
  test('R16 synthetic CDN layout: ' + selector, () => high(run(selector)));
}
const replaceCdn = url => sources => sources.set(layout, sources.get(layout).replace(cdn, url));
const addScript = text => sources => sources.set(app, sources.get(app) + '\n' + text);
const addMarkup = text => sources => sources.set(layout, sources.get(layout).replace('</body>', text + '</body>'));
function closed(result, reason) {
  assert.ok(result.coreConfidence < .9, JSON.stringify(result));
  assert.ok(!result.links.some(l => l.kind === 'ENDPOINT' && l.confidence >= .9), JSON.stringify(result));
  if (reason) assert.ok(result.links.some(l => l.reasons.includes(reason)), JSON.stringify(result));
}

const negative = [
  ['unknown host', '#btn-y', replaceCdn('https://internal.example/lib/jquery-3.7.1.min.js')],
  ['unknown second CDN', '#btn-x', addMarkup('<script src="https://internal.example/app-1.0.0.js"></script>'), 'DOM_RECEIVER_REASSIGNED'],
  ['unknown second CDN data', '#btn-y', addMarkup('<script src="https://internal.example/app-1.0.0.js"></script>'), 'DATA_ATTRIBUTE_MUTATED'],
  ['unversioned jquery-latest', '#btn-y', replaceCdn('https://code.jquery.com/jquery-latest.min.js')],
  ['unversioned npm', '#btn-y', replaceCdn('https://cdn.jsdelivr.net/npm/jquery/dist/jquery.min.js')],
  ['data setter', '#btn-y', addScript("$('#btn-y').data('kart-id',5);"), 'DATA_ATTRIBUTE_MUTATED'],
  ['attr setter', '#btn-y', addScript("$('#btn-y').attr('data-kart-id',5);"), 'DATA_ATTRIBUTE_MUTATED'],
  ['dataset setter', '#btn-y', addScript("document.getElementById('btn-y').dataset.kartId=5;"), 'DATA_ATTRIBUTE_MUTATED'],
  ['receiver reassigned', '#btn-x', addScript('btn=null;')],
  ['window receiver reassigned', '#btn-x', addScript('window.btn=null;')],
  ['globalThis computed receiver', '#btn-x', addScript("globalThis['btn']=null;")],
  ['inline global assignment', '#btn-x', addMarkup('<script>window.btn=null;</script>')],
  ['inline data setter', '#btn-y', addMarkup('<script>$("#btn-y").data("kart-id",5);</script>'), 'DATA_ATTRIBUTE_MUTATED'],
  ['duplicate ID', '#btn-x', sources => sources.set('App/Views/Probe/Index.cshtml', sources.get('App/Views/Probe/Index.cshtml') + '<button id="btn-x"></button>')],
  ['script before RenderBody', '#btn-x', sources => sources.set(layout, sources.get(layout).replace('@RenderBody()', '').replace('</body>', '@RenderBody()</body>')), 'DOM_RECEIVER_REASSIGNED'],
  ['async library', '#btn-y', sources => sources.set(layout, sources.get(layout).replace(`src="${cdn}"`, `async src="${cdn}"`)), 'JQUERY_LIBRARY_UNVERIFIED'],
  ['library after app', '#btn-y', sources => sources.set(layout, `<html><body>@RenderBody()<script src="~/js/app.js"></script><script src="${cdn}"></script></body></html>`), 'JQUERY_LIBRARY_UNVERIFIED'],
  ['local library source still scanned', '#btn-y', sources => {
    replaceCdn('~/lib/jquery/dist/jquery.min.js')(sources);
    sources.set('App/wwwroot/lib/jquery/dist/jquery.min.js', "$('#btn-y').data('kart-id',5);");
  }, 'DATA_ATTRIBUTE_MUTATED'],
];
for (const [name, selector, change, reason] of negative) test('R16 fail closed: ' + name, () => closed(run(selector, change), reason));

test('R16 known URL without integrity', () => high(run('#btn-y')));
test('R16 npm literal version activates jQuery', () => high(run('#btn-y', replaceCdn('https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js'))));
test('R16 two known libraries', () => {
  const change = addMarkup('<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>');
  high(run('#btn-x', change));
  high(run('#btn-y', change));
});
test('R16 local jQuery source preserves behavior', () => {
  const change = sources => {
    replaceCdn('~/lib/jquery/dist/jquery.min.js')(sources);
    sources.set('App/wwwroot/lib/jquery/dist/jquery.min.js', '/* synthetic local library */');
  };
  high(run('#btn-x', change));
  high(run('#btn-y', change));
});
test('R16 cached jQuery receiver uses emitted layout order', () => high(run('#btn-y', sources =>
  sources.set(app, "var target=$('#btn-y');if(target){target.on('click',function(){var id=$(this).data('kart-id')||101;$.post('/probe/send',{kartId:id});});}"))));
test('R16 scoped npm library is recognized in markup', () => high(run('#btn-y', addMarkup('<script src="https://cdn.jsdelivr.net/npm/@popper/core@2.11.8/dist/umd/popper.min.js"></script>'))));

const known = [
  ['https://code.jquery.com/jquery-3.7.1.min.js', 'jquery'],
  ['https://code.jquery.com/ui/1.13.3/jquery-ui.min.js', 'jquery-ui'],
  ['https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js', 'jquery'],
  ['https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js', 'jquery'],
  ['https://ajax.googleapis.com/ajax/libs/jquery/3.7.1/jquery.min.js', 'jquery'],
  ['https://cdnjs.cloudflare.com/ajax/libs/jquery-validate/1.19.5/jquery.validate.min.js', 'jquery-validate'],
  ['https://cdnjs.cloudflare.com/ajax/libs/jquery-validation-unobtrusive/4.0.0/jquery.validate.unobtrusive.min.js', 'jquery-unobtrusive'],
  ['https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js', 'bootstrap'],
  ['https://cdn.jsdelivr.net/npm/@popper/core@2.11.8/dist/umd/popper.min.js', 'popper'],
  ['https://cdnjs.cloudflare.com/ajax/libs/moment.js/2.30.1/moment.min.js', 'moment'],
  ['https://cdn.jsdelivr.net/npm/chart.js@4.4.3/dist/chart.umd.min.js', 'chart'],
  ['https://cdnjs.cloudflare.com/ajax/libs/select2/4.0.13/js/select2.min.js', 'select2'],
  ['https://cdn.jsdelivr.net/npm/datatables.net@2.1.8/js/dataTables.min.js', 'datatables'],
  ['https://cdn.jsdelivr.net/npm/sweetalert2@11.14.0/dist/sweetalert2.all.min.js', 'sweetalert2'],
];
for (const [url, library] of known) test('R16 library model: ' + url, () => assert.equal(knownExternalLibrary(url), library));
for (const url of [
  'https://code.jquery.com.evil.example/jquery-3.7.1.min.js',
  'https://evil.example/jquery-3.7.1.min.js',
  'https://code.jquery.com/jquery-latest.min.js',
  'https://code.jquery.com/jquery-3.7.1.min.js?plugin=custom',
  'https://code.jquery.com/jquery-3.7.1.min.js#custom',
  'https://code.jquery.com:444/jquery-3.7.1.min.js',
  'https://user@code.jquery.com/jquery-3.7.1.min.js',
  'https://code.jquery.com/custom/../jquery-3.7.1.min.js',
  'https://code.jquery.com/%6aquery-3.7.1.min.js',
  'https://cdn.jsdelivr.net/npm/jquery@latest/dist/jquery.min.js',
  'https://cdn.jsdelivr.net/npm/unknown@1.2.3/jquery.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/bootstrap/5.3.3/custom.js',
  '//code.jquery.com/jquery-3.7.1.min.js',
  '/lib/jquery-3.7.1.min.js',
]) test('R16 unknown URL: ' + url, () => assert.equal(knownExternalLibrary(url), null));
