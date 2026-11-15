import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildTraceIndex, queryTraceIndex, loadTraceIndex, checkIndexFreshness } from '../packages/cli/src/trace-index.js';
import { createIndexLinks, setIndexParent, indexBranches, setIndexContext, copyIndexLink } from '../packages/multi-repo-workspace/src/confidence-index-provenance.js';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';
import { createTraceMapReports } from '../packages/cli/src/trace-map-report.js';

const ring = (kind, symbol, extra = {}) => ({kind, file: 'Code.cs', line: 2, symbol, confidence: .92, reasons: [], ...extra});
const chain = (id, links) => ({id, links, indexBranches: [links.map((_, i) => i)]});
function fixture(t, cases) {
  const base = mkdtempSync(join(tmpdir(), 'trace-index-unit-')), repo = join(base, 'repo');
  mkdirSync(repo); writeFileSync(join(repo, 'Code.cs'), 'class C {\n void M() {}\n}\n');
  t.after(() => rmSync(base, {recursive: true, force: true}));
  return {base, repo, index: buildTraceIndex({repo, cases})};
}
const casesFor = result => [...new Set(result.matches.flatMap(m => m.paths.map(p => p.caseId)))].sort();

for (const [signature, other] of [['Get(int)', 'Get(string)'], ['Get(string)', 'Get(int)']])
  test('overload isolation: ' + signature, t => {
    const f = fixture(t, [chain('integer', [ring('SERVICE', 'Svc.Get(int)')]), chain('string', [ring('SERVICE', 'Svc.Get(string)')])]);
    const q = queryTraceIndex(f.index, {symbol: 'Svc.' + signature});
    assert.equal(q.matches.length, 1);
    assert.ok(q.matches.every(m => !m.symbol.includes(other)));
    assert.deepEqual(casesFor(q), [signature.includes('int') ? 'integer' : 'string']);
  });

test('line movement preserves identity; overload search lists all candidates', t => {
  const cases = [chain('a', [ring('SERVICE', 'Svc.Get(int)')]), chain('b', [ring('SERVICE', 'Svc.Get(string)')])];
  const f = fixture(t, cases), ids = f.index.nodes.map(n => n.id);
  cases.forEach(c => c.links[0].line++);
  assert.deepEqual(buildTraceIndex({repo: f.repo, cases}).nodes.map(n => n.id), ids);
  assert.equal(queryTraceIndex(f.index, {symbol: 'Svc.Get'}).status, 'AMBIGUOUS');
});

for (const context of ['BankContext', 'ArchiveContext']) test('table context isolation: ' + context, t => {
  const f = fixture(t, ['BankContext', 'ArchiveContext'].map(c => chain(c, [ring('TABLE', 'Accounts', {context: c})])));
  const all = queryTraceIndex(f.index, {table: 'Accounts'});
  assert.equal(all.status, 'AMBIGUOUS'); assert.equal(all.matches.length, 2);
  assert.deepEqual(casesFor(queryTraceIndex(f.index, {table: 'Accounts', context})), [context]);
});
test('unknown contexts never merge separate cases or separate occurrences', t => {
  const f = fixture(t, [chain('a', [ring('TABLE', 'Accounts'), ring('TABLE', 'Accounts')]), chain('b', [ring('TABLE', 'Accounts')])]);
  assert.equal(f.index.nodes.length, 3);
  assert.ok(f.index.nodes.every(n => n.contextStatus === 'BAGLAM_BILINMIYOR'));
});
test('DbSet source symbol supplies table context without project constants', t => {
  const f = fixture(t, [chain('a', [ring('DBSET', 'N.Context.Items: DbSet<Item>'), ring('TABLE', 'Items')])]);
  assert.equal(queryTraceIndex(f.index, {table: 'Items', context: 'N.Context'}).matches.length, 1);
});
test('qualified emission contexts distinguish identical short DbContext symbols', t => {
  const cases = ['Live','History'].map(name => {
    const links = createIndexLinks(true), set = ring('DBSET', 'Context.Items: DbSet<Item>');
    links.push(set); setIndexContext(set, name+'.Context'); links.push(ring('TABLE','Items'));
    return {id:name,links};
  });
  const f = fixture(t,cases);
  assert.equal(queryTraceIndex(f.index,{table:'Items'}).status,'AMBIGUOUS');
  assert.deepEqual(casesFor(queryTraceIndex(f.index,{table:'Items',context:'Live.Context'})),['Live']);
});

for (const direction of ['upstream', 'downstream']) test('no cross-case synthesized path: ' + direction, t => {
  const f = fixture(t, ['A','B'].map(c => chain(c, [ring('UI', c), ring('SERVICE', 'Shared.Run()'), ring('TABLE', c, {context: 'Context'})])));
  const result = queryTraceIndex(f.index, {symbol: 'Shared.Run()'});
  for (const path of result.matches[0].paths) {
    assert.equal(path.links[0].symbol, path.caseId);
    assert.equal(path.links.at(-1).symbol, path.caseId);
    assert.ok(path[direction].every(l => !['A','B'].includes(l.symbol) || l.symbol === path.caseId));
  }
});
test('emission provenance separates sibling paths in the same case', t => {
  const links = createIndexLinks(true), ui = ring('UI', 'button'), action = ring('WEB_ACTION', 'Controller.Run()');
  links.push(ui, action, ring('SERVICE', 'A()'), ring('TABLE', 'A', {context: 'Db'}));
  setIndexParent(links, action); links.push(ring('SERVICE', 'B()'), ring('TABLE', 'B', {context: 'Db'}));
  assert.deepEqual(indexBranches(links), [[0,1,2,3],[0,1,4,5]]);
  const f = fixture(t, [{id: 'a', links}]);
  assert.equal(queryTraceIndex(f.index, {table: 'A'}).matches[0].paths[0].links.some(l => l.symbol === 'B()'), false);
  assert.equal(queryTraceIndex(f.index, {table: 'B'}).matches[0].paths[0].links.some(l => l.symbol === 'A()'), false);
});

for (const mode of ['modify', 'delete']) for (const symbol of ['Svc.Run()', 'Svc.Other()']) test('freshness suppresses every stale navigation line: ' + mode + ' ' + symbol, t => {
  const f = fixture(t, [chain('a', [ring('SERVICE', symbol), ring('TABLE', 'Items', {context: 'Db'})])]);
  if (mode === 'modify') writeFileSync(join(f.repo, 'Code.cs'), 'x' + readFileSync(join(f.repo, 'Code.cs')));
  else unlinkSync(join(f.repo, 'Code.cs'));
  const expected = mode === 'modify' ? 'INDEX_STALE' : 'FILE_MISSING';
  for (const query of [{symbol}, {file: 'Code.cs', line: 999}]) {
    const q = queryTraceIndex(f.index, query);
    assert.ok(q.matches.length);
    assert.ok(q.matches.every(m => m.status === expected));
    assert.ok(q.matches.flatMap(m => m.paths.flatMap(p => p.links)).every(l => !('line' in l) && !('endLine' in l)));
  }
});
test('source snapshot detects a change between engine reading and index writing', t => {
  const f = fixture(t, []);
  const index = buildTraceIndex({repo: f.repo, cases: [chain('a', [ring('SERVICE', 'M()')])], sourceHashes: [{file:'Code.cs', sha256:'0'.repeat(64)}]});
  assert.equal(checkIndexFreshness(index)['Code.cs'], 'INDEX_STALE');
});
test('same-length one-character edits and source restoration are rehashed each query', t => {
  const f=fixture(t,[chain('a',[ring('SERVICE','M()')])]),path=join(f.repo,'Code.cs'),original=readFileSync(path);
  writeFileSync(path,original.toString().replace('class','clbss'));
  assert.equal(queryTraceIndex(f.index,{symbol:'M()'}).matches[0].status,'INDEX_STALE');
  writeFileSync(path,original);
  assert.equal(queryTraceIndex(f.index,{symbol:'M()'}).matches[0].status,'FRESH');
});

for (const kind of ['ACTION_EFFECT_UNRESOLVED', 'TABLE']) test('null file is a retained gap, never a node or bypass edge: ' + kind, t => {
  const f = fixture(t, [chain('a', [ring('UI', 'button'), ring(kind, 'unknown', {file:null}), ring('SERVICE', 'M()')])]);
  assert.equal(f.index.nodes.length, 2); assert.equal(f.index.edges.length, 0);
  assert.equal(queryTraceIndex(f.index, {symbol:'unknown'}).status, 'NOT_INDEXED');
  const p = queryTraceIndex(f.index, {symbol:'button'}).matches[0].paths[0];
  assert.equal(p.links[1].status, 'UNRESOLVED'); assert.equal(p.links[1].nodeId, null);
});
for (const kind of ['SERVICE','VIEW_COMPONENT']) test('NuGet metadata is a non-navigable gap without breaking reports: ' + kind, t => {
  const f=fixture(t,[chain('a',[ring('UI','button'),ring(kind,'Library.Method()', {file:'NUGET: package/1.0/lib/net9.0/Library.dll'}),ring('SERVICE','Caller()')])]);
  assert.equal(f.index.nodes.length,2);assert.equal(f.index.edges.length,0);
  assert.equal(queryTraceIndex(f.index,{symbol:'Library.Method()'}).status,'NOT_INDEXED');
  const link=queryTraceIndex(f.index,{symbol:'button'}).matches[0].paths[0].links[1];
  assert.equal(link.status,'UNRESOLVED');assert.equal(link.sourceStatus,'SOURCE_NOT_NAVIGABLE');assert.equal(link.confidence,.92);
});
for (const symbol of ['Orders', 'SaveAccounts']) test('table role without explicit effect stays UNKNOWN: ' + symbol, t => {
  const f = fixture(t, [chain('a', [ring('TABLE', symbol, {reasons:['HTTP_POST','REPOSITORY_SAVE'], context:'Db'})])]);
  assert.equal(queryTraceIndex(f.index, {table:symbol}).matches[0].paths[0].links[0].usage, 'UNKNOWN');
});
test('engine CRUD op is copied as a table role', t => {
  const f = fixture(t, ['READ','INSERT','UPDATE','DELETE'].map(op => chain(op, [ring('TABLE', op, {op, context:'Db'})])));
  for (const op of ['READ','INSERT','UPDATE','DELETE']) assert.equal(queryTraceIndex(f.index, {table:op}).matches[0].paths[0].links[0].usage, op === 'READ' ? 'OKUR' : 'YAZAR');
});
for (const scores of [[.94,.45,.65],[0,.88,.9]]) test('all occurrence scores stay exact: ' + scores.join(','), t => {
  const cases = scores.map((confidence, i) => chain('c'+i, [ring('SERVICE','Same()', {confidence})]));
  const f = fixture(t,cases), q = queryTraceIndex(f.index,{symbol:'Same()'});
  for (const path of q.matches[0].paths) assert.equal(path.links[0].confidence, cases.find(c => c.id === path.caseId).links[0].confidence);
});
test('file query chooses narrowest containing span and exact line fallback', t => {
  const f = fixture(t, [chain('a', [ring('SERVICE','Wide()', {line:1,endLine:10}), ring('SERVICE','Narrow()', {line:2,endLine:4}), ring('ACTION','Exact', {line:3})])]);
  assert.equal(queryTraceIndex(f.index,{file:'Code.cs',line:3}).matches[0].symbol,'Exact');
  assert.equal(queryTraceIndex(f.index,{file:'Code.cs',line:4}).matches[0].symbol,'Narrow()');
  assert.equal(queryTraceIndex(f.index,{file:'Code.cs',line:11}).status,'NOT_INDEXED');
});
test('load rejects inconsistent provenance and traversal paths', t => {
  const f = fixture(t, [chain('a',[ring('SERVICE','M()')])]), out = join(f.base,'out'); mkdirSync(out);
  writeFileSync(join(out,'trace-index.json'), JSON.stringify(f.index));
  assert.equal(loadTraceIndex(out).nodes.length,1);
  f.index.nodes[0].occurrences[0].branchId='foreign';
  writeFileSync(join(out,'trace-index.json'), JSON.stringify(f.index));
  assert.throws(() => loadTraceIndex(out), /TRACE_INDEX_INVALID/);
  assert.throws(() => buildTraceIndex({repo:f.repo,cases:[chain('x',[ring('SERVICE','M()', {file:'../escape.cs'})])]}), /TRACE_INDEX_SOURCE_INVALID/);
});
test('legacy list without emission metadata cannot assert adjacency', t => {
  const f = fixture(t,[{id:'a',links:[ring('SERVICE','A()'),ring('SERVICE','B()')]}]);
  assert.equal(f.index.edges.length,0); assert.equal(f.index.branches.length,2);
});
test('filtered copies retain producer ancestry without chaining sibling tables', t => {
  const source=createIndexLinks(true),ui=ring('UI','button'),dbset=ring('DBSET','Db.Items: DbSet<Item>');
  source.push(ui,dbset,ring('TABLE','A'),ring('TABLE','B'));
  const copies=source.map(l=>copyIndexLink(l,{...l}));
  assert.deepEqual(indexBranches(copies),[[0,1,2],[0,1,3]]);
  const f=fixture(t,[{id:'a',links:copies}]);
  assert.equal(queryTraceIndex(f.index,{table:'A'}).matches[0].paths[0].links.some(l=>l.symbol==='B'),false);
});
test('normal run writes index from engine symbols and preserves report bytes', t => {
  const f = fixture(t, []), out = join(f.base,'out'), expected = join(f.base,'expected');
  const candidate = {id:'C1',page:'/x',source:{file:'Code.cs',line:2},selector:'#x',interaction:'click',flags:[]};
  const discovery = {cases:[candidate],warnings:[]}, raw = {...chain('C1',[ring('UI','#x'),ring('SERVICE','SecretSignature(int)')]),chainConfidence:.92};
  runTraceMap({repo:f.repo,out,progress:()=>{},discover:()=>discovery,engine:options=>{options.onResult(raw);return {};}});
  const index=loadTraceIndex(out); assert.equal(queryTraceIndex(index,{symbol:'SecretSignature(int)'}).matches.length,1);
  const writer=createTraceMapReports({out:expected,discovery,engineSha:'1'.repeat(40),elapsedMs:()=>0});
  writer.append(candidate,raw);writer.finish({});
  for (const name of ['rapor.html','zincirler.json']) assert.deepEqual(readFileSync(join(out,name)),readFileSync(join(expected,name)));
  const cli=spawnSync(process.execPath,['scripts/trace-map.mjs','index','query','--index',out,'--symbol','SecretSignature(int)'],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).matches.length,1);
  for (const args of [['--symbol','x','--table','x'],['--file','Code.cs','--line','1e2'],['--context','Db','--symbol','x']]) {
    const bad=spawnSync(process.execPath,['scripts/trace-map.mjs','index','query','--index',out,...args],{encoding:'utf8'});
    assert.equal(bad.status,1); assert.match(bad.stderr,/TRACE_INDEX_ARGUMENTS_INVALID/);
  }
});
