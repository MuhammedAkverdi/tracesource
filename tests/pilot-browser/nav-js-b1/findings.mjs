import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

// Reproduce only the established finding classes using the current production
// closure. Preserve interrupted-session collectors and receipts unchanged.
async function loadPrefix(file, marker, exports) {
  const text = readFileSync(file, 'utf8');
  const offset = text.indexOf(marker);
  if (offset < 0) throw Error('AUDIT_SCAFFOLD_MARKER_MISSING');
  return import('data:text/javascript;base64,' + Buffer.from(text.slice(0, offset) + '\nexport {' + exports + '};').toString('base64'));
}
const click = await loadPrefix('tests/pilot-browser/nav-js-b1/closure.mjs', "run('P01 baseline'", 'run,rows');
click.run('P resumed click baseline', true);
for (const [label, value] of [['string','1'],['boxed',new Number(1)],['boolean',true],['fraction',0.5]])
  click.run('N collection length '+label, false, null, {before:({Collection})=>Object.defineProperty(Collection.prototype,'length',{get:()=>value})});
const select = await loadPrefix('tests/pilot-browser/nav-js-b1/select.mjs', "check('P select primitive baseline'", 'check,rows');
select.check('P resumed select baseline', true);
for (const [label, value] of [['undefined',undefined],['null',null],['number',0],['string','false'],['object',{}]])
  select.check('N selected boolean '+label, false, {selected:()=>value});
for (const [label,index] of [['undefined',()=>undefined],['null',()=>null],['string',n=>String(n)],['fraction',n=>n+0.5]])
  select.check('N selectedIndex '+label, false, {index});
for (const [label,value] of [['undefined',undefined],['null',null],['number',1],['object',{}]])
  select.check('N value '+label, false, {value:()=>value});
const rows = [...click.rows.map(r=>({...r,eventType:'click'})), ...select.rows.map(r=>({...r,eventType:'change'}))];
const source = readFileSync('pilot/browser/src/TraceBrowser/Trace/event-registry.js');
const result = {layer:'RESUMED_PRODUCTION_CLOSURE_FINDINGS',sourceSha256:createHash('sha256').update(source).digest('hex'),
  tests:rows.length, passed:rows.filter(r=>r.passed).length, failed:rows.filter(r=>!r.passed).length,
  entryCounterexamples:rows.filter(r=>r.expectedEntry===false&&r.actualEntry).length,rows};
writeFileSync('.trace/nav-js-fix/findings-witness.json', JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({...result,rows:undefined}));
process.exitCode = result.failed ? 1 : 0;
