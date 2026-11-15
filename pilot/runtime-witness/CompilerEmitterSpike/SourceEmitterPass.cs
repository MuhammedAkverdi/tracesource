using System.Collections.Immutable;
using Microsoft.AspNetCore.Razor.Language;
using Microsoft.AspNetCore.Razor.Language.CodeGeneration;
using Microsoft.AspNetCore.Razor.Language.Intermediate;
using Microsoft.AspNetCore.Razor.Language.Extensions;

namespace Trace.RuntimeWitness.CompilerSpike;

internal enum SourceEmitterKind { Literal, Expression, TagHelper, Attribute, BufferedAttribute }
internal readonly record struct HelperTypeIdentity(string TypeName, string AssemblyName);
internal readonly record struct EmitterSite(int Id, SourceEmitterKind Kind, ImmutableArray<SourceSpan> Spans)
{
    internal ImmutableArray<HelperTypeIdentity> Helpers { get; init; } = [];
}

// Source-aware instrumentation in a genuine Razor compiler pass. This experiment
// compiles TRACE's own fixture only. Application-callable markers do not enable S2.
internal sealed class SourceEmitterPass(bool attributeOutput = false) : IntermediateNodePassBase, IRazorOptimizationPass
{
    internal List<EmitterSite> Sites { get; } = new();
    internal bool Invalid { get; private set; }
    internal Dictionary<DefaultTagHelperPropertyIntermediateNode, int> PropertySites { get; } = new();
    private bool executed;
    public override int Order => int.MaxValue;
    protected override void ExecuteCore(RazorCodeDocument document, DocumentIntermediateNode node)
    {
        if (executed) { Invalid = true; return; }
        executed = true;
        Replace(document, node);
    }
    private void Replace(RazorCodeDocument document, IntermediateNode parent)
    {
        for (int i = 0; i < parent.Children.Count; i++) {
            var child = parent.Children[i];
            bool attribute = attributeOutput && child is HtmlAttributeIntermediateNode;
            bool bufferedProperty = attributeOutput && child is DefaultTagHelperPropertyIntermediateNode;
            bool bufferedAttribute = bufferedProperty || attributeOutput && child is DefaultTagHelperHtmlAttributeIntermediateNode;
            if (attribute || bufferedAttribute || child is HtmlContentIntermediateNode or CSharpExpressionIntermediateNode or DefaultTagHelperExecuteIntermediateNode) {
                // Preserve separate token regions; Razor may merge discontiguous
                // source tokens. A nearest line/bounding rectangle is not a span.
                var spans = child.Children.Select(c => c.Source).Where(s => s.HasValue)
                    .Select(s => s!.Value).ToImmutableArray();
                bool helper = child is DefaultTagHelperExecuteIntermediateNode;
                if ((attribute || bufferedAttribute) && child.Source.HasValue) spans = ImmutableArray.Create(child.Source.Value);
                if (helper && parent is TagHelperIntermediateNode && parent.Source.HasValue) spans = ImmutableArray.Create(parent.Source.Value);
                if (spans.IsEmpty || !helper && !attribute && !bufferedAttribute && spans.Length != child.Children.Count || Sites.Count >= 1024 || spans.Any(s =>
                    s.FilePath != document.Source.FilePath || s.AbsoluteIndex < 0 || s.Length <= 0 ||
                    s.AbsoluteIndex > document.Source.Text.Length - s.Length)) {
                    Invalid = true; continue;
                }
                var site = new EmitterSite(Sites.Count + 1,
                    bufferedAttribute ? SourceEmitterKind.BufferedAttribute : attribute ? SourceEmitterKind.Attribute : helper ? SourceEmitterKind.TagHelper : child is HtmlContentIntermediateNode ? SourceEmitterKind.Literal : SourceEmitterKind.Expression, spans) {
                    Helpers = helper && parent is TagHelperIntermediateNode helperNode ? helperNode.TagHelpers.Select(d =>
                        new HelperTypeIdentity(d.Metadata.TryGetValue("Common.TypeName", out var name) ? name ?? "" : "", d.AssemblyName)).ToImmutableArray() : []
                };
                if (helper && (site.Helpers.IsEmpty || site.Helpers.Length > 1024 || site.Helpers.Distinct().Count() != site.Helpers.Length ||
                    site.Helpers.Any(h => string.IsNullOrWhiteSpace(h.TypeName) || string.IsNullOrWhiteSpace(h.AssemblyName)))) {
                    Invalid = true; continue;
                }
                Sites.Add(site);
                // Property code generation inspects its original siblings for
                // dictionary/indexer setup. Preserve those nodes; the target
                // extension brackets the actual property emission instead.
                if (bufferedProperty) PropertySites.Add((DefaultTagHelperPropertyIntermediateNode)child, site.Id);
                else parent.Children[i] = new ScopedEmitterNode(child, site.Id, helper);
            } else Replace(document, child);
        }
    }
    private sealed class ScopedEmitterNode : ExtensionIntermediateNode
    {
        private readonly IntermediateNode inner;
        private readonly int id;
        private readonly bool helper;
        private readonly IntermediateNodeCollection children = new();
        internal ScopedEmitterNode(IntermediateNode inner, int id, bool helper) { this.inner = inner; this.id = id; this.helper = helper; Source = inner.Source; }
        public override IntermediateNodeCollection Children => children;
        public override void Accept(IntermediateNodeVisitor visitor) => visitor.VisitExtension(this);
        public override void WriteNode(CodeTarget target, CodeRenderingContext context)
        {
            var variable = "__traceEmitterScope" + id;
            context.CodeWriter.WriteLine("using (var " + variable + " = global::Trace.RuntimeWitness.CompilerSpike.EmitterRuntime.Enter(" + id + ", this)) {");
            if (helper) context.CodeWriter.WriteLine("using (var __traceHelperScope" + id +
                " = global::Trace.RuntimeWitness.CompilerSpike.RazorHelperLineage.Begin(" + id + ", this, __tagHelperExecutionContext, " + variable + ")) {");
            context.RenderNode(inner);
            if (helper) {
                context.CodeWriter.WriteLine("__traceHelperScope" + id + ".Complete();");
                context.CodeWriter.WriteLine("}");
            }
            context.CodeWriter.WriteLine(variable + ".Complete();");
            context.CodeWriter.WriteLine("}");
        }
    }
}
