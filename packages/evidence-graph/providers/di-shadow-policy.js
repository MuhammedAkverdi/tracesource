import { createPromotionPolicy, PROMOTION_POLICY_V1 } from '../policy.js';

/** K7 migration ceiling is policy input, never native DI evidence. */
export function nativeDiShadowPolicy(facts, legacyCase) {
  const subjectCaps = {};
  const dataSubjectIds = [];
  for (const fact of facts) if (fact.type === 'NODE' && fact.node.attributes.nativeDi === true) {
    const a = fact.node.attributes;
    const branch = legacyCase.branches?.[a.legacyBranchIndex];
    const link = Number.isInteger(a.legacyLinkIndex) ? legacyCase.links[a.legacyLinkIndex] :
      (Array.isArray(branch) ? branch : branch?.links)?.[a.legacyBranchStepIndex];
    subjectCaps[fact.node.id] = link?.confidence ?? 0;
    if (link?.kind === 'REPOSITORY' || link?.segment === 'DATA') dataSubjectIds.push(fact.node.id);
  }
  return createPromotionPolicy({ ...PROMOTION_POLICY_V1, subjectCaps, dataSubjectIds });
}
