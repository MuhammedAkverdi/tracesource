import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve('../orchestrator');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
function log(name) {
  const path = resolve(root, 'conf-map-cov10-' + name + '.log'), bytes = readFileSync(path);
  return { path:'../orchestrator/conf-map-cov10-'+name+'.log', sha256:digest(path), text:bytes.toString(bytes[0] === 0xff ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '') };
}
function tests(name, allowIncomplete = false) {
  const {path,sha256,text} = log(name), result = {path,sha256};
  result.complete = /^# tests \d+\r?$/m.test(text);
  if (!result.complete && allowIncomplete) {
    result.observedPass = [...text.matchAll(/^ok \d+ - /gm)].length;
    result.failures = [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map(m=>m[1].trim());
    result.observedFail = result.failures.length;
    result.exitCode = null;
    return result;
  }
  for (const key of ['tests','pass','fail','cancelled','skipped','todo']) {
    const match = new RegExp('^# ' + key + ' (\\d+)$', 'm').exec(text.replaceAll('\r', ''));
    if (!match) throw Error('INCOMPLETE_TEST_LOG:' + name);
    result[key] = Number(match[1]);
  }
  result.failures = [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map(m=>m[1].trim());
  return result;
}
function traps(name) {
  const {path,sha256,text} = log(name);
  const match = /^TRAPS (\d+)\/(\d+) PASS, HIGH_WRONG (\d+)/m.exec(text);
  if (!match) throw Error('INCOMPLETE_TRAP_LOG:' + name);
  return {path,sha256,pass:Number(match[1]),total:Number(match[2]),highWrong:Number(match[3])};
}
function twin(name) {
  const before = resolve(root, 'conf-map-cov10-'+name+'-before'), after = resolve(root, 'conf-map-cov10-'+name+'-final2');
  const first = read(before+'/summary.json'), last = read(after+'/summary.json');
  const result = { total:first.total, exactDiffCases:0, confidenceChanges:0, confidenceDowngrades:0,
    beforeCounts:{}, afterCounts:{}, beforeSummarySha256:digest(before+'/summary.json'), afterSummarySha256:digest(after+'/summary.json'),
    before:{high:first.highConfidence,data:first.dataHighConfidence,wrongConfirmed:first.wrongConfirmed},
    after:{high:last.highConfidence,data:last.dataHighConfidence,wrongConfirmed:last.wrongConfirmed} };
  for (const c of first.cases) {
    const a=read(before+'/'+c.file),b=read(after+'/'+c.file);
    if (JSON.stringify(a)!==JSON.stringify(b)) result.exactDiffCases++;
    if(a.links.length!==b.links.length)throw Error('TWIN_LINK_COUNT_CHANGED');
    for(let i=0;i<a.links.length;i++) {
      if(a.links[i].confidence!==b.links[i].confidence)result.confidenceChanges++;
      if(b.links[i].confidence<a.links[i].confidence)result.confidenceDowngrades++;
    }
    for(const [data,counts] of [[a,result.beforeCounts],[b,result.afterCounts]])
      for(const kind of new Set(data.links.map(l=>l.kind)))
        if(data.links.filter(l=>l.kind===kind).every(l=>l.confidence>=.9))counts[kind]=(counts[kind]||0)+1;
  }
  return result;
}
const before=read('.trace/conf-map-cov10/probe-final/before.json'), after=read('.trace/conf-map-cov10/probe-final/after.json');
const samples=[], observed={comparedLinks:0,upgradedLinks:0,downgradedLinks:0};
const key = l => [l.kind,l.file,l.line,l.symbol].join('|');
for(let i=0;i<before.length;i++)for(const c of after[i].cases) {
  const prior=before[i].cases.find(x=>x.id===c.id);
  for(const l of c.links) {
    const p=prior.links.find(x=>key(x)===key(l));if(!p)continue;
    observed.comparedLinks++;if(l.confidence>p.confidence)observed.upgradedLinks++;if(l.confidence<p.confidence)observed.downgradedLinks++;
  }
  if(c.id.startsWith('cov10-sample-'))samples.push({set:after[i].set,id:c.id,before:prior.links,after:c.links});
}
const blobs=Object.fromEntries(['packages/csharp-dotnet-adapter/src/ConfidenceSemantics.cs','packages/multi-repo-workspace/src/confidence-backend.js',
  'tests/conf-map-cov10.test.mjs','tests/conf-map-data-dev4.test.mjs','scripts/conf-map-cov10-probe.mjs','scripts/conf-map-cov10-verify.mjs'].map(path=>
  [path,execFileSync('git',['hash-object',path],{encoding:'utf8',windowsHide:true}).trim()]));
const result = {base:'def91ae9ba83e10f5c1f53f70ac465aeb2671ef4',blobs,
  focused:tests('focused-final'),packageClosureFocused:tests('focused-complete'),regression:tests('regression', true),
  resumeFocused:tests('resume-focused'),resumeR9Negative:tests('resume-r9'),
  baselineReproductions:[tests('cont5-baseline'),tests('cov2e-baseline'),tests('data4-closed-baseline'),tests('data4-baseline')],
  candidateFailureReproduction:tests('cont5-candidate'),
  revisedR9Negative:tests('data4-two-di-corrected'),
  traps:[traps('traps-di-final2'),traps('traps-semantic-final2'),traps('traps-generic-final2')],
  main:twin('main'),bank:twin('bank'),observed,samples,
  limitations:['Static estimates only; confirmed=0.','No GT, blind sets, scoring code, network or manual dotnet commands.',
    'Single broad cohort has no closing summary or native exit: counts are partial observations, not a completed gate. It overlapped source gate tightening and predates the R9 negative fixture correction. Final focused, trap and twin checks followed the last production edit. This is not Canonical Full.',
    'Full measurement, independent audit and OWNER acceptance remain with leader.']};
const baselineFailures = new Set(result.baselineReproductions.flatMap(r=>r.failures));
result.revisedExpectation = 'generic evidence remains fail-closed: two DI implementations';
result.unexplainedRegressionFailures = result.regression.failures.filter(name=>!baselineFailures.has(name) && name!==result.revisedExpectation);
result.regression.baselineFailureCount = result.regression.failures.filter(name=>baselineFailures.has(name)).length;
result.regression.revisedExpectationFailureCount = result.regression.failures.filter(name=>name===result.revisedExpectation).length;
result.verdict = 'IMPLEMENTED_AUDIT_PENDING';
if (samples.length!==7 || samples.some(s=>!s.before.length || !s.after.length)) throw Error('COV10_SAMPLES_MISSING');
if (result.bank.afterCounts.HANDLER!==23 || ['ENDPOINT','WEB_ACTION','REFIT','API_ACTION','SERVICE','REPOSITORY','DBSET','ENTITY_CONFIG','TABLE'].some(k=>result.bank.afterCounts[k]!==16)) throw Error('COV10_BANK_RING_REDUCED');
if (result.resumeFocused.fail || result.resumeFocused.cancelled || result.resumeR9Negative.fail || result.resumeR9Negative.cancelled ||
    result.packageClosureFocused.fail || result.packageClosureFocused.cancelled || result.revisedR9Negative.fail ||
    result.traps.some(t=>t.highWrong || t.pass!==t.total) || result.main.exactDiffCases || result.bank.exactDiffCases || observed.downgradedLinks ||
    result.main.after.wrongConfirmed || result.bank.after.wrongConfirmed || result.unexplainedRegressionFailures.length) throw Error('COV10_GATE_FAILED');
mkdirSync('docs/evidence',{recursive:true});
writeFileSync('docs/evidence/conf-map-cov10-verification.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({focused:result.resumeFocused.tests,resumeR9:result.resumeR9Negative.tests,regressionComplete:result.regression.complete,
  regressionObservedPass:result.regression.observedPass,regressionObservedFail:result.regression.observedFail,
  traps:result.traps.map(t=>[t.pass,t.total,t.highWrong]),mainDiff:result.main.exactDiffCases,bankDiff:result.bank.exactDiffCases,observed}));
