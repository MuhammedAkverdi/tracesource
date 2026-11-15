// Inputs of the pinned SDK's Microsoft.CSharp.Core.targets Csc task. Never
// silently replace a populated, unmodelled semantic input with Roslyn defaults.
const modelled = ['AllowUnsafeBlocks', 'CheckForOverflowUnderflow', 'Nullable', 'Optimize', 'Deterministic',
  'PlatformTarget', 'Prefer32Bit', 'WarningLevel', 'TreatWarningsAsErrors', 'NoWarn', 'WarningsAsErrors',
  'WarningsNotAsErrors', 'StartupObject', 'GenerateDocumentationFile', 'DocumentationFile', 'NoCompilerStandardLib'];
const unsupported = ['Features', 'InterceptorsNamespaces', 'InterceptorsPreviewNamespaces', 'CompilerResponseFile',
  'AdditionalLibPaths', 'CscEnvironment', 'CscToolPath', 'CscToolExe', 'ModuleAssemblyName', 'KeyContainerName',
  'KeyOriginatorFile', 'AssemblyOriginatorKeyFile', 'CodeAnalysisRuleSet', 'ResolvedCodeAnalysisRuleSet', 'AppConfigForCompiler', 'PathMap'];
const switches = ['DelaySign', 'PublicSign', 'DisableSdkPath', 'ProduceOnlyReferenceAssembly',
  'SkipCompilerExecution', '_SkipAnalyzers'];
const execution = ['RunAnalyzers', 'RunAnalyzersDuringBuild'];
export const compilerOptionProperties = [...modelled, ...unsupported, ...switches, ...execution];
const reject = () => { throw Error('Compiler reference authority: REFERENCE_PATH_COMPILER_OPTIONS_UNSUPPORTED.'); };

export function compilerOptions(properties, parseOptions, outputKind) {
  const values = {};
  for (const name of compilerOptionProperties) {
    if (typeof properties[name] !== 'string') reject();
    values[name] = properties[name].trim();
  }
  const bool = name => {
    const value = values[name].toLowerCase();
    if (!['', 'true', 'false'].includes(value)) reject();
    return value === 'true';
  };
  if (unsupported.some(name => values[name]) || switches.some(bool) ||
      execution.some(name => values[name] && !bool(name)) || !bool('NoCompilerStandardLib')) reject();
  // Use Roslyn's own command-line parser in both consumers, including diagnostic
  // defaults, nullable modes and DocumentationMode. These arguments contain no
  // references, response files, customer paths or executable extensions.
  const args = ['-noconfig', '-nostdlib+', `-target:${outputKind}`];
  if (!parseOptions) reject();
  args.push(`-langversion:${parseOptions.languageVersion}`, `-define:${parseOptions.preprocessorSymbols.join(';')}`);
  for (const [name, flag] of [['AllowUnsafeBlocks', 'unsafe'], ['CheckForOverflowUnderflow', 'checked'],
    ['Optimize', 'optimize'], ['Deterministic', 'deterministic'], ['TreatWarningsAsErrors', 'warnaserror']])
    args.push(`-${flag}${bool(name) ? '+' : '-'}`);
  if (values.Nullable) {
    if (!['disable', 'enable', 'warnings', 'annotations'].includes(values.Nullable.toLowerCase())) reject();
    args.push(`-nullable:${values.Nullable.toLowerCase()}`);
  }
  const platform = (values.PlatformTarget || 'anycpu').toLowerCase();
  if (!['anycpu', 'x86', 'x64', 'arm', 'arm64', 'itanium', 'anycpu32bitpreferred'].includes(platform)) reject();
  args.push(`-platform:${platform === 'anycpu' && bool('Prefer32Bit') ? 'anycpu32bitpreferred' : platform}`);
  if (values.WarningLevel) {
    if (!/^\d{1,4}$/u.test(values.WarningLevel)) reject();
    args.push(`-warn:${values.WarningLevel}`);
  }
  for (const [name, flag] of [['NoWarn', 'nowarn'], ['WarningsAsErrors', 'warnaserror'], ['WarningsNotAsErrors', 'warnaserror-']]) {
    if (!values[name]) continue;
    const ids = values[name].split(/[;,\s]+/u).filter(Boolean);
    if (ids.some(id => !/^[A-Za-z]*\d+$/u.test(id))) reject();
    args.push(`-${flag}:${ids.join(',')}`);
  }
  if (values.StartupObject) {
    if (!/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/u.test(values.StartupObject)) reject();
    args.push(`-main:${values.StartupObject}`);
  }
  if (bool('GenerateDocumentationFile') || values.DocumentationFile) args.push('-doc:__trace_documentation__.xml');
  return { authority: 'MSBUILD_CSC_OPTIONS', properties: values, arguments: args };
}
