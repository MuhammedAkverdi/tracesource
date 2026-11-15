// BANK HOTFIX 005: Step [5] operator progress, heartbeat and precise failure cause.
// Output carries phase names, exact counters, timings and normalized codes only:
// never customer file names, source text, request/response bodies or credentials.
import { normalizeChildFailure, sanitizeDiagnosticText } from '../../packages/multi-repo-workspace/src/child-failure.js';

export const PILOT_PHASES = Object.freeze({
  SNAPSHOT: '[5.1] Yerel snapshot yuklendi',
  CSHARP_ANALYSIS: '[5.2] C# proje analizi (Roslyn)',
  CSHARP_VERIFICATION: '[5.3] C# semantik dogrulama',
  CSHARP_HTTP_EVIDENCE: '[5.4] C# HTTP/veri kaniti',
  FRONTEND_EVIDENCE: '[5.5] Frontend kanit kesfi',
  EVIDENCE_GRAPH: '[5.6] Kanit grafigi olusturuluyor'
});

const DEFAULT_HEARTBEAT_MS = 30000;

export function resolveHeartbeatMs(value = process.env.TRACE_PILOT_HEARTBEAT_MS) {
  const parsed = Number(value);
  return value !== undefined && value !== '' && Number.isInteger(parsed) && parsed >= 10 && parsed <= 600000 ? parsed : DEFAULT_HEARTBEAT_MS;
}

export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function counterText(counters = {}) {
  if (Number.isInteger(counters.verifiedClaims) && Number.isInteger(counters.totalClaims)) {
    const unverified = Number.isInteger(counters.unverifiedClaims) && counters.unverifiedClaims > 0 ? `, dogrulanamayan ${counters.unverifiedClaims}` : '';
    return `dogrulanan ${counters.verifiedClaims}/${counters.totalClaims}${unverified}`;
  }
  const parts = [];
  if (Number.isInteger(counters.csharpFiles)) parts.push(`C# dosya ${counters.csharpFiles}`);
  if (Number.isInteger(counters.frontendFiles)) parts.push(`frontend dosya ${counters.frontendFiles}`);
  return parts.join(', ');
}

// BANK HOTFIX 006: deterministic, name-free coverage of bulk C# verification.
// Counts and enum codes only; unverified candidates never appear as CONFIRMED.
export function verificationCoverage(workspace) {
  const children = (workspace?.children || []).filter(child => child?.result?.coverage);
  const coverage = { totalCandidates: 0, confirmed: 0, unverified: 0, infrastructureFailures: 0, byReason: {}, byKind: {},
    unverifiedEvidence: Array.isArray(workspace?.unverifiedEvidence) ? workspace.unverifiedEvidence.length : 0 };
  for (const child of children) {
    for (const key of ['totalCandidates', 'confirmed', 'unverified', 'infrastructureFailures']) coverage[key] += child.result.coverage[key] || 0;
    for (const item of child.result.unverifiedCandidates || []) {
      coverage.byReason[item.reasonCode] = (coverage.byReason[item.reasonCode] || 0) + 1;
      const kind = `${item.candidateType} ${item.kind}`;
      coverage.byKind[kind] = (coverage.byKind[kind] || 0) + 1;
    }
  }
  return Object.freeze(coverage);
}

export function coverageLines(coverage) {
  const histogram = map => Object.keys(map).sort().map(key => `${key}=${map[key]}`).join(', ');
  const lines = [
    '[5.3] C# semantik dogrulama tamamlandi.',
    `      Toplam aday: ${coverage.totalCandidates}`,
    `      Dogrulanan: ${coverage.confirmed}`,
    `      Dogrulanamayan: ${coverage.unverified}`,
    `      Altyapi hatasi: ${coverage.infrastructureFailures}`
  ];
  if (coverage.unverifiedEvidence > 0) lines.push(`      HTTP/veri kaniti dogrulanamayan: ${coverage.unverifiedEvidence}`);
  if (coverage.unverified > 0) {
    lines.push(`      Neden dagilimi: ${histogram(coverage.byReason)}`);
    lines.push(`      Aday turu dagilimi: ${histogram(coverage.byKind)}`);
    lines.push('      Dogrulanamayan iliskiler kanit grafigine CONFIRMED olarak eklenmedi.');
    lines.push('      TRACE yalnizca dogrulanmis baglantilari kullanacaktir.');
  }
  return lines;
}

// BANK HOTFIX 010: name-free FRONTEND TRACE COVERAGE. Counts and reason codes only:
// no DOM text, no source text, no file or symbol names.
const safeCounts = map => (map && typeof map === 'object' ? Object.keys(map)
  .filter(key => /^[A-Z][A-Z0-9_]{2,63}$/u.test(key) && Number.isInteger(map[key])).sort().map(key => [key, map[key]]) : []);

// Architecture label from what the snapshot actually contains (never assumed).
export function frontendArchitectureLabel(coverage) {
  const architecture = coverage?.architecture || {};
  const solution = coverage?.solution || {};
  const parts = [];
  if (architecture.razorViews > 0) parts.push('ASP.NET_MVC_RAZOR');
  if (architecture.staticHtml > 0) parts.push('STATIC_HTML');
  if (architecture.javascriptFiles > 0 && architecture.jsxFiles < architecture.javascriptFiles + architecture.typescriptFiles) parts.push('STATIC_JS');
  if (architecture.jqueryUsage) parts.push('JQUERY');
  if (architecture.jsxFiles > 0 || solution.react) parts.push('REACT_JSX');
  if (solution.vue) parts.push('VUE');
  if (solution.angular) parts.push('ANGULAR');
  if (solution.vite) parts.push('VITE');
  return parts.length > 0 ? parts.join(' + ') : 'NO_FRONTEND_SOURCE';
}

export function frontendCoverageLines(coverage, { cached = false } = {}) {
  const count = value => (Number.isInteger(value) ? value : 0);
  const architecture = coverage?.architecture || {};
  const markup = architecture.markup || {};
  const solution = coverage?.solution || {};
  const dropped = safeCounts(coverage?.dropped);
  const unsupportedTotal = dropped.reduce((total, [, value]) => total + value, 0);
  const traceable = Number.isInteger(coverage?.indexedTraceIds) ? coverage.indexedTraceIds : count(coverage?.traceElementsProduced);
  const lines = [
    `FRONTEND TRACE COVERAGE${cached ? ' (onceki analizden)' : ''}`,
    `      FRONTEND_ARCHITECTURE: ${frontendArchitectureLabel(coverage)}`,
    `      Razor view (.cshtml): ${count(architecture.razorViews)} | statik HTML: ${count(architecture.staticHtml)} | JS: ${count(architecture.javascriptFiles)} (wwwroot: ${count(architecture.wwwrootScripts)}) | TS: ${count(architecture.typescriptFiles)} | JSX/TSX: ${count(architecture.jsxFiles)}`,
    `      Controllers: ${count(solution.controllers)} | ViewComponents: ${count(solution.viewComponents)} | Startup/Program: ${count(solution.startup)} | jQuery kullanimi: ${architecture.jqueryUsage ? 'EVET' : 'HAYIR'}`,
    `      View elemanlari: ${count(markup.elements)} (statik id: ${count(markup.elementsWithStaticId)}, dinamik: ${count(markup.elementsWithDynamicAttributes)}, dongude: ${count(markup.elementsInRazorLoops)})`,
    `      onclick attribute: ${count(markup.inlineOnclickAttributes)} | form: ${count(markup.forms)} (asp-*: ${count(markup.formTagHelpers)}) | a asp-*: ${count(markup.anchorTagHelpers)} | submit: ${count(markup.submitInputs)} | partial: ${count(markup.partialTags)} | vc: ${count(markup.viewComponentTags)}`,
    `      Inline script blogu: ${count(markup.inlineScriptBlocks)} (Razor iceren: ${count(markup.inlineScriptBlocksWithRazor)}) | script referansi: ${count(markup.scriptReferences)}`,
    `      DOM click baglamasi: ${count(coverage?.domClickBindings)} | JSX native DOM: ${count(coverage?.jsxNativeDomCandidates)} | ozel bilesen: ${count(coverage?.customComponentCandidates)} | JSX click handler: ${count(coverage?.clickHandlersDetected)}`,
    `      Kesin handler cozumlemesi: ${count(coverage?.exactHandlerResolutions)} | Handler -> HTTP kanitlanan: ${count(coverage?.handlerHttpProven)}`,
    `      HTTP cagri adayi / desteklenen: ${count(coverage?.httpCallsites?.candidates)} / ${count(coverage?.httpCallsites?.supported)}`,
    `      SUPPORTED PATTERNS: ${count(coverage?.handlerHttpProven)}`,
    `      UNSUPPORTED PATTERNS: ${unsupportedTotal}`,
    `      TRACEABLE_INTERACTIONS: ${traceable}`
  ];
  if (Number.isInteger(coverage?.interactionGraphs)) lines.push(`      Etkilesim grafigi: ${coverage.interactionGraphs}`);
  // BANK V12.6: static structural locators of server-rendered views (counts only).
  if (coverage?.staticLocators) {
    const rejected = safeCounts(coverage.staticLocators.rejected);
    lines.push(`      STATIC_INTERACTION_LOCATORS: ${count(coverage.staticLocators.produced)} | reddedilen: ${rejected.reduce((total, [, value]) => total + value, 0)}`);
    if (rejected.length > 0) lines.push(`      Statik locator red nedenleri: ${rejected.map(([key, value]) => `${key}=${value}`).join(', ')}`);
  }
  const patterns = safeCounts(coverage?.bindingPatterns);
  if (patterns.length > 0) lines.push(`      Baglama kalibi dagilimi: ${patterns.map(([key, value]) => `${key}=${value}`).join(', ')}`);
  const http = safeCounts(coverage?.httpCallsites?.unsupported);
  if (http.length > 0) lines.push(`      Desteklenmeyen HTTP kalibi: ${http.map(([key, value]) => `${key}=${value}`).join(', ')}`);
  if (dropped.length > 0) {
    lines.push('      DROPPED REASONS:');
    for (const [reason, value] of dropped) lines.push(`        ${reason}: ${value}`);
  }
  const components = safeCounts(coverage?.customComponentReasons);
  if (components.length > 0) lines.push(`      Ozel bilesen nedenleri: ${components.map(([key, value]) => `${key}=${value}`).join(', ')}`);
  // Only when there is no deterministic UI entry point of any supported kind.
  const anyCandidate = count(coverage?.jsxNativeDomCandidates) + count(coverage?.customComponentCandidates) + count(coverage?.domClickBindings) +
    count(markup.inlineOnclickAttributes) + count(markup.elementsWithStaticId);
  if (anyCandidate === 0) lines.push('      TRACE_FRONTEND_TOOLCHAIN_UNSUPPORTED (desteklenen hicbir deterministik UI giris noktasi bulunamadi)');
  return lines;
}

// Solution-level shape from snapshot paths (counts only) and package manifests.
export function solutionShape(snapshot, readPackageJson = () => null) {
  const files = (snapshot?.repositories || []).flatMap(repository => repository.files.map(file => ({ repository, path: file.relativePath })));
  const count = pattern => files.filter(item => pattern.test(item.path)).length;
  const shape = {
    controllers: count(/(?:^|\/)Controllers\/.+\.cs$/iu),
    viewComponents: count(/(?:^|\/)ViewComponents?\/[^/]+\.cs$|ViewComponent\.cs$/iu),
    startup: count(/(?:^|\/)(?:Startup|Program)\.cs$/iu),
    react: false, vue: false, angular: false, vite: false
  };
  for (const item of files.filter(entry => /(?:^|\/)package\.json$/iu.test(entry.path))) {
    const manifest = readPackageJson(item.repository, item.path);
    const names = manifest && typeof manifest === 'object' ? Object.keys({ ...(manifest.dependencies || {}), ...(manifest.devDependencies || {}) }) : [];
    shape.react ||= names.includes('react');
    shape.vue ||= names.includes('vue');
    shape.angular ||= names.includes('@angular/core');
    shape.vite ||= names.includes('vite');
  }
  return shape;
}

// Safe, name-free size of the selected snapshot (Phase 7 measurement).
export function snapshotSummary(localSnapshot) {
  const files = (localSnapshot?.repositories || []).flatMap(repository => repository.files || []);
  const count = pattern => files.filter(file => pattern.test(file.relativePath)).length;
  return Object.freeze({
    repositories: (localSnapshot?.repositories || []).length,
    eligibleFiles: files.length,
    csharpFiles: count(/\.cs$/iu),
    csharpProjects: count(/\.csproj$/iu),
    frontendFiles: count(/\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/iu)
  });
}

export function describeFailure(error, fallbackPhase = null) {
  const details = error?.details || null;
  const outerCode = typeof error?.code === 'string' ? error.code : 'PILOT_EXECUTION_FAILED';
  let innerCode = details?.innerCode || null;
  let child = details?.child || null;
  if (!innerCode && /^ERR_CSHARP_/u.test(outerCode)) {
    child = normalizeChildFailure(error);
    innerCode = child.innerCode;
  }
  return Object.freeze({
    outerCode,
    innerCode: innerCode || outerCode,
    phase: details?.phase || fallbackPhase,
    candidateType: details?.candidateType || null,
    kind: details?.kind || null,
    verifiedClaims: Number.isInteger(details?.verifiedClaims) ? details.verifiedClaims : null,
    totalClaims: Number.isInteger(details?.totalClaims) ? details.totalClaims : null,
    child,
    // Only TRACE's own fixed pilot messages; engine/exception text may name customer symbols.
    message: error?.name === 'PilotWorkspaceError' ? sanitizeDiagnosticText(error.message || '') : null
  });
}

export function createPilotProgressReporter({ write = line => console.log(line), writeError = line => console.error(line),
  now = () => Date.now(), heartbeatMs = resolveHeartbeatMs(), setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
  const startedAt = now();
  const timings = [];
  let current = null;
  let timer = null;

  const label = state => `${PILOT_PHASES[state.phase] || state.phase}${state.pass ? ` (tur ${state.pass}/${state.passes})` : ''}`;
  const closeCurrent = () => {
    if (current) timings.push(Object.freeze({ phase: current.phase, pass: current.pass || null, elapsedMs: now() - current.startedAt }));
  };

  function heartbeat() {
    if (!current) return;
    const counters = counterText(current.counters);
    write(`      ${label(current)} devam ediyor... Gecen sure: ${formatElapsed(now() - startedAt)}${counters ? ` (${counters})` : ''}`);
  }

  return Object.freeze({
    start() {
      if (!timer) {
        timer = setIntervalFn(heartbeat, heartbeatMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      }
    },
    stop() {
      if (timer) clearIntervalFn(timer);
      timer = null;
      closeCurrent();
      current = null;
    },
    onEvent(event) {
      if (!event || typeof event.phase !== 'string') return;
      const pass = Number.isInteger(event.pass) ? event.pass : null;
      if ((event.type === 'counter' || event.type === 'complete') && current && current.phase === event.phase && current.pass === pass) {
        current.counters = { ...event.counters };
        return;
      }
      if (current && current.phase === event.phase && current.pass === pass) return;
      closeCurrent();
      current = { phase: event.phase, pass, passes: event.passes || null, counters: { ...(event.counters || {}) }, startedAt: now() };
      const counters = counterText(current.counters);
      write(`${label(current)}${counters ? ` - ${counters}` : ''}`);
    },
    currentPhase() {
      return current ? current.phase : null;
    },
    timings() {
      return [...timings];
    },
    elapsedMs() {
      return now() - startedAt;
    },
    reportFailure(error) {
      const failure = describeFailure(error, current ? current.phase : null);
      writeError(`TRACE_STOPPED / ${failure.outerCode}`);
      writeError(`NEDEN: ${failure.innerCode}`);
      const passText = current?.pass && current.phase === failure.phase ? ` (tur ${current.pass}/${current.passes})` : '';
      if (failure.phase) writeError(`ASAMA: ${PILOT_PHASES[failure.phase] || failure.phase}${passText}`);
      if (failure.candidateType || failure.kind) {
        const progress = failure.totalClaims !== null ? ` (dogrulanan ${failure.verifiedClaims}/${failure.totalClaims})` : '';
        writeError(`ADAY TURU: ${[failure.candidateType, failure.kind].filter(Boolean).join(' ')}${progress}`);
      }
      if (failure.child) {
        const c = failure.child;
        writeError(`ALT SUREC: kod=${c.workerCode || '-'} cikis=${c.exitCode ?? '-'} sinyal=${c.signal || '-'} zaman_asimi=${c.timedOut ? 'EVET' : 'HAYIR'}${c.elapsedMs !== null ? ` sure_ms=${c.elapsedMs}` : ''}${c.timeoutMs !== null ? ` sinir_ms=${c.timeoutMs}` : ''}`);
        if (c.stderrTail) writeError(`STDERR (guvenli ozet): ${c.stderrTail}`);
      }
      writeError(`Gecen sure: ${formatElapsed(now() - startedAt)}`);
      return failure;
    }
  });
}
