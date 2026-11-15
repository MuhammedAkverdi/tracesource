import { LANGUAGE_ADAPTER_SDK_FORMAT_VERSION } from '../../language-adapter-sdk/src/index.js';

export const CSHARP_ADAPTER_DESCRIPTOR = Object.freeze({
  sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  adapterId: 'trace.csharp-adapter',
  adapterVersion: '1.1.0',
  languageId: 'csharp',
  capabilities: [
    'SOURCE_UNITS',
    'SYMBOLS',
    'TYPES',
    'CALLABLES',
    'CALL_RELATIONS',
    'ROUTES',
    'DATA_ACCESS',
    'RUNTIME_CORRELATION'
  ],
  sourceExtensions: ['.cs'],
  contractMetadata: {
    engine: 'roslyn-compiler-api',
    target: 'csharp-dotnet'
  }
});

export const CSHARP_VERIFIER_DESCRIPTOR = Object.freeze({
  sdkFormatVersion: LANGUAGE_ADAPTER_SDK_FORMAT_VERSION,
  verifierId: 'trace.csharp-semantic-verifier',
  verifierVersion: '1.1.0',
  languageId: 'csharp',
  capabilities: [
    'SOURCE_UNITS',
    'SYMBOLS',
    'TYPES',
    'CALLABLES',
    'CALL_RELATIONS',
    'ROUTES',
    'DATA_ACCESS',
    'RUNTIME_CORRELATION'
  ],
  nodeKinds: ['module', 'type', 'callable', 'member', 'endpoint', 'data_entity', 'data_table'],
  relationKinds: ['contains', 'declares', 'calls', 'implements', 'extends', 'routes_to', 'references', 'reads', 'maps_to'],
  contractMetadata: {
    engine: 'roslyn-compiler-api',
    target: 'csharp-dotnet'
  }
});
