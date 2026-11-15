using Microsoft.AspNetCore.Razor.Language.CodeGeneration;
using Microsoft.AspNetCore.Razor.Language.Extensions;

namespace Trace.RuntimeWitness.CompilerSpike;

// Decorate the compiler's actual property writer without replacing its IR node.
// Property/indexer sibling analysis still sees the genuine original nodes.
internal sealed class PropertyEmitterTarget(IDefaultTagHelperTargetExtension original, SourceEmitterPass pass) : IDefaultTagHelperTargetExtension
{
    public void WriteTagHelperProperty(CodeRenderingContext context, DefaultTagHelperPropertyIntermediateNode node)
    {
        if (!pass.PropertySites.TryGetValue(node, out int site)) { original.WriteTagHelperProperty(context, node); return; }
        string variable = "__traceEmitterProperty" + site;
        context.CodeWriter.WriteLine("using (var " + variable + " = global::Trace.RuntimeWitness.CompilerSpike.EmitterRuntime.Enter(" + site + ", this)) {");
        original.WriteTagHelperProperty(context, node);
        context.CodeWriter.WriteLine(variable + ".Complete();");
        context.CodeWriter.WriteLine("}");
    }
    public void WriteTagHelperBody(CodeRenderingContext c, DefaultTagHelperBodyIntermediateNode n) => original.WriteTagHelperBody(c, n);
    public void WriteTagHelperCreate(CodeRenderingContext c, DefaultTagHelperCreateIntermediateNode n) => original.WriteTagHelperCreate(c, n);
    public void WriteTagHelperExecute(CodeRenderingContext c, DefaultTagHelperExecuteIntermediateNode n) => original.WriteTagHelperExecute(c, n);
    public void WriteTagHelperHtmlAttribute(CodeRenderingContext c, DefaultTagHelperHtmlAttributeIntermediateNode n) => original.WriteTagHelperHtmlAttribute(c, n);
    public void WriteTagHelperRuntime(CodeRenderingContext c, DefaultTagHelperRuntimeIntermediateNode n) => original.WriteTagHelperRuntime(c, n);
}
