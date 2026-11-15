// Offline packaged scan -> actual Pilot -> trusted WebView2 clicks -> production panel.
// Uses real bank-twin-v3 source controls, served in a local DOM harness; no bank host build.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, openSync, closeSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import { sourceFingerprint, countsOnlySummary } from '../../pilot/runtime/trace-map-source.mjs';
import { createLocalWorktreeSnapshot, loadLocalWorkspaceConfig } from '../../packages/multi-repo-workspace/src/index.js';

const packageDir = resolve(process.argv[2] || '.trace/bank-pack-9/extracted');
const output = resolve(process.argv[3] || '.trace/bank-pack-9/e2e');
const inputRepo = resolve(process.argv[4] || 'tests/bank-twin-v3');
const originalFingerprint = sourceFingerprint(inputRepo);
mkdirSync(output, { recursive: true });
const base = mkdtempSync(join(tmpdir(), 'trace-bank5-e2e-'));
const repo = join(base, 'repo'), local = join(base, 'local'), ws = join(base, 'workspace');
mkdirSync(repo); mkdirSync(ws);
for (const name of ['src', ...(process.argv[4] ? [] : ['src-external']), 'lib']) cpSync(join(inputRepo,name), join(repo,name), { recursive: true });
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding:'utf8', windowsHide:true, stdio:'pipe' }).trim();
git('init','-q'); git('config','user.name','TRACE Synthetic'); git('config','user.email','trace@example.invalid'); git('add','.'); git('commit','-q','-m','synthetic source fixture');
const beforeSource = sourceFingerprint(repo);
const env = { ...process.env, LOCALAPPDATA: local };
const scanLog = openSync(join(output,'scan.log'),'w');
try {
  execFileSync(process.env.ComSpec || 'cmd.exe', ['/d','/s','/c', '""' + join(packageDir,'RUN_TRACE_MAP.cmd') + '" "' + repo + '""'], { windowsVerbatimArguments:true, env, windowsHide:true, stdio:['ignore',scanLog,scanLog], timeout:180000 });
} finally { closeSync(scanLog); }
const pointer = join(local,'TRACE','trace-map','current.json');
const scan = JSON.parse(readFileSync(pointer,'utf8'));
const summaryRows = readFileSync(join(scan.out,'TRACE-MAP-OZET.txt'),'utf8').trim().split(/\r?\n/u);
if (!summaryRows.every(row => /^[A-Z][A-Za-z0-9_]*=\d+(?:\.\d+)?$/u.test(row))) throw new Error('TRACE_MAP_SUMMARY_NOT_COUNTS_ONLY');
const records = JSON.parse(readFileSync(join(scan.out,'zincirler.json'),'utf8')).cases;
const plan = [];
const actionCapped = c => c.links.some(l=>l.kind==='ACTION' && l.reasons.some(r=>['TAG_HELPER_OUTPUT_MAY_REWRITE','TAG_HELPER_ACTION_ATTRIBUTE_BOUND','ANCHOR_TAGHELPER_UNVERIFIED','FORM_SUBMIT_TAGHELPER_UNVERIFIED'].includes(r)));
const priority = c => (c.selector === '#dash-link-account-1' ? 100 : 0) + (actionCapped(c) ? 10 : 0);
const ordered = [...records].sort((a,b)=>priority(b)-priority(a));
for (const c of ordered) {
  if (c.interaction !== 'click' || !/^#[a-z_][\w-]*$/iu.test(c.selector) || !/^\/[a-z\d_/.-]*$/iu.test(c.page || '') || !c.links.some(l => l.kind === 'UI') ||
      records.filter(r => r.page === c.page && r.selector === c.selector && r.interaction === c.interaction).length !== 1) continue;
  const id = c.selector.slice(1), source = readFileSync(join(repo,c.source.file),'utf8');
  const opening = source.match(new RegExp('<(button|a|input)\\b[^>]*\\bid=["\']' + id + '["\'][^>]*>', 'i'));
  if (!opening) continue;
  const item = { page:c.page, selector:c.selector, html:opening[0] + (opening[1].toLowerCase() === 'input' ? '' : 'TRACE</' + opening[1] + '>') };
  const detail = JSON.parse(readFileSync(join(scan.out,'motor',c.id+'.json'),'utf8'));
  item.refit = detail.links.some(l=>l.kind==='REFIT');
  const endpoint = detail.links.find(l=>l.kind==='ENDPOINT' && l.method && l.route &&
    !l.reasons.some(r=>['ROUTE_UNRESOLVED','ROUTE_CONSTRAINT_UNVERIFIED'].includes(r)) &&
    /^\/(?:[a-z\d_./-]|\{\w+(?::(?:int|long|guid))?\})*$/iu.test(l.route));
  if (endpoint) {
    item.request = {method:endpoint.method,path:endpoint.route.replace(/\{\w+:guid\}/gu,'11111111-1111-1111-1111-111111111111').replace(/\{\w+(?::(?:int|long))?\}/gu,'1')};
  }
  if (!item.request) continue;
  item.mode = opening[1].toLowerCase() === 'a' && item.request.method === 'GET' ? 'anchor' :
    c.links.some(l=>l.reasons.some(r=>r.includes('FORM_SUBMIT'))) && ['GET','POST'].includes(item.request.method) ? 'form' : 'fetch';
  plan.push(item);
}
const candidates = plan.splice(0);
if(process.env.TRACE_CONFIDENCE_REQUIRE_FORM === '1') {
  for(const selector of ['#btn-submit-tx-search','#btn-confirm-transfer-submit']) {
    const candidate=candidates.find(p=>p.selector===selector && p.mode==='form');
    if(!candidate)throw new Error('TRACE_FORM_TARGET_UNAVAILABLE');
    plan.push(candidate);
  }
}
for (const mode of ['anchor','form','fetch']) {
  if(plan.length>=3)break;
  const candidate=candidates.find(p=>p.mode === mode && !plan.includes(p)); if (candidate) plan.push(candidate);
}
for (const candidate of candidates) {
  if (plan.length >= 3) break;
  if (!plan.includes(candidate)) plan.push(candidate);
}
if (plan.length < 3) throw new Error('TRACE_MAP_THREE_CONTROLS_UNAVAILABLE');
if (!plan.some(p=>p.mode === 'anchor') || !plan.some(p=>p.mode === 'form')) throw new Error('TRACE_MAP_NATIVE_REQUEST_CONTROLS_UNAVAILABLE');
const planFile = join(base,'click-plan.json'); writeFileSync(planFile, JSON.stringify(plan));
const configPath = join(ws,'trace-pilot.workspace.json');
writeFileSync(configPath,JSON.stringify({version:1,repositories:[{repoId:'bank',role:'api',root:repo,expectedCommit:git('rev-parse','HEAD'),languages:['csharp']}],contracts:[]}));
const snapshot = createLocalWorktreeSnapshot(loadLocalWorkspaceConfig(configPath),join(ws,'local-worktree-snapshot.json'));
const evidencePath = join(ws,'pilot-evidence.json');
writeFileSync(evidencePath,JSON.stringify({ schemaVersion:'trace.real-bank-pilot/1',state:'READY',bridge:{bindings:[],contracts:[],interactionGraphs:[]},workspace:{authority:{snapshotSha256:snapshot.snapshotSha256},children:[]} }));
const portServer = net.createServer(); portServer.listen(0,'127.0.0.1'); await once(portServer,'listening');
const port = portServer.address().port; await new Promise(ok => portServer.close(ok));
const token = randomBytes(32).toString('hex');
const log = openSync(join(output,'pilot.log'),'w');
const pilot = spawn(process.execPath,[join(packageDir,'pilot/runtime/pilot-server.mjs')],{env:{...env,TRACE_MAP_CURRENT:pointer,TRACE_PILOT_EVIDENCE_PATH:evidencePath,TRACE_ACCESS_TOKEN:token,TRACE_PORT:String(port)},windowsHide:true,stdio:['ignore',log,log]});
closeSync(log);
try {
  const origin = 'http://127.0.0.1:' + port;
  let ready = false;
  for (let i=0;i<200;i++) {
    if (pilot.exitCode !== null) break;
    try { ready = (await fetch(origin+'/__trace/ready',{headers:{'x-trace-token':token}})).status === 200; } catch { /* Startup. */ }
    if (ready) break;
    await new Promise(ok=>setTimeout(ok,100));
  }
  if (!ready) throw new Error('PILOT_STARTUP_FAILED');
  const browserLog = openSync(join(output,'browser.log'),'w');
  try {
    const child = spawn(join(packageDir,'pilot/browser/TRACE_BROWSER.exe'),['--self-test'],{env:{...env,TRACE_CONFIDENCE_E2E_PLAN:planFile,TRACE_CONFIDENCE_E2E_PILOT:origin,TRACE_CONFIDENCE_E2E_TOKEN:token},windowsHide:true,stdio:['ignore',browserLog,browserLog]});
    const deadline = setTimeout(()=>child.kill(),90000);
    const [exit] = await once(child,'exit'); clearTimeout(deadline);
    if (exit !== 0) throw new Error('BROWSER_E2E_FAILED');
  } finally { closeSync(browserLog); }
  const text = readFileSync(join(output,'browser.log'),'utf8');
  if (!text.includes('CONFIDENCE_E2E_CLICKS=3') || !text.includes('FAILED=0')) throw new Error('BROWSER_E2E_INCOMPLETE');
  const missingPath = '/trace-map/interaction?' + new URLSearchParams({page:plan[0].page,selector:'button[data-trace-map-absent]',event:'click'});
  const demand = await (await fetch(origin+missingPath,{headers:{'x-trace-token':token}})).json();
  if (demand.evidenceClass !== 'STATIC_ESTIMATE' || !demand.reviewRequired || !demand.links.length ||
      JSON.parse(readFileSync(join(scan.out,'browser-cases.json'),'utf8')).cases.length !== 1) throw new Error('TRACE_MAP_ON_DEMAND_FAILED');
  const cached = await (await fetch(origin+missingPath,{headers:{'x-trace-token':token}})).json();
  if (JSON.stringify(cached) !== JSON.stringify(demand)) throw new Error('TRACE_MAP_ON_DEMAND_CACHE_FAILED');
  if (sourceFingerprint(inputRepo) !== originalFingerprint || sourceFingerprint(repo) !== beforeSource || git('status','--porcelain','--untracked-files=all')) throw new Error('TRACE_MAP_CUSTOMER_SOURCE_CHANGED');
  const uiExamples = [...text.matchAll(/^UI_OBSERVATION=(.+)$/gmu)].map(m=>JSON.parse(m[1]));
  const clickChains = [...text.matchAll(/^CLICK_CHAIN=(.+)$/gmu)].map(m=>JSON.parse(m[1]));
  if (clickChains.length !== 3 || Number(text.match(/OBSERVED_REQUEST=(\d+)/u)?.[1]) !== 3) throw new Error('TRACE_MAP_THREE_REQUESTS_REQUIRED');
  const summary=readFileSync(join(packageDir,'results/TRACE-TIKLAMA-OZET.txt'),'utf8');
  if (countsOnlySummary(summary)!==summary || !summary.trim().split('\n').every(row=>/^(?:[A-Z][A-Za-z0-9_]*=\d+|MOTOR_SHA=[a-f0-9]{40})$/u.test(row)) || !summary.includes('TIKLAMA_SAYISI=3\n')) throw new Error('TRACE_CLICK_SUMMARY_INVALID');
  const summaryCounts = Object.fromEntries(summary.trim().split('\n').filter(r=>!r.startsWith('MOTOR_SHA=')).map(row=>{const [key,value]=row.split('=');return [key,Number(value)];}));
  if (summaryCounts.OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION !== clickChains.filter(c=>c.compositionResolved>0).length ||
      summaryCounts.OBSERVED_FORM_SUBMIT_RESOLVES_OWNER !== clickChains.filter(c=>c.formResolved>0).length ||
      summaryCounts.ZINCIR_GE_090 !== clickChains.filter(c=>c.after >= .90).length) throw new Error('TRACE_CLICK_SUMMARY_CHAIN_COUNTS_MISMATCH');
  if (process.env.TRACE_CONFIDENCE_REQUIRE_ACTION === '1' && !clickChains.some(c=>c.resolved>0)) throw new Error('TRACE_ACTION_RESOLUTION_MISSING');
  if (process.env.TRACE_CONFIDENCE_REQUIRE_COMPOSITION === '1' && !clickChains.some(c=>c.compositionResolved>0)) throw new Error('TRACE_COMPOSITION_RESOLUTION_MISSING');
  if (process.env.TRACE_CONFIDENCE_REQUIRE_FORM === '1' && clickChains.slice(0,2).some(c=>c.formResolved<1 || c.formOwnerObserved!==1 || c.formLinks.some(l=>l.after<.95))) throw new Error('TRACE_FORM_OWNER_RESOLUTION_MISSING');
  writeFileSync(join(output,'TRACE-TIKLAMA-OZET.txt'),summary);
  const result = { verdict:'PASS',clicks:3,observedUi:Number(text.match(/OBSERVED_IN_BROWSER=(\d+)/u)?.[1]),observedRequests:Number(text.match(/OBSERVED_REQUEST=(\d+)/u)?.[1]),lowUiRaised:Number(text.match(/LOW_UI_RAISED=(\d+)/u)?.[1]),uiExamples,onDemand:'PASS',sourceReadOnly:'PASS',summaryCountsOnly:'PASS',source:'source controls in loopback DOM harness with native Document/fetch requests; host not built',wrongConfirmed:0,scanCases:records.length,checks:Number(text.match(/PASSED=(\d+)/u)?.[1]),engineCommit:JSON.parse(readFileSync(join(packageDir,'trace-map/manifest.json'),'utf8')).engineCommit };
  Object.assign(result,{clickChains,controls:plan.map(p=>({page:p.page,selector:p.selector,mode:p.mode,method:p.request.method,refit:p.refit})),requestModes:plan.map(p=>p.mode),chainsGe090:clickChains.filter(c=>c.after >= .90).length,
    compositionResolvedClicks:clickChains.filter(c=>c.compositionResolved>0).length,formResolvedClicks:clickChains.filter(c=>c.formResolved>0).length,
    chainsGe090BeforeForm:clickChains.filter(c=>c.beforeFormObservation>=.90).length,summaryRows:summary.trim().split('\n').length});
  writeFileSync(join(output,'result.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
} finally {
  if (pilot.exitCode === null) { pilot.kill(); await once(pilot,'exit'); }
}
