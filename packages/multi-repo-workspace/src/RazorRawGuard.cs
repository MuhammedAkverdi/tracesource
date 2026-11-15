// Trusted offline Razor SDK generator + Roslyn. Never emits or executes customer code.
// stdout contains only relative file identifiers, dependency identifiers and reason codes.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using System.Reflection;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Diagnostics;
using Microsoft.CodeAnalysis.Text;
using Microsoft.CodeAnalysis.Operations;
using Newtonsoft.Json;

class RazorRawGuard
{
    // Tree provenance is an object identity from our own offline driver. A
    // customer path, extension or #line directive can never grant this status.
    static HashSet<SyntaxTree> SourceTrees;
    static HashSet<SyntaxTree> GeneratedTrees;
    class Source { public string path; public string text; }
    class Binary { public string image; public string sha256; }
    class Request { public Source[] sources; public Binary[] binaries; public string assembly; public string referenceDir; public string facadeDir; public string razorCompiler; public bool verify; }
    class Input : AdditionalText {
        public readonly string Relative; readonly SourceText text;
        public Input(Source source) { Relative = source.path; text = SourceText.From(source.text, Encoding.UTF8); }
        public override string Path => "/" + Relative;
        public override SourceText GetText(System.Threading.CancellationToken token = default) => text;
    }
    class Options : AnalyzerConfigOptions {
        readonly Dictionary<string,string> values;
        public Options(Dictionary<string,string> values) { this.values = values; }
        public override bool TryGetValue(string key, out string value) => values.TryGetValue(key, out value);
    }
    class Provider : AnalyzerConfigOptionsProvider {
        static readonly AnalyzerConfigOptions empty = new Options(new Dictionary<string,string>());
        public override AnalyzerConfigOptions GlobalOptions { get; } = new Options(new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase) {
            ["build_property.RazorConfiguration"] = "MVC-3.0", ["build_property.RootNamespace"] = "TraceRawGuard",
            ["build_property.RazorLangVersion"] = "9.0", ["build_property.TargetFramework"] = "net9.0",
            ["build_property.GenerateRazorMetadataSourceChecksumAttributes"] = "false"
        });
        public override AnalyzerConfigOptions GetOptions(SyntaxTree tree) => empty;
        public override AnalyzerConfigOptions GetOptions(AdditionalText text) => new Options(new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase) {
            ["build_metadata.AdditionalFiles.TargetPath"] = Convert.ToBase64String(Encoding.UTF8.GetBytes(((Input)text).Relative)),
            ["build_metadata.AdditionalFiles.SourceItemGroup"] = "RazorGenerate"
        });
    }
    class Row {
        public string file; public bool compiled;
        public SortedSet<string> reasons = new SortedSet<string>(StringComparer.Ordinal);
        public SortedSet<string> layouts = new SortedSet<string>(StringComparer.Ordinal);
        public SortedSet<string> partials = new SortedSet<string>(StringComparer.Ordinal);
        public SortedSet<string> components = new SortedSet<string>(StringComparer.Ordinal);
    }
    static string Name(ITypeSymbol type) => type?.OriginalDefinition.ToDisplayString();
    static bool Unknown(ITypeSymbol type) => type == null || type.TypeKind == TypeKind.Error || type.TypeKind == TypeKind.Dynamic || type.SpecialType == SpecialType.System_Object ||
        (type is INamedTypeSymbol n && n.TypeArguments.Any(Unknown));
    static bool EncodedScalar(ITypeSymbol type) => type != null && (type.TypeKind == TypeKind.Enum ||
        new[] { SpecialType.System_String, SpecialType.System_Boolean, SpecialType.System_Char, SpecialType.System_Byte, SpecialType.System_SByte,
            SpecialType.System_Int16, SpecialType.System_UInt16, SpecialType.System_Int32, SpecialType.System_UInt32, SpecialType.System_Int64,
            SpecialType.System_UInt64, SpecialType.System_Single, SpecialType.System_Double, SpecialType.System_Decimal }.Contains(type.SpecialType) ||
        type is INamedTypeSymbol n && n.OriginalDefinition.SpecialType == SpecialType.System_Nullable_T && EncodedScalar(n.TypeArguments[0]));
    static bool Raw(ITypeSymbol type) {
        if (type == null) return false;
        if (type is INamedTypeSymbol n && (n.AllInterfaces.Any(i => Name(i) == "Microsoft.AspNetCore.Html.IHtmlContent") || n.TypeArguments.Any(Raw))) return true;
        for (var current = type; current != null; current = (current as INamedTypeSymbol)?.BaseType)
            if (Name(current) == "Microsoft.AspNetCore.Html.IHtmlContent" || Name(current) == "System.Web.IHtmlString") return true;
        return false;
    }
    static bool Page(ISymbol symbol) => symbol?.ContainingType?.ToDisplayString() == "Microsoft.AspNetCore.Mvc.Razor.RazorPageBase" || symbol?.ContainingType?.ToDisplayString() == "Microsoft.AspNetCore.Mvc.Razor.RazorPage" ||
        symbol?.ContainingType?.OriginalDefinition.ToDisplayString() == "Microsoft.AspNetCore.Mvc.Razor.RazorPage<TModel>";
    static bool Composition(IMethodSymbol method) => method != null &&
        (method.ContainingType.ToDisplayString() == "Microsoft.AspNetCore.Mvc.Rendering.HtmlHelperPartialExtensions" ||
         method.ContainingType.ToDisplayString() == "Microsoft.AspNetCore.Mvc.Rendering.IHtmlHelper") &&
        new[] {"Partial", "PartialAsync", "RenderPartial", "RenderPartialAsync"}.Contains(method.Name);
    static bool Body(IMethodSymbol method) => Page(method) && new[] {"RenderBody", "RenderSection", "RenderSectionAsync", "IgnoreBody", "IgnoreSection", "DefineSection"}.Contains(method.Name);
    static bool CompositionExpression(ExpressionSyntax expression, SemanticModel model) {
        while (expression is AwaitExpressionSyntax a) expression = a.Expression;
        while (expression is ParenthesizedExpressionSyntax p) expression = p.Expression;
        if (!(expression is InvocationExpressionSyntax call)) return false;
        var method = model.GetSymbolInfo(call).Symbol as IMethodSymbol;
        return Composition(method) || Body(method);
    }
    static string ConstantName(InvocationExpressionSyntax call, IMethodSymbol method, SemanticModel model, string parameter) {
        for (int i = 0; i < call.ArgumentList.Arguments.Count; i++) {
            var arg = call.ArgumentList.Arguments[i];
            // Reduced extension methods omit their receiver parameter.
            var name = arg.NameColon?.Name.Identifier.ValueText ?? (i < method.Parameters.Length ? method.Parameters[i].Name : "");
            if (name != parameter) continue;
            var value = model.GetConstantValue(arg.Expression);
            return value.HasValue ? value.Value as string : null;
        }
        return null;
    }
    static bool UserNode(SyntaxNode node, string path) => node.GetLocation().GetMappedLineSpan().Path.Replace('\\','/') == "/" + path;
    // Closed syntax vocabulary. A new language construct loses coverage by default.
    static readonly HashSet<SyntaxKind> SafeSyntax = new HashSet<SyntaxKind> {
        SyntaxKind.Block, SyntaxKind.ExpressionStatement, SyntaxKind.LocalDeclarationStatement,
        SyntaxKind.VariableDeclaration, SyntaxKind.VariableDeclarator, SyntaxKind.EqualsValueClause,
        SyntaxKind.ReturnStatement, SyntaxKind.IfStatement, SyntaxKind.ElseClause, SyntaxKind.EmptyStatement,
        SyntaxKind.InvocationExpression, SyntaxKind.ArgumentList, SyntaxKind.Argument, SyntaxKind.NameColon,
        SyntaxKind.IdentifierName, SyntaxKind.GenericName, SyntaxKind.TypeArgumentList,
        SyntaxKind.QualifiedName, SyntaxKind.AliasQualifiedName, SyntaxKind.PredefinedType, SyntaxKind.NullableType,
        SyntaxKind.SimpleMemberAccessExpression, SyntaxKind.ParenthesizedExpression, SyntaxKind.AwaitExpression,
        SyntaxKind.SimpleAssignmentExpression, SyntaxKind.AddExpression, SyntaxKind.SubtractExpression,
        SyntaxKind.MultiplyExpression, SyntaxKind.DivideExpression, SyntaxKind.ModuloExpression,
        SyntaxKind.EqualsExpression, SyntaxKind.NotEqualsExpression, SyntaxKind.LessThanExpression,
        SyntaxKind.LessThanOrEqualExpression, SyntaxKind.GreaterThanExpression, SyntaxKind.GreaterThanOrEqualExpression,
        SyntaxKind.LogicalAndExpression, SyntaxKind.LogicalOrExpression, SyntaxKind.LogicalNotExpression,
        SyntaxKind.UnaryMinusExpression, SyntaxKind.UnaryPlusExpression, SyntaxKind.CoalesceExpression,
        SyntaxKind.ConditionalExpression, SyntaxKind.CastExpression,
        SyntaxKind.StringLiteralExpression, SyntaxKind.NumericLiteralExpression, SyntaxKind.CharacterLiteralExpression,
        SyntaxKind.TrueLiteralExpression, SyntaxKind.FalseLiteralExpression, SyntaxKind.NullLiteralExpression,
        SyntaxKind.ThisExpression, SyntaxKind.DefaultLiteralExpression, SyntaxKind.DefaultExpression,
        SyntaxKind.MethodDeclaration, SyntaxKind.ParameterList, SyntaxKind.Parameter, SyntaxKind.ArrowExpressionClause,
        SyntaxKind.PropertyDeclaration, SyntaxKind.AccessorList, SyntaxKind.GetAccessorDeclaration,
        SyntaxKind.SetAccessorDeclaration, SyntaxKind.InitAccessorDeclaration, SyntaxKind.FieldDeclaration,
        SyntaxKind.ElementAccessExpression, SyntaxKind.BracketedArgumentList, SyntaxKind.ForEachStatement
    };
    static bool FrameworkMember(ISymbol symbol) {
        if (symbol == null) return false;
        if (Page(symbol)) return new[] {"Model", "Html", "ViewData", "Layout", "Write", "WriteAttributeValue", "RenderBody", "RenderSection", "RenderSectionAsync", "IgnoreBody", "IgnoreSection", "DefineSection"}.Contains(symbol.Name);
        if (symbol is IMethodSymbol m && Composition(m)) return true;
        if (symbol is IMethodSymbol builtin && builtin.MethodKind==MethodKind.BuiltinOperator &&
            EncodedScalar(builtin.ReturnType) && builtin.Parameters.All(p=>EncodedScalar(p.Type))) return true;
        // Task await protocol cannot dispatch customer continuations here. Other
        // awaitables and every other metadata member remain outside this profile.
        var owner=Name(symbol.ContainingType);
        return (owner=="Microsoft.AspNetCore.Mvc.ViewFeatures.ViewDataDictionary" && symbol is IPropertySymbol p && p.IsIndexer) ||
            (symbol.ContainingType?.SpecialType==SpecialType.System_String && symbol.Name=="ToString") ||
            (owner=="System.Threading.Tasks.Task<TResult>" && symbol.Name=="GetAwaiter") ||
            (owner=="System.Threading.Tasks.Task" && symbol.Name=="GetAwaiter") ||
            (owner=="System.Runtime.CompilerServices.TaskAwaiter" && new[] {"IsCompleted","GetResult","OnCompleted","UnsafeOnCompleted"}.Contains(symbol.Name)) ||
            (owner=="System.Runtime.CompilerServices.TaskAwaiter<TResult>" && new[] {"IsCompleted","GetResult","OnCompleted","UnsafeOnCompleted"}.Contains(symbol.Name)) ||
            (symbol is IFieldSymbol f && f.HasConstantValue && EncodedScalar(f.Type));
    }
    static void Analyze(SyntaxNode root, SemanticModel model, Row row, HashSet<ISymbol> visited, bool generated) {
        foreach (var node in root.DescendantNodesAndSelf()) {
            if (generated && !UserNode(node, row.file)) continue;
            if (!SafeSyntax.Contains(node.Kind())) row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
            if (node is LocalDeclarationStatementSyntax local && !local.UsingKeyword.IsKind(SyntaxKind.None)) row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
            if (node is ForEachStatementSyntax loop) {
                var iteration=model.GetForEachStatementInfo(loop);
                // Array foreach lowers to indexed reads, not the metadata
                // IEnumerable protocol returned by GetForEachStatementInfo.
                if (!(model.GetTypeInfo(loop.Expression).Type is IArrayTypeSymbol)) {
                    row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
                    Follow(iteration.GetEnumeratorMethod,model.Compilation,row,visited);
                    Follow(iteration.MoveNextMethod,model.Compilation,row,visited);
                    Follow(iteration.CurrentProperty,model.Compilation,row,visited);
                    Follow(iteration.DisposeMethod,model.Compilation,row,visited);
                }
            }
            if (node is AssignmentExpressionSyntax assignment && model.GetSymbolInfo(assignment.Left).Symbol is IPropertySymbol property && Page(property) && property.Name == "Layout") {
                var value = model.GetConstantValue(assignment.Right);
                if (!assignment.IsKind(SyntaxKind.SimpleAssignmentExpression) || !value.HasValue || (value.Value != null && !(value.Value is string))) row.reasons.Add("RAZOR_DYNAMIC_LAYOUT");
                else if (value.Value is string name) row.layouts.Add(name);
            }
            if (!(node is ExpressionSyntax expression)) continue;
            // Syntax symbol lookup misses compiler-inserted operator true/false
            // in conditions. Inspect implicit unary operations as a separate root.
            var operation=expression is PrefixUnaryExpressionSyntax || expression is PostfixUnaryExpressionSyntax ? model.GetOperation(expression) : null;
            if (operation is IUnaryOperation truth && truth.OperatorMethod!=null) {
                row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
                Follow(truth.OperatorMethod,model.Compilation,row,visited);
            }
            if (expression.Parent is IfStatementSyntax condition && condition.Condition==expression ||
                expression.Parent is ConditionalExpressionSyntax ternary && ternary.Condition==expression ||
                expression.Parent is WhileStatementSyntax whileLoop && whileLoop.Condition==expression ||
                expression.Parent is DoStatementSyntax doLoop && doLoop.Condition==expression ||
                expression.Parent is ForStatementSyntax forLoop && forLoop.Condition==expression) {
                var conditionType=model.GetTypeInfo(expression).Type;
                if (conditionType?.SpecialType!=SpecialType.System_Boolean) {
                    row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
                    for(var named=conditionType as INamedTypeSymbol;named!=null;named=named.BaseType)
                        foreach(var method in named.GetMembers().OfType<IMethodSymbol>().Where(m=>m.Name=="op_True"||m.Name=="op_False"))
                            Follow(method,model.Compilation,row,visited);
                }
            }
            // A member's receiver/name are checked through the bound complete access.
            if (expression.Parent is MemberAccessExpressionSyntax access && access.Name == expression) continue;
            if (expression.Parent is QualifiedNameSyntax || expression.Parent is AliasQualifiedNameSyntax || expression.Parent is UsingDirectiveSyntax) continue;
            var info = model.GetSymbolInfo(expression);
            if (info.Symbol is ITypeSymbol || info.Symbol is INamespaceSymbol) continue;
            var declaringType=info.Symbol?.ContainingType?.ToDisplayString();
            if (declaringType=="Microsoft.AspNetCore.Http.HttpResponse" || declaringType=="Microsoft.AspNetCore.Http.ResponseWritingExtensions") row.reasons.Add("RAZOR_RESPONSE_PIPELINE_UNVERIFIED");
            if (Page(info.Symbol) && info.Symbol.Name=="Output") row.reasons.Add("RAZOR_RAW_VALUE");
            var type = model.GetTypeInfo(expression).Type;
            if (expression is BinaryExpressionSyntax binary &&
                (!EncodedScalar(model.GetTypeInfo(binary.Left).Type) || !EncodedScalar(model.GetTypeInfo(binary.Right).Type)))
                row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
            var conversion=model.GetConversion(expression);
            if (conversion.IsUserDefined) {
                row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
                Follow(conversion.MethodSymbol,model.Compilation,row,visited);
            }
            if (expression is AwaitExpressionSyntax awaiting) {
                if (!CompositionExpression(awaiting,model)) row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
                var awaitInfo=model.GetAwaitExpressionInfo(awaiting);
                Follow(awaitInfo.GetAwaiterMethod,model.Compilation,row,visited);
                Follow(awaitInfo.IsCompletedProperty,model.Compilation,row,visited);
                Follow(awaitInfo.GetResultMethod,model.Compilation,row,visited);
                if (awaitInfo.GetAwaiterMethod?.ReturnType is INamedTypeSymbol awaiter)
                    foreach (var completion in awaiter.GetMembers().OfType<IMethodSymbol>().Where(m=>m.Name=="OnCompleted"||m.Name=="UnsafeOnCompleted")) Follow(completion,model.Compilation,row,visited);
            }
            if (info.Symbol is IMethodSymbol boundMethod) Follow(boundMethod.ReducedFrom??boundMethod,model.Compilation,row,visited);
            if (type?.TypeKind == TypeKind.Dynamic || type?.TypeKind == TypeKind.Error) row.reasons.Add("RAZOR_SYMBOL_UNRESOLVED");
            // Check the writer context before body/partial composition short-circuits.
            // Raw body composition can close an attribute and forge arbitrary elements.
            if (expression.Parent is ArgumentSyntax argument && argument.Parent?.Parent is InvocationExpressionSyntax output) {
                var writer = model.GetSymbolInfo(output).Symbol as IMethodSymbol;
                if (Page(writer) && (writer.Name == "Write" || writer.Name == "WriteAttributeValue") && !EncodedScalar(type) &&
                    (writer.Name == "WriteAttributeValue" || !CompositionExpression(expression,model))) row.reasons.Add("RAZOR_OUTPUT_TYPE_UNVERIFIED");
            }
            if (node is InvocationExpressionSyntax call) {
                var method = info.Symbol as IMethodSymbol;
                if (method == null || method.MethodKind == MethodKind.DelegateInvoke) { row.reasons.Add("RAZOR_CALL_TARGET_UNVERIFIED"); continue; }
                if (Page(method) && method.Name=="WriteLiteral") row.reasons.Add("RAZOR_RAW_VALUE");
                if (Composition(method)) {
                    var name = ConstantName(call, method, model, "partialViewName");
                    if (String.IsNullOrEmpty(name)) row.reasons.Add("RAZOR_DYNAMIC_PARTIAL"); else row.partials.Add(name);
                    continue;
                }
                if ((method.ContainingType.ToDisplayString() == "Microsoft.AspNetCore.Mvc.IViewComponentHelper" || method.ContainingType.ToDisplayString() == "Microsoft.AspNetCore.Mvc.Rendering.ViewComponentHelperExtensions") && method.Name == "InvokeAsync") {
                    var name = ConstantName(call, method, model, "name");
                    if (String.IsNullOrEmpty(name)) row.reasons.Add("RAZOR_DYNAMIC_COMPONENT"); else row.components.Add(name);
                    // Runtime component activation/result/view selection is not closed by a name.
                    row.reasons.Add("RAZOR_VIEW_COMPONENT_UNVERIFIED"); continue;
                }
                if (Body(method)) continue;
                if ((method.Name == "Raw" && method.ContainingType.ToDisplayString() == "Microsoft.AspNetCore.Mvc.Rendering.IHtmlHelper") || Raw(method.ReturnType)) row.reasons.Add("RAZOR_RAW_VALUE");
                if (method.ContainingNamespace?.ToDisplayString().StartsWith("System.Reflection", StringComparison.Ordinal) == true ||
                    method.ContainingType.ToDisplayString() == "System.Activator" || method.Name == "DynamicInvoke") row.reasons.Add("RAZOR_CALL_TARGET_UNVERIFIED");
                Follow(method.ReducedFrom ?? method, model.Compilation, row, visited);
            }
            // Composition values are emitted only by a known dependency; inspect its closure below.
            if (Raw(type) && !CompositionExpression(expression, model)) row.reasons.Add("RAZOR_RAW_VALUE");
            if (info.CandidateSymbols.Length > 0 || info.CandidateReason != CandidateReason.None) row.reasons.Add("RAZOR_SYMBOL_UNRESOLVED");
            if (info.Symbol is IPropertySymbol prop) Follow(prop, model.Compilation, row, visited);
            if (info.Symbol is IFieldSymbol field) Follow(field, model.Compilation, row, visited);
            if (node is ObjectCreationExpressionSyntax || node is ImplicitObjectCreationExpressionSyntax) Follow(info.Symbol, model.Compilation, row, visited);
        }
    }
    static void Follow(ISymbol symbol, Compilation compilation, Row row, HashSet<ISymbol> visited) {
        if (symbol == null || !visited.Add(symbol.OriginalDefinition)) return;
        symbol = symbol.OriginalDefinition;
        if (symbol.DeclaringSyntaxReferences.Any(r=>GeneratedTrees.Contains(r.SyntaxTree))) {
            if (!(symbol is IPropertySymbol injection && new[] {"Model","Html"}.Contains(injection.Name))) row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
            return;
        }
        if (symbol.DeclaringSyntaxReferences.Length == 0) {
            if (!FrameworkMember(symbol)) row.reasons.Add("RAZOR_FRAMEWORK_MEMBER_UNVERIFIED");
            return;
        }
        if (symbol is IMethodSymbol method && (method.MethodKind==MethodKind.Constructor || method.MethodKind==MethodKind.StaticConstructor ||
            method.MethodKind==MethodKind.UserDefinedOperator || method.MethodKind==MethodKind.Conversion || method.IsExtern || method.IsAsync))
            row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
        foreach (var constructor in symbol.ContainingType?.StaticConstructors ?? System.Collections.Immutable.ImmutableArray<IMethodSymbol>.Empty)
            Follow(constructor,compilation,row,visited);
        if (symbol.IsVirtual || symbol.IsAbstract || symbol.IsOverride || symbol.ContainingType?.TypeKind == TypeKind.Interface) row.reasons.Add("RAZOR_CALL_TARGET_UNVERIFIED");
        foreach (var reference in symbol.DeclaringSyntaxReferences) {
            var node = reference.GetSyntax();
            // Generated Model/Html injection properties are trusted Razor infrastructure.
            if (!SourceTrees.Contains(node.SyntaxTree)) {
                row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
                continue;
            }
            if (node is MethodDeclarationSyntax declaration && declaration.Body==null && declaration.ExpressionBody==null) row.reasons.Add("RAZOR_EXECUTION_POINT_UNVERIFIED");
            // Compiler-synthesized .cctor also runs static field/property initializers.
            foreach (var member in symbol.ContainingType?.GetMembers() ?? System.Collections.Immutable.ImmutableArray<ISymbol>.Empty)
                if (member.IsStatic && (member is IFieldSymbol || member is IPropertySymbol) && !SymbolEqualityComparer.Default.Equals(member,symbol))
                    foreach (var syntax in member.DeclaringSyntaxReferences) {
                        var initializer=syntax.GetSyntax();
                        if (initializer.DescendantNodesAndSelf().OfType<EqualsValueClauseSyntax>().Any()) Follow(member,compilation,row,visited);
                    }
            // Reading an instance auto-property does not run its initializer;
            // every creation is separately outside the supported syntax profile.
            if (node is PropertyDeclarationSyntax property && !symbol.IsStatic) {
                if (property.ExpressionBody!=null) Analyze(property.ExpressionBody,compilation.GetSemanticModel(node.SyntaxTree),row,visited,false);
                if (property.AccessorList!=null) Analyze(property.AccessorList,compilation.GetSemanticModel(node.SyntaxTree),row,visited,false);
            } else Analyze(node, compilation.GetSemanticModel(node.SyntaxTree), row, visited, false);
        }
    }
    // D-008 verifier: a second graph, built from IOperation rather than Analyze /
    // Follow. Shared code is only offline compilation, mapped locations and DTOs.
    sealed class Verification {
        readonly Compilation compilation; readonly Row row;
        readonly HashSet<ISymbol> members=new HashSet<ISymbol>(SymbolEqualityComparer.Default);
        readonly HashSet<IOperation> operations=new HashSet<IOperation>();
        public Verification(Compilation compilation, Row row) { this.compilation=compilation; this.row=row; }
        void Refuse() => row.reasons.Add("RAZOR_INDEPENDENT_CLOSURE_UNVERIFIED");
        static string Owner(ISymbol s) => s?.ContainingType?.OriginalDefinition.ToDisplayString();
        static bool Scalar(ITypeSymbol t) => t!=null && (t.TypeKind==TypeKind.Enum ||
            new[] {"System_String","System_Boolean","System_Char","System_Byte","System_SByte","System_Int16","System_UInt16","System_Int32","System_UInt32","System_Int64","System_UInt64","System_Single","System_Double","System_Decimal"}.Contains(t.SpecialType.ToString()) ||
            t is INamedTypeSymbol n && n.OriginalDefinition.SpecialType==SpecialType.System_Nullable_T && Scalar(n.TypeArguments[0]));
        static bool Razor(ISymbol s) => new[] {"Microsoft.AspNetCore.Mvc.Razor.RazorPageBase","Microsoft.AspNetCore.Mvc.Razor.RazorPage","Microsoft.AspNetCore.Mvc.Razor.RazorPage<TModel>"}.Contains(Owner(s));
        static bool Partial(ISymbol s) => new[] {"Microsoft.AspNetCore.Mvc.Rendering.IHtmlHelper","Microsoft.AspNetCore.Mvc.Rendering.HtmlHelperPartialExtensions"}.Contains(Owner(s)) &&
            new[] {"Partial","PartialAsync","RenderPartial","RenderPartialAsync"}.Contains(s.Name);
        static bool BodyCall(ISymbol s) => Razor(s) && new[] {"RenderBody","RenderSection","RenderSectionAsync","IgnoreBody","IgnoreSection","DefineSection"}.Contains(s.Name);
        static bool Metadata(ISymbol s) =>
            (Razor(s) && new[] {"Model","Html","ViewData","Layout","Write","WriteAttributeValue","RenderBody","RenderSection","RenderSectionAsync","IgnoreBody","IgnoreSection","DefineSection"}.Contains(s.Name)) || Partial(s) ||
            (Owner(s)=="Microsoft.AspNetCore.Mvc.ViewFeatures.ViewDataDictionary" && s is IPropertySymbol p && p.IsIndexer) ||
            (s.ContainingType?.SpecialType==SpecialType.System_String && s.Name=="ToString") ||
            (s is IFieldSymbol f && f.HasConstantValue && Scalar(f.Type));
        void Member(ISymbol s) {
            if (s==null) { Refuse(); return; }
            s=(s is IMethodSymbol reduced?reduced.ReducedFrom??reduced:s).OriginalDefinition;
            if (!members.Add(s)) return;
            if (s.DeclaringSyntaxReferences.Any(r=>GeneratedTrees.Contains(r.SyntaxTree))) {
                if (!(s is IPropertySymbol injection && new[] {"Html","Model"}.Contains(injection.Name))) Refuse();
                return;
            }
            if (s.DeclaringSyntaxReferences.Length==0) { if (!Metadata(s)) Refuse(); return; }
            if (s.IsVirtual || s.IsOverride || s.IsAbstract || s.ContainingType?.TypeKind==TypeKind.Interface) Refuse();
            if (s is IMethodSymbol m && (m.MethodKind!=MethodKind.Ordinary && m.MethodKind!=MethodKind.PropertyGet && m.MethodKind!=MethodKind.PropertySet || m.IsAsync || m.IsExtern)) Refuse();
            foreach (var typeMember in s.ContainingType?.GetMembers() ?? System.Collections.Immutable.ImmutableArray<ISymbol>.Empty) {
                if (typeMember is IMethodSymbol c && c.MethodKind==MethodKind.StaticConstructor && !c.IsImplicitlyDeclared) Member(c);
                if (typeMember.IsStatic && (typeMember is IPropertySymbol || typeMember is IFieldSymbol))
                    foreach (var syntax in typeMember.DeclaringSyntaxReferences)
                        if (syntax.GetSyntax().DescendantNodesAndSelf().OfType<EqualsValueClauseSyntax>().Any()) Member(typeMember);
            }
            foreach (var reference in s.DeclaringSyntaxReferences) {
                var syntax=reference.GetSyntax();
                if (!SourceTrees.Contains(syntax.SyntaxTree)) {
                    Refuse();
                    continue;
                }
                if (syntax is MethodDeclarationSyntax method && method.Body==null && method.ExpressionBody==null) Refuse();
                if (syntax is PropertyDeclarationSyntax property && !s.IsStatic) {
                    if (property.ExpressionBody!=null) Scan(property.ExpressionBody,false);
                    if (property.AccessorList!=null) Scan(property.AccessorList,false);
                } else Scan(syntax,false);
            }
        }
        public void Scan(SyntaxNode root, bool generated) {
            var model=compilation.GetSemanticModel(root.SyntaxTree);
            foreach (var syntax in root.DescendantNodesAndSelf()) {
                if (generated && syntax.GetLocation().GetMappedLineSpan().Path.Replace('\\','/')!="/"+row.file) continue;
                if (!(syntax is ExpressionSyntax) && !(syntax is StatementSyntax)) continue;
                var op=model.GetOperation(syntax);
                if (syntax is ExpressionSyntax expression && expression.Parent is ArgumentSyntax arg && arg.Parent?.Parent is InvocationExpressionSyntax output &&
                    model.GetSymbolInfo(output).Symbol is IMethodSymbol writer && Razor(writer) && new[] {"Write","WriteAttributeValue"}.Contains(writer.Name)) {
                    var value=op;
                    while (value is IConversionOperation conversion && conversion.OperatorMethod==null) value=conversion.Operand;
                    var composed=value is IAwaitOperation awaiting?awaiting.Operation:value;
                    if (!Scalar(model.GetTypeInfo(expression).Type) && !(writer.Name=="Write" && composed is IInvocationOperation call && (Partial(call.TargetMethod)||BodyCall(call.TargetMethod)))) Refuse();
                }
                if (op!=null) Visit(op);
                else if (syntax is ExpressionSyntax unresolved && model.GetTypeInfo(unresolved).Type?.TypeKind==TypeKind.Dynamic) Refuse();
            }
        }
        void Visit(IOperation op) {
            // Generated plumbing is not customer execution. Mapped descendants
            // are separately scanned, including code in deferred section bodies.
            if (GeneratedTrees.Contains(op.Syntax.SyntaxTree) &&
                op.Syntax.GetLocation().GetMappedLineSpan().Path.Replace('\\','/')!="/"+row.file) return;
            if (!operations.Add(op)) return;
            switch (op.Kind.ToString()) {
                case "Literal": case "LocalReference": case "ParameterReference": case "InstanceReference":
                case "Argument": case "Block": case "ExpressionStatement": case "Return": case "Empty":
                case "VariableDeclarationGroup": case "VariableDeclaration": case "VariableDeclarator": case "VariableInitializer":
                case "Conditional": case "Coalesce": case "ArrayElementReference": case "Parenthesized": break;
                case "FieldReference": Member(((IFieldReferenceOperation)op).Field); break;
                case "PropertyReference": Member(((IPropertyReferenceOperation)op).Property); break;
                case "Conversion": if (((IConversionOperation)op).OperatorMethod!=null) Refuse(); break;
                case "Binary":
                    var binary=(IBinaryOperation)op;
                    if (binary.OperatorMethod!=null || !Scalar(binary.LeftOperand.Type) || !Scalar(binary.RightOperand.Type)) Refuse();
                    break;
                case "Unary": if (((IUnaryOperation)op).OperatorMethod!=null) Refuse(); break;
                case "Loop":
                    var collection=(op as IForEachLoopOperation)?.Collection;
                    while (collection is IConversionOperation converted && converted.OperatorMethod==null) collection=converted.Operand;
                    if (!(collection?.Type is IArrayTypeSymbol)) Refuse();
                    break;
                case "Await":
                    var awaitType=((IAwaitOperation)op).Operation.Type?.OriginalDefinition.ToDisplayString();
                    if (awaitType!="System.Threading.Tasks.Task" && awaitType!="System.Threading.Tasks.Task<TResult>") Refuse();
                    if (!(((IAwaitOperation)op).Operation is IInvocationOperation awaited && (Partial(awaited.TargetMethod)||BodyCall(awaited.TargetMethod)))) Refuse();
                    break;
                case "SimpleAssignment":
                    var assignment=(ISimpleAssignmentOperation)op;
                    if (assignment.Target is IPropertyReferenceOperation layout && Razor(layout.Property) && layout.Property.Name=="Layout") {
                        if (!assignment.Value.ConstantValue.HasValue) Refuse();
                        else if (assignment.Value.ConstantValue.Value is string name) row.layouts.Add(name);
                        else if (assignment.Value.ConstantValue.Value!=null) Refuse();
                    }
                    break;
                case "Invocation":
                    var call=(IInvocationOperation)op; var target=call.TargetMethod;
                    Member(target);
                    if (Partial(target)) {
                        var arg=call.Arguments.FirstOrDefault(a=>a.Parameter?.Name=="partialViewName");
                        if (arg?.Value.ConstantValue.HasValue==true && arg.Value.ConstantValue.Value is string name && name.Length>0) row.partials.Add(name); else Refuse();
                    }
                    if (Razor(target) && (target.Name=="Write" || target.Name=="WriteAttributeValue")) {
                        foreach (var arg in call.Arguments.Where(a=>a.Parameter?.Name=="value")) {
                            var value=arg.Value;
                            while (value is IConversionOperation conversion && conversion.OperatorMethod==null) value=conversion.Operand;
                            var composed=value is IAwaitOperation awaiting?awaiting.Operation:value;
                            if (!Scalar(value.Type) && !(target.Name=="Write" && composed is IInvocationOperation composition && (Partial(composition.TargetMethod)||BodyCall(composition.TargetMethod)))) Refuse();
                        }
                    }
                    break;
                default: Refuse(); break;
            }
            foreach (var child in op.ChildOperations) Visit(child);
        }
    }
    static int Main() {
        try {
            Console.InputEncoding = new System.Text.UTF8Encoding(false, true);
            Console.OutputEncoding = new System.Text.UTF8Encoding(false, true);
            using var stdinReader = new StreamReader(Console.OpenStandardInput(), new System.Text.UTF8Encoding(false, true), false);
            var request = JsonConvert.DeserializeObject<Request>(stdinReader.ReadToEnd());
            var views = request.sources.Where(s => s.path.EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase)).ToArray();
            var rows = views.Select(s => new Row {file=s.path}).ToArray();
            var dir = System.IO.Path.GetDirectoryName(request.razorCompiler);
            AppDomain.CurrentDomain.AssemblyResolve += (s,e) => { var p=System.IO.Path.Combine(dir,new AssemblyName(e.Name).Name+".dll"); return File.Exists(p)?Assembly.LoadFrom(p):null; };
            var instance = Activator.CreateInstance(Assembly.LoadFrom(request.razorCompiler).GetType("Microsoft.NET.Sdk.Razor.SourceGenerators.RazorSourceGenerator", true));
            var generator = instance is IIncrementalGenerator inc ? inc.AsSourceGenerator() : (ISourceGenerator)instance;
            var refs = Directory.GetFiles(request.referenceDir,"*.dll").Concat(Directory.GetFiles(request.facadeDir,"*.dll")).OrderBy(p=>p,StringComparer.Ordinal).Select(p=>(MetadataReference)MetadataReference.CreateFromFile(p));
            foreach(var binary in request.binaries??Array.Empty<Binary>()) {
                var image=Convert.FromBase64String(binary.image);
                if(Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(image)).ToLowerInvariant()!=binary.sha256) throw new InvalidDataException();
                refs=refs.Append(MetadataReference.CreateFromImage(System.Collections.Immutable.ImmutableArray.CreateRange(image)));
            }
            var parse = new CSharpParseOptions(LanguageVersion.CSharp13);
            var trees = request.sources.Where(s=>s.path.EndsWith(".cs",StringComparison.OrdinalIgnoreCase)).Select(s=>CSharpSyntaxTree.ParseText(s.text,parse,path:s.path)).ToArray();
            SourceTrees=new HashSet<SyntaxTree>(trees);
            var compilation = CSharpCompilation.Create(request.assembly,trees,refs,new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            GeneratorDriver driver = CSharpGeneratorDriver.Create(new[]{generator},views.Select(s=>(AdditionalText)new Input(s)),parse,new Provider());
            driver = driver.RunGeneratorsAndUpdateCompilation(compilation,out var output,out var diagnostics);
            var generated = driver.GetRunResult().GeneratedTrees.ToArray();
            GeneratedTrees=new HashSet<SyntaxTree>(generated);
            var errors = output.GetDiagnostics().Concat(diagnostics).Where(d=>d.Severity==DiagnosticSeverity.Error).ToArray();
            bool sourceError = errors.Any(d => d.Location.SourceTree == null || trees.Contains(d.Location.SourceTree));
            bool intercept = false, renderer = false, moduleInitialization = false;
            foreach (var tree in trees) {
                var model=output.GetSemanticModel(tree);
                // Loading the generated page assembly can run these before its
                // body. They are an unsupported execution root, never omitted.
                foreach (var method in tree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>())
                    if (model.GetDeclaredSymbol(method)?.GetAttributes().Any(a=>a.AttributeClass?.ToDisplayString()=="System.Runtime.CompilerServices.ModuleInitializerAttribute")==true) moduleInitialization=true;
                foreach (var declaration in tree.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>()) {
                    var type=model.GetDeclaredSymbol(declaration) as INamedTypeSymbol;
                    if (type?.AllInterfaces.Any(i => new[] {"Microsoft.AspNetCore.Mvc.Rendering.IHtmlHelper", "Microsoft.AspNetCore.Mvc.IViewComponentHelper",
                        "Microsoft.AspNetCore.Mvc.ViewEngines.IViewEngine", "Microsoft.AspNetCore.Mvc.Razor.IRazorPageActivator",
                        "Microsoft.AspNetCore.Mvc.Razor.IViewLocationExpander", "Microsoft.AspNetCore.Mvc.Razor.IRazorPageFactoryProvider",
                        "Microsoft.AspNetCore.Mvc.Razor.Compilation.IViewCompilerProvider", "Microsoft.AspNetCore.Mvc.Razor.Compilation.IViewCompiler",
                        "Microsoft.AspNetCore.Mvc.Razor.ITagHelperFactory", "Microsoft.AspNetCore.Mvc.Razor.ITagHelperActivator",
                        "Microsoft.AspNetCore.Mvc.Razor.TagHelpers.ITagHelperComponentManager"}.Contains(Name(i)) ||
                        Name(i)=="Microsoft.AspNetCore.Razor.TagHelpers.ITagHelperComponent" && !type.AllInterfaces.Any(h=>Name(h)=="Microsoft.AspNetCore.Razor.TagHelpers.ITagHelper") ||
                        Name(i).StartsWith("Microsoft.AspNetCore.Mvc.Razor.ITagHelperInitializer<",StringComparison.Ordinal)) == true) renderer=true;
                }
                if (tree.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia)||t.IsKind(SyntaxKind.DefineDirectiveTrivia))) sourceError=true;
                foreach (var expression in tree.GetRoot().DescendantNodes().OfType<ExpressionSyntax>()) {
                    var symbol=model.GetSymbolInfo(expression).Symbol;
                    var typeName=symbol?.ContainingType?.ToDisplayString() ?? "";
                    var boundType=model.GetTypeInfo(expression).Type;
                    // A built-in descriptor is not the executed helper instance
                    // under ServiceBasedTagHelperActivator (DI may substitute it).
                    if (symbol?.Name=="AddTagHelpersAsServices" || boundType?.ToDisplayString()=="Microsoft.AspNetCore.Mvc.Razor.ServiceBasedTagHelperActivator") renderer=true;
                    if (boundType?.TypeKind==TypeKind.Dynamic || symbol?.ContainingNamespace?.ToDisplayString().StartsWith("System.Reflection",StringComparison.Ordinal)==true ||
                        typeName=="System.Activator" || typeName.StartsWith("System.Runtime.Loader.",StringComparison.Ordinal) ||
                        typeName=="Microsoft.AspNetCore.Mvc.Razor.RazorViewEngineOptions") renderer=true;
                    if (typeName=="Microsoft.AspNetCore.Http.HttpResponse" || typeName=="Microsoft.AspNetCore.Http.ResponseWritingExtensions" ||
                        typeName=="Microsoft.AspNetCore.Mvc.ContentResult" || typeName=="Microsoft.AspNetCore.Mvc.ControllerBase" && symbol?.Name=="Content" ||
                        typeName.StartsWith("Microsoft.AspNetCore.Mvc.Razor.IRazor",StringComparison.Ordinal) || typeName=="Microsoft.AspNetCore.Mvc.ViewEngines.IViewEngine") intercept=true;
                }
            }
            foreach (var row in rows) {
                var tree = generated.FirstOrDefault(t=>t.GetRoot().DescendantNodes().OfType<AttributeSyntax>().Any(a=>a.Name.ToString().EndsWith("RazorCompiledItemMetadataAttribute",StringComparison.Ordinal) && a.ArgumentList?.Arguments.Count==2 && a.ArgumentList.Arguments[0].Expression is LiteralExpressionSyntax key && key.Token.ValueText=="Identifier" && a.ArgumentList.Arguments[1].Expression is LiteralExpressionSyntax value && value.Token.ValueText=="/"+row.file));
                bool import=System.IO.Path.GetFileName(row.file)=="_ViewImports.cshtml";
                row.compiled=tree!=null || import;
                if (!row.compiled) row.reasons.Add("RAZOR_GENERATED_VIEW_MISSING");
                if (sourceError) row.reasons.Add("RAZOR_SOURCE_SEMANTICS_UNVERIFIED");
                if (intercept) row.reasons.Add("RAZOR_RESPONSE_PIPELINE_UNVERIFIED");
                if (renderer) row.reasons.Add("RAZOR_RENDER_PIPELINE_UNVERIFIED");
                if (moduleInitialization) row.reasons.Add("RAZOR_MODULE_INITIALIZER_UNVERIFIED");
                if (errors.Any(d=>d.Location.SourceTree==tree || d.Location.GetMappedLineSpan().Path.Replace('\\','/')=="/"+row.file)) row.reasons.Add("RAZOR_COMPILATION_ERROR");
                if (tree!=null && !import) {
                    if (request.verify) new Verification(output,row).Scan(tree.GetRoot(),true);
                    else Analyze(tree.GetRoot(),output.GetSemanticModel(tree),row,new HashSet<ISymbol>(SymbolEqualityComparer.Default),true);
                }
            }
            Console.Write(JsonConvert.SerializeObject(new {views=rows})); return 0;
        } catch (System.Text.DecoderFallbackException) { Console.Error.Write("RAZOR_INPUT_ENCODING_UNVERIFIED"); return 2; }
        catch { Console.Error.Write("RAZOR_RAW_GUARD_UNAVAILABLE"); return 2; }
    }
}
