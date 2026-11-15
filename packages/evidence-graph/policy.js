import {
  EVIDENCE_GRAPH_ERROR_CODES,
  compareCanonicalStrings,
  failEvidenceGraph
} from './canonical-json.js';
import {
  CONTRADICTION_IMPACTS,
  EDGE_KINDS,
  EVIDENCE_KINDS,
  validateContradictionImpact,
  validateEdgeKind,
  validateEvidenceKind,
  validateTwoDecimalCap
} from './schema.js';

export const PROMOTION_POLICY_VERSION = '1';

export const KIND_CAP_V1 = Object.freeze({
  BINDS_HANDLER: 0.98,
  CALLS: 0.98,
  HTTP_DISPATCH: 0.96,
  MATCHES_ROUTE: 0.96,
  ROUTE_TO_ACTION: 0.96,
  RENDERS: 0.94,
  INVOKES_COMPONENT: 0.94,
  INCLUDES_PARTIAL: 0.94,
  USES_LAYOUT: 0.94,
  DI_REGISTERS: 0.94,
  DI_RESOLVES: 0.94,
  ACTIVATES: 0.94,
  USES_CLIENT: 0.94,
  REFIT_DISPATCH: 0.92,
  HANDLES_REQUEST: 0.94,
  QUERIES_DBSET: 0.94,
  MAPS_ENTITY: 0.94,
  MAPS_TABLE: 0.94,
  EXECUTES_SQL: 0.92,
  CALLS_PROCEDURE: 0.92,
  EXTERNAL_BOUNDARY: 0.92,
  RETURNS: 0.96,
  HAS_LOCAL_EFFECT: 0.94,
  MAY_AFFECT: 0.65,
  BLOCKS_PROOF: 0.65
});

function freezeProfile(requiredKinds, cap) {
  return Object.freeze({
    requiredKinds: Object.freeze([...requiredKinds]),
    cap
  });
}

export const PROOF_PROFILES_V1 = Object.freeze({
  // RFC-001 §1.2 Row 1: ROSLYN_SYMBOL + kaynak hedef + dogru kullanim baglami -> 0.98
  ROSLYN_SYMBOL_TARGET: freezeProfile(['ROSLYN_SYMBOL', 'SOURCE_TARGET_IDENTITY'], 0.98),
  // RFC-001 §1.2 Row 2: ROSLYN_OPERATION / SOURCE_TARGET_IDENTITY + akis -> 0.96
  ROSLYN_OPERATION_FLOW: freezeProfile(['ROSLYN_OPERATION', 'SOURCE_FLOW'], 0.96),
  ROSLYN_OPERATION_TARGET: freezeProfile(['ROSLYN_OPERATION', 'SOURCE_TARGET_IDENTITY'], 0.96),
  // RFC-001 §1.2 Row 3: METADATA + assembly/MVID ve imza -> 0.94
  METADATA_TARGET: freezeProfile(['METADATA', 'SOURCE_TARGET_IDENTITY'], 0.94),
  METADATA_API_MODEL: freezeProfile(['METADATA', 'KNOWN_API_MODEL'], 0.94),
  // RFC-001 §1.2 Row 4: DI_HISTORY + ACTIVATION_PROOF + tekil alici -> 0.94
  DI_DETERMINISTIC_ACTIVATION: freezeProfile(['DI_HISTORY', 'ACTIVATION_PROOF'], 0.94),
  // RFC-001 §1.2 Row 5: ROUTE_REGISTRATION + fiil/oncelik/origin eslemesi -> 0.96
  ROUTE_VERIFIED_REGISTRATION: freezeProfile(
    ['ROUTE_REGISTRATION', 'SOURCE_TARGET_IDENTITY'],
    0.96
  ),
  ROUTE_FLOW_REGISTRATION: freezeProfile(['ROUTE_REGISTRATION', 'SOURCE_FLOW'], 0.96),
  // RFC-001 §1.2 Row 6: EF_MODEL_EFFECT + tekil baglama ve tablo -> 0.94
  EF_VERIFIED_MODEL_EFFECT: freezeProfile(['EF_MODEL_EFFECT', 'SOURCE_TARGET_IDENTITY'], 0.94),
  EF_API_MODEL_EFFECT: freezeProfile(['EF_MODEL_EFFECT', 'KNOWN_API_MODEL'], 0.94),
  // RFC-001 §1.2 Row 7: STATIC_SQL_GRAMMAR + baglanti/cagri kaniti -> 0.92
  STATIC_SQL_VERIFIED: freezeProfile(['STATIC_SQL_GRAMMAR', 'SOURCE_FLOW'], 0.92),
  STATIC_SQL_TARGET: freezeProfile(['STATIC_SQL_GRAMMAR', 'SOURCE_TARGET_IDENTITY'], 0.92),
  // RFC-001 §1.2 Row 8: PACKAGE_RECIPE + sembol golgeleme kontrolu -> 0.92
  PACKAGE_RECIPE_VERIFIED: freezeProfile(['PACKAGE_RECIPE', 'SOURCE_TARGET_IDENTITY'], 0.92),
  PACKAGE_RECIPE_CLOSED_WORLD: freezeProfile(['PACKAGE_RECIPE', 'CLOSED_WORLD'], 0.92),
  // RFC-001 §1.1 / §3: Razor render closure & explicit terminal static proof bundles -> 0.94
  RAZOR_RENDER_VERIFIED: freezeProfile(['RAZOR_RENDER_PROOF', 'SOURCE_TARGET_IDENTITY'], 0.94),
  RAZOR_RENDER_CLOSED_WORLD: freezeProfile(['RAZOR_RENDER_PROOF', 'CLOSED_WORLD'], 0.94),
  EXPLICIT_TERMINAL_VERIFIED: freezeProfile(['EXPLICIT_TERMINAL', 'SOURCE_TARGET_IDENTITY'], 0.94),
  EXPLICIT_TERMINAL_CLOSED_WORLD: freezeProfile(['EXPLICIT_TERMINAL', 'CLOSED_WORLD'], 0.94),
  // RFC-001 §1.2 Row 9: SYNTAX_UNIQUE tek basina -> 0.88
  SYNTAX_UNIQUE_ONLY: freezeProfile(['SYNTAX_UNIQUE'], 0.88),
  // RFC-001 §1.2 Row 10: CONVENTION tek basina -> 0.65
  CONVENTION_ONLY: freezeProfile(['CONVENTION'], 0.65),
  // RFC-001 §1.2 Row 11: RUNTIME_OBSERVATION tek basina -> 0.00 (OBSERVED_ONLY)
  RUNTIME_OBSERVATION_ONLY: freezeProfile(['RUNTIME_OBSERVATION'], 0.0),
  // K4 (Ek A Madde 1): LEGACY_PASSTHROUGH -> LEGACY_MAPPER (tavan = min(kindCap, legacyCap))
  LEGACY_PASSTHROUGH: freezeProfile(['LEGACY_MAPPER'], 1.0)
});

export const BLOCKER_CAP_V1 = Object.freeze({
  VETO: 0,
  CAP_065: 0.65,
  CAP_045: 0.45
});

export const EVIDENCE_KIND_CAP_V1 = Object.freeze({
  ROSLYN_SYMBOL: 0.98,
  ROSLYN_OPERATION: 0.96,
  SOURCE_TARGET_IDENTITY: 0.98,
  SYNTAX_UNIQUE: 0.88,
  PACKAGE_RECIPE: 0.92,
  KNOWN_API_MODEL: 0.98,
  CONVENTION: 0.65,
  METADATA: 0.94,
  SOURCE_FLOW: 0.98,
  ROUTE_REGISTRATION: 0.96,
  DI_HISTORY: 0.94,
  ACTIVATION_PROOF: 0.94,
  RAZOR_RENDER_PROOF: 0.94,
  STATIC_SQL_GRAMMAR: 0.92,
  EF_MODEL_EFFECT: 0.94,
  CLOSED_WORLD: 0.98,
  EXPLICIT_TERMINAL: 0.94,
  EXCLUSIVITY_PROOF: 0.98,
  RUNTIME_OBSERVATION: 0.0,
  LEGACY_MAPPER: 1.0
});

export const CLOSURE_BUDGET_V1 = Object.freeze({
  maxNodes: 100000,
  maxEdges: 300000
});

export const PURE_RETURN_WHITELIST_V1 = Object.freeze({
  methods: Object.freeze(['Json', 'Ok', 'Content', 'View', 'PartialView']),
  payloads: Object.freeze(['literal', 'parameter', 'parametre', 'DTO'])
});

function policyFail(message, fieldPath) {
  failEvidenceGraph(EVIDENCE_GRAPH_ERROR_CODES.SCHEMA_INVALID, message, fieldPath);
}

function assertPlainPolicyObject(value, fieldPath) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    policyFail('Expected a plain object.', fieldPath);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    policyFail('Expected a plain object prototype.', fieldPath);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    policyFail('Symbol properties are forbidden in PromotionPolicy.', fieldPath);
  }
}

function validatePositiveSafeInt(value, fieldPath) {
  if (!Number.isSafeInteger(value) || value < 1) {
    policyFail('Expected a positive safe integer >= 1.', fieldPath);
  }
  return value;
}

export function validateClosureBudget(budget, fieldPath = 'promotionPolicy.budget') {
  assertPlainPolicyObject(budget, fieldPath);
  const allowedBudgetKeys = new Set(['maxNodes', 'maxEdges', 'maxDepth', 'maxBranches']);
  for (const key of Object.keys(budget)) {
    if (!allowedBudgetKeys.has(key)) {
      policyFail(`Unknown field "${key}" in policy.budget.`, `${fieldPath}.${key}`);
    }
    if (budget[key] === undefined) {
      policyFail(`Field "${key}" cannot be undefined in policy.budget.`, `${fieldPath}.${key}`);
    }
    validatePositiveSafeInt(budget[key], `${fieldPath}.${key}`);
  }
  return budget;
}

export function validatePromotionPolicy(policy, fieldPath = 'promotionPolicy') {
  assertPlainPolicyObject(policy, fieldPath);

  const requiredTopKeys = new Set(['version', 'kindCap', 'proofProfiles', 'blockerCap']);
  const optionalTopKeys = new Set([
    'budget',
    'maxNodes',
    'maxEdges',
    'requirePhysicalTable',
    'workspaceApiPrefixes',
    'internalApiPrefixes',
    'pureReturnWhitelist',
    'subjectCaps',
    'dataSubjectIds'
  ]);
  for (const key of Object.keys(policy)) {
    if (!requiredTopKeys.has(key) && !optionalTopKeys.has(key)) {
      policyFail(`Unknown field "${key}" in PromotionPolicy.`, `${fieldPath}.${key}`);
    }
    if (policy[key] === undefined) {
      policyFail(`Field "${key}" cannot be undefined.`, `${fieldPath}.${key}`);
    }
  }
  for (const reqKey of requiredTopKeys) {
    if (!Object.prototype.hasOwnProperty.call(policy, reqKey)) {
      policyFail(`Missing required field "${reqKey}" in PromotionPolicy.`, `${fieldPath}.${reqKey}`);
    }
  }

  // Migration-only ceilings: a policy may restrict a subject, never supply proof.
  if (Object.hasOwn(policy, 'subjectCaps')) {
    assertPlainPolicyObject(policy.subjectCaps, `${fieldPath}.subjectCaps`);
    for (const [id, cap] of Object.entries(policy.subjectCaps)) {
      if (!/^[a-f0-9]{64}$/u.test(id) || typeof cap !== 'number' || !Number.isFinite(cap) ||
          Object.is(cap, -0) || cap < 0 || cap > 1) policyFail('Invalid subject ceiling.', `${fieldPath}.subjectCaps`);
    }
  }
  if (Object.hasOwn(policy, 'dataSubjectIds') && (!Array.isArray(policy.dataSubjectIds) ||
      policy.dataSubjectIds.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)))) {
    policyFail('Invalid data subject identities.', `${fieldPath}.dataSubjectIds`);
  }

  if (Object.prototype.hasOwnProperty.call(policy, 'budget')) {
    validateClosureBudget(policy.budget, `${fieldPath}.budget`);
  }
  if (Object.prototype.hasOwnProperty.call(policy, 'maxNodes')) {
    validatePositiveSafeInt(policy.maxNodes, `${fieldPath}.maxNodes`);
  }
  if (Object.prototype.hasOwnProperty.call(policy, 'maxEdges')) {
    validatePositiveSafeInt(policy.maxEdges, `${fieldPath}.maxEdges`);
  }
  if (
    Object.prototype.hasOwnProperty.call(policy, 'requirePhysicalTable') &&
    typeof policy.requirePhysicalTable !== 'boolean'
  ) {
    policyFail('requirePhysicalTable must be a boolean.', `${fieldPath}.requirePhysicalTable`);
  }
  for (const prefixKey of ['workspaceApiPrefixes', 'internalApiPrefixes']) {
    if (Object.prototype.hasOwnProperty.call(policy, prefixKey)) {
      const list = policy[prefixKey];
      if (
        !Array.isArray(list) ||
        list.some((item) => typeof item !== 'string' || item.trim().length === 0)
      ) {
        policyFail(
          `${prefixKey} must be an array of non-empty strings.`,
          `${fieldPath}.${prefixKey}`
        );
      }
    }
  }

  if (
    typeof policy.version !== 'string' ||
    policy.version.length === 0 ||
    policy.version.trim() !== policy.version
  ) {
    policyFail('version must be a non-empty trimmed string.', `${fieldPath}.version`);
  }

  // Validate kindCap covers all EDGE_KINDS and no unknown keys
  const kindCapPath = `${fieldPath}.kindCap`;
  assertPlainPolicyObject(policy.kindCap, kindCapPath);
  for (const key of Object.keys(policy.kindCap)) {
    validateEdgeKind(key, `${kindCapPath}.${key}`);
    validateTwoDecimalCap(policy.kindCap[key], `${kindCapPath}.${key}`);
  }
  for (const edgeKind of EDGE_KINDS) {
    if (!Object.prototype.hasOwnProperty.call(policy.kindCap, edgeKind)) {
      policyFail(`Missing EdgeKind "${edgeKind}" in kindCap.`, `${kindCapPath}.${edgeKind}`);
    }
  }

  // Validate proofProfiles
  const profilesPath = `${fieldPath}.proofProfiles`;
  assertPlainPolicyObject(policy.proofProfiles, profilesPath);
  const profileNames = Object.keys(policy.proofProfiles);
  if (profileNames.length === 0) {
    policyFail('proofProfiles cannot be empty.', profilesPath);
  }
  for (const profileName of profileNames) {
    const pPath = `${profilesPath}.${profileName}`;
    if (profileName.length === 0 || profileName.trim() !== profileName) {
      policyFail('Profile name must be a non-empty trimmed string.', pPath);
    }
    const profile = policy.proofProfiles[profileName];
    assertPlainPolicyObject(profile, pPath);
    const profileKeys = Object.keys(profile);
    for (const k of profileKeys) {
      if (k !== 'requiredKinds' && k !== 'cap') {
        policyFail(`Unknown field "${k}" in proofProfile "${profileName}".`, `${pPath}.${k}`);
      }
    }
    if (!Object.prototype.hasOwnProperty.call(profile, 'requiredKinds')) {
      policyFail(`Missing required field "requiredKinds" in "${profileName}".`, `${pPath}.requiredKinds`);
    }
    if (!Object.prototype.hasOwnProperty.call(profile, 'cap')) {
      policyFail(`Missing required field "cap" in "${profileName}".`, `${pPath}.cap`);
    }
    if (!Array.isArray(profile.requiredKinds) || profile.requiredKinds.length === 0) {
      policyFail('requiredKinds must be a non-empty array of EvidenceKind.', `${pPath}.requiredKinds`);
    }
    const seenKinds = new Set();
    for (let i = 0; i < profile.requiredKinds.length; i++) {
      const evKind = validateEvidenceKind(
        profile.requiredKinds[i],
        `${pPath}.requiredKinds[${i}]`
      );
      if (seenKinds.has(evKind)) {
        policyFail(
          `Duplicate EvidenceKind "${evKind}" in requiredKinds.`,
          `${pPath}.requiredKinds[${i}]`
        );
      }
      seenKinds.add(evKind);
    }
    validateTwoDecimalCap(profile.cap, `${pPath}.cap`);

    if (profileName === 'LEGACY_PASSTHROUGH') {
      if (
        profile.requiredKinds.length !== 1 ||
        profile.requiredKinds[0] !== 'LEGACY_MAPPER'
      ) {
        policyFail(
          'LEGACY_PASSTHROUGH proofProfile must require ["LEGACY_MAPPER"] exclusively.',
          `${pPath}.requiredKinds`
        );
      }
    }
  }

  // Validate blockerCap covers all CONTRADICTION_IMPACTS and no unknown keys
  const blockerCapPath = `${fieldPath}.blockerCap`;
  assertPlainPolicyObject(policy.blockerCap, blockerCapPath);
  for (const key of Object.keys(policy.blockerCap)) {
    validateContradictionImpact(key, `${blockerCapPath}.${key}`);
    validateTwoDecimalCap(policy.blockerCap[key], `${blockerCapPath}.${key}`);
  }
  for (const impact of CONTRADICTION_IMPACTS) {
    if (!Object.prototype.hasOwnProperty.call(policy.blockerCap, impact)) {
      policyFail(
        `Missing ContradictionImpact "${impact}" in blockerCap.`,
        `${blockerCapPath}.${impact}`
      );
    }
  }
  if (policy.blockerCap.VETO !== 0) {
    policyFail('blockerCap.VETO must be 0.', `${blockerCapPath}.VETO`);
  }

  return policy;
}

export function createPromotionPolicy(input) {
  validatePromotionPolicy(input, 'promotionPolicy');

  const kindCapOut = {};
  for (const edgeKind of [...EDGE_KINDS].sort(compareCanonicalStrings)) {
    kindCapOut[edgeKind] = input.kindCap[edgeKind];
  }

  const profilesOut = {};
  for (const profileName of Object.keys(input.proofProfiles).sort(compareCanonicalStrings)) {
    const profile = input.proofProfiles[profileName];
    profilesOut[profileName] = Object.freeze({
      requiredKinds: Object.freeze([...profile.requiredKinds]),
      cap: profile.cap
    });
  }

  const blockerCapOut = {
    VETO: input.blockerCap.VETO,
    CAP_065: input.blockerCap.CAP_065,
    CAP_045: input.blockerCap.CAP_045
  };

  const budgetOut = Object.prototype.hasOwnProperty.call(input, 'budget')
    ? Object.freeze({ ...input.budget })
    : CLOSURE_BUDGET_V1;

  const out = {
    version: input.version,
    kindCap: Object.freeze(kindCapOut),
    proofProfiles: Object.freeze(profilesOut),
    blockerCap: Object.freeze(blockerCapOut),
    budget: budgetOut
  };
  if (Object.hasOwn(input, 'subjectCaps')) out.subjectCaps = Object.freeze({ ...input.subjectCaps });
  if (Object.hasOwn(input, 'dataSubjectIds')) out.dataSubjectIds = Object.freeze([...new Set(input.dataSubjectIds)].sort());

  if (Object.prototype.hasOwnProperty.call(input, 'maxNodes')) {
    out.maxNodes = input.maxNodes;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'maxEdges')) {
    out.maxEdges = input.maxEdges;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'requirePhysicalTable')) {
    out.requirePhysicalTable = input.requirePhysicalTable;
  }
  if (Object.prototype.hasOwnProperty.call(input, 'workspaceApiPrefixes')) {
    out.workspaceApiPrefixes = Object.freeze([...input.workspaceApiPrefixes]);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'internalApiPrefixes')) {
    out.internalApiPrefixes = Object.freeze([...input.internalApiPrefixes]);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'pureReturnWhitelist')) {
    out.pureReturnWhitelist = Object.freeze({ ...input.pureReturnWhitelist });
  }

  return Object.freeze(out);
}

export const PROMOTION_POLICY_V1 = createPromotionPolicy({
  version: PROMOTION_POLICY_VERSION,
  kindCap: KIND_CAP_V1,
  proofProfiles: PROOF_PROFILES_V1,
  blockerCap: BLOCKER_CAP_V1,
  budget: CLOSURE_BUDGET_V1
});

export const DEFAULT_PROMOTION_POLICY = PROMOTION_POLICY_V1;
export const PromotionPolicyV1 = PROMOTION_POLICY_V1;

// Validate all EvidenceKinds have a cap entry in EVIDENCE_KIND_CAP_V1
for (const kind of EVIDENCE_KINDS) {
  if (!Object.prototype.hasOwnProperty.call(EVIDENCE_KIND_CAP_V1, kind)) {
    throw new Error(`Missing EVIDENCE_KIND_CAP_V1 entry for ${kind}`);
  }
}
