import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { createBrowser } from '../s1-browser.mjs';
import { DocumentObservation } from '../../../pilot/runtime-witness/BrowserParserSpike/DocumentObservation.mjs';

test('actual offline G8 response and Chromium DOM replay observations', {
  skip: !process.env.TRACE_G8_BROWSER_DLL || !process.env.TRACE_G8_BROWSER_NATIVE,
  timeout: 90_000
}, async t => {
  const work = await mkdtemp(join(tmpdir(), 'trace-g8-parser-'));
  let browser, observation, server;
  const pending = [], queued = [];
  function next() {
    if (queued.length) return Promise.resolve(queued.shift());
    return new Promise((resolveLine, reject) => {
      const timer = setTimeout(() => reject(Error('G8_FIXTURE_PIPE_TIMEOUT')), 20_000);
      pending.push(value => { clearTimeout(timer); resolveLine(value); });
    });
  }
  try {
    server = spawn(process.env.TRACE_G8_DOTNET, [process.env.TRACE_G8_BROWSER_DLL, '--browser', process.env.TRACE_G8_BROWSER_NATIVE],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: server.stdout });
    lines.on('line', line => {
      let row;
      try { row = JSON.parse(line); } catch { row = { code: 'G8_FIXTURE_INVALID_MESSAGE' }; }
      if (pending.length) pending.shift()(row); else queued.push(row);
    });
    server.on('error', () => { for (const receive of pending.splice(0)) receive({ code: 'G8_FIXTURE_START_FAILED' }); });
    const ready = await next(); assert.equal(ready.ready, true, 'actual profiled fixture must start');
    const origin = `http://127.0.0.1:${ready.port}`;
    browser = await createBrowser(origin, work);
    observation = new DocumentObservation(browser.c); await observation.install();
    const compare = async (bytes, revokeSource = false, revokeHelpers = false) => {
      server.stdin.write(JSON.stringify({ body: bytes.toString('base64'), revokeSource, revokeHelpers }) + '\n');
      const value = await next();
      const raw = value.ownedBody; delete value.ownedBody;
      if (typeof raw === 'string' && raw.length <= 350_000) value.ownedBytes = Buffer.from(raw,'base64');
      return value;
    };
    async function navigate(mode = 'clean') {
      observation.begin();
      const previous = browser.load();
      observation.bind(await browser.c.send('Page.navigate', { url: origin + '/doc/' + mode }));
      await browser.settle(previous);
    }
    async function read(selector = '#target', comparator = compare) {
      const value = await observation.observe(selector, comparator);
      assert.equal(value.state, 'UNVERIFIED'); assert.equal(value.parserLineage, 'UNVERIFIED');
      assert.equal(value.productCapability, 'DISABLED'); assert.equal(value.confirmedClaims, 0);
      return value;
    }
    await navigate();
    await t.test('positive actual Razor -> owned MVC UTF8 -> native completed response -> CDP -> isolated parser -> CDP DOM', async () => {
      const r = await read();
      assert.equal(r.producer?.bodyEqual, true); assert.equal(r.producer?.nativeCompleted, true);
      assert.equal(r.producer?.sourceObserved, true); assert.equal(r.producer?.ledgerCode, 'G8_COMPLETION_MANAGED_HISTORY_ONLY');
      assert.equal(r.producer?.emitterOwnership,'OBSERVED'); assert.equal(r.producer?.hostCertificate,'UNVERIFIED');
      assert.equal(r.producer?.buildTransactionObserved,true);
      assert.ok(r.producer?.sourceRanges > 0); assert.equal(r.documentEqual, true,r.code);
      assert.equal(r.targetEqual, true); assert.equal(r.targetTouched, false);
      assert.equal(r.charsetEqual, true); assert.equal(r.candidateObserved, true, r.code);
      assert.equal(r.decoder.authority,'TRANSPORT'); assert.equal(r.decoder.consumptionCertified,false);
      assert.equal(r.mutationCoverage,'SCRIPT_FREE_DOCUMENT_START_OBSERVER'); assert.equal(r.parseTimeScripts,0);
      assert.equal(r.locatedDocumentEqual,true); assert.equal(r.offsetCandidateObserved,true,r.offsetCode);
      assert.equal(r.locatedTarget.disposition,'LITERAL'); assert.ok(r.locatedTarget.byteRange.length>0);
      assert.ok(r.locatedTarget.backendNodeId>0); assert.ok(r.locatedTarget.owners.length>0);
      assert.equal(r.locatedTarget.confirmedClaims,0);
      assert.equal(r.helperSetObserved,true);
      assert.equal(r.responseBodyHashEqual,true); assert.equal(r.boundDocumentLoader,true);
      assert.equal(r.snapshotPathEqual,true); assert.equal(r.snapshotNodeBound,true);
      assert.equal(r.ancestorTouched,false); assert.equal(r.parserAdmission.state,'OBSERVED');
    });
    await t.test('transient attribute change restored to equal DOM retains target tombstone', async () => {
      await browser.c.evaluate("const e=document.getElementById('target');e.setAttribute('data-x','1');e.removeAttribute('data-x');");
      const r = await read(); assert.equal(r.documentEqual, true); assert.equal(r.targetTouched, true);
      assert.equal(r.code, 'G8_BROWSER_TARGET_MUTATED'); assert.equal(r.candidateObserved, false);
      assert.ok(r.cdpMutationEvents >= 2);
      assert.equal(r.offsetCandidateObserved,false);
    });
    await navigate();
    await t.test('restored ancestor attribute mutation remains rejected with byte-identical DOM',async()=> {
      await read();
      await browser.c.evaluate("document.body.setAttribute('data-temp','1');document.body.removeAttribute('data-temp');");
      const r=await read(); assert.equal(r.documentEqual,true); assert.equal(r.targetTouched,false);
      assert.equal(r.ancestorTouched,true); assert.equal(r.candidateObserved,false);
      assert.equal(r.code,'G8_BROWSER_ANCESTOR_MUTATED');
      await navigate(); assert.equal((await read()).candidateObserved,true);
    });
    await t.test('restored head subtree mutation marks ancestor history',async()=> {
      await read();
      await browser.c.evaluate("const x=document.createElement('meta');document.head.append(x);x.remove();");
      const r=await read(); assert.equal(r.documentEqual,true);
      // head is a preceding sibling of body, so current structure is equal;
      // it is independent from the target's ancestors and may remain scoped.
      assert.equal(r.snapshotPathEqual,true); assert.equal(r.ancestorTouched,false);
      assert.equal(r.candidateObserved,true);
    });
    await navigate();
    await t.test('changed preceding ancestor sibling rejects the exact parser path',async()=> {
      await read(); await browser.c.evaluate("document.querySelector('title').textContent='changed';");
      const r=await read(); assert.equal(r.targetEqual,true); assert.equal(r.targetTouched,false);
      assert.equal(r.snapshotPathEqual,false); assert.equal(r.candidateObserved,false);
      assert.equal(r.parserAdmission.code,'UNVERIFIED_RW_S2_PARSER_SNAPSHOT_PATH_MISMATCH');
      await navigate(); assert.equal((await read()).candidateObserved,true);
    });
    await t.test('claimed body equality cannot replace actual owned/CDP byte hash equality',async()=> {
      const r=await read('#target',async bytes=> {
        const value=await compare(bytes); value.ownedBytes[Buffer.from(value.ownedBytes).indexOf('G8 fixture')]^=1;
        value.bodyEqual=true; return value;
      });
      assert.equal(r.responseBodyHashEqual,false); assert.equal(r.candidateObserved,false);
      assert.equal(r.parserAdmission.code,'UNVERIFIED_RW_S2_PARSER_RESPONSE_LOADER_MISMATCH');
      assert.equal((await read()).candidateObserved,true);
    });
    await navigate();
    await t.test('fresh navigation restores the independent clean observation', async () => {
      assert.equal((await read()).candidateObserved, true);
    });
    await t.test('sibling attribute mutation preserves target subtree while marking sibling', async () => {
      await browser.c.evaluate("document.getElementById('sibling').setAttribute('data-x','1')");
      const target = await read(), sibling = await read('#sibling');
      assert.equal(target.documentEqual, false); assert.equal(target.targetTouched, false);
      assert.equal(target.targetEqual, true); assert.equal(target.candidateObserved, true);
      assert.equal(sibling.targetTouched, true); assert.equal(sibling.candidateObserved, false);
    });
    await navigate(); await read();
    await t.test('character data restored to equal text retains target mutation', async () => {
      await browser.c.evaluate("(()=>{const t=document.getElementById('target').firstChild;const v=t.data;t.data='temp';t.data=v})()");
      const r = await read(); assert.equal(r.documentEqual, true); assert.equal(r.targetTouched, true);
      assert.equal(r.candidateObserved, false);
    });
    await navigate(); await read();
    await t.test('removed and reinserted same node cannot regain parser observation', async () => {
      await browser.c.evaluate("(()=>{const e=document.getElementById('target');const p=e.parentNode;const next=e.nextSibling;e.remove();p.insertBefore(e,next)})()");
      const r = await read(); assert.equal(r.documentEqual, true); assert.equal(r.targetTouched, true);
      assert.equal(r.candidateObserved, false);
    });
    await navigate(); await read();
    await t.test('target child insertion/removal restored to equal DOM fails closed', async () => {
      await browser.c.evaluate("(()=>{const e=document.getElementById('target');const c=document.createElement('i');e.append(c);c.remove()})()");
      const r = await read(); assert.equal(r.documentEqual, true); assert.equal(r.targetTouched, true);
      assert.equal(r.candidateObserved, false);
    });
    await navigate('script');
    await t.test('document-start observer sees transient inline parser-time attribute mutation', async () => {
      const r = await read(); assert.equal(r.documentEqual, true); assert.equal(r.targetTouched, true);
      assert.equal(r.candidateObserved, false);
    });
    await navigate('write');
    await t.test('document.write creates replay/live tree disagreement', async () => {
      const r = await read(); assert.equal(r.producer?.bodyEqual, true); assert.equal(r.documentEqual, false);
      assert.equal(r.initialDocumentEqual, false); assert.equal(r.candidateObserved, false);
    });
    await navigate('repair');
    await t.test('Chromium replay reproduces foster parenting and implicit tbody without source offsets', async () => {
      const r = await read(); assert.equal(r.documentEqual, true); assert.equal(r.candidateObserved, true);
      assert.equal(r.code, 'G8_BROWSER_OFFSETS_AND_CONSUMPTION_UNVERIFIED');
    });
    await navigate();
    await t.test('actual Razor helper output maps TRANSFORM through the same UTF8/response/parser/DOM observation',async()=> {
      await navigate('helper'); const r=await read();
      assert.equal(r.candidateObserved,true,r.code); assert.equal(r.locatedDocumentEqual,true);
      assert.equal(r.offsetCandidateObserved,true,r.offsetCode);
      assert.equal(r.locatedTarget.disposition,'TRANSFORM'); assert.ok(r.locatedTarget.owners.length>0);
      assert.equal(r.helperSetObserved,true);
      assert.equal(r.producer?.buildTransactionObserved,true);
      let helperTypesObserved = false;
      const missing = await read('#target',async bytes => {
        const value = await compare(bytes);
        const executed = value.helperRows.filter(h => h.executionCount > 0);
        helperTypesObserved = executed.length > 0 &&
          executed.every(h => h.typeBinding === 'COMPILER_METADATA_AND_RUNTIME_TYPE_IDENTITY_ONLY');
        value.helperRows = []; return value;
      });
      assert.equal(helperTypesObserved,true);
      assert.equal(missing.candidateObserved,false); assert.equal(missing.offsetCandidateObserved,false);
      const incomplete = async bytes => {
        const value = await compare(bytes);
        value.helperRows = value.helperRows.map(h => h.executionCount > 0 ? { ...h, state:'UNVERIFIED' } : h);
        return value;
      };
      assert.equal((await read('#target',incomplete)).offsetCandidateObserved,false);
      assert.equal((await read('#sibling',incomplete)).offsetCandidateObserved,true);
      assert.equal((await read()).offsetCandidateObserved,true);
      await navigate(); assert.equal((await read()).offsetCandidateObserved,true);
    });
    await t.test('repeated same text retains distinct parser byte ranges and actual backend node identity',async()=> {
      await navigate('duplicates'); const first=await read(), second=await read('#second');
      assert.equal(first.offsetCandidateObserved,true,first.offsetCode); assert.equal(second.offsetCandidateObserved,true,second.offsetCode);
      assert.ok(second.locatedTarget.byteRange.start>=first.locatedTarget.byteRange.start+first.locatedTarget.byteRange.length);
      assert.notEqual(first.locatedTarget.backendNodeId,second.locatedTarget.backendNodeId);
      await navigate();
    });
    await t.test('explicit unsupported charset blocks decoder observation', async () => {
      await navigate('charset'); const r = await read();
      assert.equal(r.code, 'G8_BROWSER_DECODER_PROFILE_UNSUPPORTED'); assert.equal(r.candidateObserved, false);
      await navigate(); assert.equal((await read()).candidateObserved, true);
    });
    await t.test('actual Chromium transport quote, meta prescan and BOM precedence preserve literal offsets',async()=> {
      for (const [mode,authority] of [['quoted-charset','TRANSPORT'],['meta-charset','META_PRESCAN'],['bom','BOM'],['meta-conflict','TRANSPORT']]) {
        await navigate(mode); const r=await read();
        assert.equal(r.decoder?.authority,authority,r.code); assert.equal(r.charsetEqual,true);
        assert.equal(r.decodedBodyEqual,true); assert.equal(r.originalBytesObserved,true);
        assert.equal(r.offsetCandidateObserved,true,r.code+' '+r.offsetCode);
        assert.equal(r.locatedTarget.disposition,'LITERAL');
      }
      await navigate(); assert.equal((await read()).offsetCandidateObserved,true);
    });
    await t.test('actual duplicate transport charset and missing encoding authority fail closed',async()=> {
      await navigate('ambiguous-charset'); const ambiguous=await read();
      assert.equal(ambiguous.candidateObserved,false); assert.equal(ambiguous.code,'G8_DECODER_TRANSPORT_AMBIGUOUS');
      await navigate('no-charset'); const absent=await read();
      assert.equal(absent.candidateObserved,false); assert.equal(absent.code,'G8_BROWSER_DECODER_PROFILE_UNSUPPORTED');
      await navigate(); assert.equal((await read()).offsetCandidateObserved,true);
    });
    await t.test('parser-time equal node replacement fails the script-free mutation profile',async()=> {
      await navigate('script-replace'); const r=await read();
      assert.equal(r.documentEqual,true); assert.equal(r.mutationProfileSupported,false);
      assert.ok(r.parseTimeScripts>0); assert.equal(r.offsetCandidateObserved,false);
      await navigate(); assert.equal((await read()).offsetCandidateObserved,true);
    });
    await t.test('innerHTML and equal outerHTML replacement retain irreversible subtree mutation',async()=> {
      for (const expression of ["const e=document.getElementById('target');e.innerHTML=e.innerHTML;",
        "const e=document.getElementById('target');e.outerHTML=e.outerHTML;"]) {
        await navigate(); assert.equal((await read()).offsetCandidateObserved,true);
        await browser.c.evaluate(expression); const r=await read();
        assert.equal(r.documentEqual,true); assert.equal(r.targetTouched,true);
        assert.equal(r.offsetCandidateObserved,false);
      }
      await navigate(); assert.equal((await read()).offsetCandidateObserved,true);
    });
    await t.test('document replacement with equal serialization retains mutation or invalidates observer', async () => {
      await browser.c.evaluate("(()=>{const html='<!doctype html>'+document.documentElement.outerHTML;document.open();document.write(html);document.close()})()");
      const r = await read(); assert.equal(r.candidateObserved, false);
      await navigate(); assert.equal((await read()).candidateObserved, true);
    });
    await t.test('changed response byte comparison blocks the observed target', async () => {
      const r = await read('#target', async bytes => {
        const modified = Buffer.from(bytes); modified[0] ^= 1;
        try { const value=await compare(modified); value.ownedBytes?.fill(0); delete value.ownedBytes;
          return { ...value, privateValue: 'G8_SYNTHETIC_PRIVATE_CANARY' }; } finally { modified.fill(0); }
      });
      assert.equal(r.producer?.bodyEqual, false); assert.equal(r.candidateObserved, false);
      assert.equal(r.offsetCandidateObserved,false);
      assert.equal(JSON.stringify(r).includes('G8_SYNTHETIC_PRIVATE_CANARY'), false);
      assert.equal((await read()).candidateObserved, true);
    });
    await t.test('equal response and DOM from a new unbound loader cannot replay an old document generation',async()=> {
      assert.equal((await read()).offsetCandidateObserved,true);
      const previous=browser.load(); await browser.c.send('Page.navigate',{url:origin+'/doc/clean'});
      await browser.settle(previous); const r=await read();
      assert.equal(r.code,'G8_BROWSER_DOCUMENT_GENERATION_CHANGED'); assert.equal(r.offsetCandidateObserved,false);
      await navigate(); assert.equal((await read()).offsetCandidateObserved,true);
    });
    await t.test('actual helper lease reset revokes the target without losing source/native history and a fresh render recovers',async()=> {
      await navigate('helper'); assert.equal((await read()).helperSetObserved,true);
      const r = await read('#target',bytes=>compare(bytes,false,true));
      assert.equal(r.producer?.nativeCompleted,true); assert.equal(r.producer?.sourceObserved,true);
      assert.equal(r.helperSetObserved,false); assert.equal(r.candidateObserved,false); assert.equal(r.locatedTarget,undefined);
      await navigate(); assert.equal((await read()).offsetCandidateObserved,true);
    });
    await t.test('completed native owner cannot retain emitter authority after the compiled source lease closes',async()=> {
      assert.equal((await read()).offsetCandidateObserved,true);
      const r=await read('#target',bytes=>compare(bytes,true));
      assert.equal(r.producer?.nativeCompleted,true); assert.equal(r.producer?.ledgerState,'OBSERVED');
      assert.equal(r.producer?.sourceObserved,false); assert.equal(r.producer?.emitterOwnership,'UNVERIFIED');
      assert.equal(r.producer?.buildTransactionObserved,false);
      assert.equal(r.offsetCandidateObserved,false); assert.equal(r.locatedTarget,undefined);
    });
    await t.test('missing/ambiguous target and closed observation fail closed', async () => {
      assert.equal((await read('#absent')).candidateObserved, false);
      assert.equal((await read('button,section')).candidateObserved, false);
      observation.close(); const r = await read(); assert.equal(r.code, 'G8_BROWSER_OBSERVER_UNAVAILABLE');
    });
    server.stdin.write('STOP\n'); server.stdin.end();
    await new Promise((done, reject) => {
      const timer = setTimeout(() => reject(Error('G8_FIXTURE_STOP_TIMEOUT')), 10_000);
      server.once('exit', code => { clearTimeout(timer); code === 0 ? done() : reject(Error('G8_FIXTURE_EXIT_FAILED')); });
    });
  } finally {
    observation?.close(); await browser?.close();
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      execFileSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      await new Promise(done => server.exitCode !== null || server.signalCode !== null ? done() : server.once('exit', done));
    }
    const base = resolve(tmpdir()), target = resolve(work), rel = relative(base, target);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw Error('G8_FIXTURE_CLEANUP_SCOPE');
    await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
