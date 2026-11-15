import { createPromotionPolicy } from '../policy.js';
import { nativeDiShadowPolicy } from './di-shadow-policy.js';

/** K7 migration ceilings are policy restrictions, never transport evidence. */
export function nativeHttpShadowPolicy(facts, legacyCase) {
  const di = nativeDiShadowPolicy(facts,legacyCase), subjectCaps = {...di.subjectCaps};
  for(const f of facts) if(f.type==='NODE' && f.node.attributes.nativeHttp === true) {
    const a=f.node.attributes,branch=legacyCase.branches?.[a.legacyBranchIndex];
    const link=Number.isInteger(a.legacyLinkIndex)?legacyCase.links[a.legacyLinkIndex]:(Array.isArray(branch)?branch:branch?.links)?.[a.legacyBranchStepIndex];
    subjectCaps[f.node.id]=link?.confidence??0;
  }
  return createPromotionPolicy({...di,subjectCaps});
}
