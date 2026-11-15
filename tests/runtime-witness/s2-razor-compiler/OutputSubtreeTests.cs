using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Razor;
using Trace.RuntimeWitness.CompilerFixture;
using Trace.RuntimeWitness.CompilerSpike;

internal static class OutputSubtreeTests
{
    private const string Prefix = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n";
    private static string Source(CompiledPage compiled, int site) => string.Concat(compiled.Sites[site - 1].Spans
        .Select(s => compiled.Source.Substring(s.AbsoluteIndex, s.Length)));
    private static async Task<(string Output, OutputSubtreeSnapshot Snapshot)> Render(CompiledPage compiled, int capacity = 8192)
    {
        EmitterRuntime.Reset(); compiled.Register();
        var page = compiled.Create();
        var sink = page.Output;
        var render = FinalOutputSubtree.Begin(page, compiled.Sites, capacity);
        try { await page.ExecuteAsync(); } finally { render.Dispose(); }
        return (sink.ToString()!, render.Read());
    }
    private static void Coverage(string output, OutputSubtreeSnapshot snapshot, Action<bool, string> check, string name)
    {
        check(!snapshot.Fault && snapshot.Closed, name + "_CLOSED_FINAL_WRITER");
        check(snapshot.Length == output.Length && snapshot.Ranges.Sum(r => r.Length) == output.Length, name + "_EXACT_UTF16_COVERAGE");
        long position = 0;
        foreach (var range in snapshot.Ranges) {
            check(range.Start == position && range.Length > 0 && range.Occurrence > 0 && range.Page > 0 && !range.Regions.IsEmpty,
                name + "_CONTIGUOUS_IDENTITY_REGION");
            position += range.Length;
        }
    }
    internal static async Task Run(Action<bool, string> check)
    {
        var source = Prefix + "<button>same</button>\n@(new Microsoft.AspNetCore.Html.HtmlString(\"<button>same</button>\"))\n@addTagHelper *, Compiler\n<compiler-identical></compiler-identical>\n<compiler-suppress><button>discarded</button></compiler-suppress>\n<button>after</button>";
        var compiled = FixtureCompiler.Build(source);
        var result = await Render(compiled);
        var reference = FixtureCompiler.Build(source, false).Create();
        await reference.ExecuteAsync();
        check(result.Output == reference.Output.ToString(), "SUBTREE_BASELINE_OUTPUT_EXACT");
        Coverage(result.Output, result.Snapshot, check, "SUBTREE_MIXED");
        var helperSite = compiled.Sites.Single(s => s.Kind == SourceEmitterKind.TagHelper && Source(compiled, s.Id).Contains("compiler-identical"));
        var rawSite = compiled.Sites.Single(s => s.Kind == SourceEmitterKind.Expression);
        var literalSite = compiled.Sites.First(s => s.Kind == SourceEmitterKind.Literal && Source(compiled, s.Id).Contains("<button>same</button>"));
        string OutputFor(int id) => string.Concat(result.Snapshot.Ranges.Where(r => r.Site == id)
            .Select(r => result.Output.Substring((int)r.Start, r.Length)));
        check(OutputFor(helperSite.Id) == "<button>same</button>", "SUBTREE_ACTUAL_HELPER_FINAL_RANGE");
        check(OutputFor(rawSite.Id) == "<button>same</button>", "SUBTREE_ACTUAL_RAW_FINAL_RANGE");
        check(OutputFor(literalSite.Id).Contains("<button>same</button>"), "SUBTREE_LITERAL_SEPARATE_FINAL_RANGE");
        check(helperSite.Id != rawSite.Id && rawSite.Id != literalSite.Id && helperSite.Spans[0] != rawSite.Spans[0], "SUBTREE_IDENTICAL_BYTES_DISTINCT_SOURCE");
        var discarded = compiled.Sites.Single(s => s.Kind == SourceEmitterKind.Literal && Source(compiled, s.Id).Contains("discarded"));
        check(EmitterRuntime.Read().Occurrences.Any(o => o.Site == discarded.Id && o.Completed), "SUBTREE_DISCARDED_CHILD_DID_EXECUTE");
        check(!result.Snapshot.Ranges.Any(r => r.Site == discarded.Id) && !result.Output.Contains("discarded"), "SUBTREE_DISCARDED_CHILD_HAS_NO_FINAL_RANGE");
        var suppress = compiled.Sites.Single(s => s.Kind == SourceEmitterKind.TagHelper && Source(compiled, s.Id).Contains("compiler-suppress"));
        check(!result.Snapshot.Ranges.Any(r => r.Site == suppress.Id), "SUBTREE_SUPPRESSED_HELPER_HAS_NO_FINAL_RANGE");

        // Actual GetChildContent/SetHtmlContent buffer transfer: the final bytes
        // belong to the enclosing helper usage; child scopes are not promoted.
        var passthrough = FixtureCompiler.Build(Prefix + "@addTagHelper *, Compiler\n<compiler-forward><b>child</b></compiler-forward>");
        var forwarded = await Render(passthrough);
        Coverage(forwarded.Output, forwarded.Snapshot, check, "SUBTREE_FORWARD");
        check(forwarded.Output == "<b>child</b>", "SUBTREE_ACTUAL_BUFFER_TRANSFER_ORACLE");
        check(forwarded.Snapshot.Ranges.All(r => r.Kind == SourceEmitterKind.TagHelper), "SUBTREE_BUFFER_CHILD_CONSERVATIVE_PARENT_REGION");

        StoredBuffer.Current = null;
        var delayed = FixtureCompiler.Build(Prefix + "@addTagHelper *, Compiler\n<compiler-store><b>buffered</b></compiler-store>@(Trace.RuntimeWitness.CompilerFixture.StoredBuffer.Current)@(Trace.RuntimeWitness.CompilerFixture.StoredBuffer.Current)");
        var delayedResult = await Render(delayed);
        Coverage(delayedResult.Output, delayedResult.Snapshot, check, "SUBTREE_DELAYED_BUFFER");
        check(delayedResult.Output == "<b>buffered</b><b>buffered</b>", "SUBTREE_DELAYED_BUFFER_TWICE_ORACLE");
        check(delayedResult.Snapshot.Ranges.All(r => r.Kind == SourceEmitterKind.Expression) &&
            delayedResult.Snapshot.Ranges.Select(r => r.Occurrence).Distinct().Count() == 2 &&
            delayedResult.Snapshot.Ranges.Select(r => r.Site).Distinct().Count() == 2, "SUBTREE_DELAYED_BUFFER_CONSERVATIVE_RAW_SITE");
        var delayedChild = delayed.Sites.Single(s => s.Kind == SourceEmitterKind.Literal);
        check(EmitterRuntime.Read().Occurrences.Single(o => o.Site == delayedChild.Id).Completed &&
            !delayedResult.Snapshot.Ranges.Any(r => r.Site == delayedChild.Id), "SUBTREE_DELAYED_BUFFER_CHILD_NOT_LITERAL_AUTHORITY");
        StoredBuffer.Current = null;

        var loop = FixtureCompiler.Build(Prefix + "@for(int i=0;i<3;i++){<b>same</b>}");
        var loopResult = await Render(loop);
        Coverage(loopResult.Output, loopResult.Snapshot, check, "SUBTREE_LOOP");
        check(loopResult.Snapshot.Ranges.Select(r => r.Occurrence).Distinct().Count() == 3 &&
            loopResult.Snapshot.Ranges.Select(r => r.Site).Distinct().Count() == 1, "SUBTREE_LOOP_DISTINCT_OCCURRENCES");
        var unicode = FixtureCompiler.Build(Prefix + "<b>İ😀\r\n</b>@(\"<&😀\")");
        var unicodeResult = await Render(unicode);
        Coverage(unicodeResult.Output, unicodeResult.Snapshot, check, "SUBTREE_UTF16");
        var unicodeBase = FixtureCompiler.Build(unicode.Source, false).Create(); await unicodeBase.ExecuteAsync();
        check(unicodeResult.Output == unicodeBase.Output.ToString(), "SUBTREE_ENCODER_BASELINE_EXACT");

        await Async(check);
        await Boundaries(check);
        await WriterCalls(check);
        var fresh = await Render(compiled);
        Coverage(fresh.Output, fresh.Snapshot, check, "SUBTREE_FRESH_AFTER_NEGATIVES");
    }
    private static async Task Async(Action<bool, string> check)
    {
        var compiled = FixtureCompiler.Build("@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<Trace.RuntimeWitness.CompilerFixture.AwaitModel>\n@(await Model.Wait)");
        EmitterRuntime.Reset(); compiled.Register();
        var first = new AwaitModel(); var second = new AwaitModel();
        var page1 = compiled.Create(first); var page2 = compiled.Create(second);
        var sink1 = page1.Output; var sink2 = page2.Output;
        var render1 = FinalOutputSubtree.Begin(page1, compiled.Sites);
        var render2 = FinalOutputSubtree.Begin(page2, compiled.Sites);
        try {
            var task1 = page1.ExecuteAsync(); var task2 = page2.ExecuteAsync();
            await Task.WhenAll(first.Entered.Task, second.Entered.Task);
            check(render1.Read().Ranges.Length == 0 && render2.Read().Ranges.Length == 0, "SUBTREE_ASYNC_PENDING_NO_PREMATURE_RANGE");
            second.Completion.SetResult("second"); await task2; render2.Dispose();
            check(!task1.IsCompleted && !render1.Read().Closed && render1.Read().Ranges.Length == 0, "SUBTREE_REVERSE_COMPLETION_PRESERVES_FIRST");
            Coverage(sink2.ToString()!, render2.Read(), check, "SUBTREE_ASYNC_SECOND");
            first.Completion.SetResult("first"); await task1; render1.Dispose();
            Coverage(sink1.ToString()!, render1.Read(), check, "SUBTREE_ASYNC_FIRST");
            check(sink1.ToString() == "first" && sink2.ToString() == "second" &&
                render1.Read().Ranges.Single().Page != render2.Read().Ranges.Single().Page, "SUBTREE_ASYNC_DISTINCT_REQUEST_PAGE_ORACLE");
        } finally {
            if (!render1.Read().Closed) render1.Dispose();
            if (!render2.Read().Closed) render2.Dispose();
        }
    }
    private static async Task Boundaries(Action<bool, string> check)
    {
        var compiled = FixtureCompiler.Build(Prefix + "<b>fresh</b>");
        EmitterRuntime.Reset(); compiled.Register(); var page = compiled.Create(); var sink = page.Output;
        var render = FinalOutputSubtree.Begin(page, compiled.Sites);
        using (var forged = EmitterRuntime.Enter(1, page)) forged.Complete();
        check(render.Read().Ranges.Length == 0 && sink.ToString() == "", "SUBTREE_FORGED_EMPTY_MARKER_NO_OUTPUT_RANGE");
        // A public marker plus a direct application write is still forgeable.
        using (var forged = EmitterRuntime.Enter(1, page)) { page.Output.Write("forged"); forged.Complete(); }
        check(render.Read().Ranges.Length == 1 && sink.ToString() == "forged", "SUBTREE_PUBLIC_MARKER_STILL_NOT_NATIVE_AUTHORITY");
        render.Dispose();

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create(); sink = page.Output;
        render = FinalOutputSubtree.Begin(page, compiled.Sites, 1);
        await page.ExecuteAsync(); await page.ExecuteAsync(); render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0 && sink.ToString() == "<b>fresh</b><b>fresh</b>", "SUBTREE_CAPACITY_RET_PRESERVES_OUTPUT");

        EmitterRuntime.Reset(1); compiled.Register(); page = compiled.Create(); sink = page.Output;
        render = FinalOutputSubtree.Begin(page, compiled.Sites);
        await page.ExecuteAsync(); await page.ExecuteAsync(); render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0 && sink.ToString() == "<b>fresh</b><b>fresh</b>", "SUBTREE_EMITTER_FAULT_PROPAGATES_NO_REATTRIBUTION");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create();
        render = FinalOutputSubtree.Begin(page, compiled.Sites);
        try { FinalOutputSubtree.Begin(page, compiled.Sites); check(false, "SUBTREE_DUPLICATE_RENDER_RET"); }
        catch (InvalidOperationException error) { check(error.Message == "SUBTREE_DUPLICATE_PAGE", "SUBTREE_DUPLICATE_RENDER_RET"); }
        await page.ExecuteAsync(); render.Dispose();
        check(!render.Read().Fault, "SUBTREE_DUPLICATE_BEGIN_PRESERVES_ORIGINAL_LEASE");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create();
        render = FinalOutputSubtree.Begin(page, compiled.Sites, 8193); await page.ExecuteAsync(); render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0, "SUBTREE_CALLER_CANNOT_EXPAND_RANGE_CAPACITY");

        foreach (var mutation in new[] { "ID", "KIND", "OFFSET", "VIEW" }) {
            EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create(); sink = page.Output;
            var changed = compiled.Sites.ToArray(); var originalSite = changed[0]; var originalSpan = originalSite.Spans[0];
            if (mutation == "ID") changed[0] = originalSite with { Id = 2 };
            if (mutation == "KIND") changed[0] = originalSite with { Kind = SourceEmitterKind.Expression };
            if (mutation == "OFFSET") changed[0] = originalSite with { Spans = System.Collections.Immutable.ImmutableArray.Create(
                new Microsoft.AspNetCore.Razor.Language.SourceSpan(originalSpan.FilePath, originalSpan.AbsoluteIndex + 1,
                    originalSpan.LineIndex, originalSpan.CharacterIndex + 1, originalSpan.Length)) };
            if (mutation == "VIEW") changed[0] = originalSite with { Spans = System.Collections.Immutable.ImmutableArray.Create(
                new Microsoft.AspNetCore.Razor.Language.SourceSpan("/Views/Foreign.cshtml", originalSpan.AbsoluteIndex,
                    originalSpan.LineIndex, originalSpan.CharacterIndex, originalSpan.Length)) };
            render = FinalOutputSubtree.Begin(page, changed); await page.ExecuteAsync(); render.Dispose();
            check(render.Read().Fault && render.Read().Ranges.Length == 0 && sink.ToString() == "<b>fresh</b>", "SUBTREE_MANIFEST_" + mutation + "_RET");
        }
        EmitterRuntime.Reset(); compiled.Register();
        var foreignAssembly = FixtureCompiler.Build(Prefix + "<b>fresh</b>"); page = foreignAssembly.Create(); sink = page.Output;
        render = FinalOutputSubtree.Begin(page, compiled.Sites); await page.ExecuteAsync(); render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0 && sink.ToString() == "<b>fresh</b>", "SUBTREE_FOREIGN_LOADED_ASSEMBLY_MANIFEST_RET");

        EmitterRuntime.Reset(); compiled.Register();
        var held = new List<FinalOutputSubtree.Render>();
        try {
            for (int i = 0; i < 128; i++) held.Add(FinalOutputSubtree.Begin(compiled.Create(), compiled.Sites));
            var extra = compiled.Create(); var originalExtraWriter = extra.Output;
            try { FinalOutputSubtree.Begin(extra, compiled.Sites); check(false, "SUBTREE_GLOBAL_RENDER_CAPACITY_RET"); }
            catch (InvalidOperationException error) { check(error.Message == "SUBTREE_RENDER_CAPACITY" &&
                ReferenceEquals(extra.Output, originalExtraWriter), "SUBTREE_GLOBAL_RENDER_CAPACITY_RET"); }
            check(held.All(r => !r.Read().Fault), "SUBTREE_GLOBAL_CAPACITY_PRESERVES_EXISTING_LEASES");
        } finally { foreach (var heldRender in held) heldRender.Dispose(); }

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create(); sink = page.Output;
        render = FinalOutputSubtree.Begin(page, compiled.Sites); page.Output.Write("outside"); await page.ExecuteAsync(); render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0 && sink.ToString() == "outside<b>fresh</b>", "SUBTREE_UNATTRIBUTED_FINAL_WRITE_RET");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create();
        render = FinalOutputSubtree.Begin(page, compiled.Sites); page.ViewContext.HttpContext = new DefaultHttpContext();
        await page.ExecuteAsync(); render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0, "SUBTREE_FOREIGN_REQUEST_IDENTITY_RET");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create();
        render = FinalOutputSubtree.Begin(page, compiled.Sites); page.ViewContext = null!;
        render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0, "SUBTREE_MISSING_VIEW_CONTEXT_RET_NO_COLLECTOR_THROW");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create(); var independent = compiled.Create();
        render = FinalOutputSubtree.Begin(page, compiled.Sites);
        var other = FinalOutputSubtree.Begin(independent, compiled.Sites); var independentSink = independent.Output;
        using (var scope = EmitterRuntime.Enter(1, page)) { independent.Output.Write("foreign"); scope.Complete(); }
        await page.ExecuteAsync(); await independent.ExecuteAsync(); render.Dispose(); other.Dispose();
        check(!render.Read().Fault && other.Read().Fault && other.Read().Ranges.Length == 0,
            "SUBTREE_CROSS_REQUEST_WRITE_RET_SCOPED_TO_DESTINATION");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create();
        render = FinalOutputSubtree.Begin(page, compiled.Sites); EmitterRuntime.Reset(); compiled.Register();
        await page.ExecuteAsync(); render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0, "SUBTREE_STALE_EMITTER_EPOCH_RET");

        var switched = FixtureCompiler.Build(Prefix + "@(Trace.RuntimeWitness.CompilerFixture.SinkSwitch.Change(this))");
        EmitterRuntime.Reset(); switched.Register(); page = switched.Create();
        render = FinalOutputSubtree.Begin(page, switched.Sites); await page.ExecuteAsync(); var replacement = page.Output; render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0 && ReferenceEquals(page.Output, replacement) && replacement.ToString() == "switched", "SUBTREE_FINAL_WRITER_REPLACEMENT_RET_PRESERVES_APP_WRITER");

        var partial = FixtureCompiler.Build(Prefix + "@(new Trace.RuntimeWitness.CompilerFixture.PartialFailureContent())");
        EmitterRuntime.Reset(); partial.Register(); page = partial.Create(); sink = page.Output;
        render = FinalOutputSubtree.Begin(page, partial.Sites);
        try { await page.ExecuteAsync(); check(false, "SUBTREE_PARTIAL_EXCEPTION_EXPECTED"); } catch (FixtureExpressionException) { }
        render.Dispose();
        check(sink.ToString() == "partial" && render.Read().Ranges.Single().Length == 7 &&
            !EmitterRuntime.Read().Occurrences.Single().Completed, "SUBTREE_ABORTED_SCOPE_ACTUAL_PARTIAL_RANGE");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create();
        var throwing = new PartialThrowWriter(); page.ViewContext.Writer = throwing;
        render = FinalOutputSubtree.Begin(page, compiled.Sites);
        try { await page.ExecuteAsync(); check(false, "SUBTREE_SINK_EXCEPTION_EXPECTED"); } catch (FixtureExpressionException) { }
        render.Dispose();
        check(throwing.ToString() == "<" && render.Read().Fault && render.Read().Ranges.Length == 0, "SUBTREE_SINK_PARTIAL_FAILURE_RET");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create();
        var transforming = new TransformingWriter(); page.ViewContext.Writer = transforming;
        render = FinalOutputSubtree.Begin(page, compiled.Sites); await page.ExecuteAsync(); render.Dispose();
        check(transforming.ToString() == "prefix<b>fresh</b>" && render.Read().Fault && render.Read().Ranges.Length == 0,
            "SUBTREE_OPAQUE_TRANSFORMING_WRITER_RET_PRESERVES_OUTPUT");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create(); sink = page.Output;
        render = FinalOutputSubtree.Begin(page, compiled.Sites);
        var retainedWriter = page.Output; await page.ExecuteAsync(); render.Dispose(); retainedWriter.Write("late");
        check(render.Read().Fault && render.Read().Ranges.Length == 0 && sink.ToString() == "<b>fresh</b>late", "SUBTREE_LATE_WRITE_TOMBSTONE_RET");
    }
    private static async Task WriterCalls(Action<bool, string> check)
    {
        var compiled = FixtureCompiler.Build(Prefix + "<b>fresh</b>");
        EmitterRuntime.Reset(); compiled.Register(); var page = compiled.Create(); var sink = page.Output;
        var render = FinalOutputSubtree.Begin(page, compiled.Sites);
        // Writer overload compatibility. These direct calls are explicitly an
        // application-callable observation, not an executed compiler certificate.
        using (var scope = EmitterRuntime.Enter(1, page)) {
            var writer = page.Output;
            writer.Write('a'); writer.Write("b"); writer.Write(new[] { 'x', 'c', 'x' }, 1, 1);
            writer.Write("d".AsSpan()); writer.Write((string?)null);
            await writer.WriteAsync('e'); await writer.WriteAsync("f");
            await writer.WriteAsync(new[] { 'x', 'g', 'x' }, 1, 1);
            await writer.WriteAsync("h".AsMemory());
            writer.NewLine = "\n"; writer.WriteLine("i"); await writer.WriteLineAsync("j");
            await writer.FlushAsync(); writer.Flush(); scope.Complete();
        }
        render.Dispose();
        check(sink.ToString() == "abcdefghi\nj\n", "SUBTREE_WRITER_OVERLOADS_OUTPUT_EXACT");
        Coverage(sink.ToString()!, render.Read(), check, "SUBTREE_WRITER_OVERLOADS");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create(); sink = page.Output;
        render = FinalOutputSubtree.Begin(page, compiled.Sites);
        var release = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        Task staleTask;
        using (var scope = EmitterRuntime.Enter(1, page)) {
            var captured = page.Output;
            staleTask = Task.Run(async () => { await release.Task; captured.Write("late-scope"); });
            scope.Complete();
        }
        release.SetResult(true); await staleTask; render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0 && sink.ToString() == "late-scope", "SUBTREE_CAPTURED_EXECUTION_CONTEXT_CLOSED_SCOPE_RET");

        EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create(); sink = page.Output;
        var blocking = new BlockingWriter(); page.ViewContext.Writer = blocking;
        render = FinalOutputSubtree.Begin(page, compiled.Sites);
        using (var scope = EmitterRuntime.Enter(1, page)) {
            var writer = page.Output;
            var pending = writer.WriteAsync("first"); await blocking.Started.Task;
            writer.Write("second"); blocking.Release.SetResult(true); await pending;
            scope.Complete();
        }
        render.Dispose();
        check(render.Read().Fault && render.Read().Ranges.Length == 0 && blocking.ToString() == "secondfirst", "SUBTREE_OVERLAPPING_WRITE_RET_EXACT_APP_OUTPUT");
    }
    private sealed class BlockingWriter : StringWriter
    {
        internal readonly TaskCompletionSource<bool> Started = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource<bool> Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public override async Task WriteAsync(string? value)
        { Started.SetResult(true); await Release.Task; base.Write(value); }
    }
    private sealed class PartialThrowWriter : StringWriter
    {
        public override void Write(string? value) { if (!string.IsNullOrEmpty(value)) base.Write(value[0]); throw new FixtureExpressionException(); }
    }
    private sealed class TransformingWriter : StringWriter
    {
        public override void Write(string? value) { base.Write("prefix"); base.Write(value); }
    }
}
