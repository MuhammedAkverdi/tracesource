// Capability authority belongs to certified host collectors, not JSON, Activity,
// listener names, a runtime version, or the presence of an MVID/token.
// No S2 collector is certified by the S1 runtime matrix.
const missing = Object.freeze({
  ROOT_REQUEST: ['S2_G6_REQUEST', 'UNVERIFIED_RW_S2_HOST_REQUEST_BINDING_MISSING'],
  REQUEST_TRANSPORT: ['S2_GR_TRANSPORT', 'UNVERIFIED_RW_S2_HOST_TRANSPORT_BINDING_MISSING'],
  METHOD_INVOCATION: ['S2_GC_CONTROLLER', 'UNVERIFIED_RW_S2_ACTION_INVOCATION_MISSING'],
  BUILD_CLOSURE: ['S2_G8_BUILD', 'UNVERIFIED_RW_S2_BUILD_CLOSURE_MISSING'],
  RAZOR_EMITTER: ['S2_GE_EMITTER', 'UNVERIFIED_RW_S2_EMITTER_BINDING_MISSING'],
  PARSER_NODE: ['S2_GD_DOM', 'UNVERIFIED_RW_S2_DOM_BINDING_MISSING'],
  API_TRANSPORT_ORIGIN: ['S2_GB_TRANSPORT_ORIGIN', 'UNVERIFIED_RW_S2_API_TRANSPORT_ORIGIN_MISSING'],
  SERVICE_INVOCATION: ['S2_GS_SERVICE', 'UNVERIFIED_RW_S2_SERVICE_INVOCATION_MISSING']
});

export function requireS2Capability(name) {
  const [gate, code] = Object.hasOwn(missing, name) ? missing[name]
    : ['S2_GP_PROCESS', 'UNVERIFIED_RW_S2_CAPABILITY_UNKNOWN'];
  return Object.freeze({ state: 'UNVERIFIED', gate, code, confirmedClaims: 0 });
}

export function runtimeWitnessS2Capabilities() {
  return Object.freeze(Object.keys(missing).map(name => Object.freeze({ name, ...requireS2Capability(name) })));
}

// Intentionally no registration/enable API: untrusted callers must not turn a
// certificate-shaped object or "supported: true" into executable evidence.
// Replace an entry only together with its actual collector + independent tests.
