using System.Collections.Immutable;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.Razor.TagHelpers;
using Microsoft.AspNetCore.Razor.TagHelpers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class HelperLineageTests
{
    private static string Source(string markup) => "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, " +
        typeof(HelperLineageTests).Assembly.GetName().Name + "\n" + markup;
    private static async Task<string> RunPage(CompiledPage compiled, bool observed, RazorPage? page = null)
    {
        if (observed) { EmitterRuntime.Reset(); compiled.Register(); }
        page ??= compiled.Create(); await page.ExecuteAsync(); return page.Output.ToString()!;
    }
    internal static async Task Run(Action<bool, string> check)
    {
        var source = Source("<button>same</button><lineage-multi></lineage-multi>");
        var plain = FixtureCompiler.Build(source, false); var compiled = FixtureCompiler.Build(source);
        var expected = await RunPage(plain, false); var actual = await RunPage(compiled, true);
        check(actual == expected && actual == "<button>same</button><aside>before</aside><button>same</button><aside>after</aside>", "HELPERS_ACTUAL_BASELINE_EXACT");
        var rows = RazorHelperLineage.Read();
        check(rows.Length == 1 && !rows[0].Fault && rows[0].Closed && rows[0].Executions.Length == 2, "HELPERS_EXACT_TWO_EXECUTIONS");
        var row = rows.Single(); var site = compiled.Sites.Single(s => s.Kind == SourceEmitterKind.TagHelper);
        check(row.Occurrence > 0 && row.Page > 0 && row.Site == site.Id && row.Regions.SequenceEqual(site.Spans), "HELPERS_ACTUAL_SOURCE_SITE_OCCURRENCE");
        check(compiled.Source.Substring(row.Regions[0].AbsoluteIndex, row.Regions[0].Length) == "<lineage-multi></lineage-multi>", "HELPERS_EXACT_SOURCE_REGION");
        check(row.Executions.All(e => e.InitStarted && e.InitCompleted && e.Started && e.Completed) && row.Executions.Select(e => e.Instance).Distinct().Count() == 2, "HELPERS_COMPLETE_DISTINCT_INSTANCES");
        var sync = row.Executions.Single(e => e.Process != null); var async = row.Executions.Single(e => e.Process == null);
        check(sync.Ordinal == 1 && async.Ordinal == 2 && sync.Process?.Token == typeof(LineageSyncHelper).GetMethod("Process")!.MetadataToken &&
            async.ProcessAsync.Token == typeof(LineageAsyncHelper).GetMethod("ProcessAsync")!.MetadataToken, "HELPERS_ACTUAL_SYNC_ASYNC_METHOD_SUBJECTS_ORDER");
        check(sync.After.HasFlag(HelperOutputSlots.PreElement) && async.After.HasFlag(HelperOutputSlots.PostElement) &&
            sync.TagNameChanged && !sync.AttributeCountChanged, "HELPERS_PRE_POST_ELEMENT_OUTPUT_SLOTS");
        check(sync.Type == new HelperTypeSubject(typeof(LineageSyncHelper).Module.ModuleVersionId, typeof(LineageSyncHelper).MetadataToken) &&
            async.Type == new HelperTypeSubject(typeof(LineageAsyncHelper).Module.ModuleVersionId, typeof(LineageAsyncHelper).MetadataToken),
            "HELPERS_ACTUAL_INSTANCE_TYPE_SUBJECTS");
        check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace("RazorHelperLineage.Begin(" + site.Id + ", this", "RazorHelperLineage.Begin(999, this")), "HELPERS_FOREIGN_SITE_WRAPPER_RET");
        check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace("__traceHelperScope" + site.Id + ".Complete();", "")), "HELPERS_MISSING_WRAPPER_COMPLETION_RET");
        check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated, compiled.Sites.Select(s => s with { Helpers = [] }).ToArray()), "HELPERS_MISSING_COMPILER_SET_RET");
        foreach (bool missingType in new[] { true, false }) {
            var missingIdentity = compiled.Sites.Select(s => s with { Helpers = s.Helpers.Select(h =>
                missingType ? h with { TypeName = "" } : h with { AssemblyName = "" }).ToImmutableArray() }).ToArray();
            check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated, missingIdentity),
                missingType ? "HELPERS_DESCRIPTOR_TYPE_IDENTITY_MISSING_RET" : "HELPERS_DESCRIPTOR_ASSEMBLY_IDENTITY_MISSING_RET");
        }
        foreach (var (name, before, after) in new[] {
            ("UNAWAITED_RUNNER", "await __tagHelperRunner.RunAsync(__tagHelperExecutionContext);", "__tagHelperRunner.RunAsync(__tagHelperExecutionContext);"),
            ("NESTED_RUNNER", "await __tagHelperRunner.RunAsync(__tagHelperExecutionContext);", "await global::System.Threading.Tasks.Task.Run(() => __tagHelperRunner.RunAsync(__tagHelperExecutionContext));"),
            ("FOREIGN_OUTPUT", "Write(__tagHelperExecutionContext.Output);", "Write(__tagHelperExecutionContext.Context.AllAttributes);"),
            ("CONDITIONAL_WRITE", "Write(__tagHelperExecutionContext.Output);", "if (true) { Write(__tagHelperExecutionContext.Output); }"),
            ("SKIPPED_CHILD_CONTENT", "!__tagHelperExecutionContext.Output.IsContentModified", "false")
        }) {
            check(compiled.Generated.Contains(before), "HELPERS_CHAIN_" + name + "_FIXTURE_MATCH");
            check(!FixtureCompiler.VerifyMutation(compiled, compiled.Generated.Replace(before, after)), "HELPERS_CHAIN_" + name + "_RET");
        }

        // A real activator replaces the declared helper with a derived instance.
        // The output still renders; its runtime set cannot match the compiler set.
        using (var services = new ServiceCollection().AddLogging().AddControllersWithViews().Services
            .AddSingleton<ITagHelperActivator, SwappingHelperActivator>().BuildServiceProvider()) {
            var page = compiled.Create(); page.ViewContext.HttpContext.RequestServices = services;
            await RunPage(compiled, true, page);
            check(RazorHelperLineage.Read().Single().Fault && RazorHelperLineage.Read().Single().Executions.Length == 0, "HELPERS_ACTUAL_ACTIVATOR_REPLACEMENT_RET");
            check(RazorHelperLineage.Read().Single().Code == "HELPER_ACTIVATOR_TYPE_MISMATCH", "HELPERS_FIRST_REJECTION_REASON_SURVIVES_RUNNER_AND_CLOSE");
            check(page.Output.ToString()!.Contains("same"), "HELPERS_ACTIVATOR_REJECTION_PRESERVES_OUTPUT");
        }
        await RunPage(compiled, true);
        check(RazorHelperLineage.Read().Single() is { Fault: false, Closed: true }, "HELPERS_FRESH_AFTER_ACTIVATOR_RET");

        var suppressSource = Source("<compiler-suppress><lineage-multi></lineage-multi></compiler-suppress><button>kept</button>");
        var suppress = FixtureCompiler.Build(suppressSource);
        EmitterRuntime.Reset(); suppress.Register(); var suppressPage = suppress.Create(); var sink = suppressPage.Output;
        var render = FinalOutputSubtree.Begin(suppressPage, suppress.Sites); await suppressPage.ExecuteAsync(); render.Dispose();
        rows = RazorHelperLineage.Read();
        check(sink.ToString() == "<button>kept</button>" && rows.Length == 2 && rows.All(r => r.Closed && !r.Fault), "HELPERS_NESTED_SUPPRESSION_EXECUTIONS_RETAINED");
        check(rows.Sum(r => r.Executions.Length) == 3 && !render.Read().Fault && render.Read().Ranges.All(r => r.Kind == SourceEmitterKind.Literal), "HELPERS_SUPPRESSED_CHILD_HAS_NO_FINAL_RANGE");

        // Same view, two pages, pending async helper, reverse completion. Neither
        // output resemblance nor an execution timestamp selects the owner.
        var gated = FixtureCompiler.Build(Source("<lineage-gated></lineage-gated>"));
        EmitterRuntime.Reset(); gated.Register(); LineageGatedHelper.Gates.Clear();
        var firstGate = new HelperGate(); var secondGate = new HelperGate();
        LineageGatedHelper.Gates.Enqueue(firstGate); LineageGatedHelper.Gates.Enqueue(secondGate);
        var first = gated.Create(); var second = gated.Create(); var one = first.ExecuteAsync(); await firstGate.Entered.Task;
        var two = second.ExecuteAsync(); await secondGate.Entered.Task;
        check(RazorHelperLineage.Read().Length == 2 && RazorHelperLineage.Read().All(r => !r.Closed && r.Executions.All(e => !e.Completed)), "HELPERS_PENDING_ASYNC_NO_CLOSED_SET");
        secondGate.Release.SetResult(true); await two;
        check(!one.IsCompleted && RazorHelperLineage.Read().Count(r => r.Closed) == 1, "HELPERS_REVERSE_COMPLETION_ONE_OPEN");
        firstGate.Release.SetResult(true); await one; rows = RazorHelperLineage.Read();
        check(rows.All(r => !r.Fault && r.Closed) && rows.Select(r => r.Page).Distinct().Count() == 2 && rows.Select(r => r.ElementInstance).Distinct().Count() == 2 &&
            rows.Select(r => r.Occurrence).Distinct().Count() == 2, "HELPERS_SAME_VIEW_TWO_RENDER_NO_JOIN");
        check(first.Output.ToString() == second.Output.ToString(), "HELPERS_IDENTICAL_OUTPUT_STILL_DISTINCT_OCCURRENCES");

        var component = FixtureCompiler.Build(Source("<lineage-component></lineage-component><lineage-multi></lineage-multi>"));
        LineageComponent.Calls = 0; await RunPage(component, true); rows = RazorHelperLineage.Read();
        check(LineageComponent.Calls == 1 && rows.Length == 2 && rows.Count(r => r.Fault) == 1 && rows.Count(r => !r.Fault) == 1,
            "HELPERS_ACTUAL_COMPONENT_UNSUPPORTED_ONLY_OWN_ELEMENT");

        var throws = FixtureCompiler.Build(Source("<lineage-throws></lineage-throws>"));
        EmitterRuntime.Reset(); throws.Register(); var throwingPage = throws.Create();
        try { await throwingPage.ExecuteAsync(); check(false, "HELPERS_ACTUAL_EXCEPTION_PROPAGATES"); }
        catch (FixtureExpressionException) { check(true, "HELPERS_ACTUAL_EXCEPTION_PROPAGATES"); }
        check(RazorHelperLineage.Read().Single() is { Fault: true, Closed: true } && RazorHelperLineage.Read().Single().Executions.Length == 0, "HELPERS_ABORTED_EXECUTION_NO_SET");

        EmitterRuntime.Reset(); compiled.Register(); RazorHelperLineage.Reset(1);
        var twice = compiled.Create(); await twice.ExecuteAsync(); await twice.ExecuteAsync();
        check(RazorHelperLineage.Read().Length == 1 && !RazorHelperLineage.Read()[0].Fault && twice.Output.ToString() == expected + expected, "HELPERS_CAPACITY_RETAINS_SIBLING_AND_OUTPUT");
        await RunPage(compiled, true); check(!RazorHelperLineage.Read().Single().Fault, "HELPERS_FRESH_AFTER_CAPACITY");
        await BoundViewTests(compiled, check);
        var changed = FixtureCompiler.Build(Source("<lineage-attributes></lineage-attributes>"));
        var changedBaseline = FixtureCompiler.Build(changed.Source, false);
        string outputBaseline = await RunPage(changedBaseline, false);
        string outputObserved = await RunPage(changed, true);
        var mutations = RazorHelperLineage.Read().Single().Executions.OrderBy(e => e.Ordinal).ToArray();
        check(outputBaseline == outputObserved && mutations.Length == 2 && mutations[0].AttributeCountChanged && mutations[0].AttributeIdentitiesChanged,
            "HELPERS_ACTUAL_ATTRIBUTE_ADD_OUTPUT_EXACT");
        check(!mutations[1].AttributeCountChanged && mutations[1].AttributeIdentitiesChanged && mutations[1].ContentInstanceChanged,
            "HELPERS_SAME_COUNT_ATTRIBUTE_REPLACEMENT_AND_CONTENT_IDENTITY");
        check(mutations[0].After.HasFlag(HelperOutputSlots.Content) && mutations[1].Before.HasFlag(HelperOutputSlots.Content) &&
            mutations[1].After.HasFlag(HelperOutputSlots.Content), "HELPERS_MODIFIED_FLAG_NOT_FULL_MUTATION_CERTIFICATE");
    }

    private static async Task BoundViewTests(CompiledPage compiled, Action<bool, string> check)
    {
        string path = Path.Combine(Path.GetTempPath(), "trace-g8-" + Guid.NewGuid().ToString("N") + ".dll");
        File.WriteAllBytes(path, compiled.Image);
        try {
            using var binding = compiled.BuildOutput!.LoadPinned(path);
            var type = binding.Assembly.GetTypes().Single(t => !t.IsAbstract && typeof(RazorPage).IsAssignableFrom(t));
            var bound = compiled with { Assembly = binding.Assembly, Type = type, Binding = binding };
            check(binding.TryDescribe(type, out var subject) && subject!.Identifier == "/Views/CompilerFixture.cshtml" &&
                subject.Mvid == type.Module.ModuleVersionId && subject.PageTypeToken == type.MetadataToken &&
                subject.ExecuteToken == type.GetMethod("ExecuteAsync")!.MetadataToken, "HELPERS_BOUND_COMPILED_VIEW_METADATA");
            check(subject?.SourceChecksum == Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
                System.Text.Encoding.UTF8.GetBytes(compiled.Source))).ToLowerInvariant(), "HELPERS_BOUND_EXACT_SOURCE_CHECKSUM");
            check(!binding.TryDescribe(compiled.Type, out _), "HELPERS_FOREIGN_LOADED_PAGE_TYPE_RET");
            await RunPage(bound, true);
            var row = RazorHelperLineage.Read().Single();
            check(!row.Fault && row.CompiledView == subject && subject != null, "HELPERS_ROW_BOUND_TO_ACTUAL_COMPILED_VIEW");
            var copied = row.Executions; copied[0] = copied[0] with { Completed = false };
            check(RazorHelperLineage.Read().Single().Executions.All(e => e.Completed), "HELPERS_SNAPSHOT_ARRAY_CANNOT_MUTATE_RETAINED_SET");
            binding.Dispose();
            check(!binding.TryDescribe(type, out _) && RazorHelperLineage.Read().Single() is { Fault: true, CompiledView: null, Executions.Length: 0 },
                "HELPERS_CLOSED_SOURCE_LEASE_REVOKES_VIEW_AND_SET");
        } finally { File.Delete(path); }
        await RunPage(compiled, true);
        check(RazorHelperLineage.Read().Single() is { Fault: false, CompiledView: null }, "HELPERS_UNBOUND_OBSERVATION_NO_VIEW_CERTIFICATE");
    }
}

[HtmlTargetElement("lineage-multi")]
public class LineageSyncHelper : TagHelper
{
    public override int Order => -10;
    public override void Process(TagHelperContext context, TagHelperOutput output)
    { output.TagName = "button"; output.PreElement.SetHtmlContent("<aside>before</aside>"); output.Content.SetHtmlContent("same"); }
}
[HtmlTargetElement("lineage-multi")]
public sealed class LineageAsyncHelper : TagHelper
{
    public override int Order => 10;
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    { await Task.Yield(); output.PostElement.SetHtmlContent("<aside>after</aside>"); }
}
public sealed class ReplacedLineageHelper : LineageSyncHelper { }
public sealed class SwappingHelperActivator : ITagHelperActivator
{
    public TTagHelper Create<TTagHelper>(ViewContext context) where TTagHelper : ITagHelper =>
        typeof(TTagHelper) == typeof(LineageSyncHelper) ? (TTagHelper)(object)new ReplacedLineageHelper() : Activator.CreateInstance<TTagHelper>();
}
internal sealed class HelperGate
{
    internal readonly TaskCompletionSource<bool> Entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal readonly TaskCompletionSource<bool> Release = new(TaskCreationOptions.RunContinuationsAsynchronously);
}
[HtmlTargetElement("lineage-gated")]
public sealed class LineageGatedHelper : TagHelper
{
    internal static readonly Queue<HelperGate> Gates = new();
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    {
        var gate = Gates.Dequeue(); gate.Entered.SetResult(true); await gate.Release.Task;
        output.TagName = "button"; output.Content.SetHtmlContent("same");
    }
}
public sealed class LineageComponent : TagHelperComponent
{
    internal static int Calls;
    public override Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    { Calls++; output.PostElement.SetHtmlContent("<aside>component</aside>"); return Task.CompletedTask; }
}
internal sealed class LineageComponentManager : ITagHelperComponentManager
{ public ICollection<ITagHelperComponent> Components { get; } = new List<ITagHelperComponent> { new LineageComponent() }; }
[HtmlTargetElement("lineage-component")]
public sealed class LineageComponentHelper() : TagHelperComponentTagHelper(new LineageComponentManager(), LoggerFactory.Create(_ => { })) { }
[HtmlTargetElement("lineage-throws")]
public sealed class LineageThrowsHelper : TagHelper
{ public override void Process(TagHelperContext context, TagHelperOutput output) => throw new FixtureExpressionException(); }

[HtmlTargetElement("lineage-attributes")]
public sealed class LineageAttributeFirstHelper : TagHelper
{
    public override int Order => -1;
    public override void Process(TagHelperContext context, TagHelperOutput output)
    { output.Attributes.SetAttribute("data-fixture", "first"); output.Content.SetHtmlContent("first"); }
}
[HtmlTargetElement("lineage-attributes")]
public sealed class LineageAttributeSecondHelper : TagHelper
{
    public override int Order => 1;
    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.Attributes.SetAttribute("data-fixture", "second");
        output.Content = new DefaultTagHelperContent().SetHtmlContent("second");
    }
}
