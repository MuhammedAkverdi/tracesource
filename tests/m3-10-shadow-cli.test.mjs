import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareShadowOutputs, parseShadowCompareArgs } from '../scripts/m3-shadow-compare.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONF_MAP_CLI = join(REPO_ROOT, 'scripts/conf-map.mjs');
const SHADOW_COMPARE_CLI = join(REPO_ROOT, 'scripts/m3-shadow-compare.mjs');
const TWIN_ROOT = join(REPO_ROOT, 'tests/bank-twin-v3');

function runCli(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 900000
  });
}

test('M3-10: scripts/conf-map.mjs --shadow-out argument and overlap negatives fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-m310-cli-neg-'));
  try {
    const out = join(root, 'out');
    const shadow = join(root, 'shadow');

    for (const badArgs of [
      ['--twin', TWIN_ROOT, '--out', out, '--shadow-out'],
      ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', ''],
      ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', '   '],
      ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', '--overwrite'],
      ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', shadow, '--shadow-out', join(root, 'shadow2')]
    ]) {
      const res = runCli(CONF_MAP_CLI, badArgs);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /^CONF_MAP_ARGUMENTS_INVALID:/);
      assert.equal(existsSync(out), false);
    }

    for (const overlapArgs of [
      ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', out],
      ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', join(out, 'nested')],
      ['--twin', TWIN_ROOT, '--out', join(shadow, 'nested'), '--shadow-out', shadow],
      ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', join(TWIN_ROOT, 'src', 'bad-shadow')]
    ]) {
      const res = runCli(CONF_MAP_CLI, overlapArgs);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /^CONF_MAP_OUTPUT_OVERLAP:/);
      assert.equal(existsSync(out), false);
    }

    const nonEmptyShadow = join(root, 'non-empty-shadow');
    mkdirSync(nonEmptyShadow, { recursive: true });
    writeFileSync(join(nonEmptyShadow, 'stale.json'), '{}', 'utf8');
    const notEmptyRes = runCli(CONF_MAP_CLI, ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', nonEmptyShadow]);
    assert.equal(notEmptyRes.status, 1);
    assert.match(notEmptyRes.stderr, /^CONF_MAP_OUTPUT_NOT_EMPTY:/);
    assert.equal(existsSync(out), false);

    const fileShadow = join(root, 'file-shadow');
    writeFileSync(fileShadow, 'file', 'utf8');
    const invalidRes = runCli(CONF_MAP_CLI, ['--twin', TWIN_ROOT, '--out', out, '--shadow-out', fileShadow]);
    assert.equal(invalidRes.status, 1);
    assert.match(invalidRes.stderr, /^CONF_MAP_OUTPUT_INVALID:/);
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('M3-10: scripts/m3-shadow-compare.mjs argument and input negatives fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-m310-cmp-neg-'));
  try {
    const leg = join(root, 'legacy');
    const sh = join(root, 'shadow');
    mkdirSync(leg, { recursive: true });
    mkdirSync(sh, { recursive: true });

    for (const badArgs of [
      [],
      ['--legacy', leg],
      ['--shadow', sh],
      ['--legacy', leg, '--shadow'],
      ['--legacy', leg, '--shadow', ''],
      ['--legacy', leg, '--shadow', '   '],
      ['--legacy', leg, '--shadow', '--json'],
      ['--legacy', leg, '--shadow', sh, '--unknown', 'x'],
      ['--legacy', leg, '--legacy', leg, '--shadow', sh],
      ['--legacy', leg, '--shadow', sh, '--shadow', sh],
      ['--legacy', leg, '--shadow', sh, '--json', '   ']
    ]) {
      assert.throws(() => parseShadowCompareArgs(badArgs), /CONF_MAP_ARGUMENTS_(?:INVALID|REQUIRED)/);
      const res = runCli(SHADOW_COMPARE_CLI, badArgs);
      assert.equal(res.status, 1);
    }

    assert.throws(
      () => compareShadowOutputs({ legacy: leg, shadow: leg }),
      /CONF_MAP_OUTPUT_OVERLAP/
    );
    assert.throws(
      () => compareShadowOutputs({ legacy: leg, shadow: sh, json: join(leg, 'out.json') }),
      /CONF_MAP_OUTPUT_OVERLAP/
    );
    assert.throws(
      () => compareShadowOutputs({ legacy: leg, shadow: sh }),
      /CONF_MAP_INPUT_INVALID/
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('M3-10: m3-shadow-compare classifies synthetic ESIT, NATIVE_STRICTER, NATIVE_HIGHER and YAPI_FARKI without leaking source text', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-m310-synth-'));
  try {
    const legDir = join(root, 'legacy');
    const shDir = join(root, 'shadow');
    mkdirSync(legDir, { recursive: true });
    mkdirSync(shDir, { recursive: true });

    // Case 1: ESIT
    writeFileSync(
      join(legDir, 'CASE-ESIT.json'),
      JSON.stringify({
        id: 'CASE-ESIT',
        endpoint: '/secret/customer-endpoint',
        chainConfidence: 0.94,
        coreConfidence: 0.94,
        dataConfidence: 1,
        dataApplicable: false,
        reviewRequired: false,
        links: [
          {
            kind: 'UI',
            file: 'PrivateWeb/Views/Secret/Index.cshtml',
            line: 12,
            symbol: '#secretCustomerButton',
            confidence: 0.94,
            reasons: ['SELECTOR_UNIQUE']
          },
          {
            kind: 'ACTION',
            file: 'PrivateWeb/wwwroot/secret.js',
            line: 4,
            symbol: 'window.secretPanel.open()',
            confidence: 0.94,
            reasons: ['LOCAL_UI_EFFECT']
          }
        ]
      }),
      'utf8'
    );
    writeFileSync(
      join(shDir, 'CASE-ESIT.json'),
      JSON.stringify({
        schema: 'trace.conf-map-shadow-diff/1',
        caseId: 'CASE-ESIT',
        category: 'UNCHANGED',
        legacy: { chain: 0.94, core: 0.94, data: 1, links: 2 },
        graph: { chain: 0.94, core: 0.94, data: 1, links: 2 },
        safety: {
          changes: [],
          structuralDifferences: [],
          confidenceIncreases: [],
          unclassified: []
        }
      }),
      'utf8'
    );

    // Case 2: NATIVE_STRICTER
    writeFileSync(
      join(legDir, 'CASE-STRICTER.json'),
      JSON.stringify({
        id: 'CASE-STRICTER',
        endpoint: '/secret/transfer',
        chainConfidence: 0.92,
        coreConfidence: 0.92,
        dataConfidence: 0.95,
        dataApplicable: true,
        reviewRequired: false,
        links: [
          {
            kind: 'UI',
            file: 'PrivateWeb/Views/Transfer/Index.cshtml',
            line: 8,
            symbol: '#btnTransferSecret',
            confidence: 0.96,
            reasons: ['SELECTOR_UNIQUE']
          },
          {
            kind: 'SERVICE',
            file: 'PrivateCore/SecretTransferService.cs',
            line: 42,
            symbol: 'SecretTransferService.Execute(CustomerIban)',
            confidence: 0.92,
            reasons: ['API_CALL_SecretMethod']
          }
        ]
      }),
      'utf8'
    );
    writeFileSync(
      join(shDir, 'CASE-STRICTER.json'),
      JSON.stringify({
        schema: 'trace.conf-map-shadow-diff/1',
        caseId: 'CASE-STRICTER',
        category: 'SAFETY_DOWNGRADE',
        legacy: { chain: 0.92, core: 0.92, data: 0.95, links: 2 },
        graph: { chain: 0.65, core: 0.65, data: 0.95, links: 2 },
        safety: {
          changes: [
            {
              path: 'links.1.confidence',
              legacy: 0.92,
              projected: 0.65,
              class: 'NATIVE_DI_STRICTER',
              obligationCodes: ['DI_RESOLUTION_UNVERIFIED']
            },
            {
              path: 'chainConfidence',
              legacy: 0.92,
              projected: 0.65,
              class: 'NATIVE_DI_STRICTER',
              obligationCodes: ['DI_RESOLUTION_UNVERIFIED']
            }
          ],
          structuralDifferences: [],
          confidenceIncreases: [],
          unclassified: []
        }
      }),
      'utf8'
    );

    const jsonOut = join(root, 'report-pass.json');
    const passCli = runCli(SHADOW_COMPARE_CLI, ['--legacy', legDir, '--shadow', shDir, '--json', jsonOut]);
    assert.equal(passCli.status, 0);
    const report = JSON.parse(readFileSync(jsonOut, 'utf8'));
    assert.equal(report.gate.passed, true);
    assert.equal(report.gate.status, 'PASS');
    assert.deepEqual(report.caseClassCounts, {
      ESIT: 1,
      NATIVE_STRICTER: 1,
      NATIVE_HIGHER: 0,
      YAPI_FARKI: 0
    });
    assert.deepEqual(report.linkClassCounts, {
      ESIT: 3,
      NATIVE_STRICTER: 1,
      NATIVE_HIGHER: 0,
      YAPI_FARKI: 0
    });
    assert.deepEqual(report.reasonCodeCounts, { DI_RESOLUTION_UNVERIFIED: 1 });
    const stricterCase = report.cases.find((c) => c.id === 'CASE-STRICTER');
    assert.equal(stricterCase.class, 'NATIVE_STRICTER');
    assert.deepEqual(stricterCase.reasonCodes, ['DI_RESOLUTION_UNVERIFIED']);
    assert.equal(stricterCase.links[0].class, 'ESIT');
    assert.equal(stricterCase.links[1].class, 'NATIVE_STRICTER');
    assert.deepEqual(stricterCase.links[1].reasonCodes, ['DI_RESOLUTION_UNVERIFIED']);

    // Privacy check: no file paths, symbols, endpoints or raw method names in report
    const serialized = JSON.stringify(report);
    for (const forbidden of [
      'PrivateWeb',
      'PrivateCore',
      'SecretTransferService',
      'CustomerIban',
      'secretCustomerButton',
      'secretPanel',
      '/secret/',
      'SecretMethod'
    ]) {
      assert.equal(serialized.includes(forbidden), false, `Must not leak ${forbidden}`);
    }

    // Synthetic NATIVE_HIGHER -> K7 FAIL (exit 1)
    const higherDir = join(root, 'shadow-higher');
    mkdirSync(higherDir, { recursive: true });
    writeFileSync(join(higherDir, 'CASE-ESIT.json'), readFileSync(join(shDir, 'CASE-ESIT.json')));
    writeFileSync(
      join(higherDir, 'CASE-STRICTER.json'),
      JSON.stringify({
        id: 'CASE-STRICTER',
        chainConfidence: 0.96,
        coreConfidence: 0.96,
        dataConfidence: 0.95,
        links: [
          {
            kind: 'UI',
            file: 'PrivateWeb/Views/Transfer/Index.cshtml',
            line: 8,
            symbol: '#btnTransferSecret',
            confidence: 0.96,
            reasons: ['SELECTOR_UNIQUE']
          },
          {
            kind: 'SERVICE',
            file: 'PrivateCore/SecretTransferService.cs',
            line: 42,
            symbol: 'SecretTransferService.Execute(CustomerIban)',
            confidence: 0.96,
            reasons: ['ROSLYN_SEMANTIC_MODEL']
          }
        ]
      }),
      'utf8'
    );
    const higherCli = runCli(SHADOW_COMPARE_CLI, ['--legacy', legDir, '--shadow', higherDir]);
    assert.equal(higherCli.status, 1);
    const higherSummary = JSON.parse(higherCli.stdout);
    assert.equal(higherSummary.gate.passed, false);
    assert.equal(higherSummary.gate.status, 'FAIL');
    assert.equal(higherSummary.caseClassCounts.NATIVE_HIGHER, 1);
    assert.equal(higherSummary.linkClassCounts.NATIVE_HIGHER, 1);

    // Synthetic YAPI_FARKI -> K7 FAIL (exit 1)
    const shapeDir = join(root, 'shadow-shape');
    mkdirSync(shapeDir, { recursive: true });
    writeFileSync(join(shapeDir, 'CASE-ESIT.json'), readFileSync(join(shDir, 'CASE-ESIT.json')));
    writeFileSync(
      join(shapeDir, 'CASE-STRICTER.json'),
      JSON.stringify({
        id: 'CASE-STRICTER',
        chainConfidence: 0.65,
        coreConfidence: 0.65,
        dataConfidence: 0.95,
        links: [
          {
            kind: 'UI',
            file: 'PrivateWeb/Views/Transfer/Index.cshtml',
            line: 8,
            symbol: '#btnTransferSecret',
            confidence: 0.65,
            reasons: ['SELECTOR_UNIQUE']
          }
        ]
      }),
      'utf8'
    );
    const shapeCli = runCli(SHADOW_COMPARE_CLI, ['--legacy', legDir, '--shadow', shapeDir]);
    assert.equal(shapeCli.status, 1);
    const shapeSummary = JSON.parse(shapeCli.stdout);
    assert.equal(shapeSummary.gate.passed, false);
    assert.equal(shapeSummary.gate.status, 'FAIL');
    assert.equal(shapeSummary.caseClassCounts.YAPI_FARKI, 1);
    assert.ok(shapeSummary.linkClassCounts.YAPI_FARKI >= 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('M3-10: bank-twin-v3 real CLI --shadow-out preserves default bytes and passes K7 shadow compare gate', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-m310-twin-'));
  try {
    const defaultOut = join(root, 'default-out');
    const shadowRunOut = join(root, 'shadow-run-out');
    const shadowOut = join(root, 'shadow-out');
    const compareJson = join(root, 'twin-compare.json');

    execFileSync(process.execPath, [CONF_MAP_CLI, '--twin', TWIN_ROOT, '--out', defaultOut], {
      cwd: REPO_ROOT,
      timeout: 900000,
      windowsHide: true,
      stdio: 'pipe'
    });
    execFileSync(
      process.execPath,
      [CONF_MAP_CLI, '--twin', TWIN_ROOT, '--out', shadowRunOut, '--shadow-out', shadowOut],
      {
        cwd: REPO_ROOT,
        timeout: 900000,
        windowsHide: true,
        stdio: 'pipe'
      }
    );

    const defaultFiles = readdirSync(defaultOut).filter((f) => f.endsWith('.json')).sort();
    assert.equal(defaultFiles.length, 41);
    assert.deepEqual(
      readdirSync(shadowRunOut).filter((f) => f.endsWith('.json')).sort(),
      defaultFiles
    );
    for (const file of defaultFiles) {
      assert.deepEqual(
        readFileSync(join(shadowRunOut, file)),
        readFileSync(join(defaultOut, file)),
        `${file}: --out must stay byte-identical when --shadow-out is used`
      );
    }

    const cmpRes = runCli(SHADOW_COMPARE_CLI, [
      '--legacy',
      shadowRunOut,
      '--shadow',
      shadowOut,
      '--json',
      compareJson
    ]);
    assert.equal(cmpRes.status, 0);
    const report = JSON.parse(readFileSync(compareJson, 'utf8'));
    assert.equal(report.totalCases, 40);
    assert.equal(report.totalLinks, 409);
    assert.equal(report.gate.passed, true);
    assert.equal(report.gate.status, 'PASS');
    assert.equal(report.gate.yapiFarki, 0);
    assert.equal(report.gate.nativeHigher, 0);
    assert.equal(report.caseClassCounts.YAPI_FARKI, 0);
    assert.equal(report.caseClassCounts.NATIVE_HIGHER, 0);
    assert.equal(report.linkClassCounts.YAPI_FARKI, 0);
    assert.equal(report.linkClassCounts.NATIVE_HIGHER, 0);
    assert.equal(report.caseClassCounts.ESIT + report.caseClassCounts.NATIVE_STRICTER, 40);
    assert.equal(report.linkClassCounts.ESIT + report.linkClassCounts.NATIVE_STRICTER, 409);

    for (const c of report.cases) {
      if (c.class === 'NATIVE_STRICTER') {
        assert.ok(c.reasonCodes.length > 0, `${c.id}: NATIVE_STRICTER case must list reason codes`);
      }
      for (const link of c.links) {
        if (link.class === 'NATIVE_STRICTER') {
          assert.ok(
            link.reasonCodes.length > 0,
            `${c.id} link ${link.index}: NATIVE_STRICTER link must list reason codes`
          );
        }
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
