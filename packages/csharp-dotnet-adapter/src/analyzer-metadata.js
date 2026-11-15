import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileWithDotnetSdk, runDotnetSdkEngine } from './dotnet-sdk-backend.js';

// Exact reviewed binaries with attribute-only input contracts can use an absence
// witness. NuGet generators never inherit this exception by type/filename alone.
const triggers = new Map([
  ['System.Text.Json.SourceGeneration.JsonSourceGenerator', ['JsonSerializable', 'JsonSerializableAttribute']],
  ['System.Text.RegularExpressions.Generator.RegexGenerator', ['GeneratedRegex', 'GeneratedRegexAttribute']],
  ['Microsoft.Interop.LibraryImportGenerator', ['LibraryImport', 'LibraryImportAttribute']],
  ['Microsoft.Interop.ComInterfaceGenerator', ['GeneratedComInterface', 'GeneratedComInterfaceAttribute']],
  ['Microsoft.Interop.ComClassGenerator', ['GeneratedComClass', 'GeneratedComClassAttribute']],
  ['Microsoft.Interop.VtableIndexStubGenerator', ['VirtualMethodIndex', 'VirtualMethodIndexAttribute']],
  ['Microsoft.Interop.JavaScript.JSExportGenerator', ['JSExport', 'JSExportAttribute']],
  ['Microsoft.Interop.JavaScript.JSImportGenerator', ['JSImport', 'JSImportAttribute']],
  ['Microsoft.Extensions.Logging.Generators.LoggerMessageGenerator', ['LoggerMessage', 'LoggerMessageAttribute']],
  ['Microsoft.Extensions.Options.Generators.OptionsValidatorGenerator', ['OptionsValidator', 'OptionsValidatorAttribute']],
  ['System.ClientModel.SourceGeneration.ModelReaderWriterContextGenerator', ['ModelReaderWriterBuildable', 'ModelReaderWriterBuildableAttribute']]
]);
// Exact installed net9 generator binaries, not a filename/type-name allowlist.
// A new toolchain binary needs a new absence contract; origin/hash alone cannot
// authorize arbitrary code under an existing generator name.
const knownGeneratorHashes = new Set([
  '566a8a8da5c7b2a1b4bfee43e6575b31a622a7eb5c4b43d4482821a68d30e9f2',
  '32e252fee980dce2f5a60bd5c68abc599707d5697ac211f1126a7d1157e4d550',
  'c3e634c7df40c31e8cef0a2377c48366def92266156e3c01a5526974970edb0f',
  'aa579747ecde8726da992f5bfc37e6690fbc5ebfb02151abf69a22a9fd13a51a',
  '6388f4e1ce1e553177f4bfbdec40ec3dbbf286eae5b45f48032e9ca1958589bf',
  'c9306cc72a432452ffa5dbf164a2f4f3fd65345e8ef31153c4408288b1f5bc11',
  '9422d594e01e14102e711270180abe3cd2985409a96a5618600e306c604d8ad5',
  // ClientModel 1.6.1: Initialize roots emission in ForAttributeWithMetadataName;
  // an empty attribute collection cannot reach Emitter.Emit. IL and synthetic
  // csc absence oracle are recorded in the A2 contract artifact and regression.
  'b450ac6c864e03771b288a1b5f980acd0c615da83368fd27480939ae8994b461'
]);

function metadataRequest(request) {
  try {
    const tool = compileWithDotnetSdk(fileURLToPath(new URL('../engine/AnalyzerMetadata.cs', import.meta.url)),
      { additionalSources: [fileURLToPath(new URL('../engine/SdkRegexGeneration.cs', import.meta.url))] });
    const run = runDotnetSdkEngine(tool, [], { input: JSON.stringify(request), encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024 }, spawnSync);
    if (run.status !== 0) throw Error();
    const result = JSON.parse(run.stdout);
    return result;
  } catch (error) { if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error; throw Error('Compiler reference authority: REFERENCE_PATH_ANALYZER_METADATA_UNPROVEN.'); }
}

export function analyzerMetadata(analyzers, sources, options = { defines: [] }) {
  const result = metadataRequest({ analyzers, sources, options });
  if (!Array.isArray(result.analyzers) || result.analyzers.length !== analyzers.length || !Array.isArray(result.attributes)) throw Error('Compiler reference authority: REFERENCE_PATH_ANALYZER_METADATA_UNPROVEN.');
  return result;
}

export const SDK_REGEX_SHA256 = '6388f4e1ce1e553177f4bfbdec40ec3dbbf286eae5b45f48032e9ca1958589bf';
export function sdkRegexSources(projects, root) { return metadataRequest({ projects, root }); }

export function inertKnownGenerators(generators, attributes, sha256) {
  if (!knownGeneratorHashes.has(sha256)) return false;
  if (attributes.some(name => ['ALIAS_ATTRIBUTE_UNPROVEN', 'ATTRIBUTE_SYNTAX_UNPROVEN'].includes(name))) return false;
  return generators.every(name => triggers.has(name) && !triggers.get(name).some(attribute => attributes.includes(attribute)));
}
