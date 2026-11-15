import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveSelection } from '../../apps/devtools-extension/panel.js';

test('DevTools current interaction cannot borrow static/backend or legacy page-array authority', () => {
  const elements = new Map(['header-status', 'graph', 'meta', 'message'].map(id => [id, { textContent: '', classList: { add() {}, remove() {} }, removeAttribute() {} }]));
  globalThis.document = { getElementById: id => elements.get(id) };
  globalThis.chrome = { runtime: { sendMessage() { assert.fail('no backend retrieval without host A6'); } }, devtools: { inspectedWindow: { eval() { assert.fail('no page array authority'); } } } };
  try {
    resolveSelection();
    assert.equal(elements.get('header-status').textContent, 'TRACE_STOPPED');
    assert.equal(elements.get('header-status').title, 'UNVERIFIED_BACKEND_INTERACTION_REQUIRED');
    assert.match(elements.get('message').textContent, /UNVERIFIED_BACKEND_INTERACTION_REQUIRED/u);
  } finally { delete globalThis.document; delete globalThis.chrome; }
});

test('product current backend retrieval never uses traceId and short-circuits zero confirmed operations', () => {
  const host = readFileSync(new URL('../../pilot/browser/src/TraceBrowser/Ui/MainWindow.xaml.cs', import.meta.url), 'utf8');
  const current = host.slice(host.indexOf('private async void OnInteractionCompleted'), host.indexOf('// -------------------------------------------------------------------- state'));
  assert.ok(!current.includes('QueryInteractionAsync'));
  assert.ok(!current.includes('PilotTraceResultBuilder.Build('));
  assert.ok(current.indexOf('selected.Operation is null') < current.indexOf('QueryBackendInteractionAsync(selected.Site.Id)'));
  assert.ok(current.includes('InteractionReport.Describe(outcome)'));
  assert.ok(current.includes('generation != _backendRenderGeneration'));
});
