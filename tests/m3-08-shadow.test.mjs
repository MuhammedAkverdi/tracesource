import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { GraphAssembler, legacyCaseToFacts, nativeRenderShadowPolicy, evaluateClaim, toConfMapV1,
  computeShadowDiff, buildShadowDiffSummary, nativeDataShadowPolicy } from '../packages/evidence-graph/index.js';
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
const sha256 = value => createHash('sha256').update(value).digest('hex');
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


const root = mkdtempSync(join(tmpdir(), 'trace-m3-08-shadow-'));
const captured = new Map();
const reports = { twin: [], fixtures: [] };
const cliReports = { twin: [], fixtures: [] };
const cliBase = process.env.TRACE_M308_EVIDENCE_DIR ?? root;
mkdirSync(cliBase, { recursive: true });
const cliRoot = mkdtempSync(join(cliBase, 'real-cli-'));
const cliRuns = [];
function runRealCli(options, group) {
  const runRoot = join(cliRoot, String(cliRuns.length).padStart(2, '0'));
  mkdirSync(runRoot);
  const args = [join(REPO_ROOT, 'packages/cli/src/conf-map.js'), ...options,
    '--out', join(runRoot, 'out'), '--shadow-out', join(runRoot, 'shadow')];
  execFileSync(process.execPath, args, { cwd: REPO_ROOT, timeout: 900000, windowsHide: true,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
  const summary = JSON.parse(readFileSync(join(runRoot, 'shadow/summary.json'), 'utf8'));
  cliRuns.push({ group, entrypoint: args[0], args: args.slice(1), summary: join(runRoot, 'shadow/summary.json') });
  for (const entry of summary.cases) {
    const diff = JSON.parse(readFileSync(join(runRoot, 'shadow', entry.caseId + '.json'), 'utf8'));
    cliReports[group].push(diff);
    assert.deepEqual(diff.safety.structuralDifferences, [], diff.caseId + ': CLI shape');
    assert.deepEqual(diff.safety.confidenceIncreases, [], diff.caseId + ': CLI increase');
    assert.deepEqual(diff.safety.authorityMismatches, [], diff.caseId + ': CLI authority');
    assert.deepEqual(diff.safety.unclassified, [], diff.caseId + ': CLI unclassified');
    assert.equal(diff.graph.legacyEvidenceCountByFamily.RAZOR, 0, diff.caseId + ': legacy RENDER');
    assert.equal(diff.graph.legacyEvidenceCountByFamily.DATA, 0, diff.caseId + ': legacy DATA');
  assert.equal(diff.graph.legacyEvidenceCountByFamily.ROUTE_TRANSPORT, 0, diff.caseId + ': legacy HTTP');
  assert.equal(diff.graph.legacyEvidenceCountByFamily.DI, 0, diff.caseId + ': CLI legacy DI');
    assert.equal(diff.gate.highWrong, 0);
    assert.equal(diff.gate.highMissing, 0);
    assert.equal(diff.gate.accepted, true, diff.caseId + ': CLI gate');
  }
  assert.equal(summary.gate.accepted, true);
  return runRoot;
}
test.after(() => {
  if (process.env.TRACE_M308_EVIDENCE_DIR) {
    mkdirSync(process.env.TRACE_M308_EVIDENCE_DIR, { recursive: true });
    for (const [name, diffs] of Object.entries(reports)) writeFileSync(join(process.env.TRACE_M308_EVIDENCE_DIR, name + '-shadow.json'),
      JSON.stringify(buildShadowDiffSummary(diffs), null, 2) + '\n');
    for (const [name, diffs] of Object.entries(cliReports)) writeFileSync(join(process.env.TRACE_M308_EVIDENCE_DIR, 'cli-' + name + '-shadow.json'),
      JSON.stringify(buildShadowDiffSummary(diffs), null, 2) + '\n');
    writeFileSync(join(process.env.TRACE_M308_EVIDENCE_DIR, 'cli-runs.json'), JSON.stringify(cliRuns, null, 2) + '\n');
  }
  rmSync(root, { recursive: true, force: true });
});
function check(snapshot, legacy, catalog, group, httpAnalysis = [], dataAnalysis = [], renderAnalysis = []) {
  const facts = legacyCaseToFacts(snapshot, legacy, { nativeDi: true, diAnalysis: catalog, nativeHttp: true, httpAnalysis, nativeData: true, dataAnalysis, nativeRender:true, renderAnalysis });
  const graph = GraphAssembler.ingest(facts);
  const policy = nativeRenderShadowPolicy(facts, legacy);
  const rootId = facts.find(f => f.type === 'NODE' && f.node.attributes.legacyLinkIndex === 0).node.id;
  const promotion = evaluateClaim(legacy.id, rootId, graph, policy);
  const projected = toConfMapV1(promotion, graph);
  const previousFacts = legacyCaseToFacts(snapshot, legacy, { nativeDi:true, diAnalysis:catalog, nativeHttp:true, httpAnalysis, nativeData:true, dataAnalysis });
  const previousGraph = GraphAssembler.ingest(previousFacts);
  const previous = toConfMapV1(evaluateClaim(legacy.id,rootId,previousGraph,nativeDataShadowPolicy(previousFacts,legacy)),previousGraph);
  for(const f of facts) if(f.type==='NODE'&&(f.node.attributes.nativeDi || f.node.attributes.nativeHttp || f.node.attributes.nativeData)) {
    const a=f.node.attributes;
    const step=result=>Number.isInteger(a.legacyLinkIndex)?result.links[a.legacyLinkIndex]:
      (Array.isArray(result.branches?.[a.legacyBranchIndex])?result.branches[a.legacyBranchIndex]:result.branches?.[a.legacyBranchIndex]?.links)?.[a.legacyBranchStepIndex];
    if(step(projected) && !f.node.attributes.nativeRender)assert.equal(step(projected).confidence,step(previous).confidence,legacy.id+': DI/HTTP link regression');
  }
  const diff = computeShadowDiff(snapshot, legacy, promotion, projected, { graph, policy });
  reports[group].push(diff);
  if(!diff.gate.accepted && process.env.TRACE_M308_EVIDENCE_DIR) writeFileSync(join(process.env.TRACE_M308_EVIDENCE_DIR,'failure-'+legacy.id+'.json'),JSON.stringify({diff,facts,projected},null,2));
  assert.deepEqual(diff.safety.structuralDifferences, [], legacy.id + ': shape');
  assert.deepEqual(diff.safety.confidenceIncreases, [], legacy.id + ': increase');
  assert.deepEqual(diff.safety.authorityMismatches, [], legacy.id + ': authority');
  assert.deepEqual(diff.safety.unclassified, [], legacy.id + ': unclassified');
  assert.equal(diff.graph.legacyEvidenceCountByFamily.RAZOR, 0, diff.caseId + ': legacy RENDER');
    assert.equal(diff.graph.legacyEvidenceCountByFamily.DATA, 0, diff.caseId + ': legacy DATA');
  assert.equal(diff.graph.legacyEvidenceCountByFamily.ROUTE_TRANSPORT, 0, diff.caseId + ': legacy HTTP');
  assert.equal(diff.graph.legacyEvidenceCountByFamily.DI, 0, legacy.id + ': legacy DI');
  assert.equal(diff.gate.highWrong, 0);
  assert.equal(diff.gate.highMissing, 0);
  assert.equal(diff.gate.accepted, true, legacy.id);
  return diff;
}
test('native RENDER + DATA + HTTP + DI K7: twin 40, no score increases, family legacyEvidenceCount DATA/HTTP/DI=0', () => {
  let catalog, sources; let httpRows = []; let dataRows = []; let renderRows = [];
  const out = join(root, 'twin');
  const summary = traceConfMap({ twin: join(REPO_ROOT, 'tests/bank-twin-v3'), out,
    mapperFactory: (s, options) => {
      sources = s;
      const mapper = createConfidenceMapper(s, { ...options, onCatalog: c => { catalog = c; options.onCatalog?.(c); }, onHttpAnalysis: row => { httpRows.push(row); }, onRenderAnalysis: row => renderRows.push(row), onDataAnalysis: row => dataRows.push(row) });
      return input => { httpRows = []; dataRows = []; renderRows = []; const result = mapper(input); captured.set(result.id, {http:[...httpRows],data:[...dataRows],render:[...renderRows]}); return result; };
    }
  });
  const snapshot = snapshotFromSourcesMap(sources);
  for (const entry of summary.cases) check(snapshot, JSON.parse(readFileSync(join(out, entry.file), 'utf8')), catalog, 'twin', captured.get(entry.id).http, captured.get(entry.id).data, captured.get(entry.id).render);
  assert.equal(reports.twin.length, 40);
  const cliRun = runRealCli(['--twin', join(REPO_ROOT, 'tests/bank-twin-v3')], 'twin');
  assert.equal(cliReports.twin.length, 40);
  const files = readdirSync(out).filter(file => file.endsWith('.json'));
  assert.equal(files.length, 41);
  for (const file of files) assert.deepEqual(readFileSync(join(cliRun, 'out', file)),
    readFileSync(join(out, file)), file + ': real CLI shadow must preserve legacy bytes');
});
test('native RENDER + DATA + HTTP + DI K7: existing 57 fixtures retain every source/reason/branch field', () => {
  const emptyMetadata = { types: [], assemblies: [], semanticBinaries: [], warnings: [] };
  const savedNuget = process.env.NUGET_PACKAGES;
  process.env.NUGET_PACKAGES = join(root, 'empty-nuget'); mkdirSync(process.env.NUGET_PACKAGES);
  function run(sources, inputs, semantic = true) {
    let catalog; const httpRows = [], dataRows = [], renderRows = [];
    const mapper = createConfidenceMapper(sources, { semantic, efModel: null, metadata: emptyMetadata, onCatalog: c => catalog = c, onHttpAnalysis: row => httpRows.push(row), onRenderAnalysis: row => renderRows.push(row), onDataAnalysis: row => dataRows.push(row) });
    const snapshot = snapshotFromSourcesMap(sources);
    for (const input of inputs) { httpRows.length = 0; dataRows.length = 0; renderRows.length = 0; const result = mapper(input); check(snapshot, result, catalog, 'fixtures', httpRows, dataRows, renderRows); }
    const fixtureRoot = mkdtempSync(join(root, 'cli-fixture-'));
    const sourceRoot = join(fixtureRoot, 'source');
    for (const [file, text] of sources) {
      const target = join(sourceRoot, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text, 'utf8');
    }
    const casesFile = join(fixtureRoot, 'cases.json');
    writeFileSync(casesFile, JSON.stringify(inputs.map(({ id, page, selector, interaction }) =>
      ({ id, page, selector, interaction }))), 'utf8');
    runRealCli(['--repo', sourceRoot, '--cases', casesFile], 'fixtures');
  }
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


    for (const entry of fixtureMatrix) run(entry.sources, entry.inputs);
    const fixtures = join(REPO_ROOT, 'tests/fixtures');
    for (const suite of ['sube', 'sikayet']) run(loadTreeToMap(join(fixtures, 'conf-map-cov50', suite)),
      JSON.parse(readFileSync(join(fixtures, 'conf-map-cov50', suite + '-cases.json'), 'utf8')).cases);
    run(loadTreeToMap(join(fixtures, 'cov9a-generic-repo/App')),
      JSON.parse(readFileSync(join(fixtures, 'cov9a-generic-repo/cases.json'), 'utf8')));
    run(loadTreeToMap(join(fixtures, 'conf-map-cov18')), ['#btn-x', '#btn-y'].map(selector =>
      ({ id: 'cov18-' + selector.slice(1), page: '/probe', selector, interaction: 'click' })), false);
    const cov8 = join(fixtures, 'conf-map-cov8-audit');
    const specs = [ ['/orders', '#go'], ['/home', '#load-item'], ['/probe', '#trigger'], ['/probe', '#trigger'], ['/orders', '#go'], ['/probe', '#trigger'] ];
    for (const [i, [page, selector]] of specs.entries()) {
      const folder = readdirSync(cov8).find(n => n.startsWith('neg' + (i + 1) + '-'));
      run(loadTreeToMap(join(cov8, folder)), [{ id: 'cov8-neg' + (i + 1), page, selector, interaction: 'click' }]);
    }
    assert.equal(reports.fixtures.length, 57);
    assert.equal(cliReports.fixtures.length, 57);
  } finally {
    if (savedNuget === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = savedNuget;
  }
});
