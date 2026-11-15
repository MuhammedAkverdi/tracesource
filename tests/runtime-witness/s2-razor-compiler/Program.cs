using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Razor;
using Trace.RuntimeWitness.CompilerFixture;
using Trace.RuntimeWitness.CompilerSpike;

internal static class Program
{
    private const string Inherits = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<dynamic>\n";
    private static int passed, failed;
    private static readonly List<string> failures = new();
    private static void Check(bool condition, string code) { if (condition) passed++; else { failed++; failures.Add(code); } }
    private static void Reject(string source, string expected, string test)
    {
        try { FixtureCompiler.Build(source); Check(false, test); }
        catch (CompilerBoundaryException error) { Check(error.Code == expected, test); }
    }
    private static async Task<string> Render(CompiledPage compiled, bool observe = true, object? model = null)
    {
        if (observe) { EmitterRuntime.Reset(); compiled.Register(); }
        var page = compiled.Create(model);
        await page.ExecuteAsync();
        return page.ViewContext.Writer.ToString()!;
    }
    private static string Regions(CompiledPage compiled, EmitterSite site) =>
        string.Concat(site.Spans.Select(span => compiled.Source.Substring(span.AbsoluteIndex, span.Length)));
    private static void CompleteProfile(CompiledPage page, string name)
    {
        var observation = EmitterRuntime.Read();
        Check(!observation.Fault, name + "_NO_FAULT");
        Check(observation.Occurrences.Length > 0, name + "_NONEMPTY");
        Check(observation.Occurrences.All(o => o.Closed && o.Completed), name + "_COMPLETED");
        Check(observation.Occurrences.Select(o => o.Id).Distinct().Count() == observation.Occurrences.Length, name + "_DISTINCT_OCCURRENCES");
        Check(observation.Occurrences.All(o => o.Site >= 1 && o.Site <= page.Sites.Length), name + "_COMPILER_SITES");
        Check(observation.Occurrences.All(o => o.SinkBefore > 0 && o.SinkAfter > 0), name + "_ACTUAL_OPAQUE_WRITER_IDENTITIES");
    }
    private static async Task MainProfile()
    {
        const string button = "<button>same</button>";
        var source = Inherits + button + "\n@for(var i=0;i<3;i++){<b>repeat</b>}\n@(new Microsoft.AspNetCore.Html.HtmlString(\"" + button + "\"))";
        var baseline = FixtureCompiler.Build(source, false);
        var compiled = FixtureCompiler.Build(source);
        Check(await Render(baseline, false) == await Render(compiled), "MAIN_BASELINE_OUTPUT_EXACT");
        CompleteProfile(compiled, "MAIN");
        var observation = EmitterRuntime.Read().Occurrences;
        var literal = compiled.Sites.Single(s => s.Kind == SourceEmitterKind.Literal && Regions(compiled, s).Contains(button));
        var raw = compiled.Sites.Single(s => s.Kind == SourceEmitterKind.Expression);
        Check(literal.Id != raw.Id, "BYTE_IDENTICAL_PRODUCERS_DISTINCT_SITES");
        Check(Regions(compiled, raw) == "new Microsoft.AspNetCore.Html.HtmlString(\"" + button + "\")", "RAW_EXACT_COMPILER_SOURCE_REGION");
        Check(literal.Spans.All(a => raw.Spans.All(b => a.AbsoluteIndex + a.Length <= b.AbsoluteIndex || b.AbsoluteIndex + b.Length <= a.AbsoluteIndex)), "IDENTICAL_OUTPUT_DISJOINT_SOURCE_REGIONS");
        var loop = compiled.Sites.Single(s => Regions(compiled, s).Contains("repeat"));
        Check(observation.Count(o => o.Site == loop.Id) == 3, "LOOP_THREE_OCCURRENCES_ONE_CALLSITE");
        Check(observation.Select(o => o.Page).Distinct().Count() == 1, "ACTUAL_ONE_PAGE_INSTANCE");
        var repeated = FixtureCompiler.Build(source);
        Check(compiled.Generated == repeated.Generated, "COMPILER_GENERATION_DETERMINISTIC");
        Check(compiled.Sites.SequenceEqual(repeated.Sites, new SiteComparer()), "COMPILER_REGIONS_DETERMINISTIC");
        Check(FixtureCompiler.VerifyMutation(compiled, compiled.Generated), "GENERATED_SEMANTIC_VALIDATION_POSITIVE");
        Check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace("EmitterRuntime.Enter(1, this)", "EmitterRuntime.Enter(999, this)")), "GENERATED_FOREIGN_SITE_RET");
        Check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace("EmitterRuntime.Enter(1, this)", "EmitterRuntime.Enter(2, this)")), "GENERATED_DUPLICATE_SITE_RET");
        Check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace("EmitterRuntime.Enter(1, this)", "EmitterRuntime.Enter(1, new object())")), "GENERATED_FOREIGN_PAGE_RET");
        Check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace("__traceEmitterScope1.Complete();", "")), "GENERATED_MISSING_COMPLETION_RET");
        Check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace("__traceEmitterScope1.Complete();", "__traceEmitterScope2.Complete();")), "GENERATED_FOREIGN_COMPLETION_RET");
        Check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace("WriteLiteral(", "Write(")), "GENERATED_WRONG_EMITTER_KIND_RET");
        Check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated, compiled.Sites.Select(s=>s with { Id = 99 }).ToArray()), "GENERATED_FOREIGN_MANIFEST_RET");
    }
    private static async Task RegionsProfile()
    {
        foreach (var (name, markup) in new[] {
            ("ESCAPED", "<p>a</p>@@<p>b</p>"),
            ("COMMENT", "<p>a</p>@* hidden gap *@<p>b</p>"),
            ("ENCODING", "@(\"<>&é\")"),
            ("CRLF", "<p>a</p>\r\n@(\"b\")\r\n<p>c</p>"),
            ("UNICODE", "<p>İ😀é</p>"),
            ("SECTION", "<b>body</b>\n@section late {<i>section</i>}") }) {
            var source = Inherits + markup;
            var baseline = FixtureCompiler.Build(source, false);
            var compiled = FixtureCompiler.Build(source);
            Check(await Render(baseline, false) == await Render(compiled), name + "_BASELINE_OUTPUT_EXACT");
            CompleteProfile(compiled, name);
            Check(compiled.Sites.SelectMany(s => s.Spans).All(s => s.AbsoluteIndex >= Inherits.Length && s.AbsoluteIndex + s.Length <= source.Length), name + "_SOURCE_BOUNDS");
            if (name == "COMMENT") Check(compiled.Sites.SelectMany(s => s.Spans).All(s => !source.Substring(s.AbsoluteIndex,s.Length).Contains("hidden gap")), "COMMENT_NOT_COLLAPSED_TO_BOUNDING_REGION");
            if (name == "SECTION") {
                var section = compiled.Sites.Single(s => Regions(compiled,s).Contains("section"));
                Check(!EmitterRuntime.Read().Occurrences.Any(o => o.Site == section.Id), "DEFERRED_SECTION_NOT_PREMATURELY_OBSERVED");
                var page = compiled.Create(); await page.ExecuteAsync();
                await page.SectionWriters["late"]();
                Check(EmitterRuntime.Read().Occurrences.Count(o => o.Site == section.Id) == 1, "ACTUAL_DEFERRED_SECTION_CALLSITE");
                Check(page.ViewContext.Writer.ToString()!.Contains("<i>section</i>"), "ACTUAL_DEFERRED_SECTION_OUTPUT");
            }
        }
    }
    private static async Task AsyncProfile()
    {
        var source = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<Trace.RuntimeWitness.CompilerFixture.AwaitModel>\n@(await Model.Wait)";
        var compiled = FixtureCompiler.Build(source);
        EmitterRuntime.Reset(); compiled.Register();
        var first = new AwaitModel(); var second = new AwaitModel();
        var firstPage = compiled.Create(first); var secondPage = compiled.Create(second);
        var firstTask = firstPage.ExecuteAsync(); var secondTask = secondPage.ExecuteAsync();
        await Task.WhenAll(first.Entered.Task, second.Entered.Task).WaitAsync(TimeSpan.FromSeconds(10));
        var pending = EmitterRuntime.Read();
        Check(!pending.Fault && pending.Occurrences.Count(o => !o.Closed && !o.Completed) == 2, "ASYNC_TWO_ACTUAL_PENDING_SCOPES");
        Check(pending.Occurrences.Select(o => o.Page).Distinct().Count() == 2, "ASYNC_DISTINCT_ACTUAL_PAGE_IDENTITIES");
        Check(pending.Occurrences.Select(o => o.Site).Distinct().Count() == 1, "ASYNC_SAME_COMPILED_CALLSITE");
        Check(pending.Occurrences.Select(o => o.SinkBefore).Distinct().Count() == 2 && pending.Occurrences.All(o=>o.SinkAfter==0), "ASYNC_WRITER_INSTANCES_NOT_MERGED");
        Check(!firstTask.IsCompleted && !secondTask.IsCompleted, "ASYNC_ACTUAL_TASK_ORACLE_PENDING");
        second.Completion.SetResult("second"); await secondTask.WaitAsync(TimeSpan.FromSeconds(10));
        var half = EmitterRuntime.Read();
        Check(half.Occurrences.Count(o => o.Closed && o.Completed) == 1 && half.Occurrences.Count(o => !o.Closed) == 1, "ASYNC_REVERSE_COMPLETION_NO_MERGE");
        Check(!firstTask.IsCompleted && secondPage.ViewContext.Writer.ToString() == "second", "ASYNC_INDEPENDENT_REVERSE_OUTPUT_ORACLE");
        first.Completion.SetResult("first"); await firstTask.WaitAsync(TimeSpan.FromSeconds(10));
        Check(firstPage.ViewContext.Writer.ToString() == "first", "ASYNC_FIRST_OUTPUT_ORACLE");
        CompleteProfile(compiled, "ASYNC_FINAL");
    }
    private static async Task ExceptionProfile()
    {
        var source = "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<Trace.RuntimeWitness.CompilerFixture.ThrowModel>\n@(Model.Fail())";
        var compiled = FixtureCompiler.Build(source);
        EmitterRuntime.Reset(); compiled.Register();
        var model = new ThrowModel(); var page = compiled.Create(model);
        try { await page.ExecuteAsync(); Check(false, "EXCEPTION_ACTUAL_THROW"); }
        catch (FixtureExpressionException) { Check(true, "EXCEPTION_ACTUAL_THROW"); }
        var observed = EmitterRuntime.Read();
        Check(!observed.Fault && observed.Occurrences.Length == 1 && observed.Occurrences[0].Closed && !observed.Occurrences[0].Completed, "EXCEPTION_ABORTED_EMITTER_NOT_COMPLETED_WRITE");
        Check(model.Calls == 1 && page.ViewContext.Writer.ToString() == "", "EXCEPTION_INDEPENDENT_BODY_ORACLE");
        var partial = FixtureCompiler.Build(Inherits + "@(new Trace.RuntimeWitness.CompilerFixture.PartialFailureContent())");
        EmitterRuntime.Reset(); partial.Register();
        var partialPage = partial.Create();
        try { await partialPage.ExecuteAsync(); Check(false, "PARTIAL_WRITE_ACTUAL_THROW"); }
        catch (FixtureExpressionException) { Check(true, "PARTIAL_WRITE_ACTUAL_THROW"); }
        var aborted = EmitterRuntime.Read().Occurrences.Single();
        Check(aborted.Closed && !aborted.Completed && partialPage.ViewContext.Writer.ToString() == "partial", "ABORTED_SCOPE_NOT_PROOF_OF_ABSENT_OUTPUT");
    }
    private static async Task TagHelperProfile()
    {
        var source = Inherits + "@addTagHelper *, Compiler\n<button>same</button>\n<compiler-identical></compiler-identical>\n<compiler-suppress><button>discarded</button></compiler-suppress>";
        var baseline = FixtureCompiler.Build(source, false);
        var compiled = FixtureCompiler.Build(source);
        var reference = await Render(baseline, false);
        var actual = await Render(compiled);
        Check(reference == actual, "TAGHELPER_BASELINE_OUTPUT_EXACT");
        CompleteProfile(compiled, "TAGHELPER");
        Check(compiled.Sites.Count(s=>s.Kind==SourceEmitterKind.TagHelper) == 2, "ACTUAL_DISCOVERED_HELPER_CALLSITES");
        var discarded = compiled.Sites.Single(s=>s.Kind==SourceEmitterKind.Literal && Regions(compiled,s).Contains("discarded"));
        Check(EmitterRuntime.Read().Occurrences.Any(o=>o.Site==discarded.Id && o.Completed), "ACTUAL_SUPPRESSED_CHILD_EMITTER_COMPLETED");
        Check(!actual.Contains("discarded") && CompilerSuppressHelper.ChildRendered==2, "ACTUAL_SUPPRESSION_NO_FINAL_BYTE_LINEAGE");
        var helper = compiled.Sites.Single(s=>s.Kind==SourceEmitterKind.TagHelper && Regions(compiled,s).Contains("compiler-identical"));
        Check(Regions(compiled,helper)=="<compiler-identical></compiler-identical>", "ACTUAL_HELPER_USAGE_SOURCE_REGION");
        Check(actual.Split("<button>same</button>").Length==3, "LITERAL_HELPER_BYTE_IDENTICAL_ORACLE");
        var childWriter = EmitterRuntime.Read().Occurrences.Single(o=>o.Site==discarded.Id);
        var outputWriter = EmitterRuntime.Read().Occurrences.Single(o=>o.Site==helper.Id);
        Check(childWriter.SinkBefore != outputWriter.SinkBefore && childWriter.SinkBefore==childWriter.SinkAfter, "ACTUAL_SUPPRESSED_CHILD_DISTINCT_BUFFER_WRITER");
    }
    private static async Task SinkProfile()
    {
        var switched = FixtureCompiler.Build(Inherits + "@(Trace.RuntimeWitness.CompilerFixture.SinkSwitch.Change(this))");
        Check(await Render(switched) == "switched", "ACTUAL_EXPRESSION_SWITCHED_OUTPUT_ORACLE");
        var occurrence = EmitterRuntime.Read().Occurrences.Single();
        Check(occurrence.Closed && occurrence.Completed && occurrence.SinkBefore != occurrence.SinkAfter, "ACTUAL_WRITER_SWITCH_NOT_COLLAPSED");
        var roundTrip = FixtureCompiler.Build(Inherits + "@(Trace.RuntimeWitness.CompilerFixture.SinkSwitch.HiddenRoundTrip(this))");
        Check(await Render(roundTrip) == "", "ACTUAL_INTERNAL_DISCARDED_WRITE_ORACLE");
        var invisible = EmitterRuntime.Read().Occurrences.Single();
        Check(invisible.Closed && invisible.Completed && invisible.SinkBefore == invisible.SinkAfter, "BEFORE_AFTER_EQUAL_WRITER_NOT_SEGMENT_LINEAGE");
    }
    private static async Task BoundaryProfile()
    {
        Reject(Inherits + "<p class=\"@(\"a\")\">b</p>", "GENERATED_CALLSITE_UNVERIFIED", "ATTRIBUTE_OUTSIDE_SUPPORTED_PROFILE");
        Reject(Inherits + "@{ WriteLiteral(\"x\"); }<p>y</p>", "GENERATED_CALLSITE_UNVERIFIED", "USER_DIRECT_WRITE_NOT_MISATTRIBUTED");
        Reject(Inherits + "@functions { public string EmitHidden() { WriteLiteral(\"hidden\"); return \"\"; } }\n@EmitHidden()", "GENERATED_CALLSITE_UNVERIFIED", "USER_NESTED_WRITE_NOT_MISATTRIBUTED");
        Reject(Inherits + "@{ if( }", "RAZOR_DIAGNOSTICS", "BROKEN_RAZOR_FAILS_CLOSED");
        Reject(Inherits, "SOURCE_REGIONS_UNVERIFIED", "EMPTY_NO_EMITTER_RECEIPT");
        var compiled = FixtureCompiler.Build(Inherits + "<b>fresh</b>");
        var shifted = FixtureCompiler.Build(Inherits + "@* different source region *@<b>fresh</b>");
        Check(await Render(compiled) == await Render(shifted), "DIFFERENT_SOURCE_SAME_OUTPUT_ORACLE");
        Check(compiled.Sites[0].Spans[0].AbsoluteIndex != shifted.Sites[0].Spans[0].AbsoluteIndex && compiled.Assembly != shifted.Assembly, "DIFFERENT_SOURCE_ARTIFACTS_DISTINCT");
        EmitterRuntime.Reset(); compiled.Register();
        var page = compiled.Create();
        // Deliberately demonstrate why application-callable generated markers
        // must never be a certified hostile-application runtime witness.
        using(var forged = EmitterRuntime.Enter(1, page)) forged.Complete();
        Check(EmitterRuntime.Read().Occurrences.Length == 1 && page.ViewContext.Writer.ToString() == "", "FORGED_MARKER_HAS_NO_ACTUAL_WRITE_ORACLE");
        EmitterRuntime.Reset();
        using(var scope = EmitterRuntime.Enter(1, page)) scope.Complete();
        Check(EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length == 0, "UNREGISTERED_ASSEMBLY_RET");
        EmitterRuntime.Reset(); compiled.Register();
        using(var scope = EmitterRuntime.Enter(0, page)) scope.Complete();
        Check(EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length == 0, "FOREIGN_SITE_RET");
        EmitterRuntime.Reset(); compiled.Register();
        using(var scope = EmitterRuntime.Enter(1, new object())) scope.Complete();
        Check(EmitterRuntime.Read().Fault, "FOREIGN_PAGE_RET");
        EmitterRuntime.Reset(); compiled.Register(); compiled.Register();
        Check(EmitterRuntime.Read().Fault, "DUPLICATE_ASSEMBLY_RET");
        EmitterRuntime.Reset(); compiled.Register();
        var duplicate = EmitterRuntime.Enter(1, page); duplicate.Complete(); duplicate.Complete(); duplicate.Dispose();
        Check(EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length == 0, "REPLAY_COMPLETION_RET");
        EmitterRuntime.Reset(); compiled.Register();
        var twice = EmitterRuntime.Enter(1, page); twice.Complete(); twice.Dispose(); twice.Dispose();
        Check(EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length == 0, "REPLAY_STOP_RET");
        EmitterRuntime.Reset(); compiled.Register();
        var stale = EmitterRuntime.Enter(1, page);
        EmitterRuntime.Reset(); compiled.Register();
        var fresh = EmitterRuntime.Enter(1, page); stale.Complete(); stale.Dispose();
        Check(!EmitterRuntime.Read().Fault && !EmitterRuntime.Read().Occurrences[0].Closed && !EmitterRuntime.Read().Occurrences[0].Completed, "STALE_SCOPE_CANNOT_CLOSE_FRESH_EPOCH");
        fresh.Complete(); fresh.Dispose();
        EmitterRuntime.Reset(1); compiled.Register();
        await page.ExecuteAsync(); await page.ExecuteAsync();
        Check(EmitterRuntime.Read().Fault && EmitterRuntime.Read().Occurrences.Length == 0, "BOUNDED_CAPACITY_RET");
        Check(page.ViewContext.Writer.ToString() == "<b>fresh</b><b>fresh</b>", "CAPACITY_FAULT_PRESERVES_APP_BODY");
        await Render(compiled); CompleteProfile(compiled, "FRESH_AFTER_BOUNDARY");
    }
    private sealed class SiteComparer : IEqualityComparer<EmitterSite>
    {
        public bool Equals(EmitterSite a, EmitterSite b) => a.Id == b.Id && a.Kind == b.Kind && a.Spans.SequenceEqual(b.Spans);
        public int GetHashCode(EmitterSite site) => site.Id;
    }
    private static async Task<int> Main(string[] args)
    {
        if (args.SequenceEqual(new[] { "--g8-viewstart" })) {
            try { NoOutputViewStartTests.Run(Check); }
            catch (Exception exception) { Check(false, "G8_VIEWSTART_" + exception.GetType().Name); }
            return Finish();
        }
        if (args.SequenceEqual(new[] { "--g8-mvc" })) {
            try { await MvcSourceTreeTests.Run(Check); }
            catch (InvalidOperationException exception) { Check(false, exception.Message.StartsWith("G8_BUILD_") ? exception.Message : "G8_MVC_OPERATION_" + exception.TargetSite?.DeclaringType?.Name + "_" + exception.TargetSite?.Name); }
            catch (Exception exception) { Check(false, "G8_MVC_" + exception.GetType().Name); }
            return Finish();
        }
        if (args.SequenceEqual(new[] { "--g8-build" })) {
            try { await OwnedRazorBuildTests.Run(Check); }
            catch (Exception exception) { Check(false, "G8_BUILD_" + exception.GetType().Name); }
            return Finish();
        }
        if (args.SequenceEqual(new[] { "--g8-tree" })) {
            try { await MvcBufferTreeTests.Run(Check); }
            catch (CompilerBoundaryException exception) { Check(false, "G8_TREE_" + exception.Code); }
            catch (Exception exception) { Check(false, "G8_TREE_" + exception.GetType().Name); }
            return Finish();
        }
        foreach (var profile in new (string Name, Func<Task> Run)[] { ("MAIN", MainProfile), ("REGIONS", RegionsProfile), ("ASYNC", AsyncProfile), ("EXCEPTION", ExceptionProfile), ("TAGHELPER", TagHelperProfile), ("SINK", SinkProfile), ("BOUNDARY", BoundaryProfile), ("FRESH", MainProfile) }) {
            try { await profile.Run(); }
            catch (CompilerBoundaryException error) { Check(false, profile.Name + "_" + error.Code); }
            catch (Exception exception) { Check(false, profile.Name + "_" + exception.GetType().Name); }
        }
        try { await OutputSubtreeTests.Run(Check); }
        catch (Exception exception) { Check(false, "SUBTREE_" + exception.GetType().Name); }
        try { await HelperLineageTests.Run(Check); }
        catch (CompilerBoundaryException exception) { Check(false, "HELPER_LINEAGE_" + exception.Code); }
        catch (Exception exception) { Check(false, "HELPER_LINEAGE_" + exception.GetType().Name); }
        try { await CompilerViewTests.Run(Check); }
        catch (CompilerBoundaryException exception) { Check(false, "MVC_VIEWS_" + exception.Code); }
        catch (Exception exception) { Check(false, "MVC_VIEWS_" + exception.GetType().Name); }
        try { await HelperOutputBoundaryTests.Run(Check); }
        catch (CompilerBoundaryException exception) { Check(false, "HELPER_OUTPUT_BOUNDARY_" + exception.Code); }
        catch (Exception exception) { Check(false, "HELPER_OUTPUT_BOUNDARY_" + exception.GetType().Name); }
        try { await EmitterSubtreeWitnessTests.Run(Check); }
        catch (CompilerBoundaryException exception) { Check(false, "G8_JOIN_" + exception.Code); }
        catch (Exception exception) { Check(false, "G8_JOIN_" + exception.GetType().Name); }
        try { await Utf8OutputTests.Run(Check); }
        catch (CompilerBoundaryException exception) { Check(false, "G8_UTF8_" + exception.Code); }
        catch (Exception exception) { Check(false, "G8_UTF8_" + exception.GetType().Name); }
        try { await ViewBufferOutputTests.Run(Check); }
        catch (CompilerBoundaryException exception) { Check(false, "G8_BUFFER_" + exception.Code); }
        catch (Exception exception) { Check(false, "G8_BUFFER_" + exception.GetType().Name); }
        try { await MvcBufferTreeTests.Run(Check); }
        catch (CompilerBoundaryException exception) { Check(false, "G8_TREE_" + exception.Code); }
        catch (Exception exception) { Check(false, "G8_TREE_" + exception.GetType().Name); }
        try { await OwnedRazorBuildTests.Run(Check); }
        catch (Exception exception) { Check(false, "G8_BUILD_" + exception.GetType().Name); }
        return Finish();
    }

    private static int Finish()
    {
        Console.WriteLine(JsonSerializer.Serialize(new { state = failed == 0 ? "PASS" : "FAIL", passed, failed, failures,
            productCapability = "DISABLED", sourceClosure = "UNVERIFIED", outputLineage = "UNVERIFIED", parserLineage = "UNVERIFIED",
            observationScope = "INSTRUMENTED_COMPILER_CALLS_ONLY", confirmedClaims = 0, wrongConfirmed = 0,
            fixtureSha256 = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(Assembly.GetExecutingAssembly().Location))).ToLowerInvariant() }));
        return failed == 0 ? 0 : 1;
    }
}
