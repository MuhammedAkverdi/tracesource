#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SHADOW_COMPARE_CLASSES = Object.freeze([
  'ESIT',
  'NATIVE_STRICTER',
  'NATIVE_HIGHER',
  'YAPI_FARKI'
]);

const SAFE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;
const SAFE_KIND_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const SAFE_REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]*(?:\([A-Z0-9_]+\))?$/;

const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
};

function fail(code) {
  throw new Error(code);
}

function sanitizeKind(kind) {
  if (typeof kind !== 'string') return 'UNKNOWN';
  const trimmed = kind.trim();
  return SAFE_KIND_PATTERN.test(trimmed) ? trimmed : 'UNKNOWN';
}

function sanitizeReasonCode(code) {
  if (typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (SAFE_REASON_CODE_PATTERN.test(trimmed)) return trimmed;
  const prefixMatch = /^([A-Z][A-Z0-9_]+?)_[A-Za-z0-9_.]+$/.exec(trimmed);
  if (prefixMatch && SAFE_REASON_CODE_PATTERN.test(prefixMatch[1])) return prefixMatch[1];
  return null;
}

function sanitizeReasonList(codes) {
  if (!Array.isArray(codes)) return [];
  const out = new Set();
  for (const raw of codes) {
    const clean = sanitizeReasonCode(raw);
    if (clean) out.add(clean);
  }
  return [...out].sort();
}

export function parseShadowCompareArgs(args = []) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const val = args[i + 1];
    if (!['--legacy', '--shadow', '--json'].includes(flag) || !val || !val.trim() || val.startsWith('--')) {
      fail('CONF_MAP_ARGUMENTS_INVALID');
    }
    const key = flag.slice(2);
    if (options[key] !== undefined) fail('CONF_MAP_ARGUMENTS_INVALID');
    options[key] = val;
    i++;
  }
  if (!options.legacy || !options.shadow) fail('CONF_MAP_ARGUMENTS_REQUIRED');
  return options;
}

function readJsonFile(filePath) {
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch {
    fail('CONF_MAP_PATH_NOT_FOUND');
  }
  try {
    return JSON.parse(raw);
  } catch {
    fail('CONF_MAP_INPUT_INVALID');
  }
}

function listCaseIds(dirPath) {
  if (!existsSync(dirPath)) fail('CONF_MAP_PATH_NOT_FOUND');
  if (!lstatSync(dirPath).isDirectory()) fail('CONF_MAP_INPUT_INVALID');
  const entries = readdirSync(dirPath).filter((f) => f.endsWith('.json') && f !== 'summary.json').sort();
  const summaryPath = join(dirPath, 'summary.json');
  if (existsSync(summaryPath)) {
    const summary = readJsonFile(summaryPath);
    if (!summary || typeof summary !== 'object' || !Array.isArray(summary.cases)) {
      fail('CONF_MAP_INPUT_INVALID');
    }
    const summaryIds = summary.cases.map((c) => c?.id ?? c?.caseId).filter(Boolean);
    if (summaryIds.length !== summary.cases.length) fail('CONF_MAP_INPUT_INVALID');
    for (const id of summaryIds) {
      if (typeof id !== 'string' || !SAFE_ID_PATTERN.test(id)) fail('CONF_MAP_ID_INVALID');
      if (!entries.includes(`${id}.json`)) fail('CONF_MAP_INPUT_INVALID');
    }
  }
  if (entries.length === 0) fail('CONF_MAP_INPUT_INVALID');
  const ids = entries.map((f) => f.slice(0, -5));
  for (const id of ids) {
    if (!SAFE_ID_PATTERN.test(id)) fail('CONF_MAP_ID_INVALID');
  }
  return ids;
}

function isShadowDiffRecord(doc) {
  return Boolean(
    doc &&
    typeof doc === 'object' &&
    (doc.schema === 'trace.conf-map-shadow-diff/1' ||
      (doc.graph && typeof doc.graph === 'object' && doc.legacy && typeof doc.legacy === 'object' && !Array.isArray(doc.links)))
  );
}

function extractCodesFromSafetyChange(change) {
  if (!change || typeof change !== 'object') return [];
  const raw = [];
  if (Array.isArray(change.obligationCodes) && change.obligationCodes.length > 0) {
    raw.push(...change.obligationCodes);
  } else if (Array.isArray(change.blockerCodes) && change.blockerCodes.length > 0) {
    raw.push(...change.blockerCodes);
  } else if (Array.isArray(change.reasonCodes) && change.reasonCodes.length > 0) {
    raw.push(...change.reasonCodes);
  } else if (typeof change.class === 'string') {
    raw.push(change.class);
  }
  const clean = sanitizeReasonList(raw);
  return clean.length > 0 ? clean : ['NATIVE_STRICTER_UNCLASSIFIED'];
}

function compareCaseWithShadowDiff(caseId, legacyDoc, shadowDiff) {
  if (
    !legacyDoc ||
    typeof legacyDoc !== 'object' ||
    legacyDoc.id !== caseId ||
    !Array.isArray(legacyDoc.links) ||
    !Number.isFinite(legacyDoc.chainConfidence)
  ) {
    fail('CONF_MAP_INPUT_INVALID');
  }
  const shadowCaseId = shadowDiff.caseId ?? shadowDiff.id;
  if (shadowCaseId !== caseId || !shadowDiff.graph || !Number.isFinite(shadowDiff.graph.chain)) {
    fail('CONF_MAP_INPUT_INVALID');
  }

  const safetyChanges = Array.isArray(shadowDiff.safety?.changes) ? shadowDiff.safety.changes : [];
  const unclassifiedChanges = Array.isArray(shadowDiff.safety?.unclassified) ? shadowDiff.safety.unclassified : [];
  const structuralDiffs = Array.isArray(shadowDiff.safety?.structuralDifferences)
    ? shadowDiff.safety.structuralDifferences
    : [];
  const changeByPath = new Map();
  for (const ch of [...safetyChanges, ...unclassifiedChanges]) {
    if (ch && typeof ch.path === 'string') changeByPath.set(ch.path, ch);
  }

  const legacyLinks = legacyDoc.links;
  const graphLinksCount = Number.isInteger(shadowDiff.graph.links) ? shadowDiff.graph.links : legacyLinks.length;
  const hasCaseStructuralDiff =
    shadowDiff.category === 'SHAPE_CHANGE' ||
    structuralDiffs.length > 0 ||
    graphLinksCount !== legacyLinks.length ||
    (Number.isInteger(shadowDiff.legacy?.links) && shadowDiff.legacy.links !== legacyLinks.length);

  const maxLinks = Math.max(legacyLinks.length, graphLinksCount);
  const links = [];
  const linkClassCounts = { ESIT: 0, NATIVE_STRICTER: 0, NATIVE_HIGHER: 0, YAPI_FARKI: 0 };
  const caseReasons = new Set();

  for (let i = 0; i < maxLinks; i++) {
    const legLink = legacyLinks[i];
    const linkStructChanged =
      i >= legacyLinks.length ||
      i >= graphLinksCount ||
      structuralDiffs.some((p) => p === 'links.@keys' || p === `links.${i}` || p.startsWith(`links.${i}.`));

    if (linkStructChanged || !legLink || !Number.isFinite(legLink.confidence)) {
      if (legLink && !Number.isFinite(legLink.confidence)) fail('CONF_MAP_INPUT_INVALID');
      linkClassCounts.YAPI_FARKI++;
      links.push({
        index: i,
        kind: sanitizeKind(legLink?.kind),
        legacyConfidence: Number.isFinite(legLink?.confidence) ? legLink.confidence : null,
        nativeConfidence: null,
        class: 'YAPI_FARKI',
        reasonCodes: []
      });
      continue;
    }

    const ch = changeByPath.get(`links.${i}.confidence`);
    const legacyConfidence = legLink.confidence;
    const nativeConfidence = ch && Number.isFinite(ch.projected) ? ch.projected : legacyConfidence;

    let linkClass;
    let reasonCodes = [];
    if (nativeConfidence > legacyConfidence) {
      linkClass = 'NATIVE_HIGHER';
    } else if (nativeConfidence < legacyConfidence) {
      linkClass = 'NATIVE_STRICTER';
      reasonCodes = extractCodesFromSafetyChange(ch);
      for (const code of reasonCodes) caseReasons.add(code);
    } else {
      linkClass = 'ESIT';
    }
    linkClassCounts[linkClass]++;
    links.push({
      index: i,
      kind: sanitizeKind(legLink.kind),
      legacyConfidence,
      nativeConfidence,
      class: linkClass,
      reasonCodes
    });
  }

  for (const field of ['chainConfidence', 'coreConfidence', 'dataConfidence']) {
    const ch = changeByPath.get(field);
    if (ch && Number.isFinite(ch.projected) && Number.isFinite(ch.legacy) && ch.projected < ch.legacy) {
      for (const code of extractCodesFromSafetyChange(ch)) caseReasons.add(code);
    }
  }
  if (caseReasons.size === 0 && shadowDiff.graph.chain < legacyDoc.chainConfidence) {
    for (const diffChange of shadowDiff.changes ?? []) {
      for (const code of sanitizeReasonList(diffChange?.newReasonCodes)) caseReasons.add(code);
    }
    if (caseReasons.size === 0) caseReasons.add('NATIVE_STRICTER_UNCLASSIFIED');
  }

  const legacyConfidence = legacyDoc.chainConfidence;
  const nativeConfidence = shadowDiff.graph.chain;
  let caseClass;
  if (hasCaseStructuralDiff || linkClassCounts.YAPI_FARKI > 0) {
    caseClass = 'YAPI_FARKI';
  } else if (
    nativeConfidence > legacyConfidence ||
    linkClassCounts.NATIVE_HIGHER > 0 ||
    (Array.isArray(shadowDiff.safety?.confidenceIncreases) && shadowDiff.safety.confidenceIncreases.length > 0)
  ) {
    caseClass = 'NATIVE_HIGHER';
  } else if (nativeConfidence < legacyConfidence) {
    caseClass = 'NATIVE_STRICTER';
  } else {
    caseClass = 'ESIT';
  }

  return {
    id: caseId,
    legacyConfidence,
    nativeConfidence,
    legacyCoreConfidence: Number.isFinite(legacyDoc.coreConfidence) ? legacyDoc.coreConfidence : null,
    nativeCoreConfidence: Number.isFinite(shadowDiff.graph.core) ? shadowDiff.graph.core : null,
    legacyDataConfidence: Number.isFinite(legacyDoc.dataConfidence) ? legacyDoc.dataConfidence : null,
    nativeDataConfidence: Number.isFinite(shadowDiff.graph.data) ? shadowDiff.graph.data : null,
    class: caseClass,
    reasonCodes: caseClass === 'NATIVE_STRICTER' ? [...caseReasons].sort() : [],
    linkClassCounts,
    links
  };
}

function linksHaveSameIdentity(legLink, shLink) {
  if (!legLink || !shLink) return false;
  if (legLink.kind !== shLink.kind) return false;
  if ((legLink.file ?? null) !== (shLink.file ?? null)) return false;
  if ((legLink.line ?? null) !== (shLink.line ?? null)) return false;
  if ((legLink.symbol ?? null) !== (shLink.symbol ?? null)) return false;
  return true;
}

function compareCaseWithProjectedCase(caseId, legacyDoc, shadowDoc) {
  if (
    !legacyDoc ||
    typeof legacyDoc !== 'object' ||
    legacyDoc.id !== caseId ||
    !Array.isArray(legacyDoc.links) ||
    !Number.isFinite(legacyDoc.chainConfidence)
  ) {
    fail('CONF_MAP_INPUT_INVALID');
  }
  const shadowCaseId = shadowDoc?.id ?? shadowDoc?.caseId;
  if (
    !shadowDoc ||
    typeof shadowDoc !== 'object' ||
    shadowCaseId !== caseId ||
    !Array.isArray(shadowDoc.links) ||
    !Number.isFinite(shadowDoc.chainConfidence)
  ) {
    fail('CONF_MAP_INPUT_INVALID');
  }

  const legacyLinks = legacyDoc.links;
  const shadowLinks = shadowDoc.links;
  const maxLinks = Math.max(legacyLinks.length, shadowLinks.length);
  const lengthMismatch = legacyLinks.length !== shadowLinks.length;
  const links = [];
  const linkClassCounts = { ESIT: 0, NATIVE_STRICTER: 0, NATIVE_HIGHER: 0, YAPI_FARKI: 0 };
  const caseReasons = new Set();

  for (let i = 0; i < maxLinks; i++) {
    const legLink = legacyLinks[i];
    const shLink = shadowLinks[i];
    if (legLink && !Number.isFinite(legLink.confidence)) fail('CONF_MAP_INPUT_INVALID');
    if (shLink && !Number.isFinite(shLink.confidence)) fail('CONF_MAP_INPUT_INVALID');

    if (!legLink || !shLink || !linksHaveSameIdentity(legLink, shLink)) {
      linkClassCounts.YAPI_FARKI++;
      links.push({
        index: i,
        kind: sanitizeKind(legLink?.kind ?? shLink?.kind),
        legacyConfidence: Number.isFinite(legLink?.confidence) ? legLink.confidence : null,
        nativeConfidence: Number.isFinite(shLink?.confidence) ? shLink.confidence : null,
        class: 'YAPI_FARKI',
        reasonCodes: []
      });
      continue;
    }

    const legacyConfidence = legLink.confidence;
    const nativeConfidence = shLink.confidence;
    let linkClass;
    let reasonCodes = [];
    if (nativeConfidence > legacyConfidence) {
      linkClass = 'NATIVE_HIGHER';
    } else if (nativeConfidence < legacyConfidence) {
      linkClass = 'NATIVE_STRICTER';
      const oldReasons = new Set(Array.isArray(legLink.reasons) ? legLink.reasons : []);
      const explicitCodes = shLink.obligationCodes ?? shLink.reasonCodes ?? [];
      const addedReasons = Array.isArray(shLink.reasons)
        ? shLink.reasons.filter((r) => !oldReasons.has(r))
        : [];
      const rawCodes =
        Array.isArray(explicitCodes) && explicitCodes.length > 0
          ? explicitCodes
          : addedReasons.length > 0
            ? addedReasons
            : Array.isArray(shLink.reasons)
              ? shLink.reasons
              : [];
      reasonCodes = sanitizeReasonList(rawCodes);
      if (reasonCodes.length === 0) reasonCodes = ['NATIVE_STRICTER_UNCLASSIFIED'];
      for (const code of reasonCodes) caseReasons.add(code);
    } else {
      linkClass = 'ESIT';
    }
    linkClassCounts[linkClass]++;
    links.push({
      index: i,
      kind: sanitizeKind(legLink.kind),
      legacyConfidence,
      nativeConfidence,
      class: linkClass,
      reasonCodes
    });
  }

  for (const code of sanitizeReasonList(shadowDoc.obligationCodes ?? shadowDoc.reasonCodes ?? shadowDoc.blockerCodes)) {
    caseReasons.add(code);
  }
  if (caseReasons.size === 0 && shadowDoc.chainConfidence < legacyDoc.chainConfidence) {
    caseReasons.add('NATIVE_STRICTER_UNCLASSIFIED');
  }

  const legacyConfidence = legacyDoc.chainConfidence;
  const nativeConfidence = shadowDoc.chainConfidence;
  let caseClass;
  if (lengthMismatch || linkClassCounts.YAPI_FARKI > 0) {
    caseClass = 'YAPI_FARKI';
  } else if (nativeConfidence > legacyConfidence || linkClassCounts.NATIVE_HIGHER > 0) {
    caseClass = 'NATIVE_HIGHER';
  } else if (nativeConfidence < legacyConfidence) {
    caseClass = 'NATIVE_STRICTER';
  } else {
    caseClass = 'ESIT';
  }

  return {
    id: caseId,
    legacyConfidence,
    nativeConfidence,
    legacyCoreConfidence: Number.isFinite(legacyDoc.coreConfidence) ? legacyDoc.coreConfidence : null,
    nativeCoreConfidence: Number.isFinite(shadowDoc.coreConfidence) ? shadowDoc.coreConfidence : null,
    legacyDataConfidence: Number.isFinite(legacyDoc.dataConfidence) ? legacyDoc.dataConfidence : null,
    nativeDataConfidence: Number.isFinite(shadowDoc.dataConfidence) ? shadowDoc.dataConfidence : null,
    class: caseClass,
    reasonCodes: caseClass === 'NATIVE_STRICTER' ? [...caseReasons].sort() : [],
    linkClassCounts,
    links
  };
}

export function compareShadowOutputs({ legacy, shadow, json }) {
  if (!legacy || !shadow) fail('CONF_MAP_ARGUMENTS_REQUIRED');
  if (typeof legacy !== 'string' || !legacy.trim() || typeof shadow !== 'string' || !shadow.trim()) {
    fail('CONF_MAP_ARGUMENTS_INVALID');
  }
  if (json !== undefined && json !== null && (typeof json !== 'string' || !json.trim())) {
    fail('CONF_MAP_ARGUMENTS_INVALID');
  }

  const legacyDir = resolve(legacy);
  const shadowDir = resolve(shadow);
  if (legacyDir === shadowDir || inside(legacyDir, shadowDir) || inside(shadowDir, legacyDir)) {
    fail('CONF_MAP_OUTPUT_OVERLAP');
  }

  const jsonPath = json !== undefined && json !== null ? resolve(json) : null;
  if (jsonPath !== null) {
    if (inside(legacyDir, jsonPath) || inside(shadowDir, jsonPath)) {
      fail('CONF_MAP_OUTPUT_OVERLAP');
    }
  }

  const legacyIds = listCaseIds(legacyDir);
  const shadowIds = listCaseIds(shadowDir);
  const allCaseIds = [...new Set([...legacyIds, ...shadowIds])].sort();
  const legacyIdSet = new Set(legacyIds);
  const shadowIdSet = new Set(shadowIds);

  const cases = [];
  const caseClassCounts = { ESIT: 0, NATIVE_STRICTER: 0, NATIVE_HIGHER: 0, YAPI_FARKI: 0 };
  const linkClassCounts = { ESIT: 0, NATIVE_STRICTER: 0, NATIVE_HIGHER: 0, YAPI_FARKI: 0 };
  const caseReasonCodeCounts = {};
  const linkReasonCodeCounts = {};

  for (const caseId of allCaseIds) {
    if (!legacyIdSet.has(caseId) || !shadowIdSet.has(caseId)) {
      caseClassCounts.YAPI_FARKI++;
      linkClassCounts.YAPI_FARKI++;
      cases.push({
        id: caseId,
        legacyConfidence: null,
        nativeConfidence: null,
        legacyCoreConfidence: null,
        nativeCoreConfidence: null,
        legacyDataConfidence: null,
        nativeDataConfidence: null,
        class: 'YAPI_FARKI',
        reasonCodes: [],
        linkClassCounts: { ESIT: 0, NATIVE_STRICTER: 0, NATIVE_HIGHER: 0, YAPI_FARKI: 1 },
        links: []
      });
      continue;
    }

    const legacyDoc = readJsonFile(join(legacyDir, `${caseId}.json`));
    const shadowDoc = readJsonFile(join(shadowDir, `${caseId}.json`));

    const compared = isShadowDiffRecord(shadowDoc)
      ? compareCaseWithShadowDiff(caseId, legacyDoc, shadowDoc)
      : compareCaseWithProjectedCase(caseId, legacyDoc, shadowDoc);

    caseClassCounts[compared.class]++;
    for (const cls of SHADOW_COMPARE_CLASSES) {
      linkClassCounts[cls] += compared.linkClassCounts[cls];
    }
    if (compared.class === 'NATIVE_STRICTER') {
      for (const code of compared.reasonCodes) {
        caseReasonCodeCounts[code] = (caseReasonCodeCounts[code] ?? 0) + 1;
      }
    }
    for (const link of compared.links) {
      if (link.class === 'NATIVE_STRICTER') {
        for (const code of link.reasonCodes) {
          linkReasonCodeCounts[code] = (linkReasonCodeCounts[code] ?? 0) + 1;
        }
      }
    }
    cases.push(compared);
  }

  const sortedCaseReasons = Object.fromEntries(
    Object.entries(caseReasonCodeCounts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );
  const sortedLinkReasons = Object.fromEntries(
    Object.entries(linkReasonCodeCounts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );

  const totalLinks =
    linkClassCounts.ESIT +
    linkClassCounts.NATIVE_STRICTER +
    linkClassCounts.NATIVE_HIGHER +
    linkClassCounts.YAPI_FARKI;
  const yapiFarki = caseClassCounts.YAPI_FARKI + linkClassCounts.YAPI_FARKI;
  const nativeHigher = caseClassCounts.NATIVE_HIGHER + linkClassCounts.NATIVE_HIGHER;
  const passed = yapiFarki === 0 && nativeHigher === 0;
  const gate = {
    status: passed ? 'PASS' : 'FAIL',
    passed,
    yapiFarki,
    nativeHigher
  };
  const summary = {
    totalCases: cases.length,
    totalLinks,
    classCounts: caseClassCounts,
    caseClassCounts,
    linkClassCounts,
    reasonCodeCounts: sortedLinkReasons,
    linkReasonCodeCounts: sortedLinkReasons,
    caseReasonCodeCounts: sortedCaseReasons,
    gate
  };

  const report = {
    schema: 'trace.m3-shadow-compare/1',
    totalCases: cases.length,
    totalLinks,
    classCounts: caseClassCounts,
    caseClassCounts,
    linkClassCounts,
    reasonCodeCounts: sortedLinkReasons,
    linkReasonCodeCounts: sortedLinkReasons,
    caseReasonCodeCounts: sortedCaseReasons,
    gate,
    summary,
    cases
  };

  if (jsonPath !== null) {
    mkdirSync(dirname(jsonPath), { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  return report;
}

if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    const options = parseShadowCompareArgs(process.argv.slice(2));
    const report = compareShadowOutputs(options);
    console.log(JSON.stringify(report.summary));
    if (!report.gate.passed) {
      process.exitCode = 1;
    }
  } catch (error) {
    const code = typeof error?.message === 'string' && /^CONF_MAP_/.test(error.message)
      ? error.message
      : 'CONF_MAP_FAILED';
    console.error(code);
    process.exitCode = 1;
  }
}
