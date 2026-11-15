import { LANGUAGE_ADAPTER_SDK_FORMAT_VERSION } from '../../language-adapter-sdk/src/index.js';
const capabilities = Object.freeze(['SOURCE_UNITS', 'SYMBOLS', 'TYPES', 'CALLABLES', 'CALL_RELATIONS']);
const contractMetadata = Object.freeze({ engine: 'kotlin-k2-fir', target: 'kotlin-jvm', scope: 'explicit-single-source-universe' });
export const KOTLIN_ADAPTER_DESCRIPTOR = Object.freeze({
  sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  adapterId: 'trace.kotlin-adapter', adapterVersion: '1.0.0', languageId: 'kotlin',
  capabilities, sourceExtensions: Object.freeze(['.kt']), contractMetadata
});
export const KOTLIN_VERIFIER_DESCRIPTOR = Object.freeze({
  sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  verifierId: 'trace.kotlin-semantic-verifier', verifierVersion: '1.0.0', languageId: 'kotlin',
  capabilities, nodeKinds: Object.freeze(['module', 'type', 'callable', 'member']),
  relationKinds: Object.freeze(['contains', 'calls']), contractMetadata
});
