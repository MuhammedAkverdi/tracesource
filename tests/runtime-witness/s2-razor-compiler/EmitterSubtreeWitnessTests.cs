using Microsoft.AspNetCore.Mvc.Razor;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class EmitterSubtreeWitnessTests
{
    private static string Source(string markup) => "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, " +
        typeof(EmitterSubtreeWitnessTests).Assembly.GetName().Name + "\n" + markup;
    private sealed class Bound : IDisposable
    {
        private readonly string path;
        internal readonly SourceArtifactBinding Binding;
        internal readonly CompiledPage Page;
        internal Bound(string source)
        {
            var compiled = FixtureCompiler.Build(source);
            path = Path.Combine(Path.GetTempPath(), "trace-g8-join-" + Guid.NewGuid().ToString("N") + ".dll");
            File.WriteAllBytes(path, compiled.Image);
            Binding = compiled.BuildOutput!.LoadPinned(path);
            Page = compiled with { Assembly = Binding.Assembly, Type = Binding.Assembly.GetType(compiled.Type.FullName!)!, Binding = Binding };
        }
        public void Dispose() { Binding.Dispose(); File.Delete(path); }
    }
    private static async Task<(RazorPage Page, FinalOutputSubtree.Render Render)> Execute(Bound bound)
    {
        var page = bound.Page.Create(); var render = FinalOutputSubtree.Begin(page, bound.Page.Sites);
        await page.ExecuteAsync(); render.Dispose(); return (page, render);
    }
    internal static async Task Run(Action<bool, string> check)
    {
        string source = Source("<button>same</button>@(new Microsoft.AspNetCore.Html.HtmlString(\"<button>same</button>\"))<lineage-multi></lineage-multi>");
        var baseline = FixtureCompiler.Build(source, false).Create(); await baseline.ExecuteAsync();
        using var bound = new Bound(source);
        EmitterRuntime.Reset(); bound.Page.Register();
        var page = bound.Page.Create(); var sink = page.Output;
        var render = FinalOutputSubtree.Begin(page, bound.Page.Sites);
        check(EmitterSubtreeWitness.Read(render, 1).Code == "G8_SUBTREE_FINAL_SINK_INCOMPLETE", "G8_JOIN_PENDING_RENDER_RET");
        await page.ExecuteAsync(); render.Dispose();
        var occurrences = EmitterRuntime.Read().Occurrences;
        var observations = occurrences.Select(o => EmitterSubtreeWitness.Read(render, o.Id)).ToArray();
        check(sink.ToString() == baseline.Output.ToString(), "G8_JOIN_ACTUAL_LITERAL_RAW_HELPER_BASELINE_EXACT");
        check(observations.All(o => o.Code == "G8_SUBTREE_JOIN_OBSERVED" && o.Observation != null), "G8_JOIN_ALL_COMPLETED_EMITTERS_BOUND");
        var literal = observations.Select(o => o.Observation!).Single(o => o.Disposition == "LITERAL");
        var helper = observations.Select(o => o.Observation!).Single(o => o.Executions.Length == 2);
        var raw = observations.Select(o => o.Observation!).Single(o => o.Disposition == "TRANSFORM" && o.Executions.IsEmpty);
        check(literal.HelperSetState == "COMPLETE" && literal.Executions.IsEmpty &&
            helper.HelperSetState == "COMPLETE" && helper.Executions.All(e => e.InitCompleted && e.Completed), "G8_JOIN_ZERO_AND_TWO_HELPER_SETS");
        check(literal.MutationCoverage == "NO_HELPERS" && raw.MutationCoverage == "NO_HELPERS" &&
            helper.MutationCoverage == "IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY" &&
            helper.Executions.All(e => e.OutputDelta.Complete), "G8_JOIN_IMMUTABLE_OUTPUT_BOUNDARY_COVERAGE_ONLY");
        check(literal.View == helper.View && raw.View == helper.View &&
            literal.Occurrence != raw.Occurrence && helper.Occurrence != raw.Occurrence, "G8_JOIN_IDENTICAL_OUTPUT_DISTINCT_ORIGINS");
        check(observations.All(o => o.Observation is { State: "OBSERVED", ProductCapability: "DISABLED", OffsetUnit: "UTF16_FINAL_STRING_WRITER", ByteOffsetUnit: null, ByteRanges.IsEmpty: true }),
            "G8_JOIN_CANNOT_PROMOTE_BYTE_PARSER_PRODUCT_PROOF");
        check(observations.Sum(o => o.Observation!.Ranges.Sum(r => r.Length)) == sink.ToString()!.Length, "G8_JOIN_COMPLETE_FINAL_WRITER_COVERAGE");
        check(helper.Ranges.All(r => r.Regions.SequenceEqual(helper.Regions)) &&
            bound.Page.Source.Substring(helper.Regions[0].AbsoluteIndex, helper.Regions[0].Length) == "<lineage-multi></lineage-multi>",
            "G8_JOIN_EXACT_HELPER_USAGE_REGIONS");
        check(EmitterSubtreeWitness.Read(render, 0).Observation == null && EmitterSubtreeWitness.Read(render, long.MaxValue).Observation == null,
            "G8_JOIN_INVALID_OCCURRENCE_RET");

        // Same view with equal output is two distinct page/render/helper sets.
        var second = await Execute(bound);
        var secondOccurrence = EmitterRuntime.Read().Occurrences.Last().Id;
        var secondWitness = EmitterSubtreeWitness.Read(second.Render, secondOccurrence).Observation;
        check(secondWitness != null && secondWitness.Render != helper.Render && secondWitness.Page != helper.Page &&
            secondWitness.Occurrence != helper.Occurrence, "G8_JOIN_SAME_VIEW_SECOND_RENDER_DISTINCT");
        check(EmitterSubtreeWitness.Read(render, secondOccurrence).Observation == null &&
            EmitterSubtreeWitness.Read(second.Render, helper.Occurrence).Observation == null, "G8_JOIN_CROSS_RENDER_OCCURRENCE_RET");
        var retained = helper;
        bound.Binding.Dispose();
        check(EmitterSubtreeWitness.Read(render, helper.Occurrence).Observation == null &&
            EmitterSubtreeWitness.Read(second.Render, secondOccurrence).Observation == null && retained.State == "OBSERVED",
            "G8_JOIN_CLOSED_SOURCE_REVOKES_BOTH_LIVE_WITNESSES");

        using var suppressed = new Bound(Source("<compiler-suppress><lineage-multi></lineage-multi></compiler-suppress><button>kept</button>"));
        EmitterRuntime.Reset(); suppressed.Page.Register();
        var suppression = await Execute(suppressed);
        var suppressedObservations = EmitterRuntime.Read().Occurrences.Select(o => EmitterSubtreeWitness.Read(suppression.Render, o.Id)).ToArray();
        check(suppressedObservations.All(o => o.Observation != null) && suppressedObservations.Count(o => o.Observation!.Disposition == "NOT_IN_FINAL_SINK") == 2,
            "G8_JOIN_SUPPRESSED_PARENT_CHILD_NO_FINAL_NODE_CLAIM");
        check(suppressedObservations.Where(o => o.Observation!.Disposition == "NOT_IN_FINAL_SINK").All(o =>
            o.Observation!.Ranges.IsEmpty && o.Observation.HelperSetState == "COMPLETE" && !o.Observation.Executions.IsEmpty),
            "G8_JOIN_SUPPRESSED_COMPLETE_HELPERS_ZERO_RANGES");
        check(suppression.Render.Read().Ranges.All(r => r.Kind == SourceEmitterKind.Literal), "G8_JOIN_SUPPRESSION_PRESERVES_LITERAL_SIBLING");

        using var limited = new Bound(Source("<lineage-multi></lineage-multi>"));
        EmitterRuntime.Reset(); limited.Page.Register(); RazorHelperLineage.Reset(0);
        var missing = await Execute(limited);
        check(EmitterSubtreeWitness.Read(missing.Render, EmitterRuntime.Read().Occurrences.Single().Id).Code == "G8_SUBTREE_HELPER_SET_AMBIGUOUS",
            "G8_JOIN_MISSING_HELPER_COLLECTOR_RET");
        EmitterRuntime.Reset(); limited.Page.Register();
        var fresh = await Execute(limited);
        check(EmitterSubtreeWitness.Read(fresh.Render, EmitterRuntime.Read().Occurrences.Single().Id).Observation != null,
            "G8_JOIN_FRESH_AFTER_MISSING_HELPERS");

        using var component = new Bound(Source("<lineage-component></lineage-component><lineage-multi></lineage-multi>"));
        EmitterRuntime.Reset(); component.Page.Register();
        var components = await Execute(component);
        var componentResults = EmitterRuntime.Read().Occurrences.Select(o => EmitterSubtreeWitness.Read(components.Render, o.Id)).ToArray();
        check(componentResults.Count(o => o.Code == "G8_SUBTREE_HELPER_SET_INCOMPLETE") == 1 &&
            componentResults.Count(o => o.Observation != null) == 1, "G8_JOIN_COMPONENT_RET_ONLY_OWN_ELEMENT");
        var supported = componentResults.Single(o => o.Observation != null).Observation!;
        EmitterRuntime.Reset(); component.Page.Register();
        check(EmitterSubtreeWitness.Read(components.Render, supported.Occurrence).Observation == null, "G8_JOIN_RESET_REVOKES_OLD_RENDER");

        var unbound = FixtureCompiler.Build(Source("<lineage-multi></lineage-multi>"));
        EmitterRuntime.Reset(); unbound.Register(); var unboundPage = unbound.Create();
        var unboundRender = FinalOutputSubtree.Begin(unboundPage, unbound.Sites); await unboundPage.ExecuteAsync(); unboundRender.Dispose();
        check(EmitterSubtreeWitness.Read(unboundRender, EmitterRuntime.Read().Occurrences.Single().Id).Code == "G8_SUBTREE_COMPILED_ORIGIN_MISSING",
            "G8_JOIN_UNBOUND_COMPILER_OBSERVATION_RET");
        await AsyncAndRevocation(check);
    }
    private static async Task AsyncAndRevocation(Action<bool, string> check)
    {
        using var bound = new Bound(Source("<lineage-gated></lineage-gated>"));
        EmitterRuntime.Reset(); bound.Page.Register(); LineageGatedHelper.Gates.Clear();
        var firstGate = new HelperGate(); var secondGate = new HelperGate();
        LineageGatedHelper.Gates.Enqueue(firstGate); LineageGatedHelper.Gates.Enqueue(secondGate);
        var first = bound.Page.Create(); var second = bound.Page.Create();
        var firstRender = FinalOutputSubtree.Begin(first, bound.Page.Sites);
        var secondRender = FinalOutputSubtree.Begin(second, bound.Page.Sites);
        var one = first.ExecuteAsync(); await firstGate.Entered.Task;
        var two = second.ExecuteAsync(); await secondGate.Entered.Task;
        var occurrences = EmitterRuntime.Read().Occurrences;
        long firstId = occurrences[0].Id, secondId = occurrences[1].Id;
        check(EmitterSubtreeWitness.Read(firstRender, firstId).Observation == null &&
            EmitterSubtreeWitness.Read(secondRender, secondId).Observation == null, "G8_JOIN_ASYNC_PENDING_NO_COMPLETE_WITNESS");
        secondGate.Release.SetResult(true); await two; secondRender.Dispose();
        var secondWitness = EmitterSubtreeWitness.Read(secondRender, secondId).Observation;
        check(secondWitness != null && !one.IsCompleted && EmitterSubtreeWitness.Read(firstRender, firstId).Observation == null,
            "G8_JOIN_ASYNC_REVERSE_CLOSED_SIBLING_PRESERVED");
        firstGate.Release.SetResult(true); await one; firstRender.Dispose();
        var firstWitness = EmitterSubtreeWitness.Read(firstRender, firstId).Observation;
        check(firstWitness != null && firstWitness.Page != secondWitness!.Page && firstWitness.Render != secondWitness.Render &&
            firstWitness.Executions.Single().Instance != secondWitness.Executions.Single().Instance, "G8_JOIN_ASYNC_DISTINCT_HELPER_AND_SOURCE_OWNERS");
        var context = first.ViewContext;
        first.ViewContext = null!;
        check(EmitterSubtreeWitness.Read(firstRender, firstId).Observation == null &&
            RazorHelperLineage.Read().Single(h => h.Occurrence == firstId).Code == "HELPER_REQUEST_CHANGED" &&
            EmitterSubtreeWitness.Read(secondRender, secondId).Observation != null, "G8_JOIN_DETACHED_CONTEXT_FAIL_CLOSED_ONLY_OWN_RENDER");
        first.ViewContext = context;
        check(EmitterSubtreeWitness.Read(firstRender, firstId).Observation == null, "G8_JOIN_REQUEST_RESTORATION_CANNOT_RESTORE_FAULTED_HELPER");

        using var opaque = new Bound(Source("<boundary-opaque></boundary-opaque><lineage-multi></lineage-multi><button>literal</button>"));
        EmitterRuntime.Reset(); opaque.Page.Register();
        var opaqueRender = await Execute(opaque);
        var opaqueWitnesses = EmitterRuntime.Read().Occurrences.Select(o => EmitterSubtreeWitness.Read(opaqueRender.Render, o.Id)).ToArray();
        check(opaqueWitnesses.All(o => o.Observation is { State: "OBSERVED", ProductCapability: "DISABLED" }),
            "G8_JOIN_OUTPUT_COMPARISON_CANNOT_ISSUE_HOST_CERTIFICATE");
        check(opaqueWitnesses.Count(o => o.Observation?.MutationCoverage == "SLOT_FLAGS_AND_OUTPUT_IDENTITIES_ONLY") == 1 &&
            opaqueWitnesses.Count(o => o.Observation?.MutationCoverage == "IMMUTABLE_OUTPUT_VALUES_BEFORE_AFTER_ONLY") == 1 &&
            opaqueWitnesses.Count(o => o.Observation?.MutationCoverage == "NO_HELPERS") == 1,
            "G8_JOIN_OPAQUE_COMPARISON_LOCAL_ONLY_SIBLING_AND_LITERAL_PRESERVED");

        using var throwing = new Bound(Source("<lineage-throws></lineage-throws>"));
        EmitterRuntime.Reset(); throwing.Page.Register();
        var throwingPage = throwing.Page.Create(); var throwingRender = FinalOutputSubtree.Begin(throwingPage, throwing.Page.Sites);
        bool propagated = false;
        try { await throwingPage.ExecuteAsync(); }
        catch (FixtureExpressionException) { propagated = true; }
        finally { throwingRender.Dispose(); }
        check(propagated && EmitterSubtreeWitness.Read(throwingRender, EmitterRuntime.Read().Occurrences.Single().Id).Observation == null,
            "G8_JOIN_ABORTED_HELPER_EXCEPTION_PROPAGATES_NO_WITNESS");
    }
}
