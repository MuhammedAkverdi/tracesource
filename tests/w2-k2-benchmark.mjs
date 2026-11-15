// Reproducible client-side measurement; run under gate-run, never as measure-all.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { loadTraceIndex, queryTraceIndex } from '../packages/cli/src/trace-index.js';
import { client, initialize } from './w2-k2-client.mjs';

const [indexPath,repo,out]=process.argv.slice(2);
if(!indexPath||!repo||!out)throw new Error('usage: benchmark <index-directory> <repo> <output-json>');
const index=loadTraceIndex(indexPath),c=client({index:indexPath,repo,timings:true}),roundTrip=[];
try {
  assert.ok((await c.request('initialize',initialize)).result);
  const symbols=index.nodes.filter(n=>n.symbol),tables=index.nodes.filter(n=>n.kind==='TABLE');
  const positions=index.branches.flatMap(b=>b.links).filter(l=>l.file&&l.line);
  assert.ok(symbols.length&&positions.length);
  let seed=20261110;
  for(let i=0;i<200;i++) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    let method,query;
    if(i%3===0) {const n=positions[seed%positions.length];method='trace/atPosition';query={file:n.file,line:n.line};}
    else if(i%3===1||!tables.length) {const n=symbols[seed%symbols.length];method='trace/symbol';query={symbol:n.symbol};}
    else {const n=tables[seed%tables.length];method='trace/table';query={table:n.symbol,...(n.context?{context:n.context}:{})};}
    const start=performance.now(),response=await c.request(method,query);roundTrip.push(performance.now()-start);
    const expected=queryTraceIndex(index,query);assert.deepEqual(response.result,expected);
    assert.ok(expected.matches.length);assert.ok(expected.matches.every(m=>m.status==='FRESH'));
  }
  assert.equal(await c.stop(),0);
  const internal=c.stderr().trim().split(/\r?\n/).map(line=>JSON.parse(line)).filter(row=>row.event==='trace.ide/query').map(row=>row.durationMs);
  assert.equal(internal.length,200);
  const p95=values=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1];
  const measurement={queries:200,exact:200,nodes:index.nodes.length,p95ServiceMs:p95(internal),p95RoundTripMs:p95(roundTrip),seed:20261110};
  writeFileSync(out,JSON.stringify(measurement,null,2));console.log(JSON.stringify(measurement));
  assert.ok(measurement.p95ServiceMs<=300&&measurement.p95RoundTripMs<=300);
} finally {c.kill();await c.exit;}
