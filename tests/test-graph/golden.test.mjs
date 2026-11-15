import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEngineHash,
  computeSourcesHash,
  compareOutputs
} from '../../scripts/lib/test-graph-lib.mjs';
import { GOLDEN_REGISTRY, getSharedFixtureSets } from '../../scripts/lib/golden-registry.mjs';
import { runGoldenCheck } from '../../scripts/golden-check.mjs';

test('birim testi: computeEngineHash is deterministic and reproducible', () => {
  const hash1 = computeEngineHash();
  const hash2 = computeEngineHash();
  assert.equal(typeof hash1, 'string');
  assert.equal(hash1.length, 64);
  assert.equal(hash1, hash2);
});

test('birim testi: computeSourcesHash is independent of Map insertion order', () => {
  const mapA = new Map([
    ['Web/Program.cs', 'class A {}'],
    ['Web/Web.csproj', '<Project></Project>']
  ]);
  const mapB = new Map([
    ['Web/Web.csproj', '<Project></Project>'],
    ['Web/Program.cs', 'class A {}']
  ]);
  assert.equal(computeSourcesHash(mapA), computeSourcesHash(mapB));
});

test('birim testi: compareOutputs detects AYNI on identical outputs', () => {
  const golden = [
    {
      id: 'c1',
      chainConfidence: 0.92,
      links: [
        { kind: 'ENDPOINT', confidence: 0.94, reasons: ['HTTP_ENTRY_INPUT'] },
        { kind: 'API_ACTION', confidence: 0.92, reasons: ['ACTION_LOCATED'] }
      ]
    }
  ];
  const current = [
    {
      id: 'c1',
      chainConfidence: 0.92,
      links: [
        { kind: 'ENDPOINT', confidence: 0.94, reasons: ['HTTP_ENTRY_INPUT'] },
        { kind: 'API_ACTION', confidence: 0.92, reasons: ['ACTION_LOCATED'] }
      ]
    }
  ];
  const comp = compareOutputs(golden, current);
  assert.equal(comp.status, 'AYNI');
  assert.equal(comp.differences.length, 0);
});

test('birim testi: compareOutputs detects DUSUS on confidence drop or lost links', () => {
  const golden = [
    {
      id: 'c1',
      chainConfidence: 0.92,
      links: [
        { kind: 'API_ACTION', confidence: 0.92, reasons: [] },
        { kind: 'SERVICE', confidence: 0.92, reasons: [] }
      ]
    }
  ];

  const currentA = [
    {
      id: 'c1',
      chainConfidence: 0.65,
      links: [
        { kind: 'API_ACTION', confidence: 0.65, reasons: [] },
        { kind: 'SERVICE', confidence: 0.65, reasons: [] }
      ]
    }
  ];
  assert.equal(compareOutputs(golden, currentA).status, 'DUSUS');

  const currentB = [
    {
      id: 'c1',
      chainConfidence: 0.92,
      links: [
        { kind: 'API_ACTION', confidence: 0.92, reasons: [] }
      ]
    }
  ];
  assert.equal(compareOutputs(golden, currentB).status, 'DUSUS');
});

test('birim testi: compareOutputs detects ARTIS on confidence rise or added link', () => {
  const golden = [
    {
      id: 'c1',
      chainConfidence: 0.65,
      links: [
        { kind: 'API_ACTION', confidence: 0.65, reasons: [] }
      ]
    }
  ];
  const current = [
    {
      id: 'c1',
      chainConfidence: 0.92,
      links: [
        { kind: 'API_ACTION', confidence: 0.92, reasons: [] }
      ]
    }
  ];
  const comp = compareOutputs(golden, current);
  assert.equal(comp.status, 'ARTIS');
  assert.equal(comp.differences.some(d => d.type === 'CONFIDENCE_RISE'), true);
});

test('birim testi: compareOutputs detects YAPI on structural kind changes', () => {
  const golden = [
    {
      id: 'c1',
      chainConfidence: 0.92,
      links: [
        { kind: 'API_ACTION', confidence: 0.92, reasons: [] }
      ]
    }
  ];
  const current = [
    {
      id: 'c1',
      chainConfidence: 0.92,
      links: [
        { kind: 'MVC_ACTION', confidence: 0.92, reasons: [] }
      ]
    }
  ];
  const comp = compareOutputs(golden, current);
  assert.equal(comp.status, 'YAPI');
  assert.equal(comp.differences.some(d => d.type === 'KIND_MISMATCH'), true);
});

test('birim testi: compareOutputs ayni id ve farkli input olan vakalarda eksik/dusus maskelemez', () => {
  const caseA = {
    id: 'shared-case-id',
    input: { page: '/Orders/Index', selector: '#approve-btn' },
    chainConfidence: 0.92,
    links: [
      { kind: 'MVC_ACTION', confidence: 0.95, reasons: [] },
      { kind: 'SERVICE', confidence: 0.92, reasons: [] }
    ]
  };
  const caseB = {
    id: 'shared-case-id',
    input: { page: '/Orders/Index', selector: '#reject-btn' },
    chainConfidence: 0.92,
    links: [
      { kind: 'MVC_ACTION', confidence: 0.95, reasons: [] },
      { kind: 'SERVICE', confidence: 0.92, reasons: [] }
    ]
  };
  const golden = [caseA, caseB];

  // 1) Ayni id'li iki vakadan biri eksik -> DUSUS (MISSING_CASE)
  const oneMissing = compareOutputs(golden, [caseA]);
  assert.equal(oneMissing.status, 'DUSUS');
  assert.equal(oneMissing.differences.some(d => d.type === 'MISSING_CASE' && d.caseId === 'shared-case-id'), true);

  // 2) Ayni id'li iki vakadan biri duser -> DUSUS
  const firstDropped = compareOutputs(golden, [
    {
      ...caseA,
      chainConfidence: 0.45,
      links: [
        { kind: 'MVC_ACTION', confidence: 0.95, reasons: [] },
        { kind: 'SERVICE', confidence: 0.45, reasons: [] }
      ]
    },
    caseB
  ]);
  assert.equal(firstDropped.status, 'DUSUS');
  assert.equal(firstDropped.differences.some(d => d.type === 'CONFIDENCE_DROP'), true);

  // 3) Ikisi ayni -> AYNI
  const bothIdentical = compareOutputs(golden, [
    { ...caseA, links: caseA.links.map(l => ({ ...l })) },
    { ...caseB, links: caseB.links.map(l => ({ ...l })) }
  ]);
  assert.equal(bothIdentical.status, 'AYNI');
  assert.equal(bothIdentical.differences.length, 0);
});

test('GOLDEN_REGISTRY covers all 102 conf-map-cov*, conf-map-int*, conf-map-di*, and trace-map* packages and deduplicates shared fixtures', () => {
  assert.equal(GOLDEN_REGISTRY.length, 102);
  const sharedSets = getSharedFixtureSets();
  assert.ok(sharedSets.length >= 12, `Expected at least 12 shared fixture sets, got ${sharedSets.length}`);
  const uniqueHashes = new Set(GOLDEN_REGISTRY.map(p => p.fixtureHash));
  assert.equal(uniqueHashes.size, 88);
});

test('runGoldenCheck passes across all 102 golden records with 100% cache hits', async () => {
  const summary = await runGoldenCheck();
  assert.equal(summary.verdict, 'PASS');
  assert.equal(summary.total, 102);
  assert.equal(summary.cacheHits, 102);
  assert.equal(summary.ayni, 102);
  assert.equal(summary.dusus, 0);
  assert.equal(summary.yapi, 0);
});
