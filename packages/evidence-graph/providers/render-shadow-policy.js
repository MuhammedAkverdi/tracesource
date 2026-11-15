import { createPromotionPolicy, PROMOTION_POLICY_V1 } from '../policy.js';
import { nativeDataShadowPolicy } from './data-shadow-policy.js';

/** Migration ceiling only. Old confidence can never strengthen native evidence. */
export function nativeRenderShadowPolicy(facts, legacyCase) {
  const base=nativeDataShadowPolicy(facts,legacyCase),subjectCaps={...base.subjectCaps};
  for(const f of facts)if(f.type==='NODE'&&f.node.attributes.nativeRender===true) {
    const a=f.node.attributes,branch=legacyCase.branches?.[a.legacyBranchIndex];
    const link=Number.isInteger(a.legacyLinkIndex)?legacyCase.links[a.legacyLinkIndex]:(Array.isArray(branch)?branch:branch?.links)?.[a.legacyBranchStepIndex];
    subjectCaps[f.node.id]=Math.min(link?.confidence??0,PROMOTION_POLICY_V1.proofProfiles.RAZOR_RENDER_VERIFIED.cap);
  }
  return createPromotionPolicy({...base,subjectCaps});
}
