import { createPromotionPolicy } from '../policy.js';
import { nativeRenderShadowPolicy } from './render-shadow-policy.js';

/** Legacy confidence is a ceiling, never a proof or a floor. */
export function nativeUijsShadowPolicy(facts, legacyCase) {
  const base=nativeRenderShadowPolicy(facts,legacyCase),subjectCaps={...base.subjectCaps};
  for(const f of facts)if(f.type==='NODE'&&f.node.attributes.nativeUijs===true) {
    const a=f.node.attributes,branch=legacyCase.branches?.[a.legacyBranchIndex];
    const link=Number.isInteger(a.legacyLinkIndex)?legacyCase.links[a.legacyLinkIndex]:(Array.isArray(branch)?branch:branch?.links)?.[a.legacyBranchStepIndex];
    subjectCaps[f.node.id]=Math.min(subjectCaps[f.node.id]??1,link?.confidence??0);
  }
  return createPromotionPolicy({...base,subjectCaps,proofProfiles:{...base.proofProfiles,
    UIJS_SOURCE_MODEL:{requiredKinds:['KNOWN_API_MODEL','SOURCE_FLOW','SOURCE_TARGET_IDENTITY'],cap:0.98}}});
}
