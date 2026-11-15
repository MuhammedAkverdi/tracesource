import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseConfMapCliArgs, traceConfMap } from '../packages/cli/src/conf-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import {
  CONF_MAP_V1_SCHEMA_VERSION,
  EVIDENCE_GRAPH_ERROR_CODES,
  EvidenceGraphError,
  GraphAssembler,
  LEGACY_LINK_KIND_TO_NODE_KIND,
  LEGACY_MAPPER_PROVIDER_ID,
  LegacyFactAdapter,
  LegacyProjector,
  PROMOTION_POLICY_V1,
  PromotionEngine,
  SHADOW_DIFF_CATEGORIES,
  SHADOW_DIFF_SCHEMA_VERSION,
  SHADOW_SAFETY_CLASSES,
  assessLegacyShadowSafety,
  summarizeShadowSafety,
  buildShadowDiffSummary,
  computeContradictionId,
  computeEdgeId,
  computeEvidenceId,
  computeNodeId,
  computeShadowDiff,
  computeSnapshotHash,
  legacyCaseToFacts,
  mapLegacyLinkKindToNodeKind,
  resolveLegacyActionNodeKind,
  serializeConfMapV1Case,
  toConfMapV1,
  toConfMapV1Summary
} from '../packages/evidence-graph/index.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

import {
  fixture as mvc5Fixture,
  input as mvc5Input
} from './conf-map-mvc5-fixtures.mjs';
import { writeCase, writeSources } from './conf-map-write-fixtures.mjs';
import { wrapperFixture as cov34Fixture } from './fixtures/conf-map-cov34.mjs';
import {
  fixture as cov44Fixture,
  input as cov44Input
} from './fixtures/conf-map-cov44.mjs';
import { packageFreeFixture as cov45FixFixture } from './fixtures/conf-map-cov45-fix.mjs';
import { enterpriseFixture as cov45Fix2Fixture } from './fixtures/conf-map-cov45-fix2.mjs';
import { enterpriseLegacyFixture as cov45Fix3Fixture } from './fixtures/conf-map-cov45-fix3.mjs';
import {
  fixture as cov45Fixture,
  input as cov45Input
} from './fixtures/conf-map-cov45.mjs';
import {
  realComponentFixture as cov46RealFixture,
  realComponentInput as cov46RealInput
} from './fixtures/conf-map-cov46-real.mjs';
import {
  input2 as cov49Input2,
  input4 as cov49Input4,
  input6 as cov49Input6,
  real2 as cov49Real2,
  real4 as cov49Real4,
  real6 as cov49Real6
} from './fixtures/conf-map-cov49-real.mjs';
import {
  multiTargetFixture as cov51Fixture,
  pageInput as cov51PageInput,
  webInput as cov51WebInput
} from './fixtures/conf-map-cov51.mjs';
import {
  controlInput as cov53ControlInput,
  substitutedFixture as cov53Fixture,
  substitutedInput as cov53Input
} from './fixtures/conf-map-cov53.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TWIN_ROOT = join(REPO_ROOT, 'tests', 'bank-twin-v3');

const sha256 = (val) => createHash('sha256').update(val).digest('hex');

function createMulberry32(seed) {
  let state = seed >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithPrng(items, prng) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(prng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function snapshotFromSourcesMap(sourcesMap) {
  const sourceFiles = [];
  for (const [file, text] of sourcesMap.entries()) {
    sourceFiles.push({
      file,
      sha256: sha256(Buffer.from(String(text), 'utf8'))
    });
  }
  sourceFiles.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return {
    snapshotHash: sha256(JSON.stringify(sourceFiles)),
    sourceFiles,
    projectIds: ['legacy.fixture']
  };
}

function loadTreeToMap(rootDir) {
  const out = new Map();
  function walk(currentDir) {
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      const full = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = full.slice(rootDir.length + 1).replace(/\\+/gu, '/');
        out.set(rel, readFileSync(full, 'utf8'));
      }
    }
  }
  walk(rootDir);
  return out;
}

const safetyRecords = { twin: [], fixtures: [], synthetic: [] };
let safetyGroup = 'synthetic';

// K7 (orchestrator/m3-decisions.md): golden-bytes stays informational;
// the gate enforces source equality, no increases and closed causal classes.
function assertCaseShadowSafety(snapshot, legacyCase, expectedRawBytes = null) {
  const expectedText =
    expectedRawBytes !== null
      ? expectedRawBytes.toString('utf8')
      : JSON.stringify(legacyCase, null, 2) + '\n';
  const expectedBuf =
    expectedRawBytes !== null ? expectedRawBytes : Buffer.from(expectedText, 'utf8');

  const facts = legacyCaseToFacts(snapshot, legacyCase);
  assert.equal(Array.isArray(facts), true);
  assert.ok(facts.length >= legacyCase.links.length * 2);

  // Verify every link has a corresponding NODE and LEGACY_MAPPER Evidence with exact reasons in order
  const nodeFacts = facts.filter((f) => f.type === 'NODE');
  const evFacts = facts.filter((f) => f.type === 'EVIDENCE');
  const explicitBranchLinkCount = Array.isArray(legacyCase.branches)
    ? legacyCase.branches.reduce(
        (sum, b) => sum + (Array.isArray(b) ? b.length : Array.isArray(b?.links) ? b.links.length : 0),
        0
      )
    : 0;
  assert.equal(nodeFacts.length, legacyCase.links.length + explicitBranchLinkCount);
  assert.equal(evFacts.length, nodeFacts.length);

  for (let i = 0; i < legacyCase.links.length; i++) {
    const link = legacyCase.links[i];
    const nodeFact = nodeFacts[i];
    const evFact = evFacts[i];
    assert.equal(nodeFact.node.kind, mapLegacyLinkKindToNodeKind(link, legacyCase, i, legacyCase.links));
    assert.equal(evFact.evidence.kind, 'LEGACY_MAPPER');
    assert.equal(evFact.evidence.providerId, LEGACY_MAPPER_PROVIDER_ID);
    assert.equal(evFact.evidence.subjectId, nodeFact.node.id);
    assert.equal(evFact.evidence.facts.legacyCap, link.confidence);
    assert.equal(evFact.evidence.facts.legacyPrecision, 'SOURCE');
    if (link.reasons.length > 0) {
      assert.deepEqual(
        evFact.evidence.reasonCodes,
        link.reasons,
        `Case ${legacyCase.id} link[${i}] reasonCodes order mismatch`
      );
    }
    if (typeof link.file === 'string' && Number.isSafeInteger(link.line) && link.line >= 1) {
      assert.equal(evFact.evidence.location?.file, link.file);
      assert.equal(evFact.evidence.location?.line, link.line);
    } else {
      assert.equal(evFact.evidence.location, null);
    }
  }

  const graph = GraphAssembler.ingest(facts);
  const rootNodeId = nodeFacts[0].node.id;
  const promotion = PromotionEngine.evaluate(legacyCase.id, rootNodeId, graph, PROMOTION_POLICY_V1);

  // K4: LEGACY_MAPPER evidence can NEVER produce PROVEN_STATIC; legacyEvidenceCount > 0
  assert.notEqual(promotion.trace.proofStatus, 'PROVEN_STATIC');
  assert.equal(promotion.trace.reviewRequired, true);
  assert.ok(
    promotion.legacyEvidenceCount > 0,
    `Expected legacyEvidenceCount > 0 for ${legacyCase.id}, got ${promotion.legacyEvidenceCount}`
  );

  const projected = toConfMapV1(promotion, graph);
  assert.equal(projected.confirmed, null);
  assert.equal(projected.wrongConfirmed, null);
  assert.equal(projected.wrongEvaluation, 'NOT_EVALUATED');

  const projectedText = serializeConfMapV1Case(projected);
  const projectedBuf = Buffer.from(projectedText, 'utf8');

  const safety = assessLegacyShadowSafety(legacyCase, promotion, projected, graph);
  safety.goldenBytesEqual = Buffer.compare(expectedBuf, projectedBuf) === 0; // informational file-byte measurement
  safetyRecords[safetyGroup].push(safety);
  assert.deepEqual(safety.structuralDifferences, [], `${legacyCase.id}: source/shape`);
  assert.deepEqual(safety.confidenceIncreases, [], `${legacyCase.id}: score increase`);
  assert.deepEqual(safety.authorityMismatches, [], `${legacyCase.id}: engine authority`);
  assert.deepEqual(safety.unclassified, [], `${legacyCase.id}: unclassified difference`);
  assert.equal(safety.gate.passed, true);

  return { facts, graph, promotion, projected };
}

describe('M3-05 LegacyFactAdapter, LegacyProjector & Shadow Diff Suite', () => {
  let tmpRoot;
  let baselineOutDir;
  let shadowRun1OutDir;
  let shadowRun1ShadowDir;
  let shadowRun2OutDir;
  let shadowRun2ShadowDir;
  let baselineSummary;
  let shadowRun1Summary;
  let shadowRun2Summary;

  before(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'trace-m3-05-test-'));
    baselineOutDir = join(tmpRoot, 'twin-baseline-out');
    shadowRun1OutDir = join(tmpRoot, 'twin-run1-out');
    shadowRun1ShadowDir = join(tmpRoot, 'twin-run1-shadow');
    shadowRun2OutDir = join(tmpRoot, 'twin-run2-out');
    shadowRun2ShadowDir = join(tmpRoot, 'twin-run2-shadow');

    baselineSummary = traceConfMap({
      twin: TWIN_ROOT,
      out: baselineOutDir
    });
    shadowRun1Summary = traceConfMap({
      twin: TWIN_ROOT,
      out: shadowRun1OutDir,
      shadowOut: shadowRun1ShadowDir
    });
    shadowRun2Summary = traceConfMap({
      twin: TWIN_ROOT,
      out: shadowRun2OutDir,
      'shadow-out': shadowRun2ShadowDir
    });
  });

  after(() => {
    mkdirSync(join(REPO_ROOT, '.trace', 'm3-05b'), { recursive: true });
    const groups = Object.fromEntries(Object.entries(safetyRecords).map(([group, records]) =>
      [group, { ...summarizeShadowSafety(records), cases: records }]));
    writeFileSync(join(REPO_ROOT, '.trace', 'm3-05b', 'shadow-diff-classes.json'),
      JSON.stringify({ schema: 'trace.shadow-safety/1', decision: 'K5-K7', groups }, null, 2) + '\n');
    for (const [group, summary] of Object.entries(groups)) {
      console.log(`golden-bytes ${group}: ${summary['golden-bytes'].equal}/${summary.total} (informational, K7)`);
    }
    if (tmpRoot && existsSync(tmpRoot)) {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  describe('1. K7 Shadow Safety: bank-twin-v3 40 cases; golden-bytes informational', () => {
    it('enforces K7 on all 40 bank-twin-v3 cases and measures golden-bytes', () => {
      safetyGroup = 'twin';
      assert.equal(baselineSummary.schemaVersion, CONF_MAP_V1_SCHEMA_VERSION);
      assert.equal(baselineSummary.total, 40);
      assert.equal(baselineSummary.confirmed, null);
      assert.equal(baselineSummary.wrongConfirmed, null);
      assert.equal(baselineSummary.wrongEvaluation, 'NOT_EVALUATED');

      const snapshot = {
        snapshotHash: baselineSummary.sourceSha256,
        sourceFiles: baselineSummary.sourceFiles,
        projectIds: ['Bank.Web', 'Bank.Api', 'Bank.Application', 'Bank.Data', 'Bank.Core']
      };

      const prng = createMulberry32(0x20261025);

      for (const caseEntry of baselineSummary.cases) {
        const caseFilePath = join(baselineOutDir, caseEntry.file);
        const rawBytes = readFileSync(caseFilePath);
        const legacyCase = JSON.parse(rawBytes.toString('utf8'));

        const { facts, promotion, projected } = assertCaseShadowSafety(
          snapshot,
          legacyCase,
          rawBytes
        );

        // Verify 100 seeded shuffle permutations on BT2-001 (local-ui), BT2-011 (ViewComponent), and BT2-016 (full backend to TABLE)
        if (['BT2-001', 'BT2-011', 'BT2-016'].includes(legacyCase.id)) {
          for (let run = 0; run < 100; run++) {
            const shuffledFacts = shuffleWithPrng(facts, prng);
            const shuffledGraph = GraphAssembler.ingest(shuffledFacts);
            const shuffledPromotion = PromotionEngine.evaluate(
              legacyCase.id,
              promotion.trace.rootNodeId,
              shuffledGraph,
              PROMOTION_POLICY_V1
            );
            assert.deepEqual(shuffledPromotion.trace, promotion.trace);
            const shuffledProjected = toConfMapV1(shuffledPromotion, shuffledGraph);
            const shuffledBytes = Buffer.from(serializeConfMapV1Case(shuffledProjected), 'utf8');
            assert.equal(
              Buffer.compare(Buffer.from(serializeConfMapV1Case(projected), 'utf8'), shuffledBytes),
              0,
              `Shuffle ${run} byte mismatch on ${legacyCase.id}`
            );
          }
        }
      }
    });
  });

  describe('2. K7 Shadow Safety: all existing conf-map fixtures; golden-bytes informational', () => {
    it('enforces K7 on cov34, cov44, cov45, cov45-fix1..3, cov46-real, cov49-real, cov51, cov53, write-fixtures, and mvc5-fixtures', () => {
      safetyGroup = 'fixtures';
      const emptyMetadata = { types: [], assemblies: [], semanticBinaries: [], warnings: [] };
      const emptyNugetDir = mkdtempSync(join(tmpdir(), 'trace-m305-empty-nuget-'));
      const savedNuget = process.env.NUGET_PACKAGES;
      process.env.NUGET_PACKAGES = emptyNugetDir;

      try {
        const fixtureMatrix = [
          {
            name: 'cov34-default',
            sources: cov34Fixture(),
            inputs: [{ id: 'cov34-1', page: '/home', selector: '#go', interaction: 'click' }]
          },
          {
            name: 'cov34-jquery-service',
            sources: cov34Fixture({ jquery: true, service: true }),
            inputs: [{ id: 'cov34-2', page: '/home', selector: '#go', interaction: 'click' }]
          },
          {
            name: 'cov44',
            sources: cov44Fixture(),
            inputs: [
              '#browse',
              '#direct',
              '#history',
              '#filter',
              '#help',
              '#teminat-expand',
              '#teminat-reset'
            ].map((sel, idx) => ({ ...cov44Input(sel), id: `cov44-${idx + 1}` }))
          },
          {
            name: 'cov45',
            sources: cov45Fixture(),
            inputs: [
              { ...cov45Input('#browse'), id: 'cov45-browse' },
              { id: 'cov45-probe', page: '/api/probe', selector: 'GET /api/probe', interaction: 'request' }
            ]
          },
          {
            name: 'cov45-fix',
            sources: cov45FixFixture(),
            inputs: [{ ...cov45Input('#browse'), id: 'cov45-fix-browse' }]
          },
          {
            name: 'cov45-fix2',
            sources: cov45Fix2Fixture(),
            inputs: [{ id: 'cov45-fix2-browse', page: '/Desk', selector: '#browse', interaction: 'click' }]
          },
          {
            name: 'cov45-fix3',
            sources: cov45Fix3Fixture(),
            inputs: [
              { id: 'cov45-fix3-history', page: '/Desk', selector: '#history', interaction: 'click' },
              { id: 'cov45-fix3-detail', page: '/Desk', selector: '#detail', interaction: 'click' }
            ]
          },
          {
            name: 'cov46-real',
            sources: cov46RealFixture(),
            inputs: [cov46RealInput]
          },
          {
            name: 'cov49-real4',
            sources: cov49Real4(),
            inputs: [cov49Input4]
          },
          {
            name: 'cov49-real2',
            sources: cov49Real2(),
            inputs: [cov49Input2]
          },
          {
            name: 'cov49-real6',
            sources: cov49Real6(),
            inputs: [cov49Input6]
          },
          {
            name: 'cov51',
            sources: cov51Fixture(),
            inputs: [cov51WebInput, cov51PageInput]
          },
          {
            name: 'cov53',
            sources: cov53Fixture(),
            inputs: [cov53Input, cov53ControlInput]
          },
          {
            name: 'conf-map-write-fixtures',
            sources: writeSources(),
            inputs: ['memory', 'query', 'unknown', 'switch'].map(writeCase)
          },
          {
            name: 'conf-map-mvc5-fixtures',
            sources: mvc5Fixture(),
            inputs: [mvc5Input]
          }
        ];

        let totalVerifiedCases = 0;
        for (const entry of fixtureMatrix) {
          const snap = snapshotFromSourcesMap(entry.sources);
          const mapper = createConfidenceMapper(entry.sources, {
            semantic: true,
            efModel: null,
            metadata: emptyMetadata
          });
          for (const input of entry.inputs) {
            const legacyResult = mapper(input);
            const rawBytes = Buffer.from(JSON.stringify(legacyResult, null, 2) + '\n', 'utf8');
            assertCaseShadowSafety(snap, legacyResult, rawBytes);
            totalVerifiedCases++;
          }
        }
        assert.ok(totalVerifiedCases >= 26, `Expected >= 26 fixture cases, got ${totalVerifiedCases}`);
      } finally {
        if (savedNuget === undefined) delete process.env.NUGET_PACKAGES;
        else process.env.NUGET_PACKAGES = savedNuget;
        rmSync(emptyNugetDir, { recursive: true, force: true });
      }
    });

    it('enforces K7 on directory fixtures (cov50 sube & sikayet, cov9a, cov18, cov8-audit)', () => {
      safetyGroup = 'fixtures';
      const emptyMetadata = { types: [], assemblies: [], semanticBinaries: [], warnings: [] };
      const emptyNugetDir = mkdtempSync(join(tmpdir(), 'trace-m305-dir-nuget-'));
      const savedNuget = process.env.NUGET_PACKAGES;
      process.env.NUGET_PACKAGES = emptyNugetDir;

      try {
        // 1. cov50 sube & sikayet (all cases in sube-cases.json and sikayet-cases.json)
        const cov50Root = join(REPO_ROOT, 'tests', 'fixtures', 'conf-map-cov50');
        for (const suiteName of ['sube', 'sikayet']) {
          const sources = loadTreeToMap(join(cov50Root, suiteName));
          const snap = snapshotFromSourcesMap(sources);
          const cases = JSON.parse(
            readFileSync(join(cov50Root, `${suiteName}-cases.json`), 'utf8')
          ).cases;
          const mapper = createConfidenceMapper(sources, {
            semantic: true,
            efModel: null,
            metadata: emptyMetadata
          });
          for (const c of cases) {
            const legacyResult = mapper(c);
            const rawBytes = Buffer.from(JSON.stringify(legacyResult, null, 2) + '\n', 'utf8');
            assertCaseShadowSafety(snap, legacyResult, rawBytes);
          }
        }

        // 2. cov9a-generic-repo
        const cov9aRoot = join(REPO_ROOT, 'tests', 'fixtures', 'cov9a-generic-repo');
        const cov9aSources = loadTreeToMap(join(cov9aRoot, 'App'));
        const cov9aSnap = snapshotFromSourcesMap(cov9aSources);
        const cov9aCases = JSON.parse(readFileSync(join(cov9aRoot, 'cases.json'), 'utf8'));
        const cov9aMapper = createConfidenceMapper(cov9aSources, {
          semantic: true,
          efModel: null,
          metadata: emptyMetadata
        });
        for (const c of cov9aCases) {
          const legacyResult = cov9aMapper(c);
          assertCaseShadowSafety(cov9aSnap, legacyResult);
        }

        // 3. cov18
        const cov18Root = join(REPO_ROOT, 'tests', 'fixtures', 'conf-map-cov18');
        const cov18Sources = loadTreeToMap(cov18Root);
        const cov18Snap = snapshotFromSourcesMap(cov18Sources);
        const cov18Mapper = createConfidenceMapper(cov18Sources, {
          semantic: false,
          efModel: null,
          metadata: emptyMetadata
        });
        for (const selector of ['#btn-x', '#btn-y']) {
          const legacyResult = cov18Mapper({
            id: `cov18-${selector.slice(1)}`,
            page: '/probe',
            selector,
            interaction: 'click'
          });
          assertCaseShadowSafety(cov18Snap, legacyResult);
        }

        // 4. cov8-audit (neg1..neg6)
        const cov8Root = join(REPO_ROOT, 'tests', 'fixtures', 'conf-map-cov8-audit');
        const cov8Spec = {
          neg1: { page: '/orders', selector: '#go' },
          neg2: { page: '/home', selector: '#load-item' },
          neg3: { page: '/probe', selector: '#trigger' },
          neg4: { page: '/probe', selector: '#trigger' },
          neg5: { page: '/orders', selector: '#go' },
          neg6: { page: '/probe', selector: '#trigger' }
        };
        for (const [prefix, spec] of Object.entries(cov8Spec)) {
          const folder = readdirSync(cov8Root).find((n) => n.startsWith(`${prefix}-`));
          const sources = loadTreeToMap(join(cov8Root, folder));
          const snap = snapshotFromSourcesMap(sources);
          const mapper = createConfidenceMapper(sources, {
            semantic: true,
            efModel: null,
            metadata: emptyMetadata
          });
          const legacyResult = mapper({
            id: `cov8-${prefix}`,
            interaction: 'click',
            ...spec
          });
          assertCaseShadowSafety(snap, legacyResult);
        }
      } finally {
        if (savedNuget === undefined) delete process.env.NUGET_PACKAGES;
        else process.env.NUGET_PACKAGES = savedNuget;
        rmSync(emptyNugetDir, { recursive: true, force: true });
      }
    });
  });

  describe('3. Kind Mapping Table, Extra Link Shapes, Branches & Native Graph Projection', () => {
    const SNAP_HASH = '1111111111111111111111111111111111111111111111111111111111111111';

    it('verifies every legacy link kind mapping and context-sensitive ACTION mapping', () => {
      assert.equal(mapLegacyLinkKindToNodeKind('UI'), 'UI_ELEMENT');
      assert.equal(mapLegacyLinkKindToNodeKind('FORM'), 'UI_ELEMENT');
      assert.equal(mapLegacyLinkKindToNodeKind('HANDLER'), 'JS_HANDLER');
      assert.equal(mapLegacyLinkKindToNodeKind('ENDPOINT'), 'HTTP_REQUEST');
      assert.equal(mapLegacyLinkKindToNodeKind('WEB_ACTION'), 'ACTION');
      assert.equal(mapLegacyLinkKindToNodeKind('API_ACTION'), 'ACTION');
      assert.equal(mapLegacyLinkKindToNodeKind('REFIT'), 'REFIT_METHOD');
      assert.equal(mapLegacyLinkKindToNodeKind('HTTP_CLIENT'), 'HTTP_CLIENT');
      assert.equal(mapLegacyLinkKindToNodeKind('SERVICE'), 'METHOD');
      assert.equal(mapLegacyLinkKindToNodeKind('REPOSITORY'), 'METHOD');
      assert.equal(mapLegacyLinkKindToNodeKind('DBSET'), 'DBSET');
      assert.equal(mapLegacyLinkKindToNodeKind('ENTITY_CONFIG'), 'ENTITY_CONFIG');
      assert.equal(mapLegacyLinkKindToNodeKind('TABLE'), 'TABLE');
      assert.equal(mapLegacyLinkKindToNodeKind('VIEW_COMPONENT'), 'VIEW_COMPONENT');
      assert.equal(mapLegacyLinkKindToNodeKind('TAG_HELPER'), 'TAG_HELPER');
      assert.equal(mapLegacyLinkKindToNodeKind('EXTERNAL_SERVICE'), 'EXTERNAL_SERVICE');
      assert.equal(mapLegacyLinkKindToNodeKind('UNRESOLVED'), 'UNRESOLVED_EFFECT');

      // Context-sensitive ACTION:
      assert.equal(
        resolveLegacyActionNodeKind(
          { kind: 'ACTION', confidence: 0.92, reasons: ['DOM_LOCAL_PROPERTY_ASSIGNMENT', 'LOCAL_UI_EFFECT'] },
          2,
          [],
          { endpoint: 'YEREL_UI' }
        ),
        'LOCAL_EFFECT'
      );
      assert.equal(
        resolveLegacyActionNodeKind(
          { kind: 'ACTION', confidence: 0.94, reasons: ['ANCHOR_NAVIGATION'] },
          1,
          [{ kind: 'UI' }, { kind: 'ACTION' }, { kind: 'ENDPOINT' }],
          {}
        ),
        'ACTION'
      );
      assert.equal(
        resolveLegacyActionNodeKind(
          { kind: 'ACTION', confidence: 0, reasons: ['ACTION_EFFECT_UNRESOLVED'] },
          1,
          [{ kind: 'UI' }, { kind: 'ACTION' }],
          {}
        ),
        'ACTION'
      );

      assert.throws(
        () => mapLegacyLinkKindToNodeKind('UNKNOWN_KIND'),
        (err) =>
          err instanceof EvidenceGraphError &&
          err.code === EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID
      );
    });

    it('preserves complex link shapes: DLL metadata (file!=null, line=null), stored procedures, BASE_TYPE, omitted symbol, and explicit branches', () => {
      safetyGroup = 'synthetic';
      // 1. Case with DLL metadata, stored procedure, BASE_TYPE, formOwner, binding, scriptSource
      const complexCase = {
        id: 'COMPLEX-001',
        links: [
          {
            kind: 'UI',
            file: 'Web/Views/Orders/Index.cshtml',
            line: 12,
            symbol: 'button #submit',
            confidence: 0.965,
            reasons: ['SELECTOR_UNIQUE', 'PAGE_ROUTE_MATCH', 'COMPOSITION_DEPTH_1'],
            candidateCount: 1,
            formOwner: { file: 'Web/Views/Orders/Index.cshtml', line: 8 }
          },
          {
            kind: 'TAG_HELPER',
            file: 'Web/Helpers/OrderTagHelper.cs',
            line: 20,
            symbol: 'OrderTagHelper.Process',
            confidence: 0.94,
            reasons: ['TAG_HELPER_VISIBILITY_ONLY'],
            role: 'GENERATED'
          },
          {
            kind: 'FORM',
            file: 'Web/Views/Orders/Index.cshtml',
            line: 8,
            symbol: 'form',
            confidence: 0.94,
            reasons: ['FORM_OWNER_SYNTAX']
          },
          {
            kind: 'HANDLER',
            file: 'Web/wwwroot/js/orders.js',
            line: 5,
            symbol: 'submitOrder',
            confidence: 0.96,
            reasons: ['INLINE_EVENT_FORWARD', 'NAMED_HANDLER_UNIQUE'],
            binding: { file: 'Web/Views/Orders/Index.cshtml', line: 12, symbol: 'onclick' },
            scriptSource: '~/bundles/orders'
          },
          {
            kind: 'ACTION',
            file: 'Web/wwwroot/js/orders.js',
            line: 6,
            symbol: 'fetch(...)',
            confidence: 0.92,
            reasons: ['HTTP_CALL_EXPRESSION']
          },
          {
            kind: 'ENDPOINT',
            file: 'Web/Views/Orders/Index.cshtml',
            line: 12,
            symbol: 'POST /orders/save',
            confidence: 0.96,
            reasons: ['JAVASCRIPT_DESTINATION', 'LITERAL_ROUTE'],
            method: 'POST',
            route: '/orders/save'
          },
          {
            kind: 'WEB_ACTION',
            file: 'Web/Controllers/OrdersController.cs',
            line: 30,
            symbol: 'OrdersController.Save(OrderDto dto)',
            confidence: 0.94,
            reasons: ['ATTRIBUTE_ROUTE_UNIQUE', 'ROSLYN_SYNTAX', 'ROSLYN_SEMANTIC_MODEL'],
            method: 'POST',
            route: '/orders/save'
          },
          {
            kind: 'HTTP_CLIENT',
            file: 'Web/Controllers/OrdersController.cs',
            line: 32,
            symbol: 'PostAsJsonAsync(...)',
            confidence: 0.94,
            reasons: ['HTTPCLIENT_CALL']
          },
          {
            kind: 'API_ACTION',
            file: 'Api/Controllers/OrdersApiController.cs',
            line: 18,
            symbol: 'OrdersApiController.Save(OrderDto dto)',
            confidence: 0.92,
            reasons: ['HTTPCLIENT_API_ROUTE_UNIQUE', 'ROSLYN_SYNTAX', 'ROSLYN_SEMANTIC_MODEL'],
            method: 'POST',
            route: '/api/orders'
          },
          {
            kind: 'SERVICE',
            file: 'Api/Services/OrderService.cs',
            line: 40,
            symbol: 'OrderService.SaveAsync(OrderDto dto)',
            confidence: 0.94,
            reasons: ['DI_SCOPED_UNIQUE', 'ROSLYN_SYNTAX', 'ROSLYN_SEMANTIC_MODEL']
          },
          {
            kind: 'REPOSITORY',
            file: 'Api/Repositories/OrderRepository.cs',
            line: 55,
            symbol: 'OrderRepository.SaveSpAsync(OrderDto dto)',
            confidence: 0.94,
            reasons: ['DI_SCOPED_UNIQUE', 'ROSLYN_SYNTAX', 'ROSLYN_SEMANTIC_MODEL']
          },
          {
            kind: 'TABLE',
            file: 'Api/Repositories/OrderRepository.cs',
            line: 58,
            symbol: 'dbo.sp_SaveOrder',
            confidence: 0.92,
            reasons: ['STORED_PROCEDURE_TARGET', 'STORED_PROCEDURE_LITERAL_TARGET', 'STATIC_DATA_PATH_RESOLVED'],
            op: 'EXECUTE',
            targetKind: 'STORED_PROCEDURE'
          },
          {
            kind: 'WEB_ACTION',
            file: 'lib/Shared.Web.dll',
            line: null,
            symbol: 'DLL: Shared.Web!Shared.Web.BaseController',
            confidence: 0.94,
            reasons: ['DLL_METADATA', 'DLL_BASE_TYPE', 'DLL_TYPE_IDENTITY', 'SOURCE_LINE_UNAVAILABLE'],
            role: 'BASE_TYPE'
          }
        ],
        coreConfidence: 0.92,
        dataConfidence: 0.92,
        dataApplicable: true,
        chainConfidence: 0.92,
        reviewRequired: false,
        evidenceClass: 'STATIC_ESTIMATE',
        branches: [
          {
            fromIndex: 6,
            links: [
              {
                kind: 'VIEW_COMPONENT',
                file: 'Web/Components/AuditBadgeViewComponent.cs',
                line: 14,
                symbol: 'AuditBadgeViewComponent.Invoke()',
                confidence: 0.94,
                reasons: ['VIEW_COMPONENT_INVOKE_UNIQUE', 'ROSLYN_SYNTAX', 'ROSLYN_SEMANTIC_MODEL']
              },
              {
                kind: 'EXTERNAL_SERVICE',
                file: 'Web/Components/AuditBadgeViewComponent.cs',
                line: 16,
                symbol: 'GET /external/audit',
                confidence: 0.92,
                reasons: ['EXTERNAL_SERVICE_SOURCE_UNAVAILABLE', 'API_ROUTE_ZERO_CANDIDATES']
              }
            ]
          }
        ]
      };

      assertCaseShadowSafety(SNAP_HASH, complexCase);

      // 2. Fallback candidate failure case where `evidenceClass` comes before `coreConfidence` and `symbol` is omitted on UNRESOLVED link
      const failedCandidateCase = {
        id: 'FAILED-001',
        evidenceClass: 'STATIC_ESTIMATE',
        coreConfidence: 0,
        dataConfidence: 0,
        dataApplicable: false,
        chainConfidence: 0,
        reviewRequired: true,
        links: [
          {
            kind: 'UNRESOLVED',
            file: null,
            line: null,
            confidence: 0,
            reasons: ['TRACE_MAP_CANDIDATE_FAILED']
          }
        ]
      };

      assertCaseShadowSafety(SNAP_HASH, failedCandidateCase);
    });

    it('projects native (non-legacy) EvidenceGraph instances and graphs modified with Contradictions', () => {
      const scope = { projectId: 'Bank.Web' };
      const loc = {
        file: 'src/Web/Controllers/OrdersController.cs',
        line: 22,
        column: 4,
        sourceSha256: SNAP_HASH
      };
      const uiNode = {
        id: computeNodeId({
          snapshotHash: SNAP_HASH,
          projectId: 'Bank.Web',
          kind: 'UI_ELEMENT',
          canonicalIdentity: 'src/Web/Views/Orders/Index.cshtml#btnSave',
          location: loc
        }),
        kind: 'UI_ELEMENT',
        projectId: 'Bank.Web',
        canonicalIdentity: 'src/Web/Views/Orders/Index.cshtml#btnSave',
        location: loc,
        attributes: { symbol: 'button #btnSave' }
      };
      const actionNode = {
        id: computeNodeId({
          snapshotHash: SNAP_HASH,
          projectId: 'Bank.Web',
          kind: 'ACTION',
          canonicalIdentity: 'Bank.Web::OrdersController.Save()#1',
          location: loc
        }),
        kind: 'ACTION',
        projectId: 'Bank.Web',
        canonicalIdentity: 'Bank.Web::OrdersController.Save()#1',
        location: loc,
        attributes: { symbol: 'OrdersController.Save()', returnKind: 'Ok', payloadKind: 'DTO' }
      };
      const ev1 = {
        id: computeEvidenceId({
          snapshotHash: SNAP_HASH,
          kind: 'ROSLYN_SYMBOL',
          providerId: 'prov.roslyn',
          ruleIds: ['R23'],
          subjectId: actionNode.id,
          location: loc,
          scope,
          facts: {},
          dependencies: [],
          reasonCodes: ['ROSLYN_SEMANTIC_MODEL']
        }),
        kind: 'ROSLYN_SYMBOL',
        providerId: 'prov.roslyn',
        ruleIds: ['R23'],
        subjectId: actionNode.id,
        location: loc,
        snapshotHash: SNAP_HASH,
        scope,
        facts: {},
        dependencies: [],
        reasonCodes: ['ROSLYN_SEMANTIC_MODEL']
      };
      const ev2 = {
        id: computeEvidenceId({
          snapshotHash: SNAP_HASH,
          kind: 'SOURCE_TARGET_IDENTITY',
          providerId: 'prov.roslyn',
          ruleIds: ['R23'],
          subjectId: actionNode.id,
          location: loc,
          scope,
          facts: {},
          dependencies: [],
          reasonCodes: ['ATTRIBUTE_ROUTE_UNIQUE']
        }),
        kind: 'SOURCE_TARGET_IDENTITY',
        providerId: 'prov.roslyn',
        ruleIds: ['R23'],
        subjectId: actionNode.id,
        location: loc,
        snapshotHash: SNAP_HASH,
        scope,
        facts: {},
        dependencies: [],
        reasonCodes: ['ATTRIBUTE_ROUTE_UNIQUE']
      };
      const edge = {
        id: computeEdgeId({
          snapshotHash: SNAP_HASH,
          from: uiNode.id,
          to: actionNode.id,
          kind: 'ROUTE_TO_ACTION',
          location: loc,
          scope,
          status: 'SUPPORTED',
          evidence: [ev1.id, ev2.id],
          contradictions: [],
          obligations: [],
          reasonCodes: ['ATTRIBUTE_ROUTE_UNIQUE']
        }),
        from: uiNode.id,
        to: actionNode.id,
        kind: 'ROUTE_TO_ACTION',
        location: loc,
        evidence: [ev1.id, ev2.id],
        contradictions: [],
        status: 'SUPPORTED',
        scope,
        obligations: [],
        reasonCodes: ['ATTRIBUTE_ROUTE_UNIQUE']
      };

      const nativeGraph = GraphAssembler.ingest([
        { type: 'NODE', snapshotHash: SNAP_HASH, node: uiNode },
        { type: 'NODE', snapshotHash: SNAP_HASH, node: actionNode },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev1 },
        { type: 'EVIDENCE', snapshotHash: SNAP_HASH, evidence: ev2 },
        { type: 'EDGE', snapshotHash: SNAP_HASH, edge },
        {
          type: 'TERMINAL',
          snapshotHash: SNAP_HASH,
          nodeId: actionNode.id,
          kind: 'PURE_RETURN',
          proofIds: [ev1.id]
        }
      ]);

      const nativeProm = PromotionEngine.evaluate(
        'NATIVE-001',
        uiNode.id,
        nativeGraph,
        PROMOTION_POLICY_V1
      );
      assert.equal(nativeProm.trace.proofStatus, 'PROVEN_STATIC');
      assert.equal(nativeProm.trace.chainConfidence, 0.96);

      const projectedNative = LegacyProjector.toConfMapV1(nativeProm, nativeGraph);
      assert.equal(projectedNative.id, 'NATIVE-001');
      assert.equal(projectedNative.evidenceClass, 'STATIC_ESTIMATE');
      assert.equal(projectedNative.chainConfidence, 0.96);
      assert.equal(projectedNative.reviewRequired, false);
      assert.equal(projectedNative.links.length, 2);
      assert.equal(projectedNative.links[0].kind, 'UI');
      assert.equal(projectedNative.links[1].kind, 'WEB_ACTION');
      assert.equal(projectedNative.confirmed, null);
      assert.equal(projectedNative.wrongConfirmed, null);
      assert.equal(projectedNative.wrongEvaluation, 'NOT_EVALUATED');

      const summaryV1 = toConfMapV1Summary([projectedNative]);
      assert.equal(summaryV1.schemaVersion, CONF_MAP_V1_SCHEMA_VERSION);
      assert.equal(summaryV1.confirmed, null);
      assert.equal(summaryV1.wrongConfirmed, null);
      assert.equal(summaryV1.wrongEvaluation, 'NOT_EVALUATED');
    });
  });

  describe('4. Shadow Mode (--shadow-out) on 40 Twin Cases & Determinism', () => {
    it('keeps --out artifacts 100% byte-identical when --shadow-out is used vs omitted', () => {
      const baselineFiles = readdirSync(baselineOutDir).sort();
      const run1OutFiles = readdirSync(shadowRun1OutDir).sort();
      const run2OutFiles = readdirSync(shadowRun2OutDir).sort();

      assert.equal(baselineFiles.length, 41);
      assert.deepEqual(run1OutFiles, baselineFiles);
      assert.deepEqual(run2OutFiles, baselineFiles);

      for (const file of baselineFiles) {
        const baseBytes = readFileSync(join(baselineOutDir, file));
        const r1Bytes = readFileSync(join(shadowRun1OutDir, file));
        const r2Bytes = readFileSync(join(shadowRun2OutDir, file));
        assert.equal(
          Buffer.compare(baseBytes, r1Bytes),
          0,
          `--out file ${file} differed when --shadow-out was enabled`
        );
        assert.equal(Buffer.compare(baseBytes, r2Bytes), 0);
      }

      // Return value of traceConfMap has identical enumerable structure
      assert.deepEqual(shadowRun1Summary, baselineSummary);
      assert.deepEqual(shadowRun2Summary, baselineSummary);
    });

    it('produces valid trace.conf-map-shadow-diff/1 reports for all 40 twin cases with K12 side-branch separation and no legacy evidence (K9)', () => {
      const shadowFiles = readdirSync(shadowRun1ShadowDir).sort();
      assert.equal(shadowFiles.length, 41);
      assert.equal(shadowFiles.includes('summary.json'), true);

      const shadowSummary = JSON.parse(
        readFileSync(join(shadowRun1ShadowDir, 'summary.json'), 'utf8')
      );
      assert.equal(shadowSummary.schema, SHADOW_DIFF_SCHEMA_VERSION);
      assert.equal(shadowSummary.total, 40);
      assert.equal(shadowSummary.confirmed, null);
      assert.equal(shadowSummary.wrongConfirmed, null);
      assert.equal(shadowSummary.wrongEvaluation, 'NOT_EVALUATED');

      // K7 replaces byte identity with a closed safety gate; K9 removes legacy review.
      assert.equal(shadowSummary.categoryCounts.UNCHANGED + shadowSummary.categoryCounts.SAFETY_DOWNGRADE, 40);
      assert.equal(shadowSummary.categoryCounts.SAFE_UPGRADE, 0);
      assert.equal(shadowSummary.categoryCounts.UNEXPECTED_REGRESSION, 0);
      assert.equal(shadowSummary.categoryCounts.HIGH_WRONG, 0);
      assert.equal(shadowSummary.categoryCounts.HIGH_MISSING, 0);
      assert.equal(shadowSummary.categoryCounts.SHAPE_CHANGE, 0);
      assert.equal(shadowSummary.categoryCounts.PERFORMANCE_REGRESSION, 0);

      // K12 separates side effects while retaining main-path render obligations.
      assert.equal(shadowSummary.proofStatusCounts.PROVEN_STATIC, 6);
      assert.equal(shadowSummary.proofStatusCounts.INCOMPLETE, 34);
      assert.equal(shadowSummary.completenessCounts.COMPLETE + shadowSummary.completenessCounts.INCOMPLETE, 40);
      const noLegacyEvidence = { DI: 0, ROUTE_TRANSPORT: 0, RAZOR: 0, DATA: 0, UI_JS: 0, OTHER: 0 };
      assert.deepEqual(shadowSummary.legacyEvidenceCountByFamily, noLegacyEvidence);
      assert.equal(shadowSummary.safety.classCaseCounts.K4_LEGACY_REVIEW, 0);
      assert.equal(shadowSummary.safety.total, 40);
      assert.equal(shadowSummary.safety.gate.passed, true);
      assert.equal(shadowSummary.safety.structuralDifferences, 0);
      assert.equal(shadowSummary.safety.confidenceIncreases, 0);
      assert.equal(shadowSummary.safety.unclassified, 0);
      assert.equal(shadowSummary.safety.authorityMismatches, 0);
      assert.equal(shadowSummary.projectorByteEqualCount, shadowSummary.safety['golden-bytes'].equal);
      assert.equal(shadowSummary.gate.highWrong, 0);
      assert.equal(shadowSummary.gate.highMissing, 0);
      assert.equal(shadowSummary.gate.accepted, true);

      // Inspect each individual case diff file in --shadow-out
      for (const c of baselineSummary.cases) {
        const diffPath = join(shadowRun1ShadowDir, `${c.id}.json`);
        const rawDiffText = readFileSync(diffPath, 'utf8');
        const diff = JSON.parse(rawDiffText);

        assert.equal(diff.schema, SHADOW_DIFF_SCHEMA_VERSION);
        assert.match(diff.snapshotHash, /^sha256:[a-f0-9]{64}$/u);
        assert.equal(diff.graphPolicyVersion, '1');
        assert.equal(diff.caseId, c.id);
        assert.ok(['UNCHANGED', 'SAFETY_DOWNGRADE'].includes(diff.category));
        assert.equal(diff.safety.gate.passed, true);
        assert.equal(diff.projectorByteEqual, diff.safety.goldenBytesEqual);
        for (const change of diff.safety.changes) assert.ok(SHADOW_SAFETY_CLASSES.includes(change.class));
        assert.ok(['PROVEN_STATIC', 'INCOMPLETE'].includes(diff.graph.proofStatus));
        assert.deepEqual(diff.graph.legacyEvidenceCountByFamily, noLegacyEvidence);
        assert.equal(diff.safety.classCounts.K4_LEGACY_REVIEW, 0);
        assert.equal(diff.legacy.chain, c.chainConfidence);
        assert.ok(diff.graph.chain <= c.chainConfidence);
        assert.equal(diff.gate.highWrong, 0);
        assert.equal(diff.gate.highMissing, 0);

        // Privacy check: no C# / Razor / JS / SQL source code snippets in shadow diff report
        assert.doesNotMatch(rawDiffText, /using Microsoft\.|SELECT\s+|INSERT\s+INTO|<button\b|\$\(document\)/iu);
      }
    });

    it('is 100% deterministic: two runs produce byte-equal shadow diff files', () => {
      const files1 = readdirSync(shadowRun1ShadowDir).sort();
      const files2 = readdirSync(shadowRun2ShadowDir).sort();
      assert.deepEqual(files1, files2);

      for (const file of files1) {
        const b1 = readFileSync(join(shadowRun1ShadowDir, file));
        const b2 = readFileSync(join(shadowRun2ShadowDir, file));
        assert.equal(
          Buffer.compare(b1, b2),
          0,
          `Shadow diff file ${file} is not byte-equal across runs`
        );
      }
    });
  });

  describe('6. K7 complete cohort gate', () => {
    it('checks twin 40 and fixtures 57 separately; no missing cases or unclassified differences', () => {
      for (const [group, total] of [['twin', 40], ['fixtures', 57]]) {
        const summary = summarizeShadowSafety(safetyRecords[group]);
        assert.equal(summary.total, total, group);
        assert.equal(summary.structuralDifferences, 0, group);
        assert.equal(summary.confidenceIncreases, 0, group);
        assert.equal(summary.unclassified, 0, group);
        assert.equal(summary.authorityMismatches, 0, group);
        assert.equal(summary.gate.passed, true, group);
      }
    });
  });

  describe('5. Shadow Diff All 8 Categories & Contract / Fail-Closed Negatives', () => {
    const SNAP_HASH = '2222222222222222222222222222222222222222222222222222222222222222';

    it('classifies all 8 RFC-001 §5 shadow diff categories and enforces NO_GO / oracle rules', () => {
      const baseLegacy = {
        id: 'DIFF-001',
        links: [
          {
            kind: 'UI',
            file: 'Web/Views/Home/Index.cshtml',
            line: 10,
            symbol: 'button #go',
            confidence: 0.94,
            reasons: ['SELECTOR_UNIQUE']
          },
          {
            kind: 'ACTION',
            file: 'Web/wwwroot/js/app.js',
            line: 4,
            symbol: 'alert(1)',
            confidence: 0.92,
            reasons: ['LOCAL_UI_EFFECT']
          }
        ],
        coreConfidence: 0.92,
        dataConfidence: 1,
        dataApplicable: false,
        chainConfidence: 0.92,
        reviewRequired: false,
        evidenceClass: 'STATIC_ESTIMATE'
      };

      const makePromo = (overrides = {}, closureOverrides = {}) => ({
        trace: {
          interactionId: 'DIFF-001',
          rootNodeId: SNAP_HASH,
          requiredEffectIds: [SNAP_HASH],
          chosenEdgeIds: [SNAP_HASH],
          terminalIds: [SNAP_HASH],
          proofStatus: 'INCOMPLETE',
          completeness: 'COMPLETE',
          coreConfidence: 0.92,
          dataConfidence: 1,
          dataApplicable: false,
          chainConfidence: 0.92,
          reviewRequired: true,
          ...overrides
        },
        legacyEvidenceCount: 2,
        closure: {
          budgetExceeded: false,
          blockers: [],
          ...closureOverrides
        }
      });

      // 1. UNCHANGED
      const dUnchanged = computeShadowDiff(SNAP_HASH, baseLegacy, makePromo(), baseLegacy);
      assert.equal(dUnchanged.category, 'UNCHANGED');
      assert.equal(dUnchanged.gate.accepted, true);

      // 2. SAFE_UPGRADE
      const lowLegacy = { ...baseLegacy, coreConfidence: 0.65, chainConfidence: 0.65, reviewRequired: true };
      const dUpgrade = computeShadowDiff(
        SNAP_HASH,
        lowLegacy,
        makePromo({ chainConfidence: 0.92, proofStatus: 'PROVEN_STATIC', reviewRequired: false }),
        lowLegacy
      );
      assert.equal(dUpgrade.category, 'SAFE_UPGRADE');
      assert.equal(dUpgrade.gate.accepted, true);

      // 3. SAFETY_DOWNGRADE (unapproved vs oracleApproved)
      const dSafetyUnapproved = computeShadowDiff(
        SNAP_HASH,
        baseLegacy,
        makePromo(
          { chainConfidence: 0.65, completeness: 'INCOMPLETE' },
          { blockers: [{ code: 'VIEW_RENDER_CONTINUATION_UNVERIFIED', reasonCodes: ['VIEW_RENDER_CONTINUATION_UNVERIFIED'] }] }
        ),
        baseLegacy
      );
      assert.equal(dSafetyUnapproved.category, 'SAFETY_DOWNGRADE');
      assert.equal(dSafetyUnapproved.gate.expectedCorrection, true);
      assert.equal(dSafetyUnapproved.gate.accepted, false);

      const dSafetyApproved = computeShadowDiff(
        SNAP_HASH,
        baseLegacy,
        makePromo(
          { chainConfidence: 0.65, completeness: 'INCOMPLETE' },
          { blockers: [{ code: 'VIEW_RENDER_CONTINUATION_UNVERIFIED', reasonCodes: ['VIEW_RENDER_CONTINUATION_UNVERIFIED'] }] }
        ),
        baseLegacy,
        { oracleApproved: true }
      );
      assert.equal(dSafetyApproved.category, 'SAFETY_DOWNGRADE');
      assert.equal(dSafetyApproved.gate.accepted, true);

      // 4. UNEXPECTED_REGRESSION
      const dUnexpected = computeShadowDiff(
        SNAP_HASH,
        baseLegacy,
        makePromo({ chainConfidence: 0.65, completeness: 'COMPLETE' }),
        baseLegacy
      );
      assert.equal(dUnexpected.category, 'UNEXPECTED_REGRESSION');
      assert.equal(dUnexpected.gate.accepted, false);

      // 5. HIGH_WRONG (NO_GO)
      const dHighWrong = computeShadowDiff(
        SNAP_HASH,
        baseLegacy,
        makePromo({ chainConfidence: 0.92 }),
        baseLegacy,
        { oracleWrong: true }
      );
      assert.equal(dHighWrong.category, 'HIGH_WRONG');
      assert.equal(dHighWrong.gate.highWrong, 1);
      assert.equal(dHighWrong.gate.accepted, false);

      // 6. HIGH_MISSING (NO_GO)
      const dHighMissing = computeShadowDiff(
        SNAP_HASH,
        baseLegacy,
        makePromo({ chainConfidence: 0.92, completeness: 'INCOMPLETE' }),
        baseLegacy
      );
      assert.equal(dHighMissing.category, 'HIGH_MISSING');
      assert.equal(dHighMissing.gate.highMissing, 1);
      assert.equal(dHighMissing.gate.accepted, false);

      // 7. SHAPE_CHANGE (NO_GO)
      const alteredProjected = { ...baseLegacy, links: baseLegacy.links.slice(0, 1) };
      const dShape = computeShadowDiff(SNAP_HASH, baseLegacy, makePromo(), alteredProjected);
      assert.equal(dShape.category, 'SHAPE_CHANGE');
      assert.equal(dShape.gate.accepted, false);

      // 8. PERFORMANCE_REGRESSION (NO_GO)
      const dPerf = computeShadowDiff(
        SNAP_HASH,
        baseLegacy,
        makePromo({ chainConfidence: 0.65 }, { budgetExceeded: true }),
        baseLegacy
      );
      assert.equal(dPerf.category, 'PERFORMANCE_REGRESSION');
      assert.equal(dPerf.gate.accepted, false);

      const summary = buildShadowDiffSummary([
        dUnchanged,
        dUpgrade,
        dSafetyUnapproved,
        dUnexpected,
        dHighWrong,
        dHighMissing,
        dShape,
        dPerf
      ]);
      for (const cat of SHADOW_DIFF_CATEGORIES) {
        assert.equal(summary.categoryCounts[cat], 1, `Expected count 1 for ${cat}`);
      }
      assert.equal(summary.gate.accepted, false);
    });

    it('fails closed when --shadow-out is non-empty, overlaps --out or --repo, or is invalid', () => {
      const negDir = join(tmpRoot, 'negatives');
      mkdirSync(negDir, { recursive: true });

      // 1. --shadow-out equals --out -> CONF_MAP_OUTPUT_OVERLAP
      const sameDir = join(negDir, 'same-out');
      assert.throws(
        () => traceConfMap({ twin: TWIN_ROOT, out: sameDir, shadowOut: sameDir }),
        /CONF_MAP_OUTPUT_OVERLAP/
      );
      assert.equal(existsSync(sameDir), false);

      // 2. --shadow-out nested inside --out -> CONF_MAP_OUTPUT_OVERLAP
      assert.throws(
        () =>
          traceConfMap({
            twin: TWIN_ROOT,
            out: join(negDir, 'parent-out'),
            shadowOut: join(negDir, 'parent-out', 'nested-shadow')
          }),
        /CONF_MAP_OUTPUT_OVERLAP/
      );

      // 3. --out nested inside --shadow-out -> CONF_MAP_OUTPUT_OVERLAP
      assert.throws(
        () =>
          traceConfMap({
            twin: TWIN_ROOT,
            out: join(negDir, 'parent-shadow', 'nested-out'),
            shadowOut: join(negDir, 'parent-shadow')
          }),
        /CONF_MAP_OUTPUT_OVERLAP/
      );

      // 4. --shadow-out inside source tree -> CONF_MAP_OUTPUT_OVERLAP
      assert.throws(
        () =>
          traceConfMap({
            twin: TWIN_ROOT,
            out: join(negDir, 'valid-out-1'),
            shadowOut: join(TWIN_ROOT, 'src', 'bad-shadow')
          }),
        /CONF_MAP_OUTPUT_OVERLAP/
      );

      // 5. --shadow-out is non-empty directory -> CONF_MAP_OUTPUT_NOT_EMPTY
      const nonEmptyShadow = join(negDir, 'non-empty-shadow');
      mkdirSync(nonEmptyShadow, { recursive: true });
      writeFileSync(join(nonEmptyShadow, 'stale.json'), '{}');
      const untouchedOut = join(negDir, 'untouched-out');
      assert.throws(
        () =>
          traceConfMap({
            twin: TWIN_ROOT,
            out: untouchedOut,
            shadowOut: nonEmptyShadow
          }),
        /CONF_MAP_OUTPUT_NOT_EMPTY/
      );
      assert.equal(existsSync(untouchedOut), false, '--out must not be created when --shadow-out fails');

      // 6. --shadow-out is a regular file -> CONF_MAP_OUTPUT_INVALID
      const fileShadow = join(negDir, 'file-shadow');
      writeFileSync(fileShadow, 'not-a-dir');
      assert.throws(
        () =>
          traceConfMap({
            twin: TWIN_ROOT,
            out: join(negDir, 'untouched-out-2'),
            shadowOut: fileShadow
          }),
        /CONF_MAP_OUTPUT_INVALID/
      );

      // 7. --shadow-out empty string -> CONF_MAP_ARGUMENTS_INVALID
      assert.throws(
        () =>
          traceConfMap({
            twin: TWIN_ROOT,
            out: join(negDir, 'untouched-out-3'),
            shadowOut: '   '
          }),
        /CONF_MAP_ARGUMENTS_INVALID/
      );

      // 8. CLI args parser supports --shadow-out and rejects duplicates
      const parsed = parseConfMapCliArgs(['--out', 'a', '--shadow-out', 'b', '--overwrite']);
      assert.deepEqual(parsed, { out: 'a', shadowOut: 'b', overwrite: true });
      assert.throws(
        () => parseConfMapCliArgs(['--out', 'a', '--shadow-out', 'b', '--shadow-out', 'c']),
        /CONF_MAP_ARGUMENTS_INVALID/
      );
    });
  });
});
