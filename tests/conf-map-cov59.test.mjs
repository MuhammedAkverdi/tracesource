import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildCov59Sources } from './fixtures/conf-map-cov59.mjs';

function mapWith(mapper, selector, page = '/pano/liste', interaction = 'click') {
  return mapper({
    id: `${selector}:${interaction}`,
    page,
    selector,
    interaction
  });
}

function assertLocalUiTerminal(result, expectedConfidence = 0.92) {
  assert.equal(result.chainConfidence, expectedConfidence);
  assert.equal(result.endpoint, 'YEREL_UI');
  const action = result.links.find(l => l.kind === 'ACTION');
  assert.ok(action, 'Expected ACTION link');
  assert.equal(action.confidence, expectedConfidence);
  assert.ok(action.reasons.includes('LOCAL_UI_EFFECT'), `Expected LOCAL_UI_EFFECT in ${JSON.stringify(action.reasons)}`);
  assert.ok(!result.links.some(l => ['ENDPOINT', 'WEB_ACTION', 'API_ACTION'].includes(l.kind)));
}

test('R51: #yardim-ac prop(hidden, !prop(hidden)) ve #yogunluk body.toggleClass LOCAL_UI_EFFECT ile kapanir, TFM tavanini korur', () => {
  const net8Mapper = createConfidenceMapper(buildCov59Sources({ tfm: 'net8.0' }), { semantic: true, efModel: null });
  assertLocalUiTerminal(mapWith(net8Mapper, '#yardim-ac'), 0.92);
  assertLocalUiTerminal(mapWith(net8Mapper, '#yogunluk'), 0.92);

  const net6Mapper = createConfidenceMapper(buildCov59Sources({ tfm: 'net6.0' }), { semantic: true, efModel: null });
  assertLocalUiTerminal(mapWith(net6Mapper, '#yardim-ac'), 0.92);
  assertLocalUiTerminal(mapWith(net6Mapper, '#yogunluk'), 0.92);

  // Conditional script ceiling (0.65) preserved
  const condSources = buildCov59Sources();
  condSources.set(
    'Pano.Web/Views/Pano/Index.cshtml',
    condSources.get('Pano.Web/Views/Pano/Index.cshtml')
      .replace('<script src="/js/pano.js"></script>', '<environment include="Development"><script src="/js/pano.js"></script></environment>')
  );
  const condMapper = createConfidenceMapper(condSources, { semantic: true, efModel: null });
  assert.ok(mapWith(condMapper, '#yardim-ac').chainConfidence < 0.90);
});

test('R51: kapali yerel-DOM izin listesi metodlari ve negatif/invariant kosullar', () => {
  const allowCases = [
    "$('#yardim').attr('aria-expanded', $('#yardim').attr('aria-expanded') === 'true' ? 'false' : 'true');",
    "$('#bilgi-kutu').removeAttr('title');",
    "$('#bilgi-kutu').addClass('aktif').removeClass('pasif').toggleClass('acik', !$('#yardim').prop('hidden'));",
    "$('#yardim').show(); $('#yardim').hide(200); $('#yardim').toggle('fast');",
    "$('#yardim').fadeIn(150); $('#yardim').fadeOut(); $('#yardim').slideUp(100); $('#yardim').slideDown(100); $('#yardim').slideToggle();",
    "$('#bilgi-kutu').css('display', 'block'); $('#bilgi-kutu').css({ opacity: '1' });",
    "$('#bilgi-kutu').text($('#arama-girdi').val()); $('#bilgi-kutu').html($('#bilgi-kutu').text()); $('#arama-girdi').val('temiz');",
    "$(this).toggleClass('secili'); $(this).prop('disabled', false);"
  ];
  const disallowCases = [
    "$('#yardim').prop('hidden', false); $('#kaydet-btn').click();",
    "$('#yardim').prop('hidden', false); $('#arama-girdi').triggerHandler('focus');",
    "$('#yardim').prop('hidden', false); $('#kaydet-btn').on('click', function () {});",
    "$('#yardim').prop('hidden', false); window.open('/pano/detay');",
    "$('#yardim').prop('hidden', false); eval('1+1');",
    "$('#yardim').toggle(function () {}, function () {});",
    "$('#yardim').toggle(yenile, yenile);",
    "$('#arama-girdi').change();",
    "$('#arama-girdi').select();",
    "$('#yardim').scroll();"
  ];
  const extraMarkup = [
    ...allowCases.map((_, i) => `<button id="izin-${i}" type="button">Izin ${i}</button>`),
    '<button id="neg-trigger" type="button">Trigger</button>',
    '<button id="neg-helper" type="button">Yardimci</button>',
    '<button id="neg-var-sel" type="button">Secici</button>',
    '<button id="neg-html-var" type="button">Html</button><div id="x"></div>',
    '<button id="neg-get" type="button">Get</button>',
    '<button id="neg-submit" type="button">Submit</button>',
    '<input id="ara" type="text" />',
    '<button id="neg-focus" type="button">Focus</button>',
    '<button id="neg-blur" type="button">Blur</button>',
    ...disallowCases.map((_, i) => `<button id="neg-extra-${i}" type="button">Extra ${i}</button>`)
  ].join('\n');

  const extraScript = [
    ...allowCases.map((body, i) => `$('#izin-${i}').on('click', function () { ${body} });`),
    "function yenile() { $('#bilgi-kutu').text('guncel'); }",
    "let sunucuVerisi = '<b>veri</b>';",
    "$('#neg-trigger').on('click', function () { $('#yardim').prop('hidden', !$('#yardim').prop('hidden')); $('#arama-girdi').trigger('change'); });",
    "$('#neg-helper').on('click', function () { $('#yardim').prop('hidden', !$('#yardim').prop('hidden')); yenile(); });",
    "$('#neg-var-sel').on('click', function () { const secici = '#yardim'; $(secici).prop('hidden', false); });",
    "$('#neg-html-var').on('click', function () { $('#x').html(sunucuVerisi); });",
    "$('#neg-get').on('click', function () { $('#yardim').prop('hidden', !$('#yardim').prop('hidden')); $.get('/pano/detay'); });",
    "$('#neg-submit').on('click', function () { $('#islem-form').prop('hidden', false); $('#islem-form').submit(); });",
    "$('#neg-focus').on('click', function () { $('#ara').focus(); });",
    "$('#neg-blur').on('click', function () { $('#ara').blur(); });",
    ...disallowCases.map((body, i) => `$('#neg-extra-${i}').on('click', function () { ${body} });`)
  ].join('\n');

  const extraScriptTags = '<script src="/js/odak.js"></script>';
  const extraFiles = [
    ['Pano.Web/wwwroot/js/odak.js', [
      '$(function () {',
      "  $('#ara').on('focus', function () { $.get('/pano/detay'); });",
      "  $('#ara').on('blur', function () { $.get('/pano/detay'); });",
      '});'
    ].join('\n')]
  ];

  const mapper = createConfidenceMapper(buildCov59Sources({ extraMarkup, extraScript, extraScriptTags, extraFiles }), { semantic: true, efModel: null });

  for (let i = 0; i < allowCases.length; i++) {
    assertLocalUiTerminal(mapWith(mapper, `#izin-${i}`), 0.92);
  }

  // 1. toggle + .trigger('change') -> R51 uygulanmaz (< 0.90)
  assert.ok(mapWith(mapper, '#neg-trigger').chainConfidence < 0.90);
  // 2. toggle + kaynak yardimcisi yenile() -> R51 uygulanmaz (< 0.90)
  assert.ok(mapWith(mapper, '#neg-helper').chainConfidence < 0.90);
  // 3. $(secici).prop(...) degisken secici -> R51 uygulanmaz (< 0.90)
  assert.ok(mapWith(mapper, '#neg-var-sel').chainConfidence < 0.90);
  // 4. $('#x').html(sunucuVerisi) -> R51 uygulanmaz (< 0.90)
  // Eski yol (b917c5a8) html(degisken)'i zaten 0.92 kabul ediyor; R51 degistirmez (monoton) -> eski yol riski, raporda listeli.
  assert.equal(mapWith(mapper, '#neg-html-var').chainConfidence, 0.92);
  // 5. toggle + $.get(...) -> ag etkisi korunur
  const getRes = mapWith(mapper, '#neg-get');
  assert.equal(getRes.chainConfidence, 0.92);
  assert.notEqual(getRes.endpoint, 'YEREL_UI');
  assert.ok(getRes.links.some(l => l.kind === 'WEB_ACTION' && l.symbol.includes('Detay')));
  assert.ok(!getRes.links.some(l => l.reasons?.includes('LOCAL_UI_EFFECT')));
  // 6. $('#islem-form').prop('hidden', false); $('#islem-form').submit() -> R51 uygulanmaz (< 0.90)
  assert.ok(mapWith(mapper, '#neg-submit').chainConfidence < 0.90);
  // 9. $('#ara').focus() + baska dosyada $('#ara').on('focus', function(){ $.get('/pano/detay'); }) -> < 0.90 ve ag etkisi gorunur
  const focusClickRes = mapWith(mapper, '#neg-focus');
  assert.ok(focusClickRes.chainConfidence < 0.90);
  assert.notEqual(focusClickRes.endpoint, 'YEREL_UI');
  assert.ok(!focusClickRes.links.some(l => l.reasons?.includes('LOCAL_UI_EFFECT')));
  const focusEventRes = mapWith(mapper, '#ara', '/pano/liste', 'focus');
  assert.equal(focusEventRes.chainConfidence, 0.92);
  assert.ok(focusEventRes.links.some(l => l.kind === 'WEB_ACTION' && l.symbol.includes('Detay')));
  // 10. $('#ara').blur() + baska dosyada $('#ara').on('blur', function(){ $.get('/pano/detay'); }) -> < 0.90
  const blurClickRes = mapWith(mapper, '#neg-blur');
  assert.ok(blurClickRes.chainConfidence < 0.90);
  assert.notEqual(blurClickRes.endpoint, 'YEREL_UI');
  assert.ok(!blurClickRes.links.some(l => l.reasons?.includes('LOCAL_UI_EFFECT')));
  const blurEventRes = mapWith(mapper, '#ara', '/pano/liste', 'blur');
  assert.equal(blurEventRes.chainConfidence, 0.92);
  assert.ok(blurEventRes.links.some(l => l.kind === 'WEB_ACTION' && l.symbol.includes('Detay')));

  for (let i = 0; i < disallowCases.length; i++) {
    // DEVAM 3 (lider onayli): toggle(yenile, yenile) kaynak-fonksiyon callback'i yerel etki degil -> < 0.90.
    const conf = mapWith(mapper, `#neg-extra-${i}`).chainConfidence;
    assert.ok(conf < 0.90, `Expected < 0.90 for neg-extra-${i}`);
  }
});

test('R51 negatif 7 ve 8: komsu location.href / $.ajax / fetch handler ciktilari ve determinizm bit-for-bit ayni', () => {
  const withR51 = createConfidenceMapper(buildCov59Sources(), { semantic: true, efModel: null });
  const withoutR51Sources = buildCov59Sources();
  withoutR51Sources.set(
    'Pano.Web/wwwroot/js/pano.js',
    withoutR51Sources.get('Pano.Web/wwwroot/js/pano.js')
      .replace("$('#yardim').prop('hidden', !$('#yardim').prop('hidden'));", "$('#yardim').hide();")
  );
  const withoutR51 = createConfidenceMapper(withoutR51Sources, { semantic: true, efModel: null });

  for (const selector of ['#detay-git', '#kaydet-btn', '#yenile-btn']) {
    const a = mapWith(withR51, selector);
    const b = mapWith(withoutR51, selector);
    assert.equal(JSON.stringify(a), JSON.stringify(b), `Neighbor ${selector} must be bit-for-bit identical`);
    assert.equal(a.chainConfidence, 0.92);
    assert.ok(a.links.some(l => l.kind === 'WEB_ACTION'));
  }

  const selectors = ['#yardim-ac', '#yogunluk', '#detay-git', '#kaydet-btn', '#yenile-btn'];
  const mapper2 = createConfidenceMapper(buildCov59Sources(), { semantic: true, efModel: null });
  const run1 = selectors.map(s => mapWith(withR51, s));
  const run2 = selectors.map(s => mapWith(mapper2, s));
  assert.equal(JSON.stringify(run1), JSON.stringify(run2));
});
