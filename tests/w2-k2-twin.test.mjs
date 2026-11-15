import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { buildTraceIndex, queryTraceIndex } from '../packages/cli/src/trace-index.js';
import { client, initialize } from './w2-k2-client.mjs';

test('twin: 36 real-process queries equal K1 exactly, including a killed-process restart', {timeout:900000}, async t => {
  const base=process.env.W2_K2_EVIDENCE||mkdtempSync(join(tmpdir(),'trace-ide-twin-'));
  mkdirSync(base,{recursive:true});
  const repo=resolve('tests/bank-twin-v3'),cases=[];let sourceHashes;
  const summary=traceConfMap({twin:repo,out:join(base,'candidate'),captureIndex:true,onIndexSnapshot:rows=>{sourceHashes=rows;},onResult:raw=>cases.push(raw)});
  assert.equal(summary.total,40);
  const index=buildTraceIndex({repo,cases,sourceHashes}),indexPath=join(base,'index');mkdirSync(indexPath);
  writeFileSync(join(indexPath,'trace-index.json'),JSON.stringify(index));
  const queries=[];
  for(const node of index.nodes.filter(n=>n.symbol).slice(0,12))queries.push(['trace/symbol',{symbol:node.symbol}]);
  for(const node of index.nodes.slice(0,12)) {
    const link=index.branches.flatMap(b=>b.links).find(l=>l.nodeId===node.id&&l.line);
    assert.ok(link);queries.push(['trace/atPosition',{file:node.file,line:link.line}]);
  }
  const tables=index.nodes.filter(n=>n.kind==='TABLE');assert.ok(tables.length);
  for(let i=0;i<12;i++) {const n=tables[i%tables.length];queries.push(['trace/table',{table:n.symbol,...(n.context?{context:n.context}:{})}]);}
  let checked=0;const saved=[];
  for(let restart=0;restart<2;restart++) {
    const c=client({index:indexPath,repo});t.after(async()=>{c.kill();await c.exit;});
    assert.ok((await c.request('initialize',initialize)).result);
    for(const [i,[method,query]]of queries.entries()) {
      const response=await c.request(method,query);assert.deepEqual(response.result,queryTraceIndex(index,query));
      if(!restart)saved.push(response.result);else assert.deepEqual(response.result,saved[i]);checked++;
    }
    if(!restart){c.kill();await c.exit;}else assert.equal(await c.stop(),0);
    assert.equal(c.stderr(),'');
  }
  console.log(JSON.stringify({cases:cases.length,queriesPerStart:queries.length,exactQueries:checked,wrongConfirmed:summary.wrongConfirmed,evidence:base}));
});
