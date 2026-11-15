using System.Text;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class Utf8OutputTests
{
    private const string Prefix = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n";
    private sealed class Bound : IDisposable
    {
        private readonly string path;
        internal readonly SourceArtifactBinding Binding;
        internal readonly CompiledPage Compiled;
        internal Bound(string source)
        {
            var built = FixtureCompiler.Build(source);
            path = Path.Combine(Path.GetTempPath(), "trace-g8-utf8-" + Guid.NewGuid().ToString("N") + ".dll");
            File.WriteAllBytes(path, built.Image);
            Binding = built.BuildOutput!.LoadPinned(path);
            Compiled = built with { Assembly = Binding.Assembly, Type = Binding.Assembly.GetType(built.Type.FullName!)!, Binding = Binding };
        }
        public void Dispose() { Binding.Dispose(); File.Delete(path); }
    }
    internal static async Task Run(Action<bool, string> check)
    {
        string source = Prefix + "@addTagHelper *, Compiler\n<b>ş😀</b>" +
            "@(new Microsoft.AspNetCore.Html.HtmlString(\"<b>ş😀</b>\"))" +
            "<lineage-multi></lineage-multi><compiler-suppress><b>discard</b></compiler-suppress>" +
            "@{ await Output.FlushAsync(); }<i>after</i>";
        using var bound = new Bound(source);
        EmitterRuntime.Reset(); bound.Compiled.Register();
        var baseline = FixtureCompiler.Build(source, false).Create(); await baseline.ExecuteAsync();
        var page = bound.Compiled.Create(); using var sink = new OwnedUtf8Output(); page.ViewContext.Writer = sink;
        var render = FinalOutputSubtree.Begin(page, bound.Compiled.Sites);
        await page.ExecuteAsync(); render.Dispose();
        var bytes = sink.CopyBytes(); var output = render.Read();
        check(bytes.SequenceEqual(new UTF8Encoding(false).GetBytes(baseline.Output.ToString()!)), "G8_UTF8_ACTUAL_FRAMEWORK_ENCODER_BASELINE_EXACT");
        check(!output.Fault && output.Closed && output.SinkProfile == "OWNED_UTF8_ENCODER", "G8_UTF8_CLOSED_OWNED_SINK");
        check(output.ByteLength == bytes.Length && output.ByteRanges.Sum(r => r.Length) == bytes.Length, "G8_UTF8_EXACT_BYTE_COVERAGE");
        check(output.Length == baseline.Output.ToString()!.Length && output.ByteLength > output.Length, "G8_UTF8_MULTIBYTE_OFFSETS_DISTINCT_FROM_UTF16");
        check(output.ByteRanges.Select((r, i) => r.Start == output.ByteRanges.Take(i).Sum(a => a.Length)).All(v => v), "G8_UTF8_DISJOINT_ORDERED_BYTE_WRITES");
        var joined = EmitterRuntime.Read().Occurrences.Select(o => EmitterSubtreeWitness.Read(render, o.Id)).ToArray();
        check(joined.All(r => r.Observation != null), "G8_UTF8_ACTUAL_SOURCE_HELPER_BYTE_JOIN");
        check(joined.All(r => r.Observation is { State: "OBSERVED", ProductCapability: "DISABLED", OffsetUnit: "UTF16_OWNED_UTF8_WRITER", ByteOffsetUnit: "MANAGED_UTF8_ENCODER_OUTPUT" }), "G8_UTF8_NO_HTTP_PARSER_PROMOTION");
        check(joined.Sum(r => r.Observation!.ByteRanges.Sum(b => b.Length)) == bytes.Length, "G8_UTF8_JOINED_BYTE_COVERAGE");
        check(joined.Any(r => r.Observation is { Disposition: "TRANSFORM", Executions.Length: 2 } && !r.Observation.ByteRanges.IsEmpty), "G8_UTF8_COMPLETE_HELPER_SET_WITH_BYTES");
        check(joined.Count(r => r.Observation is { Disposition: "NOT_IN_FINAL_SINK", ByteRanges.IsEmpty: true }) == 2, "G8_UTF8_SUPPRESSED_PARENT_CHILD_NO_BYTES");
        long firstId = EmitterRuntime.Read().Occurrences[0].Id;
        bound.Binding.Dispose();
        check(EmitterSubtreeWitness.Read(render, firstId).Observation == null, "G8_UTF8_SOURCE_LEASE_REVOKES_BYTE_WITNESS");
        await Boundaries(check);
        await AsyncHelpers(check);
    }
    private static async Task AsyncHelpers(Action<bool, string> check)
    {
        using var bound = new Bound(Prefix + "@addTagHelper *, Compiler\n<lineage-gated></lineage-gated>");
        EmitterRuntime.Reset(); bound.Compiled.Register(); LineageGatedHelper.Gates.Clear();
        var firstGate = new HelperGate(); var secondGate = new HelperGate();
        LineageGatedHelper.Gates.Enqueue(firstGate); LineageGatedHelper.Gates.Enqueue(secondGate);
        var first = bound.Compiled.Create(); var second = bound.Compiled.Create();
        using var firstSink = new OwnedUtf8Output(); using var secondSink = new OwnedUtf8Output();
        first.ViewContext.Writer = firstSink; second.ViewContext.Writer = secondSink;
        var firstRender = FinalOutputSubtree.Begin(first, bound.Compiled.Sites);
        var secondRender = FinalOutputSubtree.Begin(second, bound.Compiled.Sites);
        var one = first.ExecuteAsync(); await firstGate.Entered.Task;
        var two = second.ExecuteAsync(); await secondGate.Entered.Task;
        var occurrences = EmitterRuntime.Read().Occurrences;
        long firstId = occurrences[0].Id, secondId = occurrences[1].Id;
        check(EmitterSubtreeWitness.Read(firstRender, firstId).Observation == null && firstSink.ByteLength == 0,
            "G8_UTF8_ASYNC_PENDING_NO_BYTE_WITNESS");
        secondGate.Release.SetResult(true); await two; secondRender.Dispose();
        var secondJoined = EmitterSubtreeWitness.Read(secondRender, secondId).Observation;
        check(secondJoined != null && !secondJoined.ByteRanges.IsEmpty && !one.IsCompleted,
            "G8_UTF8_ASYNC_REVERSE_HELPER_COMPLETION_WITH_BYTES");
        check(EmitterSubtreeWitness.Read(secondRender, firstId).Observation == null && EmitterSubtreeWitness.Read(firstRender, secondId).Observation == null,
            "G8_UTF8_ASYNC_CROSS_RENDER_BYTE_SOURCE_RET");
        firstGate.Release.SetResult(true); await one; firstRender.Dispose();
        var firstJoined = EmitterSubtreeWitness.Read(firstRender, firstId).Observation;
        check(firstJoined != null && firstJoined.Render != secondJoined!.Render && firstJoined.Page != secondJoined.Page &&
            firstJoined.Executions[0].Instance != secondJoined.Executions[0].Instance, "G8_UTF8_ASYNC_DISTINCT_SOURCE_HELPER_OWNERS");
        check(firstSink.CopyBytes().SequenceEqual(secondSink.CopyBytes()) && firstJoined!.ByteRanges[0].Start == 0 && secondJoined!.ByteRanges[0].Start == 0,
            "G8_UTF8_ASYNC_EQUAL_BYTES_SEPARATE_OFFSET_SPACES");
        firstSink.Write("alias");
        check(EmitterSubtreeWitness.Read(firstRender, firstId).Observation == null &&
            EmitterSubtreeWitness.Read(secondRender, secondId).Observation != null, "G8_UTF8_ASYNC_ALIAS_REVOKES_ONLY_OWN_RENDER");
    }
    private static async Task Boundaries(Action<bool, string> check)
    {
        var compiled = FixtureCompiler.Build(Prefix + "<b>one</b>@(\"two\")");
        EmitterRuntime.Reset(); compiled.Register();
        async Task<(OwnedUtf8Output Sink, FinalOutputSubtree.Render Render)> Execute(int capacity = 8192)
        {
            var page = compiled.Create(); var sink = new OwnedUtf8Output(); page.ViewContext.Writer = sink;
            var render = FinalOutputSubtree.Begin(page, compiled.Sites, capacity);
            await page.ExecuteAsync(); render.Dispose(); return (sink, render);
        }
        var clean = await Execute();
        var alias = await Execute();
        alias.Sink.Write("late");
        check(alias.Render.Read() is { Fault: true, Ranges.Length: 0, ByteRanges.Length: 0 }, "G8_UTF8_LATE_ALIAS_REVOKES_ALL_RANGES");
        check(Encoding.UTF8.GetString(alias.Sink.CopyBytes()).EndsWith("late"), "G8_UTF8_ALIAS_APPLICATION_WRITE_PRESERVED");
        check(!clean.Render.Read().Fault, "G8_UTF8_ALIAS_PRESERVES_INDEPENDENT_RENDER");
        var earlyPage = compiled.Create(); using var earlySink = new OwnedUtf8Output(); earlyPage.ViewContext.Writer = earlySink;
        var early = FinalOutputSubtree.Begin(earlyPage, compiled.Sites);
        earlySink.Write("prefix"); await earlyPage.ExecuteAsync(); early.Dispose();
        check(early.Read().Fault && Encoding.UTF8.GetString(earlySink.CopyBytes()) == "prefix<b>one</b>two", "G8_UTF8_EARLY_ALIAS_RET_OUTPUT_PRESERVED");
        var fresh = await Execute();
        var reusedPage = compiled.Create(); reusedPage.ViewContext.Writer = fresh.Sink;
        var reused = FinalOutputSubtree.Begin(reusedPage, compiled.Sites); await reusedPage.ExecuteAsync(); reused.Dispose();
        check(fresh.Render.Read().Fault && reused.Read().Fault, "G8_UTF8_SINK_REUSE_REVOKES_BOTH_RENDER_OWNERS");
        var limited = await Execute(1);
        check(limited.Render.Read() is { Fault: true, ByteRanges.Length: 0 } && !clean.Render.Read().Fault, "G8_UTF8_CAPACITY_RET_PRESERVES_SIBLING");
        var disposed = await Execute(); disposed.Sink.Dispose();
        check(disposed.Render.Read().Fault, "G8_UTF8_DISPOSED_OWNER_REVOKES_WITNESS");
        foreach (string scenario in new[] { "SAME", "CROSS", "FLUSH", "HIGH", "LOW", "REPLACEMENT", "NOSCOPE", "CANCEL", "ASYNC" }) {
            var page = compiled.Create(); using var sink = new OwnedUtf8Output(); page.ViewContext.Writer = sink;
            var render = FinalOutputSubtree.Begin(page, compiled.Sites);
            string expected;
            if (scenario == "NOSCOPE") { page.Output.Write("x"); expected = "x"; }
            else {
                using (var scope = EmitterRuntime.Enter(1, page)) {
                    if (scenario == "LOW") { page.Output.Write('\udc00'); expected = "�"; }
                    else if (scenario == "REPLACEMENT") { page.Output.Write("\ud800x"); expected = "�x"; }
                    else if (scenario == "CANCEL") {
                        using var cancel = new CancellationTokenSource(); cancel.Cancel();
                        bool cancelled = false;
                        try { await page.Output.WriteAsync("x".AsMemory(), cancel.Token); } catch (OperationCanceledException) { cancelled = true; }
                        check(cancelled, "G8_UTF8_CANCEL_EXCEPTION_PRESERVED"); expected = "";
                    } else {
                        page.Output.Write('\ud83d');
                        if (scenario == "ASYNC") { await page.Output.WriteAsync("\ude00".AsMemory()); expected = "😀"; }
                        else if (scenario == "SAME") { page.Output.Write(new[] { '\ude00' }, 0, 1); expected = "😀"; }
                        else if (scenario == "FLUSH") { await page.Output.FlushAsync(); page.Output.Write('\ude00'); expected = "��"; }
                        else if (scenario == "HIGH") expected = "�";
                        else expected = "😀";
                    }
                    scope.Complete();
                }
                if (scenario == "CROSS") { using var scope = EmitterRuntime.Enter(2, page); page.Output.Write('\ude00'); scope.Complete(); }
            }
            render.Dispose(); var snapshot = render.Read();
            check(Encoding.UTF8.GetString(sink.CopyBytes()) == expected, "G8_UTF8_" + scenario + "_FRAMEWORK_OUTPUT_PRESERVED");
            bool positive = scenario is "SAME" or "ASYNC";
            check(snapshot.Fault != positive && (positive ? snapshot.ByteRanges.Sum(r => r.Length) == 4 : snapshot.ByteRanges.Length == 0),
                "G8_UTF8_" + scenario + "_EXACT_OWNER_OR_FAIL_CLOSED");
        }
        var after = await Execute();
        check(!after.Render.Read().Fault, "G8_UTF8_FRESH_AFTER_NEGATIVES");
        EmitterRuntime.Reset();
        check(EmitterSubtreeWitness.Read(after.Render, 1).Observation == null, "G8_UTF8_RESET_CANNOT_RESTORE_BYTE_SOURCE");
        clean.Sink.Dispose(); alias.Sink.Dispose(); fresh.Sink.Dispose(); limited.Sink.Dispose(); after.Sink.Dispose();
    }
}
