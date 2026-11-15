import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { recomputeUiSourceSet } from '../../pilot/runtime/ui-source-verifier.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
function rebuild(files, mutate = v => v) {
  const bytes = Object.fromEntries(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
  const manifest = { authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: 'a'.repeat(64), repositories: [{ repositoryId: 'web', files: Object.entries(bytes).map(([relativePath, b]) => ({ relativePath, size: b.length, contentSha256: hash(b) })) }] };
  const config = { repositories: [{ repoId: 'web', root: 'local-fixture' }] };
  return JSON.parse(recomputeUiSourceSet(config, mutate(manifest), (_, path) => bytes[path]).body);
}
test('GV reconstructs duplicate spans from bytes; an analyzer-deleted candidate cannot disappear', () => {
  const result = rebuild({ 'wwwroot/exact.html': '<button id="target"></button><button id="target"></button>' });
  assert.equal(result.state, 'READY');
  assert.equal(result.set.candidates.length, 2);
  assert.notDeepEqual(result.set.candidates[0].slice(6, 10), result.set.candidates[1].slice(6, 10));
});
test('GV reconstructs Razor emitters and C# raw guards instead of copying a clean analyzer decision', () => {
  const result = rebuild({ 'wwwroot/exact.html': '<button id="target"></button>', 'Views/Opaque.cshtml': '@Html.Raw(Model.Markup)', 'Producer.cs': 'class P { IHtmlContent Render() => null; }' });
  assert.ok(result.set.emitterTags.length + result.set.guards.length > 0);
});
test('GV refuses unknown repository, stale file hash and unpinned authority', () => {
  const f = { 'wwwroot/exact.html': '<button></button>' };
  assert.throws(() => rebuild(f, m => ({ ...m, authorityKind: 'COMMIT' })));
  assert.throws(() => rebuild(f, m => ({ ...m, repositories: m.repositories.map(r => ({ ...r, repositoryId: 'other' })) })));
  assert.throws(() => rebuild(f, m => ({ ...m, repositories: m.repositories.map(r => ({ ...r, files: r.files.map(b => ({ ...b, contentSha256: '0'.repeat(64) })) })) })));
});

test('GV passes pinned bytes to the rawguard verifier: closed safe Razor keeps its literal candidate', () => {
  const result = rebuild({ 'Web/Web.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
    'Web/Views/Qualified.cshtml': '<button id="target"></button>' });
  assert.equal(result.state, 'READY');
  assert.equal(result.set.candidates.length, 1);
  assert.equal(result.set.candidates[0][3], 'LITERAL');
  assert.deepEqual(result.set.emitterTags, []);
  assert.deepEqual(result.set.guards, []);
});
test('source composition preserves a separate backend graph and never consumes page proof declarations', () => {
  const verifier = readFileSync('pilot/browser/src/TraceBrowser/Trace/UiSourceClaimVerifier.cs', 'utf8');
  const builder = readFileSync('pilot/browser/src/TraceBrowser/Trace/PilotTraceResultBuilder.cs', 'utf8');
  assert.ok(verifier.includes('context.Stream.Evaluate(e, set)'));
  assert.ok(verifier.includes('receipt.SourceKind != source.TemplateKind'));
  assert.ok(verifier.includes('WaitAsync(TimeSpan.FromSeconds(2))'));
  assert.ok(builder.includes('IndependentGroups = [source]'));
  const current = builder.slice(builder.indexOf('public static TraceResult BuildCurrent'), builder.indexOf('public static TraceResult? Build('));
  assert.doesNotMatch(current, /PilotTraceResultBuilder\.Build\(|traceId|data-trace-id|postMessage/u);
});
test('local and failed backend paths both use source composition; superseded source publication is refused', () => {
  const main = readFileSync('pilot/browser/src/TraceBrowser/Ui/MainWindow.xaml.cs', 'utf8');
  const controller = readFileSync('pilot/browser/src/TraceBrowser/Trace/NextInteractionController.cs', 'utf8');
  assert.ok(main.includes('PilotTraceResultBuilder.BuildCurrent(null, outcome, set'));
  assert.ok(main.includes('PilotTraceResultBuilder.ComposeSource(BackendInteractionBinding.Stopped(query.Reason'));
  assert.ok(main.includes('await current.RevalidateUiSourceAsync(outcome)'));
  assert.ok(controller.includes('if (publicationGeneration != Volatile.Read(ref _sourceCompletionGeneration)) return;'));
});
