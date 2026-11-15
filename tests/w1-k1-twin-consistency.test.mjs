import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { buildTraceIndex, queryTraceIndex } from '../packages/cli/src/trace-index.js';
import { indexBranches } from '../packages/multi-repo-workspace/src/confidence-index-provenance.js';

test('twin 40: complete incidence, exact confidence and no synthetic branches', {timeout:900000}, () => {
  const base = process.env.W1_K1_EVIDENCE || mkdtempSync(join(tmpdir(),'trace-index-twin-'));
  mkdirSync(base,{recursive:true});
  const repo = resolve('tests/bank-twin-v3'), cases = [], out = join(base,'candidate');
  let sourceHashes;
  const summary = traceConfMap({twin:repo,out,captureIndex:true,onIndexSnapshot:rows=>{sourceHashes=rows;},onResult:raw=>cases.push(raw)});
  assert.equal(summary.total,40); assert.equal(summary.wrongEvaluation,'NOT_EVALUATED');
  const index = buildTraceIndex({repo,cases,sourceHashes});
  writeFileSync(join(base,'trace-index.json'),JSON.stringify(index));
  const sourceCases = new Map(cases.map(raw=>[raw.id,raw]));
  let missing=0,extra=0,scores=0,tableQueries=0;
  for (const node of index.nodes) {
    // Null symbols use their exact source location rather than an invented name.
    const result = node.symbol === null ? queryTraceIndex(index,{file:node.file,line:index.branches.find(b=>b.links.some(l=>l.nodeId===node.id)).links.find(l=>l.nodeId===node.id).line}) : queryTraceIndex(index,{symbol:node.symbol});
    const match = result.matches.find(m=>m.id===node.id);
    assert.ok(match, node.kind+' '+node.symbol);
    const expected = index.branches.filter(branch=>branch.links.some(link=>link.nodeId===node.id));
    for (const branch of expected) if (!match.paths.some(p=>p.branchId===branch.branchId)) missing++;
    for (const path of match.paths) {
      const raw = sourceCases.get(path.caseId), ordinal = Number(path.branchId.slice(path.branchId.lastIndexOf(':')+1));
      assert.deepEqual(path.links.map(l=>l.sourceIndex),indexBranches(raw.links)[ordinal]);
      if (!path.links.some(link=>link.nodeId===node.id)) extra++;
      for (const link of path.links) {
        const source = raw.links[link.sourceIndex];
        assert.equal(link.confidence,source.confidence); assert.deepEqual(link.reasons,source.reasons); scores++;
      }
    }
    if(node.kind==='TABLE') {
      tableQueries++;
      const table=queryTraceIndex(index,{table:node.symbol,...(node.context?{context:node.context}:{})});
      const exact=table.matches.find(m=>m.id===node.id);
      assert.deepEqual([...new Set(exact.paths.map(p=>p.branchId))].sort(),expected.map(b=>b.branchId).sort());
    }
  }
  // Every navigable source ring occurs, independently of the query traversal.
  for (const raw of cases) for (const [sourceIndex,link] of raw.links.entries()) if(link.file)
    assert.ok(index.branches.some(b=>b.caseId===raw.id&&b.links.some(l=>l.sourceIndex===sourceIndex&&l.nodeId)));
  const multi=index.branches.filter(b=>b.caseId==='BT2-016'&&b.links.some(l=>l.kind==='TABLE'));
  assert.equal(multi.length,2);
  assert.deepEqual(multi.map(b=>b.links.filter(l=>l.kind==='TABLE').map(l=>l.symbol)),[['Accounts'],['Transactions']]);
  for(const branch of multi) assert.equal(branch.links[0].kind,'UI');
  const baseline = process.env.W1_K1_BASELINE;
  let byteCompared=0;
  if(baseline) for(const name of readdirSync(out).filter(name=>/^BT2-.*\.json$/.test(name))) {
    assert.deepEqual(readFileSync(join(out,name)),readFileSync(join(baseline,name)),name); byteCompared++;
  }
  assert.equal(missing,0);assert.equal(extra,0);
  console.log(JSON.stringify({cases:cases.length,nodes:index.nodes.length,branches:index.branches.length,missing,extra,confidenceChecks:scores,tableQueries,byteCompared,wrongConfirmed:summary.wrongConfirmed,evidence:base}));
});
