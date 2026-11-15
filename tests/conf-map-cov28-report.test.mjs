import test from 'node:test';
import assert from 'node:assert/strict';
import {exportSummary} from '../packages/cli/src/trace-map-report.js';

test('R24–26 public summary preserves bounded recipe and external boundary codes',()=>{
  const summary=exportSummary({total:1,highConfidence:1,pageUnknown:0,elapsedMs:1,engineSha:'a'.repeat(40),
    reasons:['REFIT_PACKAGE_RECIPE','STORED_PROCEDURE_LITERAL_TARGET','API_ROUTE_ZERO_CANDIDATES','EXTERNAL_SERVICE_SOURCE_UNAVAILABLE'],kinds:['EXTERNAL_SERVICE'],warnings:[]});
  for(const code of ['REFIT_PACKAGE_RECIPE','STORED_PROCEDURE_LITERAL_TARGET','API_ROUTE_ZERO_CANDIDATES','EXTERNAL_SERVICE_SOURCE_UNAVAILABLE','EXTERNAL_SERVICE']) assert.ok(summary.includes(code),summary);
  assert.ok(!summary.includes('OTHER_REASON'));
});
