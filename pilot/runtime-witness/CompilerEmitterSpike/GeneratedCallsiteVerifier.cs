using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace Trace.RuntimeWitness.CompilerSpike;

// Independently inspect actual generated C# semantic calls. Do not infer emitter
// identity from a nearest PDB line, string search or Razor method name. A merged
// IR node that becomes several writes is outside this narrowly supported profile.
internal static class GeneratedCallsiteVerifier
{
    // Razor ViewStart changes only the layout selection. This narrowly checked
    // zero-output profile must not be used as an empty emitter certificate.
    internal static bool VerifyNoOutputViewStart(SemanticModel model)
    {
        var root = model.SyntaxTree.GetRoot();
        var methods = root.DescendantNodes().OfType<MethodDeclarationSyntax>().ToArray();
        if (methods.Length != 1 || methods[0].Identifier.ValueText != "ExecuteAsync" || methods[0].Body is not { } body ||
            body.Statements.Count != 1 || body.Statements[0] is not ExpressionStatementSyntax statement ||
            statement.Expression is not AssignmentExpressionSyntax assignment || !assignment.IsKind(SyntaxKind.SimpleAssignmentExpression) ||
            assignment.Left is not IdentifierNameSyntax left || left.Identifier.ValueText != "Layout" ||
            model.GetSymbolInfo(left).Symbol is not IPropertySymbol property || property.Name != "Layout" ||
            property.ContainingType.ToDisplayString() != "Microsoft.AspNetCore.Mvc.Razor.RazorPageBase" ||
            assignment.Right is not LiteralExpressionSyntax literal || !literal.IsKind(SyntaxKind.StringLiteralExpression) ||
            model.GetConstantValue(literal).Value is not string layout || string.IsNullOrEmpty(layout) ||
            layout.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '_' or '/' or '.' or '-')) || layout.Contains("..", StringComparison.Ordinal) ||
            root.DescendantNodes().OfType<InvocationExpressionSyntax>().Any()) return false;
        return true;
    }
    internal static bool Verify(SemanticModel model, IReadOnlyList<EmitterSite> sites, Action<string>? diagnostic = null, bool mvcProfile = false)
    {
        if (sites.Count is < 1 or > 1024 || sites.Where((site,index) => site.Id != index + 1 || site.Spans.IsEmpty).Any()) return false;
        var seen = new HashSet<int>();
        var wrapped = new HashSet<InvocationExpressionSyntax>();
        var helperBegins = new HashSet<InvocationExpressionSyntax>();
        var helperRuns = new HashSet<InvocationExpressionSyntax>();
        var root = model.SyntaxTree.GetRoot();
        var invocations = root.DescendantNodes().OfType<InvocationExpressionSyntax>().ToArray();
        foreach (var call in invocations) {
            if (model.GetSymbolInfo(call).Symbol is not IMethodSymbol symbol) continue;
            if (symbol.ContainingType.ToDisplayString() != typeof(EmitterRuntime).FullName || symbol.Name != "Enter") continue;
            if (call.Parent is not EqualsValueClauseSyntax initializer || initializer.Parent is not VariableDeclaratorSyntax variable ||
                variable.Parent?.Parent is not UsingStatementSyntax scope || scope.Statement is not BlockSyntax body ||
                call.ArgumentList.Arguments.Count != 2 || call.ArgumentList.Arguments[1].Expression is not ThisExpressionSyntax) return false;
            var value = model.GetConstantValue(call.ArgumentList.Arguments[0].Expression);
            if (!value.HasValue || value.Value is not int id || id < 1 || id > sites.Count || !seen.Add(id)) return false;
            var writes = body.DescendantNodes().OfType<InvocationExpressionSyntax>().Where(c => IsWrite(model, c)).ToArray();
            if (mvcProfile && sites[id - 1].Kind == SourceEmitterKind.BufferedAttribute) {
                if (!VerifyBufferedAttribute(model, body, writes, diagnostic) || writes.Any(w => !wrapped.Add(w))) {
                    return false;
                }
            } else if (mvcProfile && sites[id - 1].Kind == SourceEmitterKind.Attribute) {
                if (!VerifyAttribute(model, body, writes) || writes.Any(w => !wrapped.Add(w))) { diagnostic?.Invoke("ATTRIBUTE_CHAIN"); return false; }
            } else if (mvcProfile && sites[id - 1].Kind == SourceEmitterKind.Literal && writes.Length > 1) {
                // Razor splits a long literal into several WriteLiteral calls.
                // All calls must be straight-line writes in this exact scope.
                if (body.Statements.Count != writes.Length + 1 || writes.Where((w, i) =>
                    body.Statements[i] is not ExpressionStatementSyntax statement || statement.Expression != w ||
                    ((IMethodSymbol)model.GetSymbolInfo(w).Symbol!).Name != "WriteLiteral" || !wrapped.Add(w)).Any()) {
                    diagnostic?.Invoke("LITERAL_CHAIN"); return false;
                }
            } else {
                if (writes.Length != 1 || !wrapped.Add(writes[0])) { diagnostic?.Invoke("WRITE_COUNT"); return false; }
                var expected = sites[id - 1].Kind == SourceEmitterKind.Literal ? "WriteLiteral" : "Write";
                var actual = ((IMethodSymbol)model.GetSymbolInfo(writes[0]).Symbol!).Name;
                // MVC's tag-helper attribute buffering emits a dynamic expression
                // with WriteLiteral. Its source remains EXPR, never LITERAL.
                if (actual != expected && !(mvcProfile && sites[id - 1].Kind == SourceEmitterKind.Expression && actual == "WriteLiteral")) {
                    diagnostic?.Invoke("WRITE_KIND"); return false;
                }
            }
            var begins = body.DescendantNodes().OfType<InvocationExpressionSyntax>().Where(c =>
                model.GetSymbolInfo(c).Symbol is IMethodSymbol method && method.ContainingType.ToDisplayString() == typeof(RazorHelperLineage).FullName && method.Name == "Begin").ToArray();
            if (sites[id - 1].Kind == SourceEmitterKind.TagHelper) {
                var helperTypes = sites[id - 1].Helpers;
                if (begins.Length != 1 || !helperBegins.Add(begins[0]) || helperTypes.IsEmpty || helperTypes.Length > 1024 ||
                    helperTypes.Distinct().Count() != helperTypes.Length ||
                    helperTypes.Any(h => string.IsNullOrWhiteSpace(h.TypeName) || string.IsNullOrWhiteSpace(h.AssemblyName))) { diagnostic?.Invoke("HELPER_TYPES"); return false; }
                var begin = begins[0]; var args = begin.ArgumentList.Arguments;
                if (begin.Parent is not EqualsValueClauseSyntax hi || hi.Parent is not VariableDeclaratorSyntax hv ||
                    hv.Parent?.Parent is not UsingStatementSyntax hs || hs.Parent != body || hs.Statement is not BlockSyntax hb ||
                    args.Count != 4 || model.GetConstantValue(args[0].Expression).Value is not int helperId || helperId != id ||
                    args[1].Expression is not ThisExpressionSyntax || args[2].Expression is not IdentifierNameSyntax hc ||
                    hc.Identifier.ValueText != "__tagHelperExecutionContext" || args[3].Expression is not IdentifierNameSyntax es ||
                    es.Identifier.ValueText != variable.Identifier.ValueText || !hb.DescendantNodes().Contains(writes[0])) { diagnostic?.Invoke("HELPER_BEGIN_SHAPE"); return false; }
                var runs = hb.DescendantNodes().OfType<InvocationExpressionSyntax>().Where(c => IsHelperRun(model, c)).ToArray();
                if (runs.Length != 1 || !helperRuns.Add(runs[0]) || runs[0].ArgumentList.Arguments.Count != 1 ||
                    runs[0].ArgumentList.Arguments[0].Expression is not IdentifierNameSyntax rc ||
                    !SymbolEqualityComparer.Default.Equals(model.GetSymbolInfo(rc).Symbol, model.GetSymbolInfo(hc).Symbol) ||
                    hb.Statements.LastOrDefault() is not ExpressionStatementSyntax hcs || hcs.Expression is not InvocationExpressionSyntax hcc ||
                    hcc.Expression is not MemberAccessExpressionSyntax hcm || hcm.Expression is not IdentifierNameSyntax hcr ||
                    hcr.Identifier.ValueText != hv.Identifier.ValueText || hcm.Name.Identifier.ValueText != "Complete" ||
                    hcc.ArgumentList.Arguments.Count != 0) { diagnostic?.Invoke("HELPER_COMPLETE_SHAPE"); return false; }
                // The compiler's actual dispatch/write chain is straight-line:
                // await runner, optional child-content population, this output,
                // scope-manager End, completion. Finding calls in a lambda/branch
                // does not prove that the same element is awaited and written.
                if (!VerifyHelperChain(model, hb, runs[0], writes[0], hc)) { diagnostic?.Invoke("HELPER_DISPATCH_CHAIN"); return false; }
            } else if (begins.Length != 0 || !sites[id - 1].Helpers.IsEmpty) { diagnostic?.Invoke("FOREIGN_HELPER_SCOPE"); return false; }
            if (body.Statements.LastOrDefault() is not ExpressionStatementSyntax completion ||
                completion.Expression is not InvocationExpressionSyntax complete ||
                complete.Expression is not MemberAccessExpressionSyntax member ||
                member.Expression is not IdentifierNameSyntax receiver || receiver.Identifier.ValueText != variable.Identifier.ValueText ||
                member.Name.Identifier.ValueText != "Complete" || complete.ArgumentList.Arguments.Count != 0) { diagnostic?.Invoke("EMITTER_COMPLETE_SHAPE"); return false; }
        }
        // Generated attribute/buffering primitives are not covered by the current
        // wrappers. Reject unwrapped writes rather than pretending full coverage.
        var verified = seen.Count == sites.Count && invocations.Where(c => IsWrite(model, c)).All(wrapped.Contains) &&
            invocations.Where(c => IsHelperRun(model, c)).All(helperRuns.Contains) &&
            invocations.Where(c => model.GetSymbolInfo(c).Symbol is IMethodSymbol m &&
                m.ContainingType.ToDisplayString() == typeof(RazorHelperLineage).FullName && m.Name == "Begin").All(helperBegins.Contains);
        if (!verified) diagnostic?.Invoke("UNCOVERED_CALL");
        return verified;
    }
    private static bool VerifyBufferedAttribute(SemanticModel model, BlockSyntax body, InvocationExpressionSyntax[] writes, Action<string>? diagnostic)
    {
        // The entire generated helper-attribute transaction owns the temporary
        // writer. Child expressions do not claim final response byte ranges.
        var statements = body.Statements.ToArray();
        if (statements.FirstOrDefault() is IfStatementSyntax guard) {
            // Razor's generated indexer-null guard may only throw; it cannot
            // hide output writes or an alternate attribute transaction.
            if (guard.Else != null || guard.Condition is not BinaryExpressionSyntax condition ||
                !condition.IsKind(Microsoft.CodeAnalysis.CSharp.SyntaxKind.EqualsExpression) ||
                !condition.Right.IsKind(Microsoft.CodeAnalysis.CSharp.SyntaxKind.NullLiteralExpression) ||
                model.GetSymbolInfo(condition.Left).Symbol is not IPropertySymbol ||
                guard.Statement is not BlockSyntax branch || branch.Statements.Count != 1 ||
                branch.Statements[0] is not ThrowStatementSyntax thrown || thrown.Expression is not ObjectCreationExpressionSyntax creation ||
                model.GetSymbolInfo(creation).Symbol is not IMethodSymbol constructor || constructor.ContainingType.ToDisplayString() != "System.InvalidOperationException" ||
                creation.ArgumentList?.Arguments.Count != 1 || creation.ArgumentList.Arguments[0].Expression is not InvocationExpressionSyntax invalid ||
                model.GetSymbolInfo(invalid).Symbol is not IMethodSymbol method ||
                method.ContainingType.ToDisplayString() != "Microsoft.AspNetCore.Mvc.Razor.RazorPageBase" ||
                method.Name != "InvalidTagHelperIndexerAssignment") { diagnostic?.Invoke("BUFFERED_INDEXER_GUARD"); return false; }
            statements = statements.Skip(1).ToArray();
        }
        if (statements.Any(s => s is not ExpressionStatementSyntax)) { diagnostic?.Invoke("BUFFERED_STATEMENTS"); return false; }
        var calls = body.DescendantNodes().OfType<InvocationExpressionSyntax>().ToArray();
        bool Named(InvocationExpressionSyntax c, string type, string name) => model.GetSymbolInfo(c).Symbol is IMethodSymbol method &&
            method.ContainingType.ToDisplayString() == type && method.Name == name;
        const string page = "Microsoft.AspNetCore.Mvc.Razor.RazorPageBase";
        const string context = "Microsoft.AspNetCore.Razor.Runtime.TagHelpers.TagHelperExecutionContext";
        var valueBegins = calls.Where(c => Named(c, page, "BeginAddHtmlAttributeValues")).ToArray();
        if (valueBegins.Length != 0) {
            var values = calls.Where(c => Named(c, page, "AddHtmlAttributeValue")).ToArray();
            var valueEnds = calls.Where(c => Named(c, page, "EndAddHtmlAttributeValues")).ToArray();
            if (valueBegins.Length != 1 || valueEnds.Length != 1 || writes.Length != 0 || values.Length == 0 ||
                statements.Length != values.Length + 3 || valueBegins[0].Parent != statements[0] ||
                valueEnds[0].Parent != statements[^2]) return false;
            var args = valueBegins[0].ArgumentList.Arguments;
            if (args.Count != 4 || args[0].Expression is not IdentifierNameSyntax executionContext ||
                executionContext.Identifier.ValueText != "__tagHelperExecutionContext" ||
                model.GetConstantValue(args[1].Expression).Value is not string ||
                model.GetConstantValue(args[2].Expression).Value is not int count || count != values.Length ||
                !model.GetConstantValue(args[3].Expression).HasValue || valueEnds[0].ArgumentList.Arguments.Count != 1 ||
                !SymbolEqualityComparer.Default.Equals(model.GetSymbolInfo(valueEnds[0].ArgumentList.Arguments[0].Expression).Symbol,
                    model.GetSymbolInfo(executionContext).Symbol)) return false;
            return values.Where((v, i) => v.Parent != statements[i + 1] || v.ArgumentList.Arguments.Count != 6 ||
                new[] { 0, 1, 3, 4, 5 }.Any(a => !model.GetConstantValue(v.ArgumentList.Arguments[a].Expression).HasValue)).Any() == false;
        }
        var adds = calls.Where(c => Named(c, context, "AddHtmlAttribute") || Named(c, context, "AddTagHelperAttribute")).ToArray();
        var begins = calls.Where(c => Named(c, page, "BeginWriteTagHelperAttribute")).ToArray();
        var ends = calls.Where(c => Named(c, page, "EndWriteTagHelperAttribute")).ToArray();
        if (adds.Length != 1 || adds[0].Parent is not ExpressionStatementSyntax ||
            adds[0].ArgumentList.Arguments.Count is not (1 or 3)) { diagnostic?.Invoke("BUFFERED_ADD_SHAPE"); return false; }
        if (writes.Length == 0) {
            bool valid = begins.Length == 0 && ends.Length == 0 && statements.Length is 2 or 3;
            if (!valid) diagnostic?.Invoke("BUFFERED_ZERO_WRITES"); return valid;
        }
        if (begins.Length != 1 || ends.Length != 1 || begins[0].Parent != statements[0] ||
            begins[0].ArgumentList.Arguments.Count != 0 || ends[0].ArgumentList.Arguments.Count != 0 ||
            statements.Length != writes.Length + 4 && statements.Length != writes.Length + 5) { diagnostic?.Invoke("BUFFERED_LIFECYCLE_" + statements.Length + "_" + writes.Length + "_" + begins.Length + "_" + ends.Length); return false; }
        return writes.Where((w, i) => statements[i + 1] is not ExpressionStatementSyntax statement || statement.Expression != w ||
            ((IMethodSymbol)model.GetSymbolInfo(w).Symbol!).Name is not ("Write" or "WriteLiteral")).Any() == false;
    }
    private static bool VerifyAttribute(SemanticModel model, BlockSyntax body, InvocationExpressionSyntax[] writes)
    {
        // One compiler attribute transaction in straight-line statements. No
        // user writes, branch/lambda writes or interleaved attribute lifecycle.
        if (writes.Length < 3 || body.Statements.Count != writes.Length + 1) return false;
        for (int i = 0; i < writes.Length; i++) {
            if (body.Statements[i] is not ExpressionStatementSyntax statement || statement.Expression != writes[i] ||
                model.GetSymbolInfo(writes[i]).Symbol is not IMethodSymbol method ||
                method.Name != (i == 0 ? "BeginWriteAttribute" : i == writes.Length - 1 ? "EndWriteAttribute" : "WriteAttributeValue")) return false;
        }
        var begin = writes[0].ArgumentList.Arguments;
        if (begin.Count != 6 || model.GetConstantValue(begin[5].Expression).Value is not int count || count != writes.Length - 2 ||
            begin.Take(5).Any(a => !model.GetConstantValue(a.Expression).HasValue) || writes[^1].ArgumentList.Arguments.Count != 0) return false;
        return writes.Skip(1).SkipLast(1).All(w => w.ArgumentList.Arguments.Count == 6 &&
            new[] { 0, 1, 3, 4, 5 }.All(i => model.GetConstantValue(w.ArgumentList.Arguments[i].Expression).HasValue));
    }
    private static bool IsHelperRun(SemanticModel model, InvocationExpressionSyntax call) =>
        model.GetSymbolInfo(call).Symbol is IMethodSymbol method && method.Name == "RunAsync" &&
        method.ContainingType.ToDisplayString() == "Microsoft.AspNetCore.Razor.Runtime.TagHelpers.TagHelperRunner";
    private static bool VerifyHelperChain(SemanticModel model, BlockSyntax body, InvocationExpressionSyntax run,
        InvocationExpressionSyntax write, IdentifierNameSyntax context)
    {
        var contextSymbol = model.GetSymbolInfo(context).Symbol;
        bool IsContext(ExpressionSyntax expression) => expression is IdentifierNameSyntax id &&
            SymbolEqualityComparer.Default.Equals(model.GetSymbolInfo(id).Symbol, contextSymbol);
        bool IsOutput(ExpressionSyntax expression) => expression is MemberAccessExpressionSyntax member &&
            IsContext(member.Expression) && model.GetSymbolInfo(member).Symbol is IPropertySymbol property &&
            property.Name == "Output" && property.ContainingType.ToDisplayString() ==
                "Microsoft.AspNetCore.Razor.Runtime.TagHelpers.TagHelperExecutionContext";
        if (body.Statements.Count != 5 || body.Statements[0] is not ExpressionStatementSyntax dispatch ||
            dispatch.Expression is not AwaitExpressionSyntax awaited || awaited.Expression != run ||
            body.Statements[2] is not ExpressionStatementSyntax emitted || emitted.Expression != write ||
            write.ArgumentList.Arguments.Count != 1 || !IsOutput(write.ArgumentList.Arguments[0].Expression)) return false;
        if (body.Statements[3] is not ExpressionStatementSyntax endStatement ||
            endStatement.Expression is not AssignmentExpressionSyntax endAssignment ||
            !endAssignment.IsKind(Microsoft.CodeAnalysis.CSharp.SyntaxKind.SimpleAssignmentExpression) || !IsContext(endAssignment.Left) ||
            endAssignment.Right is not InvocationExpressionSyntax endCall || endCall.ArgumentList.Arguments.Count != 0 ||
            endCall.Expression is not MemberAccessExpressionSyntax endMember ||
            endMember.Expression is not IdentifierNameSyntax manager || manager.Identifier.ValueText != "__tagHelperScopeManager" ||
            model.GetSymbolInfo(endCall).Symbol is not IMethodSymbol endMethod || endMethod.Name != "End" ||
            endMethod.ContainingType.ToDisplayString() != "Microsoft.AspNetCore.Razor.Runtime.TagHelpers.TagHelperScopeManager") return false;
        if (body.Statements[1] is not IfStatementSyntax populate || populate.Else != null ||
            populate.Condition is not PrefixUnaryExpressionSyntax negation || !negation.IsKind(Microsoft.CodeAnalysis.CSharp.SyntaxKind.LogicalNotExpression) ||
            negation.Operand is not MemberAccessExpressionSyntax modified || !IsOutput(modified.Expression) ||
            model.GetSymbolInfo(modified).Symbol is not IPropertySymbol modifiedProperty ||
            modifiedProperty.Name != "IsContentModified" || modifiedProperty.ContainingType.ToDisplayString() !=
                "Microsoft.AspNetCore.Razor.TagHelpers.TagHelperOutput" ||
            populate.Statement is not BlockSyntax branch || branch.Statements.Count != 1 ||
            branch.Statements[0] is not ExpressionStatementSyntax childStatement ||
            childStatement.Expression is not AwaitExpressionSyntax childAwait ||
            childAwait.Expression is not InvocationExpressionSyntax childCall ||
            childCall.Expression is not MemberAccessExpressionSyntax childMember || !IsContext(childMember.Expression) ||
            childCall.ArgumentList.Arguments.Count != 0 || model.GetSymbolInfo(childCall).Symbol is not IMethodSymbol method ||
            method.Name != "SetOutputContentAsync" || method.ContainingType.ToDisplayString() !=
                "Microsoft.AspNetCore.Razor.Runtime.TagHelpers.TagHelperExecutionContext") return false;
        return true;
    }
    private static bool IsWrite(SemanticModel model, InvocationExpressionSyntax call)
    {
        if (model.GetSymbolInfo(call).Symbol is not IMethodSymbol symbol) return false;
        return symbol.ContainingType.ToDisplayString() == "Microsoft.AspNetCore.Mvc.Razor.RazorPageBase" &&
            symbol.Name is "Write" or "WriteLiteral" or "BeginWriteAttribute" or "WriteAttributeValue" or "EndWriteAttribute";
    }
}
