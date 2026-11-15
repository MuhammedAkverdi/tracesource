// Explicit EK4(C) gate. An observed parser decision alone cannot certify native
// request, source/build, host root or RAZOR_EMITTER. Never accept caller flags as
// capability registration. The actual host collector invokes this predicate.
export function parserAdmission(observation) {
  const reject = code => Object.freeze({ state:'UNVERIFIED', code, confirmedClaims:0 });
  if (observation?.responseBodyHashEqual !== true || observation.boundDocumentLoader !== true)
    return reject('UNVERIFIED_RW_S2_PARSER_RESPONSE_LOADER_MISMATCH');
  if (observation.snapshotPathEqual !== true || observation.snapshotNodeBound !== true)
    return reject('UNVERIFIED_RW_S2_PARSER_SNAPSHOT_PATH_MISMATCH');
  if (observation.mutationProfileSupported !== true || observation.observationComplete !== true ||
      observation.readStable !== true || observation.targetTouched !== false || observation.ancestorTouched !== false)
    return reject('UNVERIFIED_RW_S2_PARSER_MUTATION_HISTORY_MISSING');
  return Object.freeze({ state:'OBSERVED', code:'RW_S2_PARSER_REQUIRED_CHECKS_OBSERVED', confirmedClaims:0 });
}
