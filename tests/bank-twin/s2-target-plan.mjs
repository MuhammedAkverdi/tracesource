// Deployment plan only. Source/build/receiving/action evidence still closes
// independently in the actual application bootstrap and per-request binding.
export function bankS2TargetPlan(profile, described) {
  const valid = t => t && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(t.mvid) &&
    Number.isInteger(t.token) && (t.token & 0xff000000) === 0x06000000 && (t.token & 0xffffff) !== 0;
  const targets = [];
  const add = t => {
    if (!valid(t) || targets.some(p => p.mvid === t.mvid && p.token === t.token)) throw Error('TWIN_S2_TARGET_IDENTITY');
    targets.push({ mvid: t.mvid, token: t.token });
    if (targets.length > 64) throw Error('TWIN_S2_TARGET_CAPACITY');
    return targets.length;
  };
  add(profile.targets?.[0]);
  if (!Array.isArray(described.methods) || !described.methods.length) throw Error('TWIN_S2_TARGET_METHODS');
  const kickoffs = [], bodies = [];
  for (const m of described.methods) {
    // Application Main is owned by the separate executable source lease.
    // It is not an MVC action and must not enter the action/body target map.
    if (!m.type.endsWith('Controller')) continue;
    const ordinal = add({ mvid: described.mvid, token: m.metadataToken });
    if (m.moveNextToken != null) {
      bodies.push({ mvid: described.mvid, token: m.moveNextToken });
      // Main has a compiler body but is not an MVC action kickoff.
      if (m.type.endsWith('Controller')) kickoffs.push(ordinal);
    }
  }
  if (targets.length === 1) throw Error('TWIN_S2_TARGET_METHODS');
  for (const body of bodies) add(body);
  const result = { ...profile, targets };
  delete result.browserBootstrap; delete result.async;
  if (kickoffs.length) {
    if (described.runtime?.dispatchers?.length !== 2) throw Error('TWIN_S2_ASYNC_RUNTIME');
    const builder = add(described.runtime.builder);
    const dispatchers = described.runtime.dispatchers.map(add);
    const completion = add(described.runtime.completion);
    result.async = { builder, dispatchers, completion, kickoffs };
  }
  // Old deployment plans remain valid but cannot provide an exact native
  // response-completion callback/IL witness. No controller ordinal is shifted.
  if (described.runtime?.responseCompletion) add(described.runtime.responseCompletion);
  return result;
}
