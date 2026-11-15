import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildPilotTraceResult, nextInteractionInstallExpression } from '../../panel.js';

function pageHarness(element) {
  let listener = null;
  let removed = 0;
  const context = {
    window: {},
    Element: class Element {},
    document: {
      addEventListener(type, callback, capture) {
        assert.equal(type, 'click'); assert.equal(capture, true); listener = callback;
      },
      removeEventListener(type, callback, capture) {
        assert.equal(type, 'click'); assert.equal(callback, listener); assert.equal(capture, true); removed++;
      }
    },
    JSON
  };
  vm.runInNewContext(nextInteractionInstallExpression('test-nonce'), context);
  listener({ target: element, composedPath: () => [element] });
  return { state: context.window.__traceNextInteractionState, removed };
}

test('T. TRACE NEXT INTERACTION captures exactly one real traceable click', () => {
  const element = {
    tagName: 'BUTTON',
    closest: () => element,
    getAttribute: name => name === 'data-trace-id' ? 'a'.repeat(64) : null
  };
  Object.setPrototypeOf(element, new (class {})());
  const expression = nextInteractionInstallExpression('test-nonce').replace('item instanceof Element', 'item && item.tagName');
  let listener;
  let removed = 0;
  const context = { window: {}, JSON, document: {
    addEventListener(_type, callback) { listener = callback; },
    removeEventListener() { removed++; }
  }};
  vm.runInNewContext(expression, context);
  listener({ composedPath: () => [element], target: element });
  assert.equal(context.window.__traceNextInteractionState.status, 'CAPTURED');
  assert.deepEqual({ ...context.window.__traceNextInteractionState.result }, { tag: 'button', traceId: 'a'.repeat(64) });
  assert.equal(removed, 1);
});

test('U. untraceable click yields a null trace identity', () => {
  const element = { tagName: 'DIV', closest: () => null, getAttribute: () => null };
  const expression = nextInteractionInstallExpression('test-nonce').replace('item instanceof Element', 'item && item.tagName');
  let listener;
  const context = { window: {}, JSON, document: {
    addEventListener(_type, callback) { listener = callback; }, removeEventListener() {}
  }};
  vm.runInNewContext(expression, context);
  listener({ composedPath: () => [element], target: element });
  assert.equal(context.window.__traceNextInteractionState.result.traceId, null);
});

test('V. password/input value and DOM text are never read', () => {
  const element = { tagName: 'INPUT', closest: () => element, getAttribute: () => null };
  Object.defineProperty(element, 'value', { get() { throw new Error('value-read'); } });
  Object.defineProperty(element, 'textContent', { get() { throw new Error('text-read'); } });
  const expression = nextInteractionInstallExpression('test-nonce').replace('item instanceof Element', 'item && item.tagName');
  let listener;
  const context = { window: {}, JSON, document: {
    addEventListener(_type, callback) { listener = callback; }, removeEventListener() {}
  }};
  vm.runInNewContext(expression, context);
  assert.doesNotThrow(() => listener({ composedPath: () => [element], target: element }));
});

test('NEXT INTERACTION renders only an exact verified cross-repo pilot binding', () => {
  const traceId = 'a'.repeat(64);
  const result = buildPilotTraceResult({ bridge: { bindings: [{
    verificationState: 'CONFIRMED',
    consumer: {
      repoId: 'front', repoCommit: '1'.repeat(40),
      traceElements: [{ traceId, sourceAnchor: { file: 'src/App.tsx', line: 8, column: 9, tag: 'button' } }]
    },
    contract: { contractId: 'bank-api', operationSignature: 'GET /api/accounts' },
    provider: {
      repoId: 'api', repoCommit: '2'.repeat(40), handlerId: 'AccountsController.Get',
      sourceAnchor: { file: 'Controllers/AccountsController.cs', line: 7, column: 3 }
    }
  }] } }, traceId);

  assert.equal(result.nodes[2].type, 'HTTP');
  assert.equal(result.nodes[3].type, 'CONTRACT');
  assert.equal(result.nodes[4].type, 'CONTROLLER');
  assert.equal(result.level, 'TRACE_STOPPED');
  assert.equal(result.stopReason, 'DOWNSTREAM_DOTNET_SERVICE_DATA_LINK_UNSUPPORTED');
});

test('NEXT INTERACTION fails closed when the traceId has no exact pilot binding', () => {
  const result = buildPilotTraceResult({ bridge: { bindings: [] } }, 'a'.repeat(64));
  assert.equal(result.level, 'TRACE_STOPPED');
  assert.equal(result.stopReason, 'NO_EXACT_PILOT_INTERACTION_BINDING');
  assert.equal(result.nodes.length, 1);
});

test('HOTFIX002: optional graph omits contract and unknown trace ID remains unverified', () => {
  const result = buildPilotTraceResult({ bridge: { contracts: [], bindings: [], edges: [], interactionGraphs: [] } }, 'a'.repeat(64));
  assert.equal(result.level, 'TRACE_STOPPED');
  assert.equal(result.stopReason, 'NO_AUTHENTICATED_TRACE_ID');
  assert.equal(result.nodes[0].verificationState, 'UNVERIFIED');
  assert.deepEqual(result.edges, []);
  assert.equal(result.nodes.some(node => ['CONTRACT', 'CONTROLLER'].includes(node.type)), false);
});

test('NEXT INTERACTION rejects click originating from subframe or foreign document', () => {
  const foreignDoc = {};
  const element = {
    tagName: 'BUTTON',
    ownerDocument: foreignDoc,
    closest: () => element,
    getAttribute: () => 'a'.repeat(64)
  };
  const expression = nextInteractionInstallExpression('frame-test').replace('item instanceof Element', 'item && item.tagName');
  let listener;
  const topDoc = {};
  const context = { window: {}, JSON, document: {
    addEventListener(_type, callback) { listener = callback; },
    removeEventListener() {}
  }};
  vm.runInNewContext(expression, context);
  listener({ composedPath: () => [element], target: element });
  assert.equal(context.window.__traceNextInteractionState.status, 'FRAME_REJECTED');
  assert.equal(context.window.__traceNextInteractionState.result.error, 'UNSUPPORTED_FRAME_CONTEXT');
});

test('NEXT INTERACTION install rejects when running inside subframe window', () => {
  const fakeWindow = {};
  const fakeTop = {};
  fakeWindow.top = fakeTop;
  const expression = nextInteractionInstallExpression('subframe-test');
  const context = { window: fakeWindow, JSON, document: { addEventListener() {} } };
  const res = JSON.parse(vm.runInNewContext(expression, context));
  assert.equal(res.status, 'UNSUPPORTED_FRAME_CONTEXT');
});

test('NEXT INTERACTION stops when binding is ambiguous across multiple handlers', () => {
  const traceId = 'b'.repeat(64);
  const binding = {
    verificationState: 'CONFIRMED',
    consumer: {
      repoId: 'front', repoCommit: '1'.repeat(40),
      traceElements: [{ traceId, sourceAnchor: { file: 'src/App.tsx', line: 8, column: 9, tag: 'button' } }]
    },
    contract: { contractId: 'bank-api', operationSignature: 'GET /api/accounts' },
    provider: {
      repoId: 'api', repoCommit: '2'.repeat(40), handlerId: 'AccountsController.Get',
      sourceAnchor: { file: 'Controllers/AccountsController.cs', line: 7, column: 3 }
    }
  };
  const result = buildPilotTraceResult({ bridge: { bindings: [binding, { ...binding }] } }, traceId);
  assert.equal(result.level, 'TRACE_STOPPED');
  assert.equal(result.stopReason, 'AMBIGUOUS_PILOT_INTERACTION');
});

test('NEXT INTERACTION confirmed nodes and edges have verificationState CONFIRMED', () => {
  const traceId = 'c'.repeat(64);
  const result = buildPilotTraceResult({ bridge: { bindings: [{
    verificationState: 'CONFIRMED',
    consumer: {
      repoId: 'front', repoCommit: '1'.repeat(40),
      traceElements: [{ traceId, sourceAnchor: { file: 'src/App.tsx', line: 8, column: 9, tag: 'button' } }]
    },
    contract: { contractId: 'bank-api', operationSignature: 'GET /api/accounts' },
    provider: {
      repoId: 'api', repoCommit: '2'.repeat(40), handlerId: 'AccountsController.Get',
      sourceAnchor: { file: 'Controllers/AccountsController.cs', line: 7, column: 3 }
    }
  }] } }, traceId);
  for (const node of result.nodes) {
    assert.equal(node.verificationState, 'CONFIRMED');
  }
  for (const edge of result.edges) {
    assert.equal(edge.verificationState, 'CONFIRMED');
  }
});
