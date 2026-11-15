// V10 section 11: the portable TRACE Browser must agree with the DevTools panel on
// identical synthetic evidence slices.
//
// This runs the REAL panel.js — the same buildPilotTraceResult and the same
// renderGraph the Chrome extension ships — against a set of synthetic slices, and
// writes down exactly what the panel put in the DOM. The C# browser is then held to
// that output byte for byte by `TRACE_BROWSER.exe --test-suite`.
//
// Nothing here invents evidence. Every case is a hand-written slice in the wire
// shape the V9 server already returns.

import { writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// A DOM shim narrow enough to be obviously faithful: it records what renderGraph
// writes rather than emulating a browser.
function createElement(tag) {
  return {
    tag,
    className: '',
    textContent: '',
    children: [],
    classList: { add() {}, remove() {} },
    style: {},
    value: '',
    disabled: false,
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; },
    removeAttribute() { delete this.title; },
    setAttribute(name, value) { this[name] = value; },
    // panel.js wires up its own buttons at import time; the goldens only exercise
    // the pure rendering path, so listeners are accepted and ignored.
    addEventListener() {},
    removeEventListener() {},
    focus() {}
  };
}

const elements = new Map();
for (const id of ['header-status', 'message', 'meta', 'graph', 'meta-tag', 'meta-id', 'meta-commit']) {
  elements.set(id, createElement('div'));
}

globalThis.document = {
  getElementById: id => elements.get(id) ?? createElement('div'),
  createElement
};

const { buildPilotTraceResult, renderGraph, renderStatus } = await import('../../../apps/devtools-extension/panel.js');

const TRACE_ID = '4b8f2c1d9e7a604538bb1c0fae62d7315904cc8ab27e6f10d3a95b84e7c2610f';
const OTHER_ID = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const BUILD_ID = '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8';
const SHA40_A = '1111111111111111111111111111111111111111';
const SHA40_B = '2222222222222222222222222222222222222222';

function graph(traceId, nodes, edges, stopReason = 'DOWNSTREAM_DOTNET_SERVICE_DATA_LINK_UNSUPPORTED') {
  return { traceId, buildIdentity: BUILD_ID, level: 'TRACE_STOPPED', stopReason, nodes, edges };
}

const confirmed = extra => ({ verificationState: 'CONFIRMED', ...extra });
const edge = type => ({ type, verificationState: 'CONFIRMED' });

const chainNodes = [
  confirmed({ type: 'UI_ELEMENT', traceId: TRACE_ID }),
  confirmed({ type: 'UI_SOURCE', file: 'src/payments/TransferForm.tsx', line: 84, column: 12 }),
  confirmed({ type: 'HTTP', method: 'POST', pathname: '/api/v1/transfers', repoId: 'bank-web' }),
  confirmed({ type: 'CONTRACT', contractId: 'transfers-v1', operationSignature: 'POST /api/v1/transfers' }),
  confirmed({
    type: 'CONTROLLER', file: 'src/Api/TransfersController.cs', line: 41, column: 8,
    identity: 'Bank.Api.TransfersController.Create', repoId: 'bank-api'
  })
];
const chainEdges = [edge('MAPS_TO'), edge('CALLS'), edge('BINDS_EXACT_CONTRACT'), edge('ROUTES_TO')];

// Covers every node type V10 section 10 lists, including the formatter branches
// that depend on a value being absent.
const wideNodes = [
  confirmed({ type: 'UI_ELEMENT', traceId: TRACE_ID }),
  confirmed({ type: 'UI_SOURCE', file: 'src/a.tsx', line: 1, column: 0 }),
  confirmed({ type: 'HTTP', method: 'GET', pathname: '/api/x' }),
  confirmed({ type: 'CONTRACT', contractId: 'x-v1', operationSignature: 'GET /api/x' }),
  confirmed({ type: 'EXPRESSION', name: 'useTransfer()' }),
  confirmed({ type: 'HOOK', name: 'onSubmit' }),
  confirmed({ type: 'CONTROLLER', file: 'src/Ctl.cs', line: 5, column: 1, identity: 'Api.Ctl.Create' }),
  confirmed({ type: 'SERVICE', file: 'src/S.cs', line: 7, column: 2, name: 'TransferService.Run' }),
  confirmed({ type: 'CALLABLE', file: 'src/C.cs', line: 9, column: 4, identity: 'C.Run' }),
  confirmed({ type: 'REPOSITORY', identity: 'Repo#find', file: null, line: null, column: null }),
  confirmed({ type: 'REPOSITORY', identity: 'Repo#byName', file: 'src/R.cs', line: 3, column: 1 }),
  confirmed({ type: 'ENTITY', className: 'Bank.Entities.Transfer' }),
  confirmed({ type: 'TABLE', tableName: 'transfers' }),
  confirmed({ type: 'TABLE', tableName: 'transfers', schema: 'dbo' }),
  confirmed({ type: 'TABLE', tableName: 'transfers', schema: 'dbo', catalog: 'BANKDB' }),
  // V12.1: pilot bridge nodes carry the verified canonical identity as `name`.
  confirmed({ type: 'ENTITY', name: 'Bank.Entities.AccountTransaction' }),
  confirmed({ type: 'TABLE', name: 'ledger.AccountTransactions' }),
  confirmed({ type: 'TABLE', tableName: 'transfers', schema: 'dbo', name: 'ignored.when.tableName' }),
  confirmed({ type: 'ENTITY', className: 'Bank.Entities.Legacy', name: 'ignored.when.className' })
];
const wideEdges = Array.from({ length: wideNodes.length - 1 }, (_, i) => edge(`E${i}`));

function binding(traceId, { contract = true, signature = 'POST /api/v1/transfers', anchor = true } = {}) {
  return {
    verificationState: 'CONFIRMED',
    consumer: {
      repoId: 'bank-web',
      repoCommit: SHA40_A,
      evidenceKey: 'k1',
      traceElements: [{
        traceId,
        buildIdentity: BUILD_ID,
        sourceAnchor: anchor
          ? { file: 'src/payments/TransferForm.tsx', line: 84, column: 12, tag: 'button' }
          : undefined
      }]
    },
    provider: {
      repoId: 'bank-api',
      repoCommit: SHA40_B,
      handlerId: 'Bank.Api.TransfersController.Create',
      sourceAnchor: { file: 'src/Api/TransfersController.cs', line: 41, column: 8 }
    },
    ...(contract ? { contract: { contractId: 'transfers-v1', operationSignature: signature } } : {})
  };
}

const cases = [
  {
    name: 'graph-exact-match',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [], interactionGraphs: [graph(TRACE_ID, chainNodes, chainEdges)] } }
  },
  {
    name: 'graph-all-node-types',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [], interactionGraphs: [graph(TRACE_ID, wideNodes, wideEdges)] } }
  },
  {
    name: 'graph-no-match',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [], interactionGraphs: [graph(OTHER_ID, chainNodes, chainEdges)] } }
  },
  {
    name: 'graph-ambiguous',
    traceId: TRACE_ID,
    evidence: {
      bridge: {
        bindings: [],
        interactionGraphs: [graph(TRACE_ID, chainNodes, chainEdges), graph(TRACE_ID, chainNodes, chainEdges)]
      }
    }
  },
  {
    // V12.1: a chain stopped before persistence renders no ENTITY/TABLE card.
    name: 'graph-stopped-before-table',
    traceId: TRACE_ID,
    evidence: {
      bridge: {
        bindings: [],
        interactionGraphs: [graph(TRACE_ID, [
          ...chainNodes.slice(0, 3),
          confirmed({ type: 'CONTROLLER', file: 'src/Ctl.cs', line: 5, column: 1, name: 'History' }),
          confirmed({ type: 'CALLABLE', file: 'src/S.cs', line: 8, column: 18, name: 'Bank.App.AccountService.Load' }),
          confirmed({ type: 'CALLABLE', file: 'src/R.cs', line: 4, column: 18, name: 'Bank.DataAccess.AccountRepository.ReadHistory' })
        ], [edge('MAPS_TO'), edge('CALLS'), edge('BINDS_SOURCE_ROUTE'), edge('CALLS'), edge('CALLS')], 'REPOSITORY_ENTITY_UNRESOLVED')]
      }
    }
  },
  {
    // V12.1: an UNVERIFIED TABLE is shown with its own state, never as CONFIRMED.
    name: 'graph-unverified-table',
    traceId: TRACE_ID,
    evidence: {
      bridge: {
        bindings: [],
        interactionGraphs: [graph(TRACE_ID, [
          ...chainNodes.slice(0, 3),
          { type: 'TABLE', name: 'ledger.AccountTransactions', verificationState: 'UNVERIFIED' }
        ], [edge('MAPS_TO'), edge('CALLS'), { type: 'READS', verificationState: 'UNVERIFIED' }])]
      }
    }
  },
  {
    name: 'graph-node-without-verification-state',
    traceId: TRACE_ID,
    evidence: {
      bridge: {
        bindings: [],
        interactionGraphs: [graph(TRACE_ID, [
          { type: 'UI_ELEMENT', traceId: TRACE_ID },
          confirmed({ type: 'UI_SOURCE', file: 'src/a.tsx', line: 2, column: 3 }),
          confirmed({ type: 'HTTP', method: 'GET', pathname: '/api/y' })
        ], [edge('MAPS_TO'), { type: 'CALLS' }])]
      }
    }
  },
  {
    name: 'binding-exact-match',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [binding(TRACE_ID)] } }
  },
  {
    name: 'binding-no-match',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [binding(OTHER_ID)] } }
  },
  {
    name: 'binding-ambiguous',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [binding(TRACE_ID), binding(TRACE_ID)] } }
  },
  {
    name: 'binding-malformed-signature',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [binding(TRACE_ID, { signature: 'not a signature' })] } }
  },
  {
    name: 'binding-missing-source-anchor',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [binding(TRACE_ID, { anchor: false })] } }
  },
  {
    name: 'bindings-not-an-array',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: null } }
  },
  {
    name: 'binding-without-contract-throws',
    traceId: TRACE_ID,
    evidence: { bridge: { bindings: [binding(TRACE_ID, { contract: false })] } }
  }
];

function capture(result) {
  const graphEl = elements.get('graph');
  graphEl.replaceChildren();
  renderStatus(result.level, result.stopReason);
  renderGraph(result, result.commitLabel);

  const cards = [];
  for (const child of graphEl.children) {
    if (child.className === 'edge') {
      cards.push({ kind: 'edge', text: child.textContent });
      continue;
    }
    const [header, content] = child.children;
    const [typeSpan, stateSpan] = header.children;
    cards.push({
      kind: 'node',
      type: typeSpan.textContent,
      state: stateSpan.textContent,
      content: content.textContent
    });
  }

  return {
    metaTag: elements.get('meta-tag').textContent,
    metaId: elements.get('meta-id').textContent,
    metaCommit: elements.get('meta-commit').textContent,
    statusLevel: elements.get('header-status').textContent,
    statusReason: result.stopReason ?? '',
    cards
  };
}

export function buildGoldens() {
  return cases.map(entry => {
    let result;
    try {
      result = buildPilotTraceResult(entry.evidence, entry.traceId);
    } catch (error) {
      // The panel throws a TypeError on a binding it cannot render. Recording that
      // is what lets the browser be held to failing closed at the same point.
      return { name: entry.name, traceId: entry.traceId, evidence: entry.evidence, throws: true, view: null };
    }

    if (result === null) {
      return { name: entry.name, traceId: entry.traceId, evidence: entry.evidence, throws: false, view: null };
    }

    return {
      name: entry.name,
      traceId: entry.traceId,
      evidence: entry.evidence,
      throws: false,
      view: capture(result)
    };
  });
}

// Only act when run as a script. Imported as a library — which is how the parity
// test regenerates the goldens — this module must produce no output and no file.
const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === self) {
  const goldens = { schemaVersion: 'trace.browser.panel-goldens/1', cases: buildGoldens() };
  const output = join(dirname(self), 'panel-goldens.json');

  if (process.argv.includes('--write')) {
    writeFileSync(output, JSON.stringify(goldens, null, 2) + '\n');
    console.log(`wrote ${goldens.cases.length} golden cases to ${output}`);
  } else {
    process.stdout.write(JSON.stringify(goldens, null, 2) + '\n');
  }
}
