import { createPromotionPolicy } from '../policy.js';
import { nativeHttpShadowPolicy } from './http-shadow-policy.js';

/** Migration restriction only: the old score is never a native witness. */
export function nativeDataShadowPolicy(facts, legacyCase) {
  const base=nativeHttpShadowPolicy(facts,legacyCase),subjectCaps={...base.subjectCaps};
  for(const f of facts)if(f.type==='NODE'&&f.node.attributes.nativeData===true) {
    const a=f.node.attributes,branch=legacyCase.branches?.[a.legacyBranchIndex];
    const link=Number.isInteger(a.legacyLinkIndex)?legacyCase.links[a.legacyLinkIndex]:(Array.isArray(branch)?branch:branch?.links)?.[a.legacyBranchStepIndex];
    subjectCaps[f.node.id]=link?.confidence??0;
  }
  return createPromotionPolicy({...base,subjectCaps});
}
