using System.Text;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class ViewBufferOutputTests
{
    private const string Prefix = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n";
    private sealed class Bound : IDisposable
    {
        private readonly string path;
        internal readonly CompiledPage Compiled;
        internal readonly SourceArtifactBinding Binding;
        internal Bound(string source)
        {
            var built = FixtureCompiler.Build(source);
            path = Path.Combine(Path.GetTempPath(), "trace-g8-buffer-" + Guid.NewGuid().ToString("N") + ".dll");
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
            "<lineage-multi></lineage-multi><compiler-suppress><i>discard</i></compiler-suppress>";
        var baseline = FixtureCompiler.Build(source, false).Create(); await baseline.ExecuteAsync();
        byte[] expected = new UTF8Encoding(false).GetBytes(baseline.Output.ToString()!);
        using var bound = new Bound(source);
        foreach (string mode in new[] { "plain", "move", "flush", "discard", "duplicate", "alias" }) {
            EmitterRuntime.Reset(); bound.Compiled.Register();
            var page = bound.Compiled.Create(); using var sink = new OwnedViewBufferOutput(); page.ViewContext.Writer = sink;
            var render = FinalOutputSubtree.Begin(page, bound.Compiled.Sites);
            await page.ExecuteAsync();
            check(sink.ByteLength == 0 && !render.Read().Closed, "G8_BUFFER_" + mode + "_DEFERRED_NOT_FINAL");
            if (mode == "move") { sink.MovePending(); sink.MovePending(); }
            if (mode == "flush") await page.Output.FlushAsync();
            if (mode == "discard") sink.DiscardPending();
            if (mode == "duplicate") sink.DuplicatePending();
            if (mode == "alias") sink.Write("fixture-alias");
            render.Dispose(); var output = render.Read();
            var joined = EmitterRuntime.Read().Occurrences.Select(o => EmitterSubtreeWitness.Read(render, o.Id)).ToArray();
            if (mode is "duplicate" or "alias") {
                check(output.Fault && output.Ranges.Length == 0 && output.ByteRanges.Length == 0, "G8_BUFFER_" + mode + "_PERMANENT_REJECT");
                check(joined.All(j => j.Code == "G8_SUBTREE_FINAL_SINK_INCOMPLETE" && j.Observation == null), "G8_BUFFER_" + mode + "_NO_JOIN");
                check(mode != "duplicate" || sink.CopyBytes().SequenceEqual(expected.Concat(expected)), "G8_BUFFER_DUPLICATE_ACTUAL_COPY_MOVE_OUTPUT");
                continue;
            }
            check(!output.Fault && output.Closed && output.SinkProfile == "OWNED_MVC_VIEW_BUFFER_UTF8", "G8_BUFFER_" + mode + "_CLOSED_PROFILE");
            check(sink.CopyBytes().SequenceEqual(mode == "discard" ? [] : expected), "G8_BUFFER_" + mode + "_ACTUAL_MVC_OUTPUT_EXACT");
            check(output.ByteRanges.Sum(r => r.Length) == output.ByteLength && output.Ranges.Sum(r => r.Length) == output.Length,
                "G8_BUFFER_" + mode + "_EXACT_FINAL_COVERAGE");
            check(joined.All(j => j.Observation is { State: "OBSERVED", ProductCapability: "DISABLED", ByteOffsetUnit: "MANAGED_UTF8_ENCODER_OUTPUT" }),
                "G8_BUFFER_" + mode + "_LIVE_SOURCE_HELPER_JOIN_ONLY");
            if (mode == "discard") {
                check(joined.All(j => j.Observation!.Disposition == "NOT_IN_FINAL_SINK" && j.Observation.ByteRanges.IsEmpty), "G8_BUFFER_DISCARDED_SOURCE_NO_BYTES");
            } else {
                check(joined.Any(j => j.Observation is { Disposition: "LITERAL", Executions.Length: 0 }), "G8_BUFFER_" + mode + "_LITERAL_NO_HELPER");
                check(joined.Any(j => j.Observation is { Disposition: "TRANSFORM", Executions.Length: 2 } && !j.Observation.ByteRanges.IsEmpty),
                    "G8_BUFFER_" + mode + "_FULL_HELPER_SET");
                check(joined.Count(j => j.Observation!.Disposition == "NOT_IN_FINAL_SINK") == 2, "G8_BUFFER_" + mode + "_SUPPRESSION_NO_BYTES");
            }
        }
        // One fault must not poison the independent sink/page in the same registry.
        EmitterRuntime.Reset(); bound.Compiled.Register();
        using var goodSink = new OwnedViewBufferOutput(); using var badSink = new OwnedViewBufferOutput();
        var goodPage = bound.Compiled.Create(); goodPage.ViewContext.Writer = goodSink;
        var badPage = bound.Compiled.Create(); badPage.ViewContext.Writer = badSink;
        var good = FinalOutputSubtree.Begin(goodPage, bound.Compiled.Sites);
        var bad = FinalOutputSubtree.Begin(badPage, bound.Compiled.Sites);
        await goodPage.ExecuteAsync(); await badPage.ExecuteAsync(); badSink.Write("fixture-alias");
        bad.Dispose(); good.Dispose();
        check(bad.Read().Fault && !good.Read().Fault && goodSink.CopyBytes().SequenceEqual(expected), "G8_BUFFER_ALIAS_SIBLING_PRESERVED");
        check(EmitterRuntime.Read().Occurrences.Where(o => o.Page == EmitterRuntime.Read().Occurrences[0].Page)
            .All(o => EmitterSubtreeWitness.Read(good, o.Id).Observation != null), "G8_BUFFER_SIBLING_SOURCE_JOIN_PRESERVED");
        bound.Binding.Dispose();
        check(good.Read().Fault && good.Read().Ranges.Length == 0, "G8_BUFFER_CLOSED_SOURCE_REVOKES_FINAL_RANGES");
        await AsyncHelpers(check);
        await Boundaries(check);
        await EncodingBoundaries(check);
    }
    private static async Task AsyncHelpers(Action<bool, string> check)
    {
        using var bound = new Bound(Prefix + "@addTagHelper *, Compiler\n<lineage-gated></lineage-gated>");
        EmitterRuntime.Reset(); bound.Compiled.Register(); LineageGatedHelper.Gates.Clear();
        var firstGate = new HelperGate(); var secondGate = new HelperGate();
        LineageGatedHelper.Gates.Enqueue(firstGate); LineageGatedHelper.Gates.Enqueue(secondGate);
        var first = bound.Compiled.Create(); var second = bound.Compiled.Create();
        using var firstSink = new OwnedViewBufferOutput(); using var secondSink = new OwnedViewBufferOutput();
        first.ViewContext.Writer = firstSink; second.ViewContext.Writer = secondSink;
        var firstRender = FinalOutputSubtree.Begin(first, bound.Compiled.Sites);
        var secondRender = FinalOutputSubtree.Begin(second, bound.Compiled.Sites);
        var one = first.ExecuteAsync(); await firstGate.Entered.Task;
        var two = second.ExecuteAsync(); await secondGate.Entered.Task;
        long firstId = EmitterRuntime.Read().Occurrences[0].Id, secondId = EmitterRuntime.Read().Occurrences[1].Id;
        check(EmitterSubtreeWitness.Read(firstRender, firstId).Observation == null && firstSink.ByteLength == 0, "G8_BUFFER_ASYNC_PENDING_NO_FINAL_BYTES");
        secondGate.Release.SetResult(true); await two; secondSink.MovePending(); secondRender.Dispose();
        var secondJoined = EmitterSubtreeWitness.Read(secondRender, secondId).Observation;
        check(secondJoined != null && !secondJoined.ByteRanges.IsEmpty && !one.IsCompleted, "G8_BUFFER_ASYNC_REVERSE_COMPLETION_MOVED_BYTES");
        check(EmitterSubtreeWitness.Read(secondRender, firstId).Observation == null && EmitterSubtreeWitness.Read(firstRender, secondId).Observation == null,
            "G8_BUFFER_ASYNC_CROSS_RENDER_SOURCE_RET");
        firstGate.Release.SetResult(true); await one; firstRender.Dispose();
        var firstJoined = EmitterSubtreeWitness.Read(firstRender, firstId).Observation;
        check(firstJoined != null && firstJoined.Render != secondJoined!.Render && firstJoined.Page != secondJoined.Page &&
            firstJoined.Executions[0].Instance != secondJoined.Executions[0].Instance, "G8_BUFFER_ASYNC_DISTINCT_HELPER_OWNERS");
        check(firstSink.CopyBytes().SequenceEqual(secondSink.CopyBytes()) && firstJoined!.ByteRanges[0].Start == 0 && secondJoined!.ByteRanges[0].Start == 0,
            "G8_BUFFER_ASYNC_EQUAL_BYTES_SEPARATE_OFFSET_SPACES");
        firstSink.Write("alias");
        check(EmitterSubtreeWitness.Read(firstRender, firstId).Observation == null && EmitterSubtreeWitness.Read(secondRender, secondId).Observation != null,
            "G8_BUFFER_ASYNC_LATE_ALIAS_ONLY_OWN_RENDER");
    }
    private static async Task Boundaries(Action<bool, string> check)
    {
        using var bound = new Bound(Prefix + "<b>before</b>@{ await Output.FlushAsync(); }<i>after</i>");
        EmitterRuntime.Reset(); bound.Compiled.Register();
        foreach (string mode in new[] { "flush-order", "capacity", "reuse", "detached" }) {
            using var sink = new OwnedViewBufferOutput(); var page = bound.Compiled.Create(); page.ViewContext.Writer = sink;
            var render = FinalOutputSubtree.Begin(page, bound.Compiled.Sites, mode == "capacity" ? 1 : 8192);
            await page.ExecuteAsync();
            if (mode == "detached") page.ViewContext.Writer = new StringWriter();
            render.Dispose();
            if (mode == "reuse") {
                var next = bound.Compiled.Create(); next.ViewContext.Writer = sink;
                var nextRender = FinalOutputSubtree.Begin(next, bound.Compiled.Sites); await next.ExecuteAsync(); nextRender.Dispose();
                check(nextRender.Read().Fault && render.Read().Fault, "G8_BUFFER_REUSE_REVOKES_BOTH_OWNERS");
            } else {
                check(render.Read().Fault == (mode != "flush-order"), "G8_BUFFER_" + mode + "_EXACT_OR_REJECT");
                check(Encoding.UTF8.GetString(sink.CopyBytes()) == "<b>before</b><i>after</i>", "G8_BUFFER_" + mode + "_ACTUAL_FLUSH_ORDER");
            }
        }
        using var finalSink = new OwnedViewBufferOutput(); var finalPage = bound.Compiled.Create(); finalPage.ViewContext.Writer = finalSink;
        var finalRender = FinalOutputSubtree.Begin(finalPage, bound.Compiled.Sites); await finalPage.ExecuteAsync(); finalRender.Dispose();
        check(!finalRender.Read().Fault, "G8_BUFFER_FRESH_AFTER_NEGATIVES");
        EmitterRuntime.Reset();
        check(EmitterSubtreeWitness.Read(finalRender, 1).Observation == null, "G8_BUFFER_RESET_NO_REOPEN");
    }
    private static async Task EncodingBoundaries(Action<bool, string> check)
    {
        var compiled = FixtureCompiler.Build(Prefix + "<b>one</b>@(\"two\")");
        EmitterRuntime.Reset(); compiled.Register();
        foreach (string mode in new[] { "same", "cross", "flush", "high", "low", "noscope", "cancel" }) {
            using var sink = new OwnedViewBufferOutput(); var page = compiled.Create(); page.ViewContext.Writer = sink;
            var render = FinalOutputSubtree.Begin(page, compiled.Sites);
            string expected;
            if (mode == "noscope") { page.Output.Write("x"); expected = "x"; }
            else {
                using (var scope = EmitterRuntime.Enter(1, page)) {
                    if (mode == "low") { page.Output.Write('\udc00'); expected = "�"; }
                    else if (mode == "cancel") {
                        using var cancel = new CancellationTokenSource(); cancel.Cancel();
                        bool cancelled = false;
                        try { await page.Output.WriteAsync("x".AsMemory(), cancel.Token); }
                        catch (OperationCanceledException) { cancelled = true; }
                        check(cancelled, "G8_BUFFER_CANCELED_WRITE_EXCEPTION_PRESERVED"); expected = "";
                    } else {
                        page.Output.Write('\ud83d');
                        if (mode == "same") { await page.Output.WriteAsync("\ude00".AsMemory()); expected = "😀"; }
                        else if (mode == "flush") { await page.Output.FlushAsync(); page.Output.Write('\ude00'); expected = "��"; }
                        else if (mode == "high") expected = "�";
                        else expected = "😀";
                    }
                    scope.Complete();
                }
                if (mode == "cross") { using var scope = EmitterRuntime.Enter(2, page); page.Output.Write('\ude00'); scope.Complete(); }
            }
            sink.MovePending(); render.Dispose(); var output = render.Read();
            check(Encoding.UTF8.GetString(sink.CopyBytes()) == expected, "G8_BUFFER_" + mode + "_ENCODER_OUTPUT_PRESERVED");
            check(output.Fault == (mode != "same") && (mode == "same" ? output.ByteRanges.Sum(r => r.Length) == 4 : output.ByteRanges.Length == 0),
                "G8_BUFFER_" + mode + "_ENCODING_OWNER_OR_FAIL_CLOSED");
        }
    }
}
