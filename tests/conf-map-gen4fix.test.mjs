import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function baseFixture() {
  return new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net48</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapDefaultControllerRoute();'],
    ['Web/Controllers/HesapController.cs', 'using Microsoft.AspNetCore.Mvc; public class HesapController : Controller { public ActionResult Index() => View(); [HttpPost] public ActionResult IptalEt() => Content("ok"); }'],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><head><script src="~/Scripts/mevduat.js"></script></head><body>@RenderBody()</body></html>'],
    ['Web/Scripts/mevduat.js', 'function hesapYardimPenceresiAc() {\n  alert("yardim");\n}']
  ]);
}

test('gen4fix: positive inline handler forwarding when script is provably loaded via layout chain', () => {
  const sources = baseFixture();
  sources.set('Web/Views/Hesap/Index.cshtml', '<button id="btn-yardim" onclick="hesapYardimPenceresiAc()">Yardim</button>');

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test-pos-inline', page: '/Hesap', selector: '#btn-yardim', interaction: 'click' });

  const handler = result.links.find(l => l.kind === 'HANDLER');
  assert.ok(handler, 'HANDLER link must exist');
  assert.equal(handler.file, 'Web/Scripts/mevduat.js');
  assert.equal(handler.line, 1);
  assert.equal(handler.symbol, 'hesapYardimPenceresiAc(...)');
  assert.ok(handler.confidence >= 0.90, `Handler confidence must be high (>=0.90), got ${handler.confidence}`);
  assert.ok(handler.reasons.includes('INLINE_EVENT_FORWARD'), 'Must contain INLINE_EVENT_FORWARD');
  assert.ok(handler.reasons.includes('NAMED_HANDLER_UNIQUE'), 'Must contain NAMED_HANDLER_UNIQUE');
  assert.ok(handler.binding, 'Binding to view element must exist');
  assert.equal(handler.binding.file, 'Web/Views/Hesap/Index.cshtml');
  assert.equal(handler.binding.line, 1);
});

test('gen4fix: negative inline handler G4-003 pattern when script load chain is unverified', () => {
  const sources = baseFixture();
  // Remove _ViewStart so _Layout.cshtml is not loaded, mirroring app1-mevduat defect
  sources.delete('Web/Views/_ViewStart.cshtml');
  sources.set('Web/Views/Hesap/Index.cshtml', '<button id="btn-yardim" onclick="hesapYardimPenceresiAc()">Yardim</button>');

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test-neg-inline-g4-003', page: '/Hesap', selector: '#btn-yardim', interaction: 'click' });

  const handler = result.links.find(l => l.kind === 'HANDLER');
  assert.ok(handler, 'HANDLER link exists for the inline attribute');
  assert.equal(handler.file, 'Web/Views/Hesap/Index.cshtml');
  assert.equal(handler.line, 1);
  // Must NOT have high confidence since the defining JS file is not proven to load
  assert.ok(handler.confidence < 0.90, `Unverified script handler confidence must be <0.90, got ${handler.confidence}`);
  assert.equal(handler.confidence, 0.65);
  assert.ok(handler.reasons.includes('NAMED_HANDLER_SCRIPT_UNVERIFIED'), 'Must include NAMED_HANDLER_SCRIPT_UNVERIFIED');
});

test('gen4fix: negative inline handler with unknown undeclared function name is also capped', () => {
  const sources = baseFixture();
  sources.set('Web/Views/Hesap/Index.cshtml', '<button id="btn-unknown" onclick="bilinmeyenFonksiyon()">Bilinmeyen</button>');

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test-neg-inline-unknown', page: '/Hesap', selector: '#btn-unknown', interaction: 'click' });

  const handler = result.links.find(l => l.kind === 'HANDLER');
  assert.ok(handler, 'HANDLER link exists');
  assert.ok(handler.confidence < 0.90, `Undeclared function handler confidence must be <0.90, got ${handler.confidence}`);
  assert.ok(handler.reasons.includes('NAMED_HANDLER_SCRIPT_UNVERIFIED'));
});

test('gen4fix: platform global function call (alert) retains high confidence inline event', () => {
  const sources = baseFixture();
  sources.delete('Web/Views/_ViewStart.cshtml');
  sources.set('Web/Views/Hesap/Index.cshtml', '<button id="btn-alert" onclick="alert(1)">Alert</button>');

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test-platform-global', page: '/Hesap', selector: '#btn-alert', interaction: 'click' });

  const handler = result.links.find(l => l.kind === 'HANDLER');
  assert.ok(handler, 'HANDLER link exists');
  assert.equal(handler.file, 'Web/Views/Hesap/Index.cshtml');
  assert.ok(handler.confidence >= 0.90, `Platform global handler confidence should be high, got ${handler.confidence}`);
  assert.ok(handler.reasons.includes('INLINE_EVENT'));
});

test('gen4fix: positive form submit button inside verified form gets 0.94 confidence', () => {
  const sources = baseFixture();
  sources.set('Web/Controllers/HesapController.cs', 'using Microsoft.AspNetCore.Mvc; [Route("Hesap")] public class HesapController : Controller { [HttpGet("Index")] public ActionResult Index() => View(); [HttpPost("IptalEt")] public ActionResult IptalEt() => Content("ok"); }');
  sources.set('Web/Views/Hesap/Index.cshtml', [
    '<form action="/Hesap/IptalEt" method="post" id="form-tahsilat-iptal">',
    '    <input type="hidden" name="id" value="501" />',
    '    <button type="submit" id="btn-tahsilat-iptal-submit">Tahsilat Iptal Et</button>',
    '</form>'
  ].join('\n'));

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test-pos-form', page: '/Hesap/Index', selector: '#btn-tahsilat-iptal-submit', interaction: 'click' });

  const ui = result.links.find(l => l.kind === 'UI');
  assert.ok(ui, 'UI link must exist');
  assert.ok(ui.confidence >= 0.90, `UI confidence must be high, got ${ui.confidence}`);

  const form = result.links.find(l => l.kind === 'FORM');
  assert.ok(form, 'FORM link must exist');
  assert.equal(form.file, 'Web/Views/Hesap/Index.cshtml');
  assert.equal(form.line, 1);
  assert.equal(form.confidence, 0.94);
  assert.ok(form.reasons.includes('FORM_OWNER_SYNTAX'));
  assert.ok(!form.reasons.includes('FORM_OWNER_CONFIDENCE_CAPPED'));
});

test('gen4fix: negative form submit G4-030..033 pattern caps FORM confidence when UI evidence is insufficient', () => {
  const sources = baseFixture();
  // Set _ViewStart to a missing layout, triggering LAYOUT_UNRESOLVED and capping UI confidence to 0.65
  sources.set('Web/Views/_ViewStart.cshtml', '@{ Layout = "_MissingLayout"; }');
  sources.set('Web/Controllers/HesapController.cs', 'using Microsoft.AspNetCore.Mvc; [Route("Hesap")] public class HesapController : Controller { [HttpGet("Index")] public ActionResult Index() => View(); [HttpPost("IptalEt")] public ActionResult IptalEt() => Content("ok"); }');
  sources.set('Web/Views/Hesap/Index.cshtml', [
    '<form action="/Hesap/IptalEt" method="post" id="form-tahsilat-iptal">',
    '    <input type="hidden" name="id" value="501" />',
    '    <button type="submit" id="btn-tahsilat-iptal-submit">Tahsilat Iptal Et</button>',
    '</form>'
  ].join('\n'));

  const mapper = createConfidenceMapper(sources, { semantic: false });
  const result = mapper({ id: 'test-neg-form-g4-030', page: '/Hesap/Index', selector: '#btn-tahsilat-iptal-submit', interaction: 'click' });

  const ui = result.links.find(l => l.kind === 'UI');
  assert.ok(ui, 'UI link must exist');
  assert.equal(ui.confidence, 0.65, `UI confidence must be capped at 0.65 due to LAYOUT_UNRESOLVED, got ${ui.confidence}`);

  const form = result.links.find(l => l.kind === 'FORM');
  assert.ok(form, 'FORM link must exist');
  assert.equal(form.file, 'Web/Views/Hesap/Index.cshtml');
  assert.equal(form.line, 1);
  // FORM confidence must NEVER exceed UI confidence and must be <0.90 to avoid FALSE_LINK
  assert.ok(form.confidence <= ui.confidence, `FORM confidence (${form.confidence}) must not exceed UI confidence (${ui.confidence})`);
  assert.equal(form.confidence, 0.65);
  assert.ok(form.reasons.includes('FORM_OWNER_CONFIDENCE_CAPPED'), 'Must include FORM_OWNER_CONFIDENCE_CAPPED');
});
