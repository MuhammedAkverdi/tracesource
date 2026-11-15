import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { writeSources, writeCase } from './conf-map-write-fixtures.mjs';

const root = mkdtempSync(join(tmpdir(), 'trace-write-tests-'));
let sources, metadata, model, mapper;
test.before(() => {
  sources = writeSources();
  metadata = discoverConfMapMetadata(root, sources);
  mapper = createConfidenceMapper(sources, { semantic: true, metadata, onEfModel: value => { model = value; } });
  assert.ok(model.projects.every(p => p.status === 'AVAILABLE' && p.errors === 0));
});
test.after(() => rmSync(root, { recursive: true, force: true }));
const tables = result => result.links.filter(l => l.kind === 'TABLE');

for (const name of ['memory', 'query']) test('write S1: bound ' + name + ' operators preserve the exact read table', () => {
  const result = mapper(writeCase(name));
  assert.deepEqual(tables(result).map(l => [l.symbol, l.op]), [['store.Items', 'READ']]);
  assert.ok(result.chainConfidence >= .9);
  assert.ok(tables(result).every(l => l.reasons.includes('EF_STATIC_DATA_PATH_RESOLVED')));
});

test('write S1 negative: a custom extension in a conditional alias never inherits a known LINQ proof', () => {
  const result = mapper(writeCase('unknown'));
  assert.ok(result.dataConfidence < .9);
  assert.ok(tables(result).every(l => l.confidence < .9));
  assert.ok(result.links.some(l => l.reasons.includes('EF_LOCAL_FLOW_UNRESOLVED')));
});

test('write S1 negative: switching a conditional alias to another DbSet retains both unverified effects', () => {
  const result = mapper(writeCase('switch'));
  assert.deepEqual([...new Set(tables(result).map(l => l.symbol))].sort(), ['store.Events', 'store.Items']);
  assert.ok(result.dataConfidence < .9);
  assert.ok(tables(result).every(l => l.confidence < .9));
  assert.ok(result.links.some(l => l.reasons.includes('EF_LOCAL_FLOW_UNRESOLVED')));
});

function formResult(markup, extra = []) {
  const fixture = new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/ItemsController.cs', 'using Microsoft.AspNetCore.Mvc; [Route("items")] public class ItemsController : Controller { [HttpGet("")] public object Index()=>View(); [HttpPost("save")] public object Save()=>Ok(); [HttpPost("other")] public object Other()=>Ok(); }'],
    ['Web/Views/Items/Index.cshtml', markup], ...extra
  ]);
  return createConfidenceMapper(fixture, { semantic: false })(writeCase('submit'));
}

test('write S2/S3: a submitter inside a modal retains its literal form owner', () => {
  const result = formResult('<form action="/items/save" method="post"><div class="modal"><button id="submit" type="submit">Save</button></div></form>');
  const form = result.links.find(l => l.kind === 'FORM');
  assert.equal(form.confidence, .94);
  assert.ok(!form.reasons.includes('FORM_OWNER_CONFIDENCE_CAPPED'));
  assert.equal(result.links.find(l => l.kind === 'ENDPOINT').symbol, 'POST /items/save');
});

test('write S2 negative: a missing render container keeps the form confidence capped', () => {
  const result = formResult('<form action="/items/save" method="post"><button id="submit">Save</button></form>', [['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Missing"; }']]);
  const form = result.links.find(l => l.kind === 'FORM');
  assert.ok(form.confidence < .9);
  assert.ok(form.reasons.includes('FORM_OWNER_CONFIDENCE_CAPPED'));
  assert.ok(form.confidence <= result.links.find(l => l.kind === 'UI').confidence);
});

test('write S2/S3 negative: a button outside every form cannot inherit an adjacent owner', () => {
  const result = formResult('<form action="/items/save" method="post"></form><button id="submit">Save</button>');
  assert.equal(result.links.some(l => l.kind === 'FORM' && l.symbol), false);
  assert.equal(result.links.some(l => l.kind === 'ENDPOINT' && l.symbol === 'POST /items/save'), false);
  assert.ok(result.chainConfidence < .9);
});

test('write S2/S3 negative: an explicit form attribute overrides the enclosing form', () => {
  const result = formResult('<form id="outer" action="/items/save" method="post"><button id="submit" form="other">Save</button></form>\n<form id="other" action="/items/other" method="post"></form>');
  assert.equal(result.links.find(l => l.kind === 'FORM').line, 2);
  assert.equal(result.links.find(l => l.kind === 'ENDPOINT').symbol, 'POST /items/other');
  assert.equal(result.links.some(l => l.kind === 'ENDPOINT' && l.symbol === 'POST /items/save'), false);
});

test('write S2/S3 negative: an unresolved explicit form never falls back to its enclosing form', () => {
  const result = formResult('<form action="/items/save" method="post"><button id="submit" form="absent">Save</button></form>');
  assert.ok(result.links.some(l => l.reasons.includes('FORM_OWNER_UNRESOLVED')));
  assert.equal(result.links.some(l => l.kind === 'ENDPOINT' && l.symbol), false);
  assert.ok(result.chainConfidence < .9);
});
