import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync, openSync, closeSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { createServer, createConnection } from 'node:net';
import { startRuntimeWitnessBroker } from '../../../pilot/runtime/runtime-witness-session.mjs';
import { launchBankApp } from '../../../pilot/runtime/runtime-witness-launch.mjs';
import { requireS2Capability } from '../../../pilot/runtime/runtime-witness-s2-capabilities.mjs';
import { bankS2TargetPlan } from '../../bank-twin/s2-target-plan.mjs';

const [output, native] = process.argv.slice(2).map(path => resolve(path));
const dotnet = process.env.TRACE_RW_DOTNET_EXE;
const productOnly = process.argv[4] === '--product';
const asyncBootstrapOnly = process.argv[4] === '--async-bootstrap';
const targetPlanOnly = process.argv[4] === '--target-plan';
let productClaims = 0;
let passed = 0;
let stage = 'SETUP';
const check = (value, code) => { assert.ok(value, code); passed++; };
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const run = args => {
  const r = spawnSync(dotnet, args, { windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024 });
  check(r.status === 0, 'LOCAL_TOOL_FAILED'); return r.stdout.trim();
};
const pkg = join(output, 'package'); mkdirSync(pkg, { recursive: true });
const receiverDir = join(pkg, 'receiver'); mkdirSync(receiverDir);
for (const file of ['TraceRuntimeWitnessReceiver.dll', 'TraceRuntimeWitnessReceiver.runtimeconfig.json', 'TraceRuntimeWitnessReceiver.deps.json'])
  copyFileSync(join('pilot/runtime-witness/Receiver/bin/Release/net9.0', file), join(receiverDir, file));
const receiver = join(receiverDir, 'TraceRuntimeWitnessReceiver.dll');
const s1 = join(pkg, 's1.dll'), s2 = join(pkg, 's2.dll'), image = join(pkg, 'native.dll');
copyFileSync('pilot/runtime-witness/Hook/bin/Release/net5.0/TraceRuntimeWitnessHook.dll', s1);
copyFileSync('pilot/runtime-witness/HostingStartup/bin/Release/net9.0/TraceRuntimeWitnessS2Hook.dll', s2);
copyFileSync(native, image);
const fixture = resolve('tests/runtime-witness/s2-launch/bin/Release/net9.0/S2ReceiverLaunchFixture.dll');
const hookMvid = JSON.parse(run([receiver, '--describe', s2])).mvid;
const packagedBootstrap = resolve('pilot/runtime-witness/Bootstrap/bin/Release/net9.0');
mkdirSync(join(pkg, 'bootstrap'));
for (const file of readdirSync(packagedBootstrap).filter(name => /\.(?:dll|pdb|json)$/u.test(name)))
  copyFileSync(join(packagedBootstrap, file), join(pkg, 'bootstrap', file));
const targets = JSON.parse(run([fixture, '--targets']));
const asyncPlan = JSON.parse(run([fixture, '--async-plan']));
run([receiver, '--build-manifest', pkg, s1]);
const manifestPath = join(pkg, 'integrity.json');
const manifest = JSON.parse(readFileSync(manifestPath));
// Owned fixture-only CLR9 selection, deliberately NOT production acceptance.
manifest.runtimeAcceptance = [9]; writeFileSync(manifestPath, JSON.stringify(manifest));
const profile = { protocol: 1, runtime: 9, hook: { file: 's2.dll', sha256: hash(s2), mvid: hookMvid },
  native: { file: 'native.dll', sha256: hash(image) }, targets };
const profilePath = join(pkg, 's2-launch.json'), locatorPath = join(output, 'locator.json');
const persist = p => { writeFileSync(profilePath, typeof p === 'string' ? p : JSON.stringify(p)); return hash(profilePath); };
const broker = (pin, enabled = true) => startRuntimeWitnessBroker({ manifestPath, offlinePin: hash(manifestPath), locatorPath,
  dotnet, ...(enabled ? { s2LaunchProfile: { path: profilePath, offlinePin: pin } } : {}) });
const freePort = async () => { const server = createServer(); await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port; await new Promise(done => server.close(done)); return port; };
const stats = async port => (await fetch(`http://127.0.0.1:${port}/stats`)).json();
async function realBootstrap(mode = 'positive', productMode = 'fetch') {
  stage = 'ACTUAL_BOOTSTRAP_' + mode;
  const bootstrapBuild = resolve('pilot/runtime-witness/Bootstrap/bin/Release/net9.0');
  const inputRoot = join(productOnly ? pkg : output, `bootstrap-${mode}${productOnly ? '-' + productMode : ''}`); mkdirSync(inputRoot);
  for (const file of readdirSync(bootstrapBuild).filter(name => /\.(?:dll|json)$/u.test(name)))
    copyFileSync(join(bootstrapBuild, file), join(inputRoot, file));
  const bootstrap = join(inputRoot, 'TraceRuntimeWitnessS2Bootstrap.dll');
  const selected = JSON.parse(run([fixture, '--bootstrap-recipe', inputRoot, bootstrap]));
  if (mode === 'async-positive') {
    const original = JSON.parse(readFileSync(selected.recipe, 'utf8'));
    const snapshot = join(inputRoot, 'compiler-inputs.json');
    writeFileSync(snapshot, JSON.stringify({ Properties: { AssemblyName: original.Profile.AssemblyName,
      LangVersion: '12.0', DefineConstants: original.Profile.Defines.join(';'), Optimize: 'true',
      AllowUnsafeBlocks: 'false', OutputType: 'Exe' }, Items: {
      Compile: original.Sources.map(s => ({ FullPath: join(original.Root, s.File) })),
      ReferencePath: original.References.map(r => ({ FullPath: r.File })) } }));
    const captured = join(inputRoot, 'captured-recipe.json');
    run([bootstrap, '--capture-recipe', original.Root, snapshot, selected.image, captured]);
    selected.recipe = captured;
  }
  const selectedProfile = { ...profile, targets: [profile.targets[0], ...selected.targets] };
  const admittedAsync = mode === 'async-positive';
  if (admittedAsync) {
    selectedProfile.targets = [profile.targets[0], ...selected.asyncTargets]; selectedProfile.async = selected.async;
    if (targetPlanOnly) {
      // Unloaded module slots exercise high ordinals without running unrelated
      // application methods. They carry no receiving/source authority.
      const padding = Array.from({length: 40}, (_, i) => ({mvid:'00000000-0000-0000-0000-000000000001',token:0x06000001+i}));
      selectedProfile.targets.splice(1, 0, ...padding);
      selectedProfile.async = { builder:selected.async.builder+40, dispatchers:selected.async.dispatchers.map(i=>i+40),
        completion:selected.async.completion+40, kickoffs:selected.async.kickoffs.map(i=>i+40) };
    }
  }
  if (productOnly) selectedProfile.browserBootstrap = { file: relative(pkg, bootstrap).replaceAll('\\', '/'),
    sha256: hash(bootstrap), mvid: JSON.parse(run([receiver, '--describe', bootstrap])).mvid };
  if (mode === 'missing_action') selectedProfile.targets = selectedProfile.targets.slice(0, 2);
  if (mode === 'source_drift') writeFileSync(selected.source, readFileSync(selected.source, 'utf8') + ' ');
  if (mode === 'unknown_input') {
    const input = JSON.parse(readFileSync(selected.recipe)); input.Certified = true;
    writeFileSync(selected.recipe, JSON.stringify(input));
  }
  if (mode === 'duplicate_input') {
    const input = JSON.parse(readFileSync(selected.recipe));
    writeFileSync(selected.recipe, JSON.stringify(input).replace(/^\{/u, '{"Root":' + JSON.stringify(input.Root) + ','));
  }
  if (mode === 'outside_image') {
    const input = JSON.parse(readFileSync(selected.recipe));
    const outside = join(inputRoot, 'outside'); mkdirSync(outside);
    const originalImage = input.Image, originalSymbols = input.Symbols;
    input.Image = join(outside, 'Application.dll'); input.Symbols = join(outside, 'Application.pdb');
    copyFileSync(originalImage, input.Image); copyFileSync(originalSymbols, input.Symbols);
    writeFileSync(selected.recipe, JSON.stringify(input));
  }
  const session = await broker(persist(selectedProfile)); check(session.state === 'OBSERVED', 'BOOTSTRAP_BROKER_READY');
  let retainedPid;
  try {
    const port = await freePort();
    const applicationObservation = join(inputRoot, 'admission-observation.json');
    const fixtureError = join(inputRoot, 'fixture-error.json');
    const launched = launchBankApp(['--role', 'WEB', '--', dotnet, bootstrap, selected.recipe, hash(s1), hash(bootstrap),
      receiver, mode === 'wrong_receiver' ? '0'.repeat(64) : hash(receiver), '--admission-observation', applicationObservation,
      '--', '--urls', `http://127.0.0.1:${port}`, '--fixture-error-path', fixtureError],
      { locatorPath, packagePin: hash(manifestPath) });
    check(launched.exit === 0 && launched.code === 'RW_S1_LAUNCHED', 'ACTUAL_BOOTSTRAP_RECEIVER_CHILD');
    if (!['positive', 'async-positive', 'eof'].includes(mode)) {
      for (let i = 0; i < 100 && session.counts().stopped === 0; i++) await new Promise(done => setTimeout(done, 50));
      check(session.counts().stopped === 1 && session.counts().confirmedClaims === 0, 'BOOTSTRAP_REJECT_' + mode);
      let listening = false;
      try { listening = (await fetch(`http://127.0.0.1:${port}/loaded-stats`)).ok; } catch { }
      check(!listening, 'REJECT_BEFORE_APPLICATION_MAIN_' + mode); return;
    }
    let state;
    let statsResponses=0, statsNonSuccess=0, statsJsonFailures=0, statsTransportFailures=0;
    let statsReadFailures=0, statsEmptyResponses=0, statsSyntaxFailures=0, statsReadAborts=0;
    const readyStarted = Date.now();
    // Application rebuild/start is separate from S1's bounded handshake. Wait
    // for a real HTTP oracle; elapsed time is never admission evidence.
    const readyDeadline = readyStarted + 20000;
    for (let i = 0; i < 400 && Date.now() < readyDeadline; i++) {
      try {
        const response=await fetch(`http://127.0.0.1:${port}/loaded-stats`, {
          signal: AbortSignal.timeout(Math.max(1, Math.min(3000, readyDeadline - Date.now()))) });
        statsResponses++;
        if(!response.ok)statsNonSuccess++;
        let bytes;
        try {bytes=await response.arrayBuffer();}catch(error) {
          statsReadFailures++;if(error?.name==='AbortError'||error?.name==='TimeoutError')statsReadAborts++;
        }
        if(bytes) {
          if(bytes.byteLength===0)statsEmptyResponses++;
          try {state=JSON.parse(Buffer.from(bytes).toString('utf8'));break;}
          catch(error) {statsJsonFailures++;if(error?.name==='SyntaxError')statsSyntaxFailures++;}
        }
        await new Promise(done=>setTimeout(done,50));
      }
      catch {
        statsTransportFailures++;
        if (session.counts().stopped > 0) break;
        await new Promise(done => setTimeout(done, 50));
      }
    }
    let startupCode = state ? 'BOOTSTRAP_HTTP_READY' : 'BOOTSTRAP_HTTP_READY_WINDOW_EXPIRED';
    if (!state) {
      try {
        const status = JSON.parse(readFileSync(join(output, 'status-web.json'), 'utf8'));
        if (status.status === 'STOPPED' && /^TRACE_STOPPED_RW_S1_[A-Z0-9_]+$/u.test(status.code)) startupCode = status.code;
      } catch { }
    }
    const readyElapsedMs=Date.now()-readyStarted, countsAtFence=session.counts();
    let transportListening=null, staticEndpointStatus=null, staticEndpointComplete=null;
    if(!state) {
      // Separate, bounded diagnostics after the existing fence. No response
      // payload, exception text or new readiness/admission authority is stored.
      transportListening=await new Promise(done=>{
        const socket=createConnection({host:'127.0.0.1',port});
        const finish=value=>{socket.destroy();done(value);};
        socket.setTimeout(1000,()=>finish(false));
        socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));
      });
      try {
        const response=await fetch(`http://127.0.0.1:${port}/rw-product`,{signal:AbortSignal.timeout(3000)});
        staticEndpointStatus=response.status;staticEndpointComplete=false;
        await response.arrayBuffer();staticEndpointComplete=true;
      } catch { }
    }
    let fixtureErrorCode=null,fixtureErrorInTrace=null,fixtureErrorInJson=null;
    try {
      const diagnostic=JSON.parse(readFileSync(fixtureError,'utf8'));
      if(['NOT_SUPPORTED','INVALID_OPERATION','IO','NULL_REFERENCE','ARGUMENT','TYPE_LOAD',
        'MISSING_MEMBER','CANCELLED','JSON','OTHER'].includes(diagnostic.code)) {
        fixtureErrorCode=diagnostic.code;
        if(typeof diagnostic.inTrace==='boolean')fixtureErrorInTrace=diagnostic.inTrace;
        if(typeof diagnostic.inJson==='boolean')fixtureErrorInJson=diagnostic.inJson;
      }
    } catch { }
    writeFileSync(join(inputRoot, 'startup-status.json'), JSON.stringify({ ready: !!state,
      code: startupCode, readyElapsedMs, counts: countsAtFence, statsResponses,statsNonSuccess,
      statsJsonFailures,statsTransportFailures,statsReadFailures,statsEmptyResponses,statsSyntaxFailures,
      statsReadAborts,transportListening,staticEndpointStatus,staticEndpointComplete,fixtureErrorCode,
      fixtureErrorInTrace,fixtureErrorInJson }));
    check(state?.identity === true && state.entryIsBootstrap === true, 'ACTUAL_APPLICATION_NAME_AND_BOOTSTRAP_IDENTITY');
    const admittedObservation = JSON.parse(readFileSync(applicationObservation, 'utf8'));
    check(admittedObservation.state === 'OBSERVED' && admittedObservation.code === 'RW_S2_APPLICATION_SOURCE_ADMITTED' &&
      admittedObservation.authority === 'NONE' && admittedObservation.confirmedClaims === 0 &&
      admittedObservation.pid === state.pid, 'APPLICATION_ADMISSION_DIAGNOSTIC_IS_NOT_AUTHORITY');
    check(state.application.live && state.application.subjects === 0 && state.application.confirmedClaims === 0, 'LIVE_RECIPE_WITHOUT_INVOCATION');
    check(state.application.boundSubjects === 0, 'NO_RECEIVING_CONTROLLER_SOURCE_BEFORE_INVOCATION');
    if (productOnly) {
      const token = 'a'.repeat(64); // Synthetic fixture token, stdin only.
      const server = createHttpServer((request, response) => {
        if (request.url !== '/runtime-witness/browser-launch' || request.headers['x-trace-token'] !== token)
          return response.writeHead(401).end();
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ launch: session.browserLaunch() }));
      });
      await new Promise(done => server.listen(0, '127.0.0.1', done));
      try {
        const productFixture = resolve('tests/runtime-witness/s2-product-ingress/bin/Release/net9.0-windows/win-x64/RuntimeWitnessProductFixture.dll');
        // The application broker intentionally owns one authenticated browser
        // connection. Each independent browser fixture gets its own launch.
        const mode = productMode;
        const child = spawn(dotnet, [productFixture], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
        let stdout = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', text => { stdout += text; });
        const exit = await new Promise((done, reject) => {
          const timeout = setTimeout(() => { child.kill(); reject(Error('PRODUCT_FIXTURE_TIMEOUT')); }, 90000);
          child.once('error', reject); child.once('exit', code => { clearTimeout(timeout); done(code); });
          child.stdin.end(JSON.stringify({ service: server.address().port, port, token, mode }) + '\n');
        });
        // Fixture emits only fixed codes and count oracle, never input/trace/paths.
        writeFileSync(join(output, `product-${mode}-focus.log`), stdout);
        const result = JSON.parse(stdout.trim().split(/\r?\n/u).at(-1));
        check(exit === 0 && result.failed === 0 && ((mode === 'form' || mode === 'missing-nav') ? result.confirmedClaims === 0 : result.confirmedClaims > 0) && result.wrongConfirmed === 0,
          'ACTUAL_PRODUCT_CONTROLLER_AND_NEGATIVE_PEERS');
        passed += result.passed; productClaims += result.confirmedClaims;
      } finally { await new Promise(done => server.close(done)); }
      return;
    }
    check((await fetch(`http://127.0.0.1:${port}/loaded/sync`)).status === 200, 'DEFAULT_MVC_DISCOVERS_LOADED_CONTROLLER');
    for (let i = 0; i < 40; i++) {
      state = await (await fetch(`http://127.0.0.1:${port}/loaded-stats`)).json();
      if (state.application.subjects === 1) break;
      await new Promise(done => setTimeout(done, 25));
    }
    // Export only the fixture enum/count oracle, without process/source IDs.
    writeFileSync(join(inputRoot, 'observation.json'), JSON.stringify({ calls: state.calls, identity: state.identity,
      entryIsBootstrap: state.entryIsBootstrap, application: state.application }));
    check(state.calls === 1 && state.application.live && state.application.subjects === 1, 'ACTUAL_LOADED_NATIVE_METHOD_AND_SOURCE');
    check(state.application.boundSubjects === 1, 'ACTUAL_APPLICATION_RECEIVING_CONTROLLER_SOURCE_JOIN');
    check((await fetch(`http://127.0.0.1:${port}/loaded/skip`)).status === 409, 'ACTUAL_APPLICATION_FILTER_SHORT_CIRCUIT');
    check((await fetch(`http://127.0.0.1:${port}/loaded/async`)).status === 200, 'ACTUAL_APPLICATION_ASYNC_ACTION_EXECUTED');
    let unsupported = await (await fetch(`http://127.0.0.1:${port}/loaded-stats`)).json();
    if (admittedAsync) {
      // Client response consumption is not the server's native STOP fence.
      // A claim still needs the actual completed binding, never elapsed time.
      for (let i = 0; i < 40 && unsupported.application.live && unsupported.application.boundSubjects === 1; i++) {
        await new Promise(done => setTimeout(done, 25));
        unsupported = await (await fetch(`http://127.0.0.1:${port}/loaded-stats`)).json();
        if (unsupported.application.boundSubjects === 2) break;
      }
      writeFileSync(join(inputRoot, 'async-observation.json'), JSON.stringify({asyncCalls: unsupported.asyncCalls, application: unsupported.application}));
      writeFileSync(join(inputRoot, 'async-native-identities.json'), JSON.stringify(await (await fetch(`http://127.0.0.1:${port}/loaded-debug`)).json()));
    }
    check(unsupported.skipped === 0 && unsupported.asyncCalls === 1 && unsupported.application.boundSubjects === (admittedAsync ? 2 : 1),
      admittedAsync ? 'PINNED_ASYNC_APPLICATION_BINDING' : 'SHORT_CIRCUIT_AND_ASYNC_NEVER_GAIN_SYNC_BINDING');
    check(state.application.confirmedClaims === 0 && session.counts().confirmedClaims === 0, 'BOOTSTRAP_PREREQUISITE_NEVER_SELF_CERTIFIES');
    if (mode === 'positive' || admittedAsync) {
      const source = readFileSync(selected.source, 'utf8');
      const start = source.indexOf(admittedAsync ? '[HttpGet("async")]' : '[HttpGet("sync")]');
      const end = source.indexOf('}', source.indexOf(admittedAsync ? 'public async Task<IActionResult> Async()' : 'public IActionResult Sync()')) + 1;
      for (const [variant, expected] of (admittedAsync ? [['async', 'CONFIRMED']] : [['positive', 'CONFIRMED'], ['short', 'UNVERIFIED'], ['async', 'UNVERIFIED'],
        ['certified', 'UNVERIFIED'], ['replay', 'TRACE_STOPPED'], ['revoked', 'TRACE_STOPPED'],
        ['mutation', 'TRACE_STOPPED'], ['copy', 'TRACE_STOPPED'], ['broker-alias', 'CONFIRMED']])) {
        const response = await fetch(`http://127.0.0.1:${port}/loaded-compose?mode=${variant}`);
        check(response.status === 200, 'ACTUAL_TYPED_ROOT_CONSUMER_' + variant);
        const result = await response.json();
        check(result.before === 'UNVERIFIED' && result.state === expected && result.confirmedClaims === 0,
          'ACTUAL_ROOT_APPLICATION_COMPOSITION_' + variant);
        if (admittedAsync || !['short', 'async', 'certified'].includes(variant))
          check(result.baseline === 'CONFIRMED' && result.oracle && result.sourceStart === start && result.sourceLength === end - start,
            'INDEPENDENT_BOOTSTRAP_METHOD_REQUEST_SOURCE_ORACLE_' + variant);
        if (variant === 'copy') check(result.originalState === 'TRACE_STOPPED', 'ACTUAL_COPIED_ROOT_REVOKES_ORIGINAL');
        if (variant === 'positive') check(result.destinationOracle && result.destinationScopeRejected, 'ACTUAL_S1_NATIVE_REQUEST_OS_DESTINATION');
        if (variant === 'replay') check(result.destinationFinalNull, 'ACTUAL_S1_OS_DESTINATION_REPLAY_REFUSED');
        if (variant === 'certified') check(result.code === 'UNVERIFIED_RW_S2_INVOCATION_CAPABILITY', 'ACTUAL_BOOTSTRAP_CANNOT_SELF_CERTIFY_PRODUCT');
        check(result.brokerPendingNull, 'ACTUAL_BROKER_REQUIRES_COMPLETED_NATIVE_REQUEST_' + variant);
        if (admittedAsync || !['short', 'async'].includes(variant)) {
          check(result.brokerOracle && result.brokerSourceStart === start && result.brokerSourceLength === end - start,
            'ACTUAL_BROKER_NATIVE_OS_METHOD_SOURCE_ORACLE_' + variant);
          if (!['replay', 'mutation'].includes(variant)) check(result.brokerCrossScopeNull,
            'ACTUAL_BROKER_FOREIGN_SESSION_PRESERVES_BOUND_HANDLE_' + variant);
        } else check(result.brokerFinalNull && !result.brokerOracle, 'ACTUAL_BROKER_NO_SYNC_INVOCATION_' + variant);
        if (['replay', 'mutation', 'broker-alias'].includes(variant)) check(result.brokerFinalNull,
          'ACTUAL_BROKER_REPLAY_OR_RETARGET_REVOKES_HANDLE_' + variant);
        if (variant === 'broker-alias') check(result.brokerAliasNull, 'ACTUAL_BROKER_ONE_NATIVE_REQUEST_ONE_BROWSER_IDENTITY');
      }
      check(session.counts().confirmedClaims === 0, 'ACTUAL_ROOT_FIXTURE_NEVER_BECOMES_PRODUCT_CLAIM');
    }
    // Host pins cover source and recipe for the whole actual Main lifetime.
    for (const file of [selected.source, selected.image, selected.recipe]) {
      let locked = false; try { const fd = openSync(file, 'r+'); closeSync(fd); } catch { locked = true; }
      check(locked, 'BOOTSTRAP_RETAINS_SOURCE_RECIPE_PIN');
    }
    if (mode === 'eof') {
      retainedPid = state.pid; check(Number.isInteger(retainedPid) && retainedPid > 0, 'ACTUAL_BOOTSTRAP_OWN_CHILD');
      await session.close({ stopChildren: false });
      const revoked = await (await fetch(`http://127.0.0.1:${port}/loaded-stats`)).json();
      check(!revoked.application.live && revoked.application.subjects === 0 && revoked.application.boundSubjects === 0 && revoked.application.confirmedClaims === 0,
        'ACTUAL_BOOTSTRAP_EOF_REVOKES_SOURCE');
      check((await fetch(`http://127.0.0.1:${port}/loaded/sync`)).status === 200, 'EOF_PRESERVES_RUNNING_APPLICATION');
      const later = await (await fetch(`http://127.0.0.1:${port}/loaded-stats`)).json();
      check(later.calls === 2 && !later.application.live && later.application.subjects === 0 && later.application.boundSubjects === 0, 'ACTUAL_BOOTSTRAP_EOF_REVOCATION_STICKY');
    }
  } finally {
    await session.close({ stopChildren: true });
    if (retainedPid) {
      const stopped = spawnSync('taskkill', ['/PID', String(retainedPid), '/T', '/F'], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
      check(stopped.status === 0, 'OWN_ACTUAL_BOOTSTRAP_CLEANUP');
    }
  }
}
async function realLaunch(enabled, role = 'WEB', closePeer = false, wrongHostPin = false, asyncEnabled = false) {
  stage = 'LAUNCH';
  const selected = asyncEnabled ? { ...profile, ...asyncPlan } : profile;
  const session = await broker(persist(selected), enabled); check(session.state === 'OBSERVED', 'BROKER_READY');
  let retainedPid;
  try {
    if (enabled) {
      let locked = false; try { const fd = openSync(image, 'r+'); closeSync(fd); } catch { locked = true; }
      check(locked, 'NATIVE_PIN_REMAINS_LOCKED');
    }
    const port = await freePort();
    const bridgeOutput = join(output, `bridge-${role}-${port}`); mkdirSync(bridgeOutput);
    const launched = launchBankApp(['--role', role, '--', dotnet, fixture, String(port), bridgeOutput, hash(s1), hash(fixture), receiver, hash(receiver)], { locatorPath, packagePin: hash(manifestPath) });
    check(launched.exit === 0 && launched.code === 'RW_S1_LAUNCHED', 'AUTHENTICATED_S1_CHILD_LAUNCH');
    let ready;
    for (let i = 0; i < 60; i++) { try { ready = await stats(port); break; } catch { await new Promise(r => setTimeout(r, 50)); } }
    check(ready?.loaded === (enabled && role === 'WEB'), 'EXACT_OPT_IN_HOOK_LOADING');
    check((await fetch(`http://127.0.0.1:${port}/probe/sync`)).status === 200, 'ACTUAL_SYNC_BODY');
    let sync = await stats(port);
    // Response consumption does not fence the server's request/native STOP.
    // Wait only for this already-executed method's completed observation;
    // extra/missing calls and terminal receiver failures remain failures.
    if (enabled && role === 'WEB') {
      for (let attempt = 0; attempt < 40 && sync.state === 'OBSERVED' && sync.methods === 0 && sync.calls === 1; attempt++) {
        await new Promise(done => setTimeout(done, 25)); sync = await stats(port);
      }
    }
    check(sync.calls === 1 && sync.confirmedClaims === 0, 'REAL_BODY_WITHOUT_PRODUCT_CLAIM');
    if (enabled && role === 'WEB') {
      if (sync.state !== 'OBSERVED' || sync.methods !== 1 || sync.requests < 2) {
        stage = /^[A-Z0-9_]+$/u.test(sync.code) ? `${sync.code}_METHODS_${sync.methods}_REQUESTS_${sync.requests}` : 'NATIVE_RECEIVER_READ';
        const raw = sync.nativeStatus;
        const status = raw && Object.keys(raw).length === 4 && ['state', 'fault', 'callsiteFault', 'codeMaps']
          .every(key => Number.isSafeInteger(raw[key]) && raw[key] >= 0 && raw[key] <= 8192)
          ? { state: raw.state, fault: raw.fault, callsiteFault: raw.callsiteFault, codeMaps: raw.codeMaps } : null;
        writeFileSync(join(output, 'native-admission-failure.json'), JSON.stringify({ status }));
      }
      check(sync.state === 'OBSERVED' && sync.methods === 1 && sync.requests >= 2, 'ACTUAL_RECEIVER_NATIVE_METHOD');
      check((await fetch(`http://127.0.0.1:${port}/probe/skip`)).status === 409, 'FILTER_SHORT_CIRCUIT');
      const skip = await stats(port); check(skip.skipped === 0 && skip.methods === 1, 'FILTER_CANNOT_BORROW_METHOD');
      check((await fetch(`http://127.0.0.1:${port}/probe/async`)).status === 200, 'ACTUAL_ASYNC_BODY');
      const asyncResult = await stats(port);
      check(asyncResult.asyncCalls === 1 && asyncResult.methods === 1, 'ASYNC_NOT_ADMITTED_AS_SYNC');
    }
    // Authentication/diagnostic observation stays S1 OBSERVED with both hooks.
    let authenticated = sync.s1Admitted;
    for (let i = 0; i < 60 && !authenticated; i++) { await new Promise(r => setTimeout(r, 50)); authenticated = (await stats(port)).s1Admitted; }
    check(authenticated && session.counts().stopped === 0 && session.counts().confirmedClaims === 0, 'S1_AUTHENTICATED_HANDSHAKE_PRESERVED');
    const parentResult = await (await fetch(`http://127.0.0.1:${port}/parent-start?wrongHostPin=${wrongHostPin}`)).json();
    const parentEnabled = enabled && role === 'WEB';
    check(parentResult.state === (parentEnabled && !wrongHostPin ? 'OBSERVED' : 'UNVERIFIED') && parentResult.confirmedClaims === 0 &&
      parentResult.earlyPins === (parentEnabled ? 4 : 0), 'ACTUAL_RECEIVER_PRE_CREATION_QUARTET');
    if (parentEnabled && !wrongHostPin) {
      check(parentResult.passed >= 11, 'ACTUAL_PARENT_TRANSCRIPT_AND_NEGATIVE_SELECTIONS');
      passed += parentResult.passed;
      const parentRead = await (await fetch(`http://127.0.0.1:${port}/parent-read`)).json();
      check(parentRead.live && parentRead.hostLive && parentRead.confirmedClaims === 0, 'ACTUAL_PARENT_RETAINED_CHANNEL');
    }
    if (wrongHostPin) {
      check(parentResult.passed === 4, 'ACTUAL_PARENT_HOST_HASH_MISMATCH_REJECTED');
      passed += parentResult.passed;
      check(session.counts().stopped === 0 && session.counts().confirmedClaims === 0, 'PARENT_MISMATCH_PRESERVES_S1_WITHOUT_CLAIMS');
    }
    const selectedHost = await (await fetch(`http://127.0.0.1:${port}/host-selection`)).json();
    check(selectedHost.state === 'OBSERVED' && selectedHost.confirmedClaims === 0, 'ACTUAL_RECEIVER_' + selectedHost.code);
    stage = 'BRIDGE';
    const bridgeResponse = await fetch(`http://127.0.0.1:${port}/bridge`);
    check(bridgeResponse.status === 200, 'LIVE_S1_BOOTSTRAP_SOURCE_RUN');
    const bridgeResult = await bridgeResponse.json();
    check(bridgeResult.state === 'PASS' && bridgeResult.passed >= 24 && bridgeResult.failed === 0 &&
      bridgeResult.confirmedClaims === 0 && bridgeResult.wrongConfirmed === 0 &&
      bridgeResult.scope === 'OWNED_FIXTURE_S1_BOOTSTRAP_SOURCE', 'LIVE_S1_BOOTSTRAP_SOURCE_PROOF');
    passed += bridgeResult.passed;
    if (parentEnabled && !wrongHostPin) {
      stage = 'APPLICATION_ADMISSION';
      const response = await fetch(`http://127.0.0.1:${port}/application-admission`);
      check(response.status === 200, 'ACTUAL_RECEIVER_APPLICATION_RECIPE_RUN');
      const admitted = await response.json();
      check(admitted.state === 'PASS' && admitted.passed >= 25 && admitted.failed === 0 &&
        admitted.confirmedClaims === 0 && admitted.wrongConfirmed === 0 &&
        admitted.scope === 'OWNED_FIXTURE_APPLICATION_RECIPE', 'ACTUAL_RECEIVER_APPLICATION_RECIPE_PROOF');
      passed += admitted.passed;
    }
    check(requireS2Capability('METHOD_INVOCATION').state === 'UNVERIFIED', 'DEPLOYMENT_PLAN_IS_NOT_CAPABILITY');
    if (closePeer) {
      stage = 'EOF_HOLD';
      const heldResponse = await fetch(`http://127.0.0.1:${port}/bridge-hold?requireParent=${parentEnabled}`);
      check(heldResponse.status === 200, 'BOOTSTRAP_HELD_SOURCE_RUN');
      const held = await heldResponse.json(); retainedPid = held.pid;
      check(Number.isInteger(retainedPid) && retainedPid > 0 && held.live && held.source && held.entryLive && held.entryPending,
        'BOOTSTRAP_HELD_SOURCE_BEFORE_PEER_CLOSE');
      check(held.parentBound === parentEnabled && held.independentLive && held.independentSource, 'PARENT_APPLICATION_LIFETIME_BEFORE_EOF');
      check(held.admissionLive === parentEnabled && held.admissionSource === parentEnabled, 'RECIPE_ADMISSION_SOURCE_BEFORE_EOF');
      await session.close({ stopChildren: false });
      if (parentEnabled) {
        const parentClosed = await (await fetch(`http://127.0.0.1:${port}/parent-read`)).json();
        check(!parentClosed.live && parentClosed.hostLive && parentClosed.confirmedClaims === 0, 'RECEIVER_EOF_REVOKES_PARENT_PRESERVES_CHILD_HOST');
        const parentRepeated = await (await fetch(`http://127.0.0.1:${port}/parent-read`)).json();
        check(!parentRepeated.live && parentRepeated.hostLive, 'PARENT_REVOCATION_IS_MONOTONIC');
      }
      const revoked = await (await fetch(`http://127.0.0.1:${port}/bridge-read`)).json();
      check(revoked.pid === retainedPid && !revoked.live && !revoked.source && revoked.entryLive && revoked.entryPending &&
        revoked.confirmedClaims === 0, 'ACTUAL_RECEIVER_EOF_REVOKES_SOURCE_WITH_ENTRY_STILL_LIVE');
      check(!revoked.parentBound && !revoked.independentLive && !revoked.independentSource, 'S1_EOF_REVOKES_BOTH_APPLICATION_WRAPPERS');
      check(!revoked.admissionLive && !revoked.admissionSource, 'S1_EOF_REVOKES_OWNED_RECIPE_SOURCE');
      const repeated = await (await fetch(`http://127.0.0.1:${port}/bridge-release`)).json();
      check(!repeated.live && !repeated.source, 'ACTUAL_PEER_REVOCATION_IS_STICKY');
      check(!repeated.admissionLive && !repeated.admissionSource, 'RECIPE_EOF_REVOCATION_IS_STICKY');
    }
    if (parentEnabled && !wrongHostPin) {
      if (!closePeer) {
        stage = 'PARENT_LOCAL_HOLD';
        const holdResponse = await fetch(`http://127.0.0.1:${port}/bridge-hold?requireParent=true`);
        check(holdResponse.status === 200, 'PARENT_APPLICATION_HOLD_HTTP');
        const held = await holdResponse.json();
        check(!held.code, held.code ?? 'PARENT_APPLICATION_HOLD_PROOF');
        check(held.live && held.source && held.parentBound && held.independentLive && held.independentSource && held.entryPending,
          'PARENT_BOUND_SOURCE_BEFORE_LOCAL_CLOSE');
        check(held.admissionLive && held.admissionSource, 'PARENT_BOUND_RECIPE_BEFORE_LOCAL_CLOSE');
      }
      const released = await (await fetch(`http://127.0.0.1:${port}/parent-release`)).json();
      check(!released.live && !released.hostLive && released.confirmedClaims === 0, 'PARENT_CHILD_LEASE_RELEASE');
      if (!closePeer) {
        stage = 'PARENT_LOCAL_READ';
        const readResponse = await fetch(`http://127.0.0.1:${port}/bridge-read`);
        check(readResponse.status === 200, 'PARENT_LOCAL_READ_HTTP');
        const revoked = await readResponse.json();
        check(!revoked.code, revoked.code ? `${revoked.code}_${revoked.phase}` : 'PARENT_LOCAL_READ_PROOF');
        check(!revoked.live && !revoked.source && !revoked.parentBound && revoked.entryLive && revoked.entryPending &&
          revoked.independentLive && revoked.independentSource, 'PARENT_CLOSE_REVOKES_ONLY_BOUND_APPLICATION_SOURCE');
        check(!revoked.admissionLive && !revoked.admissionSource, 'PARENT_CLOSE_REVOKES_OWNED_RECIPE_SOURCE');
        stage = 'PARENT_LOCAL_RELEASE';
        const releaseResponse = await fetch(`http://127.0.0.1:${port}/bridge-release`);
        check(releaseResponse.status === 200, 'PARENT_LOCAL_RELEASE_HTTP');
        const repeated = await releaseResponse.json();
        check(!repeated.code, repeated.code ?? 'PARENT_LOCAL_RELEASE_PROOF');
        check(!repeated.live && !repeated.source && repeated.independentLive && repeated.independentSource,
          'PARENT_SOURCE_REVOCATION_STICKY_WITH_INDEPENDENT_WRAPPER_PRESERVED');
        check(!repeated.admissionLive && !repeated.admissionSource, 'RECIPE_PARENT_REVOCATION_IS_STICKY');
        stage = 'PARENT_REBIND';
        for (let attempt = 0; attempt < 2; attempt++) {
          const rejectedResponse = await fetch(`http://127.0.0.1:${port}/bridge-hold?requireParent=true`);
          check(rejectedResponse.status === 200, 'CLOSED_PARENT_FRESH_SOURCE_REBIND_HTTP');
          const rejected = await rejectedResponse.json();
          check(rejected.state === 'UNVERIFIED' && rejected.code === 'PARENT_APPLICATION_BINDING_REFUSED' &&
            rejected.confirmedClaims === 0, 'CLOSED_PARENT_CANNOT_ADMIT_NEW_SOURCE_OR_FALL_BACK');
        }
        stage = 'PARENT_FRESH_INDEPENDENT';
        const freshResponse = await fetch(`http://127.0.0.1:${port}/bridge-hold?requireParent=false`);
        check(freshResponse.status === 200, 'FRESH_INDEPENDENT_APPLICATION_HTTP');
        const fresh = await freshResponse.json();
        check(!fresh.code && fresh.live && fresh.source && !fresh.parentBound && fresh.entryLive && fresh.entryPending &&
          fresh.independentLive && fresh.independentSource && fresh.confirmedClaims === 0,
          'CLOSED_PARENT_PRESERVES_FRESH_INDEPENDENT_APPLICATION');
        const freshReleased = await (await fetch(`http://127.0.0.1:${port}/bridge-release`)).json();
        check(!freshReleased.code && freshReleased.live && freshReleased.source && !freshReleased.parentBound &&
          freshReleased.confirmedClaims === 0, 'FRESH_INDEPENDENT_APPLICATION_RELEASE');
        stage = 'PARENT_LOCAL_S1_STATS';
        check((await stats(port)).s1Admitted && session.counts().stopped === 0 && session.counts().confirmedClaims === 0,
          'PARENT_APPLICATION_CLOSE_PRESERVES_S1_AND_NO_PRODUCT_CLAIM');
      }
    }
  } finally {
    await session.close({ stopChildren: true });
    if (retainedPid) {
      const stopped = spawnSync('taskkill', ['/PID', String(retainedPid), '/T', '/F'], {windowsHide: true, encoding: 'utf8', timeout: 10000});
      check(stopped.status === 0, 'OWN_RETAINED_BOOTSTRAP_CLEANUP');
    }
  }
}
async function targetPlanChecks() {
  stage = 'OFFLINE_TARGET_PLAN';
  const described = JSON.parse(run([receiver, '--s2-target-plan', fixture]));
  const selected = bankS2TargetPlan(profile, described);
  const actual = described.methods.find(m => m.type === 'ProbeController' && m.name === 'Async');
  check(actual?.metadataToken === asyncPlan.targets[3].token && actual.moveNextToken === asyncPlan.targets[8].token, 'PE_PDB_ASYNC_KICKOFF');
  check(selected.async.kickoffs.some(i => selected.targets[i-1].token === actual.metadataToken), 'OFFLINE_ALL_ASYNC_KICKOFFS');
  check(JSON.stringify(described.runtime.builder) === JSON.stringify(asyncPlan.targets[4]), 'ACTUAL_CORELIB_BUILDER');
  check(JSON.stringify(described.runtime.dispatchers) === JSON.stringify(asyncPlan.targets.slice(5,7)), 'ACTUAL_CORELIB_DISPATCHERS');
  check(JSON.stringify(described.runtime.completion) === JSON.stringify(asyncPlan.targets[7]), 'ACTUAL_CORELIB_COMPLETION');
  check(described.imageSha256 === hash(fixture) && described.symbolsSha256 === hash(fixture.replace(/\.dll$/u,'.pdb')), 'TARGET_PLAN_ARTIFACT_HASHES');
  for (const mode of ['missing','foreign','malformed']) {
    const dir=join(output,'pdb-'+mode);mkdirSync(dir);
    const image=join(dir,'Application.dll');copyFileSync(fixture,image);
    if(mode==='foreign') copyFileSync('pilot/runtime-witness/Receiver/bin/Release/net9.0/TraceRuntimeWitnessReceiver.pdb',join(dir,'Application.pdb'));
    if(mode==='malformed') writeFileSync(join(dir,'Application.pdb'),Buffer.alloc(20));
    const rejected=spawnSync(dotnet,[receiver,'--s2-target-plan',image],{windowsHide:true,encoding:'utf8',timeout:20000});
    check(rejected.status !== 0 && !rejected.stdout.includes('moveNextToken'), 'REJECT_PLAN_PDB_'+mode.toUpperCase());
  }
  const extended=structuredClone(profile);
  while(extended.targets.length<64)extended.targets.push({mvid:'00000000-0000-0000-0000-000000000001',token:0x06000100+extended.targets.length});
  const admitted=await broker(persist(extended));
  try { check(admitted.state==='OBSERVED' && admitted.counts().confirmedClaims===0,'RECEIVER_64_DEPLOYMENT_ONLY'); }
  finally {if(admitted.close)await admitted.close({stopChildren:true});}
  extended.targets.push({mvid:'00000000-0000-0000-0000-000000000001',token:0x06000200});
  const rejected=await broker(persist(extended));
  check(rejected.state==='UNVERIFIED','RECEIVER_65_REJECT');if(rejected.close)await rejected.close({stopChildren:true});
}
try {
  if (targetPlanOnly) {await targetPlanChecks();await realBootstrap('async-positive');}
  else if (productOnly) { for (const mode of ['fetch', 'link', 'missing-nav', 'form']) await realBootstrap('positive', mode); }
  else if (asyncBootstrapOnly) { await realBootstrap('async-positive'); }
  else {
  for (const mode of ['positive', 'missing_action', 'source_drift', 'unknown_input', 'duplicate_input', 'outside_image', 'wrong_receiver', 'eof'])
    await realBootstrap(mode);
  await realBootstrap('async-positive');
  await realLaunch(false); await realLaunch(true); await realLaunch(true, 'WEB', false, true);
  await realLaunch(true, 'WEB', false, false, true);
  for (const [name, mutate] of [
    ['builder_identity', p => { p.async.builder = 4; }],
    ['dispatcher_order', p => { p.async.dispatchers.reverse(); }],
    ['completion_identity', p => { p.async.completion = 9; }],
    ['root_as_kickoff', p => { p.async.kickoffs = [1]; }],
    ['duplicate_kickoff', p => { p.async.kickoffs = [4, 4]; }],
    ['missing_kickoff', p => { p.async.kickoffs = []; }],
    ['index_overflow', p => { p.async.builder = 33; }],
    ['extra_field', p => { p.async.certified = true; }],
  ]) {
    const candidate = structuredClone({ ...profile, ...asyncPlan }); mutate(candidate);
    const rejected = await broker(persist(candidate)); check(rejected.state === 'UNVERIFIED', 'REJECT_ASYNC_' + name);
    if (rejected.close) await rejected.close({ terminateChildren: true });
  }
  for (const [name, mutate] of [
    ['hook_hash', p => { p.hook.sha256 = '0'.repeat(64); }],
    ['hook_mvid', p => { p.hook.mvid = '00000000-0000-0000-0000-000000000001'; }],
    ['native_hash', p => { p.native.sha256 = '0'.repeat(64); }],
    ['managed_native', p => { p.native = { file: 's2.dll', sha256: hash(s2) }; }],
    ['outside_package', p => { p.native.file = native; }],
    ['duplicate_target', p => { p.targets.push(p.targets[1]); }],
    ['missing_action', p => { p.targets = p.targets.slice(0, 1); }],
    ['bad_token', p => { p.targets[1].token = 0x02000001; }],
    ['wrong_runtime', p => { p.runtime = 8; }],
    ['unknown_field', p => { p.certified = true; }]
  ]) {
    const candidate = structuredClone(profile); mutate(candidate);
    const rejected = await broker(persist(candidate)); check(rejected.state === 'UNVERIFIED', 'REJECT_' + name);
    if (rejected.close) await rejected.close({ stopChildren: true });
  }
  check((await broker('0'.repeat(64))).state === 'UNVERIFIED', 'REJECT_PROFILE_PIN');
  const duplicate = JSON.stringify(profile).replace('"protocol":1', '"protocol":1,"protocol":1');
  check((await broker(persist(duplicate))).state === 'UNVERIFIED', 'REJECT_DUPLICATE_KEYS');
  const noEntry = structuredClone(profile);
  for (const target of noEntry.targets.slice(1)) target.mvid = '00000000-0000-0000-0000-000000000001';
  const noEntrySession = await broker(persist(noEntry));
  check(noEntrySession.state === 'OBSERVED', 'VALID_PLAN_IS_ONLY_DEPLOYMENT');
  try {
    const port = await freePort();
    const rejected = launchBankApp(['--role', 'WEB', '--', dotnet, fixture, String(port)], { locatorPath, packagePin: hash(manifestPath) });
    check(rejected.exit === 1 && rejected.code === 'TRACE_STOPPED_RW_S1_S2_ENTRY_TARGET', 'REJECT_ACTUAL_UNPINNED_ENTRY');
    check(noEntrySession.counts().confirmedClaims === 0, 'REJECTED_ENTRY_NEVER_PROMOTES');
    const independent = launchBankApp(['--role', 'API', '--', dotnet, fixture, String(port)], { locatorPath, packagePin: hash(manifestPath) });
    check(independent.exit === 0 && independent.code === 'RW_S1_LAUNCHED', 'BAD_WEB_TARGET_PRESERVES_API_LAUNCH');
    let sibling;
    for (let i = 0; i < 60; i++) { try { sibling = await stats(port); break; } catch { await new Promise(r => setTimeout(r, 50)); } }
    check(sibling?.loaded === false, 'API_SIBLING_RETAINS_S1_ONLY_PROFILE');
  } finally { await noEntrySession.close({ stopChildren: true }); }
  const legacy = join(output, 'legacy'); mkdirSync(legacy);
  const legacyDll = join(legacy, 'Legacy.dll'); copyFileSync(fixture, legacyDll);
  const legacyConfig = JSON.parse(readFileSync(fixture.replace(/\.dll$/u, '.runtimeconfig.json')));
  legacyConfig.runtimeOptions.tfm = 'net8.0';
  for (const framework of legacyConfig.runtimeOptions.frameworks) framework.version = '8.0.0';
  writeFileSync(join(legacy, 'Legacy.runtimeconfig.json'), JSON.stringify(legacyConfig));
  manifest.runtimeAcceptance = [8, 9]; writeFileSync(manifestPath, JSON.stringify(manifest));
  const legacySession = await broker(persist(profile)); check(legacySession.state === 'OBSERVED', 'S1_LEGACY_SELECTION_IS_NOT_S2_ACCEPTANCE');
  try {
    const rejected = launchBankApp(['--role', 'WEB', '--', dotnet, legacyDll], { locatorPath, packagePin: hash(manifestPath) });
    check(rejected.exit === 1 && rejected.code === 'TRACE_STOPPED_RW_S1_S2_RUNTIME_PROFILE', 'S2_REJECTS_CLR8_BEFORE_CHILD');
  } finally { await legacySession.close({ stopChildren: true }); }
  manifest.runtimeAcceptance = [9]; writeFileSync(manifestPath, JSON.stringify(manifest));
  await realLaunch(true, 'API'); await realLaunch(true, 'WEB', true);
  }
  const summary = { state: 'PASS', passed, failed: 0, scope: 'OWNED_FIXTURE_S1_S2_LAUNCH',
    productCapability: productOnly ? 'OWNED_SYNTHETIC_PRODUCT_PATH' : 'DISABLED', confirmedClaims: productClaims, wrongConfirmed: 0 };
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary)); console.log(JSON.stringify(summary));
} catch (error) {
  const summary = { state: 'FAIL', passed, failed: 1, stage,
    errorKind: error instanceof SyntaxError ? 'JSON' : error instanceof TypeError ? 'IO' : 'CHECK',
    code: /^[A-Z0-9_]+$/u.test(error.message) ? error.message : 'LAUNCH_FOCUS_FAILED' };
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary)); console.log(JSON.stringify(summary)); process.exitCode = 1;
}
