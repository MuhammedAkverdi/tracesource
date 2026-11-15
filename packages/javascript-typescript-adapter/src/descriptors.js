import { LANGUAGE_ADAPTER_SDK_FORMAT_VERSION } from '../../language-adapter-sdk/src/index.js';

export const JAVASCRIPT_ADAPTER_DESCRIPTOR = Object.freeze({
  sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  adapterId: 'trace.javascript-adapter',
  adapterVersion: '1.0.5',
  languageId: 'javascript',
  capabilities: [
    'SOURCE_UNITS',
    'SYMBOLS',
    'TYPES',
    'CALLABLES',
    'CALL_RELATIONS',
    'ROUTES',
    'RUNTIME_CORRELATION'
  ],
  sourceExtensions: ['.js', '.jsx'],
  contractMetadata: {
    engine: 'typescript-compiler-api',
    target: 'javascript'
  }
});

export const JAVASCRIPT_VERIFIER_DESCRIPTOR = Object.freeze({
  sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  verifierId: 'trace.javascript-semantic-verifier',
  verifierVersion: '1.0.5',
  languageId: 'javascript',
  capabilities: [
    'SOURCE_UNITS',
    'SYMBOLS',
    'TYPES',
    'CALLABLES',
    'CALL_RELATIONS',
    'ROUTES',
    'RUNTIME_CORRELATION'
  ],
  nodeKinds: ['module', 'type', 'callable', 'member', 'endpoint'],
  relationKinds: ['contains', 'declares', 'calls', 'implements', 'extends', 'routes_to', 'references'],
  contractMetadata: {
    engine: 'typescript-compiler-api',
    target: 'javascript'
  }
});

export const TYPESCRIPT_ADAPTER_DESCRIPTOR = Object.freeze({
  sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  adapterId: 'trace.typescript-adapter',
  adapterVersion: '1.0.5',
  languageId: 'typescript',
  capabilities: [
    'SOURCE_UNITS',
    'SYMBOLS',
    'TYPES',
    'CALLABLES',
    'CALL_RELATIONS',
    'ROUTES',
    'RUNTIME_CORRELATION'
  ],
  sourceExtensions: ['.ts', '.tsx'],
  contractMetadata: {
    engine: 'typescript-compiler-api',
    target: 'typescript'
  }
});

export const TYPESCRIPT_VERIFIER_DESCRIPTOR = Object.freeze({
  sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  verifierId: 'trace.typescript-semantic-verifier',
  verifierVersion: '1.0.5',
  languageId: 'typescript',
  capabilities: [
    'SOURCE_UNITS',
    'SYMBOLS',
    'TYPES',
    'CALLABLES',
    'CALL_RELATIONS',
    'ROUTES',
    'RUNTIME_CORRELATION'
  ],
  nodeKinds: ['module', 'type', 'callable', 'member', 'endpoint'],
  relationKinds: ['contains', 'declares', 'calls', 'implements', 'extends', 'routes_to', 'references'],
  contractMetadata: {
    engine: 'typescript-compiler-api',
    target: 'typescript'
  }
});
