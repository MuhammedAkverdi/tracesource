// A3 policy only. This module cannot authenticate a witness or issue CONFIRMED.
// The consumer must obtain these facts from S2's host verifier, never JSON/page input.
const ids = ['responseInstance', 'renderInstance', 'pageInstance', 'segmentInstance',
  'nodeInstance', 'documentInstance', 'generation', 'attempt', 'snapshotInstance', 'emitterInstance'];
const hex = /^[a-f0-9]{64}$/u;
const opaque = value => Number.isSafeInteger(value) && value > 0 ||
  typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const deny = reason => Object.freeze({ usable: false, reason, classification: null });
const region = value => value && integer(value.start) && integer(value.length) && value.length > 0 &&
  Number.isSafeInteger(value.start + value.length);
const sameRegion = (a, b) => a.start === b.start && a.length === b.length;

export function classifyA3RuntimeFacts(facts, expected) {
  // Expected context comes from the native browser attempt and pinned source set.
  // S2 v0 lacks this certificate; final-writer ranges alone must fail here.
  if (!facts || !expected || facts.state !== 'CONFIRMED') return deny('A3_RUNTIME_WITNESS_UNCONFIRMED');
  if (!ids.every(key => (key === 'generation' ? integer(expected[key]) : opaque(expected[key])) &&
      facts[key] === expected[key])) return deny('A3_RUNTIME_RENDER_IDENTITY_MISMATCH');
  if (facts.closed !== true || facts.fault !== false) return deny('A3_RUNTIME_RENDER_INCOMPLETE');
  for (const key of ['sourceClosure', 'outputLineage', 'parserLineage', 'helperLineage'])
    if (facts[key] !== 'CONFIRMED') return deny('A3_RUNTIME_LINEAGE_MISSING');
  if (!integer(expected.domRevision) || facts.domRevision !== expected.domRevision)
    return deny('A3_RUNTIME_DOM_CHANGED');
  const source = expected.source;
  if (!source || !['snapshotSha256', 'candidateId', 'sourceSha256'].every(key => hex.test(source[key] ?? '')) ||
      !opaque(source.compiledViewInstance) || !Array.isArray(source.regions) || source.regions.length === 0 ||
      source.regions.length > 4096 || !source.regions.every(region)) return deny('A3_RUNTIME_SOURCE_CONTEXT_INVALID');
  const sorted = [...source.regions].sort((a, b) => a.start - b.start);
  if (sorted.some((item, index) => index > 0 && item.start < sorted[index - 1].start + sorted[index - 1].length))
    return deny('A3_RUNTIME_SOURCE_CONTEXT_INVALID');
  if (facts.source?.snapshotSha256 !== source.snapshotSha256 || facts.source?.sourceSha256 !== source.sourceSha256 ||
      facts.source?.compiledViewInstance !== source.compiledViewInstance)
    return deny('A3_RUNTIME_SOURCE_IDENTITY_MISMATCH');
  // A byte-identical second view is still a distinct source; never pick by output.
  if (!Array.isArray(facts.candidateIds) || facts.candidateIds.length !== 1 || facts.candidateIds[0] !== source.candidateId)
    return deny('A3_RUNTIME_SOURCE_AMBIGUOUS');
  if (facts.nodeBinding !== 'EXACT' || !region(facts.parserRange) || !region(expected.parserRange) ||
      !sameRegion(facts.parserRange, expected.parserRange)) return deny('A3_RUNTIME_ELEMENT_MISSING');
  if (facts.helpers?.state !== 'COMPLETE' || !integer(facts.helpers.count) || facts.helpers.count > 1024 ||
      !Array.isArray(facts.helpers.executions) || facts.helpers.executions.length !== facts.helpers.count)
    return deny('A3_RUNTIME_HELPER_SET_INCOMPLETE');
  const helpers = new Set();
  for (const helper of facts.helpers.executions) {
    if (!opaque(helper?.instance) || helpers.has(helper.instance) ||
        !['CUSTOM', 'FRAMEWORK'].includes(helper.kind)) return deny('A3_RUNTIME_HELPER_SET_INCOMPLETE');
    helpers.add(helper.instance);
  }
  if (!Array.isArray(facts.ranges) || facts.ranges.length === 0 || facts.ranges.length > 8192)
    return deny('A3_RUNTIME_OUTPUT_INCOMPLETE');
  let cursor = expected.parserRange.start;
  const seenRegions = new Set();
  let transform = facts.helpers.executions.some(helper => helper.kind === 'CUSTOM');
  for (const range of facts.ranges) {
    if (!range || !integer(range.Start) || !integer(range.Length) || range.Length <= 0 ||
        range.Start !== cursor || !Number.isSafeInteger(range.Start + range.Length) ||
        !opaque(range.Occurrence) || range.Page !== expected.pageInstance || !opaque(range.Site) ||
        !['Literal', 'Expression', 'TagHelper'].includes(range.Kind) ||
        !Array.isArray(range.Regions) || range.Regions.length === 0 || range.Regions.length > 4096)
      return deny('A3_RUNTIME_OUTPUT_INCOMPLETE');
    cursor += range.Length;
    for (const item of range.Regions) {
      if (!region(item) || item.candidateId !== source.candidateId || item.sourceSha256 !== source.sourceSha256)
        return deny('A3_RUNTIME_SOURCE_REGION_MISMATCH');
      const index = source.regions.findIndex(value => sameRegion(value, item));
      if (index < 0) return deny('A3_RUNTIME_SOURCE_REGION_MISMATCH');
      seenRegions.add(index);
    }
    transform ||= range.Kind !== 'Literal';
  }
  if (cursor !== expected.parserRange.start + expected.parserRange.length || seenRegions.size !== source.regions.length)
    return deny('A3_RUNTIME_OUTPUT_INCOMPLETE');
  // Parser repair/dynamic source and other static guards remain separate vetoes.
  if (source.candidateClass !== 'LITERAL') transform = true;
  return Object.freeze({ usable: true, reason: null, classification: transform ? 'TRANSFORM' : 'LITERAL' });
}
