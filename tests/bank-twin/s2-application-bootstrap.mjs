import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { bankS2TargetPlan } from './s2-target-plan.mjs';
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const identity = t => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(t?.mvid ?? '') &&
  Number.isInteger(t.token) && (t.token & 0xff000000) === 0x06000000 && (t.token & 0xffffff) !== 0;

export function recipeCaptureFailure(error) {
  const code=String(error?.stdout ?? '').trim();
  return ['UNVERIFIED_RW_S2_RECIPE_CAPTURE_RUNTIME_ALIAS','UNVERIFIED_RW_S2_RECIPE_CAPTURE_LANGUAGE',
    'UNVERIFIED_RW_S2_RECIPE_CAPTURE_OUTPUT'].includes(code) ? code : 'TWIN_S2_RECIPE_CAPTURE_FAILED';
}

export function withApplicationBootstrap(profile, description, file, sha256) {
  const methods = description?.methods?.filter(m => m.type === 'Program' && m.name === 'LaunchTarget') ?? [];
  const target = { mvid: description?.mvid, token: methods[0]?.metadataToken };
  if (methods.length !== 1 || !identity(target) || !/^[a-f0-9]{64}$/u.test(sha256) ||
      typeof file !== 'string' || file.includes('\\') || file.startsWith('/') || file.includes(':') ||
      file.split('/').some(p => !p || p === '.' || p === '..') || !file.endsWith('.dll'))
    throw Error('TWIN_S2_BOOTSTRAP_IDENTITY');
  if (profile.targets.some(t => t.mvid === target.mvid && t.token === target.token) || profile.targets.length >= 64)
    throw Error('TWIN_S2_BOOTSTRAP_TARGET_CAPACITY');
  // Appending preserves every existing controller/body/CLR ordinal.
  return { ...profile, targets: [...profile.targets, target], browserBootstrap: { file, sha256, mvid: target.mvid } };
}

export function buildBankBootstrapInputs({ run, dotnet, command, restoreSource }) {
  const source = join(run, 'runtime/src/Bank.Web');
  // Capture the evaluated compiler items from the SAME build that emits the
  // selected PE/PDB. No later build may select a different application image.
  const inputs = command(dotnet, ['msbuild', join(source, 'Bank.Web.csproj'), '-restore', '-t:Build',
    '-p:Configuration=Release', '-p:NuGetAudit=false', '-p:UseSharedCompilation=false',
    '-p:ProvideCommandLineArgs=true', '-p:EmitCompilerGeneratedFiles=true',
    '-p:CompilerGeneratedFilesOutputPath=' + join(source, 'obj/s2-generated'),
    '-p:RestoreSources=' + restoreSource, '-v:q', '-getItem:Compile,ReferencePath,CscCommandLineArgs',
    '-getProperty:AssemblyName,LangVersion,DefineConstants,Optimize,AllowUnsafeBlocks,OutputType,MSBuildProjectDirectory,CompilerGeneratedFilesOutputPath']);
  JSON.parse(inputs);
  const snapshot = join(run, 's2-compiler-inputs.json');
  writeFileSync(snapshot, inputs);
  const image = join(source, 'bin/Release/net9.0/Bank.Web.dll');
  const symbols = image.replace(/\.dll$/u, '.pdb');
  writeFileSync(join(run, 's2-build-selection.json'), JSON.stringify({
    imageSha256: hash(image), symbolsSha256: hash(symbols), inputsSha256: hash(snapshot) }));
  return inputs;
}

export function prepareBankBootstrap({ pkg, run, dotnet, command, profile }) {
  const packaged = join(pkg, 'bootstrap', 'TraceRuntimeWitnessS2Bootstrap.dll');
  if (!existsSync(packaged)) throw Error('TWIN_S2_PACKAGED_BOOTSTRAP_MISSING');
  const source = join(run, 'runtime/src/Bank.Web');
  const original = join(source, 'bin/Release/net9.0/Bank.Web.dll');
  const originalSymbols = original.replace(/\.dll$/u, '.pdb');
  const snapshot = join(run, 's2-compiler-inputs.json');
  const selection = JSON.parse(readFileSync(join(run, 's2-build-selection.json'), 'utf8'));
  const unchanged = () => {
    if (selection.imageSha256 !== hash(original) || selection.symbolsSha256 !== hash(originalSymbols) ||
        selection.inputsSha256 !== hash(snapshot)) throw Error('TWIN_S2_APPLICATION_CHANGED_DURING_CAPTURE');
  };
  unchanged();
  const deployment = join(pkg, 'application');
  cpSync(dirname(original), deployment, { recursive: true });
  // Bootstrap files come from this selected package; the local bin tree cannot
  // silently replace them. Receiver pins the resulting launch directory.
  cpSync(dirname(packaged), deployment, { recursive: true });
  const bootstrap = join(deployment, 'TraceRuntimeWitnessS2Bootstrap.dll');
  const image = join(deployment, 'Bank.Web.dll');
  const receiver = join(pkg, 'receiver/TraceRuntimeWitnessReceiver.dll');
  let described;
  try { described = JSON.parse(command(dotnet, [receiver, '--s2-target-plan', image])); }
  catch { throw Error('TWIN_S2_TARGET_PLAN_DESCRIPTION_FAILED'); }
  const verifyDeployment = () => {
    unchanged();
    if (hash(image) !== selection.imageSha256 || hash(image.replace(/\.dll$/u, '.pdb')) !== selection.symbolsSha256 ||
        described.imageSha256 !== selection.imageSha256 || described.symbolsSha256 !== selection.symbolsSha256)
      throw Error('TWIN_S2_APPLICATION_CHANGED_DURING_CAPTURE');
  };
  verifyDeployment();
  const plan = bankS2TargetPlan(profile, described);
  const recipe = join(run, 's2-application-recipe.json');
  try { command(dotnet, [bootstrap, '--capture-recipe', join(run, 'runtime'), snapshot, image, recipe]); }
  catch(error) { throw Error(recipeCaptureFailure(error)); }
  verifyDeployment();
  const description = JSON.parse(command(dotnet, [receiver, '--describe', bootstrap]));
  const selected = withApplicationBootstrap(plan, description, relative(pkg, bootstrap).replaceAll('\\', '/'), hash(bootstrap));
  verifyDeployment();
  return { profile: selected, bootstrap, recipe, observation: join(run, 's2-application-observation.json'),
    args: [dotnet, bootstrap, recipe, hash(join(pkg, 's1.dll')), hash(bootstrap), receiver, hash(receiver)] };
}

export function admissionObservation(value, mvid) {
  // Observed readiness/ret diagnostics ONLY; no authority is inferred from a
  // file written by the child, its pid, or its claimed state.
  const codes = new Set(['RW_S2_APPLICATION_SOURCE_ADMITTED', 'UNVERIFIED_RW_S2_BOOTSTRAP_APPLICATION',
    'UNVERIFIED_RW_S2_SOURCE_SOURCE_ENCODING', 'UNVERIFIED_RW_S2_SOURCE_SOURCE_REMAP',
    'UNVERIFIED_RW_S2_SOURCE_REBUILD_MISMATCH', 'UNVERIFIED_RW_S2_SOURCE_PROFILE_UNSUPPORTED',
    'UNVERIFIED_RW_S2_SOURCE_METHOD_PROFILE', 'UNVERIFIED_RW_S2_SOURCE_METHOD_AMBIGUOUS',
    'UNVERIFIED_RW_S2_SOURCE_INPUT_HASH', 'UNVERIFIED_RW_S2_SOURCE_COMPILER_DIAGNOSTICS',
    'UNVERIFIED_RW_S2_APPLICATION_DEPLOYMENT', 'UNVERIFIED_RW_S2_APPLICATION_ADMISSION', 'UNVERIFIED_RW_S2_APPLICATION_TARGETS']);
  const admitted = value?.code === 'RW_S2_APPLICATION_SOURCE_ADMITTED';
  if (value?.authority !== 'NONE' || value.confirmedClaims !== 0 || value.bootstrapMvid !== mvid ||
      !Number.isSafeInteger(value.pid) || value.pid <= 0 || !codes.has(value.code) ||
      value.state !== (admitted ? 'OBSERVED' : 'UNVERIFIED')) throw Error('TWIN_S2_ADMISSION_OBSERVATION_INVALID');
  return { state: value.state, code: value.code, authority: 'NONE', confirmedClaims: 0 };
}
