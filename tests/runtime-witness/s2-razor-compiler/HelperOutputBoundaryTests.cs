using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Html;
using Microsoft.AspNetCore.Razor.TagHelpers;
using Trace.RuntimeWitness.CompilerSpike;

namespace Trace.RuntimeWitness.CompilerFixture;

internal static class HelperOutputBoundaryTests
{
    private static TagHelperOutput Output() => new("button", new TagHelperAttributeList(),
        (_, _) => Task.FromResult<TagHelperContent>(new DefaultTagHelperContent()));
    private static TagHelperContent[] Slots(TagHelperOutput output) =>
        [output.PreElement, output.PreContent, output.Content, output.PostContent, output.PostElement];
    private static string Source(string markup) => "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n@addTagHelper *, " +
        typeof(HelperOutputBoundaryTests).Assembly.GetName().Name + "\n" + markup;

    internal static async Task Run(Action<bool, string> check)
    {
        const string canary = "SYNTHETIC_G8_OUTPUT_PRIVATE_CANARY";
        var output = Output();
        foreach (var slot in Slots(output)) slot.SetHtmlContent(canary);
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            foreach (var slot in Slots(output)) slot.SetHtmlContent("changed");
            var delta = boundary.Complete(output);
            check(delta.Complete && delta.ChangedSlots == (HelperOutputSlots)31, "HELPER_BOUNDARY_ALL_FIVE_ALREADY_MODIFIED_SLOTS_CHANGED");
            check(!JsonSerializer.Serialize(delta).Contains(canary), "HELPER_BOUNDARY_NO_CONTENT_IN_SERIALIZED_DELTA");
            check(!boundary.Complete(output).Complete, "HELPER_BOUNDARY_COMPLETION_REPLAY_UNKNOWN");
        }
        output = Output(); output.Content.SetHtmlContent(canary);
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            output.Content = new DefaultTagHelperContent().SetHtmlContent(new HtmlString(canary));
            check(boundary.Complete(output) is { Complete: true, ChangedSlots: HelperOutputSlots.None },
                "HELPER_BOUNDARY_EQUAL_IMMUTABLE_VALUE_NEW_IDENTITY_UNCHANGED");
        }
        output = Output(); output.Content.SetContent("<b>fixture</b>");
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            output.Content.SetHtmlContent("<b>fixture</b>");
            check(boundary.Complete(output) is { Complete: true, ChangedSlots: HelperOutputSlots.Content },
                "HELPER_BOUNDARY_EQUAL_TEXT_ENCODING_KIND_CHANGED");
        }
        output = Output(); output.Content.Append("a").AppendHtml("b");
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            output.Content.Clear().Append("b").AppendHtml("a");
            check(boundary.Complete(output) is { Complete: true, ChangedSlots: HelperOutputSlots.Content }, "HELPER_BOUNDARY_ENTRY_REORDER_CHANGED");
        }
        output = Output(); output.Content.SetHtmlContent(canary);
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            output.SuppressOutput();
            check(boundary.Complete(output).ChangedSlots.HasFlag(HelperOutputSlots.Content) && output.TagName == null,
                "HELPER_BOUNDARY_SUPPRESSION_CLEARED_CONTENT");
        }
        output = Output(); output.Attributes.SetAttribute("data-fixture", canary);
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            output.Attributes.SetAttribute("data-fixture", new string(canary.ToCharArray()));
            check(boundary.Complete(output) is { Complete: true, AttributesChanged: false }, "HELPER_BOUNDARY_EQUAL_ATTRIBUTE_VALUE_UNCHANGED");
        }
        foreach (var mode in new[] { "VALUE", "STYLE", "NAME", "ORDER", "CLEAR" }) {
            output = Output(); output.Attributes.SetAttribute("data-fixture", "a"); output.Attributes.SetAttribute("title", "b");
            using var boundary = HelperOutputBoundary.Capture(output);
            switch (mode) {
                case "VALUE": output.Attributes.SetAttribute("data-fixture", "c"); break;
                case "STYLE": output.Attributes[0] = new("data-fixture", "a", HtmlAttributeValueStyle.SingleQuotes); break;
                case "NAME": output.Attributes[0] = new("data-other", "a"); break;
                case "ORDER": var first = output.Attributes[0]; output.Attributes.RemoveAt(0); output.Attributes.Add(first); break;
                case "CLEAR": output.Attributes.Clear(); break;
            }
            check(boundary.Complete(output) is { Complete: true, AttributesChanged: true }, "HELPER_BOUNDARY_ATTRIBUTE_" + mode + "_CHANGED");
        }
        var custom = new BoundaryOpaqueContent(); output = Output(); output.Content.SetHtmlContent(custom);
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            var delta = boundary.Complete(output);
            check(!delta.Complete && delta.UnknownSlots == HelperOutputSlots.Content, "HELPER_BOUNDARY_OPAQUE_CONTENT_LOCAL_UNKNOWN");
            check(custom.Calls == 0, "HELPER_BOUNDARY_OPAQUE_CONTENT_NO_WRITE_COPY_MOVE_EQUALITY_OR_STRING_CALL");
        }
        output = Output(); output.Attributes.SetAttribute("data-fixture", custom);
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            check(boundary.Complete(output) is { Complete: false, AttributesUnknown: true, UnknownSlots: HelperOutputSlots.None },
                "HELPER_BOUNDARY_MUTABLE_ATTRIBUTE_UNKNOWN");
            check(custom.Calls == 0, "HELPER_BOUNDARY_MUTABLE_ATTRIBUTE_NO_CALLBACK");
        }
        var foreignContent = new BoundaryForeignContent(); output = Output(); output.Content = foreignContent;
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            check(boundary.Complete(output) is { Complete: false, UnknownSlots: HelperOutputSlots.Content },
                "HELPER_BOUNDARY_CONTENT_SUBCLASS_UNKNOWN");
            check(foreignContent.Copies == 0, "HELPER_BOUNDARY_CONTENT_SUBCLASS_NOT_EVALUATED");
        }
        foreach (var mode in new[] { "ENTRIES", "CHARACTERS", "ATTRIBUTES" }) {
            output = Output();
            if (mode == "ENTRIES") for (int i = 0; i < 1025; i++) output.Content.AppendHtml("a");
            if (mode == "CHARACTERS") output.Content.SetContent(new string('a', 1_048_577));
            if (mode == "ATTRIBUTES") for (int i = 0; i < 1025; i++) output.Attributes.Add("data-" + i, "a");
            using var boundary = HelperOutputBoundary.Capture(output);
            check(!boundary.Complete(output).Complete, "HELPER_BOUNDARY_CAPACITY_" + mode + "_UNKNOWN");
        }
        output = Output(); output.Content.SetHtmlContent("steady");
        using (var boundary = HelperOutputBoundary.Capture(output)) {
            output.Content.SetContent("temporary"); output.Content.SetHtmlContent("steady");
            // Before/after deliberately does not claim to observe every mutation.
            check(boundary.Complete(output) is { Complete: true, ChangedSlots: HelperOutputSlots.None },
                "HELPER_BOUNDARY_TRANSIENT_MUTATION_REMAINS_BOUNDARY_ONLY");
        }
        using (var boundary = HelperOutputBoundary.Capture(Output())) {
            boundary.Dispose(); check(!boundary.Complete(Output()).Complete, "HELPER_BOUNDARY_DISPOSE_REVOKES_VALUES");
        }

        string source = Source("<boundary-values></boundary-values><button>literal</button>");
        var baseline = FixtureCompiler.Build(source, false).Create(); await baseline.ExecuteAsync();
        var compiled = FixtureCompiler.Build(source); EmitterRuntime.Reset(); compiled.Register();
        var page = compiled.Create(); await page.ExecuteAsync();
        var row = RazorHelperLineage.Read().Single();
        check(page.Output.ToString() == baseline.Output.ToString(), "HELPER_BOUNDARY_ACTUAL_HELPER_BASELINE_EXACT");
        check(!row.Fault && row.Closed && row.Executions.Length == 2 && row.Executions.All(e => e.OutputDelta.Complete),
            "HELPER_BOUNDARY_ACTUAL_SYNC_ASYNC_COMPLETE_COMPARISON");
        var second = row.Executions.Single(e => e.Ordinal == 2);
        check(second.Before == second.After && second.OutputDelta.ChangedSlots == (HelperOutputSlots)31 && second.OutputDelta.AttributesChanged,
            "HELPER_BOUNDARY_ACTUAL_ASYNC_CHANGED_CONTENT_WITH_IDENTICAL_FLAGS");

        BoundaryRenderedContent.Writes = 0;
        source = Source("<boundary-opaque></boundary-opaque><boundary-values></boundary-values>");
        baseline = FixtureCompiler.Build(source, false).Create(); await baseline.ExecuteAsync();
        compiled = FixtureCompiler.Build(source); EmitterRuntime.Reset(); compiled.Register(); page = compiled.Create(); await page.ExecuteAsync();
        var rows = RazorHelperLineage.Read();
        check(page.Output.ToString() == baseline.Output.ToString() && BoundaryRenderedContent.Writes == 2,
            "HELPER_BOUNDARY_OPAQUE_ACTUAL_BASELINE_RENDERED_ONCE_EACH");
        check(rows.Length == 2 && rows.All(r => !r.Fault && r.Closed) &&
            rows.Count(r => r.Executions.All(e => e.OutputDelta.Complete)) == 1 &&
            rows.Count(r => r.Executions.Any(e => !e.OutputDelta.Complete)) == 1,
            "HELPER_BOUNDARY_OPAQUE_ONLY_OWN_ELEMENT_COVERAGE_SIBLING_PRESERVED");
    }
}

internal sealed class BoundaryOpaqueContent : IHtmlContentContainer
{
    internal int Calls;
    public void CopyTo(IHtmlContentBuilder destination) { Calls++; throw new InvalidOperationException(); }
    public void MoveTo(IHtmlContentBuilder destination) { Calls++; throw new InvalidOperationException(); }
    public void WriteTo(TextWriter writer, HtmlEncoder encoder) { Calls++; throw new InvalidOperationException(); }
    public override bool Equals(object? other) { Calls++; throw new InvalidOperationException(); }
    public override int GetHashCode() { Calls++; throw new InvalidOperationException(); }
    public override string ToString() { Calls++; throw new InvalidOperationException(); }
}
internal sealed class BoundaryForeignContent : DefaultTagHelperContent
{
    internal int Copies;
    public override void CopyTo(IHtmlContentBuilder destination) { Copies++; throw new InvalidOperationException(); }
}
[HtmlTargetElement("boundary-values")]
public sealed class BoundaryValuesFirstHelper : TagHelper
{
    public override int Order => -1;
    public override void Process(TagHelperContext context, TagHelperOutput output)
    {
        output.PreElement.SetHtmlContent("<i>a</i>"); output.PreContent.SetHtmlContent("a"); output.Content.SetHtmlContent("a");
        output.PostContent.SetHtmlContent("a"); output.PostElement.SetHtmlContent("<i>a</i>"); output.Attributes.SetAttribute("data-fixture", "a");
    }
}
[HtmlTargetElement("boundary-values")]
public sealed class BoundaryValuesSecondHelper : TagHelper
{
    public override int Order => 1;
    public override async Task ProcessAsync(TagHelperContext context, TagHelperOutput output)
    {
        await Task.Yield();
        output.PreElement.SetHtmlContent("<i>b</i>"); output.PreContent.SetHtmlContent("b"); output.Content.SetHtmlContent("b");
        output.PostContent.SetHtmlContent("b"); output.PostElement.SetHtmlContent("<i>b</i>"); output.Attributes.SetAttribute("data-fixture", "b");
    }
}
public sealed class BoundaryRenderedContent : IHtmlContent
{
    internal static int Writes;
    public void WriteTo(TextWriter writer, HtmlEncoder encoder) { Writes++; writer.Write("fixture"); }
}
[HtmlTargetElement("boundary-opaque")]
public sealed class BoundaryOpaqueHelper : TagHelper
{
    public override void Process(TagHelperContext context, TagHelperOutput output) => output.Content.SetHtmlContent(new BoundaryRenderedContent());
}
