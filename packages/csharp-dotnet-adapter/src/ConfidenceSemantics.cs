// Offline compilation models only. No MSBuild, restore, Assembly.Load or input execution.
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json;

class ConfidenceSemantics
{
    // R57b: this proves only the library operation and its callbacks. Calls
    // producing the materialized root remain separate backend continuations.
    static bool MaterializedLinq(InvocationExpressionSyntax call, SemanticModel semantic, Diagnostic[] diagnostics, Model model, int depth = 0) {
        if (!SourceGraphAvailable(model) || depth > 24 || diagnostics.Any(d => d.Severity == DiagnosticSeverity.Error &&
            d.Location.SourceTree == call.SyntaxTree && d.Location.SourceSpan.IntersectsWith(call.Span))) return false;
        var info = semantic.GetSymbolInfo(call);
        var method = info.Symbol as IMethodSymbol;
        var definition = method?.ReducedFrom;
        if (info.CandidateSymbols.Length != 0 || definition == null ||
            TypeName(definition.ContainingType) != "System.Linq.Enumerable" ||
            definition.Locations.Any(l => l.IsInSource) || definition.ContainingAssembly?.Identity.Name != "System.Linq" || !model.frameworkNames.Contains("System.Linq") ||
            !new[] { "Where", "Select", "OrderBy", "OrderByDescending", "ThenBy", "ThenByDescending", "ToList", "ToArray", "First", "FirstOrDefault", "Last", "LastOrDefault", "Single", "SingleOrDefault", "Any", "All", "Count", "LongCount", "Skip", "Take", "Distinct" }.Contains(method.Name) ||
            call.Expression is not MemberAccessExpressionSyntax access ||
            method.TypeArguments.Any(t => t.TypeKind == TypeKind.Error || t.TypeKind == TypeKind.TypeParameter)) return false;
        ExpressionSyntax Unwrap(ExpressionSyntax e) {
            while (e is ParenthesizedExpressionSyntax p) e = p.Expression;
            return e;
        }
        bool Root(ExpressionSyntax expression) {
            expression = Unwrap(expression);
            if (expression is InvocationExpressionSyntax nested &&
                (semantic.GetSymbolInfo(nested).Symbol as IMethodSymbol)?.ContainingType?.ToDisplayString() == "System.Linq.Enumerable")
                return MaterializedLinq(nested, semantic, diagnostics, model, depth + 1);
            var type = semantic.GetTypeInfo(expression).Type;
            var materialized = type is IArrayTypeSymbol array && array.Rank == 1 && array.ElementType.TypeKind != TypeKind.Error ||
                type is INamedTypeSymbol named && named.OriginalDefinition.ToDisplayString() == "System.Collections.Generic.List<T>" &&
                !named.Locations.Any(l => l.IsInSource) && named.ContainingAssembly?.Identity.Name == "System.Collections" && model.frameworkNames.Contains("System.Collections");
            if (!materialized) return false;
            if (expression is AwaitExpressionSyntax awaitExpression) {
                var awaited = semantic.GetTypeInfo(awaitExpression.Expression).Type as INamedTypeSymbol;
                return awaited != null && !awaited.Locations.Any(l => l.IsInSource) &&
                    model.frameworkNames.Contains(awaited.ContainingAssembly.Identity.Name) &&
                    new[] { "System.Threading.Tasks.Task<TResult>", "System.Threading.Tasks.ValueTask<TResult>" }.Contains(awaited.OriginalDefinition.ToDisplayString());
            }
            // Reading a custom property could itself execute a query. A root
            // invocation/await is retained and visited independently by JS.
            if (expression is MemberAccessExpressionSyntax || expression is IdentifierNameSyntax) {
                var symbol = semantic.GetSymbolInfo(expression).Symbol;
                return symbol is ILocalSymbol || symbol is IParameterSymbol || symbol is IFieldSymbol field && !field.IsStatic ||
                    symbol is IPropertySymbol property && !property.IsStatic && PlainProperty(property);
            }
            return expression is InvocationExpressionSyntax ||
                expression is ArrayCreationExpressionSyntax || expression is ImplicitArrayCreationExpressionSyntax;
        }
        if (!Root(access.Expression)) return false;
        // Ordering/equality may execute user comparers even with a pure lambda.
        bool StockComparable(ITypeSymbol t) => t != null && (t.TypeKind == TypeKind.Enum ||
            new[] { SpecialType.System_Boolean, SpecialType.System_Byte, SpecialType.System_SByte,
                SpecialType.System_Int16, SpecialType.System_UInt16, SpecialType.System_Int32, SpecialType.System_UInt32,
                SpecialType.System_Int64, SpecialType.System_UInt64, SpecialType.System_Single, SpecialType.System_Double,
                SpecialType.System_Decimal, SpecialType.System_Char, SpecialType.System_String }.Contains(t.SpecialType) ||
            new[] { "System.DateTime", "System.DateTimeOffset", "System.TimeSpan", "System.Guid" }.Contains(TypeName(t)) &&
            !t.Locations.Any(l => l.IsInSource) && model.frameworkNames.Contains(t.ContainingAssembly.Identity.Name));
        if (new[] { "OrderBy", "OrderByDescending", "ThenBy", "ThenByDescending", "Distinct" }.Contains(method.Name) &&
            !StockComparable(method.TypeArguments.LastOrDefault())) return false;
        foreach (var argument in call.ArgumentList.Arguments) {
            if (argument.NameColon != null || !argument.RefKindKeyword.IsKind(SyntaxKind.None)) return false;
            var expression = Unwrap(argument.Expression);
            if (expression is LambdaExpressionSyntax lambda) {
                // The returned operation includes implicit user conversions;
                // GetOperation(lambda.Body) alone can omit that invocation.
                var operation = semantic.GetOperation(lambda) as Microsoft.CodeAnalysis.Operations.IAnonymousFunctionOperation;
                if (!lambda.AsyncKeyword.IsKind(SyntaxKind.None) || lambda.Body is not ExpressionSyntax || operation == null ||
                    operation.Body.Operations.Length != 1 || operation.Body.Operations[0] is not Microsoft.CodeAnalysis.Operations.IReturnOperation returned ||
                    !PureMemoryValue(returned.ReturnedValue, model)) return false;
            } else if (!new[] { "Skip", "Take" }.Contains(method.Name) ||
                semantic.GetOperation(argument) is not Microsoft.CodeAnalysis.Operations.IArgumentOperation value ||
                !PureMemoryValue(value.Value, model)) return false;
        }
        return true;
    }
    static bool PlainProperty(IPropertySymbol property) {
        return !property.IsVirtual && !property.IsOverride && !property.IsAbstract && !property.IsIndexer &&
            property.DeclaringSyntaxReferences.Length == 1 && property.DeclaringSyntaxReferences[0].GetSyntax() is PropertyDeclarationSyntax syntax &&
            syntax.ExpressionBody == null && syntax.AccessorList != null && syntax.AccessorList.Accessors.All(a => a.Body == null && a.ExpressionBody == null);
    }
    static bool PureMemoryValue(IOperation operation, Model model, int depth = 0) {
        if (depth > 64 || operation == null || operation.Type?.TypeKind == TypeKind.Error || operation.Type?.TypeKind == TypeKind.Dynamic) return false;
        bool Pure(IOperation child) => PureMemoryValue(child, model, depth + 1);
        switch (operation) {
            case Microsoft.CodeAnalysis.Operations.ILiteralOperation _: case Microsoft.CodeAnalysis.Operations.IParameterReferenceOperation _: case Microsoft.CodeAnalysis.Operations.ILocalReferenceOperation _: case Microsoft.CodeAnalysis.Operations.IInstanceReferenceOperation _: case Microsoft.CodeAnalysis.Operations.IDefaultValueOperation _: return true;
            case Microsoft.CodeAnalysis.Operations.IFieldReferenceOperation field: return field.Field.IsConst || field.Instance != null && Pure(field.Instance);
            case Microsoft.CodeAnalysis.Operations.IPropertyReferenceOperation property: return property.Instance != null && property.Arguments.Length == 0 && PlainProperty(property.Property) && Pure(property.Instance);
            case Microsoft.CodeAnalysis.Operations.IConversionOperation conversion: return conversion.OperatorMethod == null && Pure(conversion.Operand);
            case Microsoft.CodeAnalysis.Operations.IUnaryOperation unary: return unary.OperatorMethod == null && Pure(unary.Operand);
            case Microsoft.CodeAnalysis.Operations.IBinaryOperation binary: return (binary.OperatorMethod == null ||
                binary.OperatorMethod.ContainingType.SpecialType == SpecialType.System_String &&
                model.frameworkNames.Contains(binary.OperatorMethod.ContainingAssembly.Identity.Name) &&
                new[] { "op_Equality", "op_Inequality" }.Contains(binary.OperatorMethod.Name)) &&
                Pure(binary.LeftOperand) && Pure(binary.RightOperand);
            case Microsoft.CodeAnalysis.Operations.IConditionalOperation conditional: return Pure(conditional.Condition) && Pure(conditional.WhenTrue) && Pure(conditional.WhenFalse);
            case Microsoft.CodeAnalysis.Operations.IObjectCreationOperation creation:
                return creation.Initializer == null && creation.Constructor?.ContainingType.IsRecord == true &&
                    creation.Constructor.ContainingType.DeclaringSyntaxReferences.Length == 1 &&
                    creation.Constructor.ContainingType.DeclaringSyntaxReferences[0].GetSyntax() is RecordDeclarationSyntax record &&
                    record.BaseList == null && record.Members.Count == 0 && record.ParameterList != null &&
                    record.ParameterList.Parameters.All(p => p.Default == null) &&
                    creation.Arguments.All(a => Pure(a.Value));
            default: return false;
        }
    }
    static Dictionary<string,int> SourceNameCounts;
    class Source { public string path; public string text; }
    class Binary { public string file; public string image; public string[] projects; public string evidence; public Substitution[] substitutions; }
    class Substitution { public string file; public bool majorSubstituted; }
    class ReferenceSet { public string framework; public string[] references; public string[] aspNetReferences; public string source; }
    class ImportInventory { public string version; public Dictionary<string,string[]> namespaces; public string[] invocationNamespaces; }
    static ImportInventory PartialImportInventory;
    class Request { public Source[] sources; public Source[] projects; public Binary[] binaries; public string[] references; public string[] aspNetReferences; public string framework; public ReferenceSet[] referenceSets; public string[] configurationFiles; public string[] missingPackageProjects; public bool disablePartialBindings; public ImportInventory partialImportInventory; public string[] diFactoryImportNamespaces; }
    class Model { public Source project; public XDocument rawXml; public XDocument xml; public string targetFramework; public CSharpCompilation compilation; public string state; public bool building; public bool frameworkSubstituted; public bool packageSubstituted; public bool sourceBindingsAvailable; public bool sourceTargetPackagesAvailable; public HashSet<string> frameworkNames; public HashSet<string> sourcePackages; public List<Model> projectReferences = new List<Model>();
        public List<Model> transitiveRoots = new List<Model>(); public List<Model> publicProjectReferences = new List<Model>();
        public bool disableTransitiveReferences; public bool transitiveMetadataKnown = true;
    }
    static readonly string[] KnownSourcePackages = {
        "Microsoft.EntityFrameworkCore", "Dapper", "Refit", "Microsoft.Data.SqlClient", "System.Data.SqlClient",
        "Npgsql", "MediatR", "FluentValidation", "AutoMapper", "Serilog", "Newtonsoft.Json", "Polly",
        "StackExchange.Redis", "Swashbuckle.AspNetCore", "Microsoft.AspNetCore", "Microsoft.Extensions", "Asp.Versioning"
    };
    static bool SourceGraphAvailable(Model model) => new[] { "AVAILABLE", "TARGET_FRAMEWORK_UNAVAILABLE", "TARGET_FRAMEWORK_SUBSTITUTED", "PACKAGE_REFERENCES_PARTIAL" }.Contains(model.state) ||
        model.state=="PROJECT_REFERENCE_UNAVAILABLE" && model.sourceBindingsAvailable;
    static bool ReferencedSourceTree(Compilation compilation, SyntaxTree tree, HashSet<Compilation> seen=null) {
        seen ??= new HashSet<Compilation>();
        if(!seen.Add(compilation))return false;
        return compilation.SyntaxTrees.Contains(tree) || compilation.References.OfType<CompilationReference>().Any(r=>ReferencedSourceTree(r.Compilation,tree,seen));
    }
    static string Norm(string path) {
        var parts = new List<string>();
        foreach (var p in path.Replace('\\', '/').Split('/')) {
            if (p == "..") { if (parts.Count > 0) parts.RemoveAt(parts.Count - 1); }
            else if (p != "." && p != "") parts.Add(p);
        }
        return string.Join("/", parts);
    }
    static string Folder(string path) => path.Contains('/') ? path.Substring(0, path.LastIndexOf('/') + 1) : "";
    static int Line(SyntaxNode n) => n.GetLocation().GetLineSpan().StartLinePosition.Line + 1;
    static int Column(SyntaxNode n) => n.GetLocation().GetLineSpan().StartLinePosition.Character;
    static string TypeName(ITypeSymbol type) => type is INamedTypeSymbol open && open.IsUnboundGenericType ? open.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat) :
        type == null || type.TypeKind == TypeKind.Error || type is INamedTypeSymbol named && named.TypeArguments.Any(t => TypeName(t) == null)
        ? null : type.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat);
    static IEnumerable<XElement> Elements(Model model, string name) => model.xml.Descendants().Where(e => e.Name.LocalName == name);
    static string Value(Model model, string name) => Elements(model, name).LastOrDefault()?.Value.Trim();
    static string AssemblyName(Model m) => Value(m, "AssemblyName") ?? Path.GetFileNameWithoutExtension(m.project.path);
    static bool LegacyFrameworkVersion(Model m) => m?.xml != null && (
        System.Text.RegularExpressions.Regex.IsMatch(Value(m, "TargetFrameworkVersion") ?? "", @"^v4\.[0-9.]+$") ||
        System.Text.RegularExpressions.Regex.IsMatch(Value(m, "TargetFramework") ?? "", @"^net4\d{1,2}$"));
    static bool SourceFrameworkVersion(Model m) => m?.xml != null && (LegacyFrameworkVersion(m) ||
        System.Text.RegularExpressions.Regex.IsMatch(Value(m, "TargetFramework") ?? "", @"^net[5-9]\.0$"));
    // R46 substitutes only modern compile contracts, never legacy/standard or
    // a newer target against an older BCL. Platform APIs still need local binding.
    static bool SubstitutableFramework(Model model, Request request) {
        var target = System.Text.RegularExpressions.Regex.Match(Value(model, "TargetFramework") ?? "", @"^net([5-8])\.0(?:-windows(?:\d+(?:\.\d+)*)?)?$");
        var available = System.Text.RegularExpressions.Regex.Match(request.framework ?? "", @"^net(\d+)\.(\d+)$");
        return target.Success && available.Success && int.Parse(available.Groups[1].Value) >= int.Parse(target.Groups[1].Value);
    }
    static bool SourceNonTagHelper(INamedTypeSymbol symbol, TypeDeclarationSyntax declaration) {
        if (declaration.SyntaxTree.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia))) return false;
        for (var current = symbol; current != null; current = current.BaseType)
            if (current.TypeKind == TypeKind.Error || current.Interfaces.Any(i => i.TypeKind == TypeKind.Error) ||
                current.AllInterfaces.Any(i => i.TypeKind == TypeKind.Error || i.ToDisplayString() == "Microsoft.AspNetCore.Razor.TagHelpers.ITagHelper") ||
                current.Name.EndsWith("TagHelper") || current.GetAttributes().Any(a => a.AttributeClass == null || a.AttributeClass.TypeKind == TypeKind.Error || a.AttributeClass.Name == "HtmlTargetElementAttribute")) return false;
        return true;
    }
    static bool LegacyMvcHeaderDiagnostic(Diagnostic d, TypeDeclarationSyntax owner, MethodDeclarationSyntax declaration, Model model) {
        if (!LegacyFrameworkVersion(model) || !new[] { "CS0246", "CS0234", "CS0616" }.Contains(d.Id)) return false;
        var root = declaration.SyntaxTree.GetRoot();
        var usings = root.DescendantNodes().OfType<UsingDirectiveSyntax>().Where(u => u.Alias == null).Select(u => u.Name.ToString()).ToArray();
        if (!usings.Contains("System.Web.Mvc") && !usings.Contains("System.Web.Http") &&
            !owner.ToString().Contains("System.Web.Mvc.") && !owner.ToString().Contains("System.Web.Http.")) return false;
        if (owner.AttributeLists.Any(a => a.Span.Contains(d.Location.SourceSpan)) ||
            declaration.AttributeLists.Any(a => a.Span.Contains(d.Location.SourceSpan))) return true;
        if (owner.BaseList != null && owner.BaseList.Span.Contains(d.Location.SourceSpan) &&
            owner.BaseList.Types.All(b => {
                var bt = b.Type.ToString().Replace("global::", "");
                return new[] { "Controller", "System.Web.Mvc.Controller", "ApiController", "System.Web.Http.ApiController" }.Contains(bt) &&
                    !SourceNameCounts.ContainsKey(bt.Split('.').Last());
            })) return true;
        if (declaration.ReturnType.Span.Contains(d.Location.SourceSpan)) {
            var rt = declaration.ReturnType.ToString().Replace("global::", "");
            var innerRt = System.Text.RegularExpressions.Regex.Match(rt, @"^(?:System\.Threading\.Tasks\.)?Task<(.+)>$");
            if (innerRt.Success) rt = innerRt.Groups[1].Value.Trim();
            if ((new[] { "ActionResult", "IHttpActionResult", "ViewResult", "PartialViewResult", "JsonResult", "ContentResult", "RedirectResult", "RedirectToRouteResult", "FileResult", "HttpStatusCodeResult", "EmptyResult" }.Contains(rt) ||
                 rt.StartsWith("System.Web.Mvc.") || rt.StartsWith("System.Web.Http.")) &&
                !SourceNameCounts.ContainsKey(rt.Split('.').Last())) return true;
        }
        return false;
    }
    static bool ArgumentMatchesParameter(ArgumentSyntax arg, IParameterSymbol parameter, IMethodSymbol chosen, SemanticModel semantic, Model model) {
        if (parameter == null || !arg.RefKindKeyword.IsKind(SyntaxKind.None) || parameter.RefKind != RefKind.None) return false;
        var argType = semantic.GetTypeInfo(arg.Expression).Type;
        if (SymbolEqualityComparer.Default.Equals(argType, parameter.Type)) return true;
        if (argType == null || argType.TypeKind == TypeKind.Error) return false;
        if (chosen.ContainingType.GetMembers(chosen.Name).OfType<IMethodSymbol>().Count() != 1) return false;
        var conv = model.compilation.ClassifyConversion(argType, parameter.Type);
        return conv.IsImplicit && !conv.IsUserDefined;
    }
    static bool TerminatorCall(InvocationExpressionSyntax call) {
        if (!(call.Expression is MemberAccessExpressionSyntax ma)) return false;
        var name = ma.Name.Identifier.ValueText;
        var recv = ma.Expression.ToString().Replace("global::", "");
        if ((name == "Exit" || name == "FailFast") && (recv == "Environment" || recv == "System.Environment")) return true;
        if (new[] { "Run", "RunAsync", "WaitForShutdown", "WaitForShutdownAsync" }.Contains(name) &&
            recv != "Task" && recv != "System.Threading.Tasks.Task" &&
            !call.ArgumentList.Arguments.Any(a => a.Expression is AnonymousFunctionExpressionSyntax)) return true;
        return false;
    }
    static bool ContainsTerminator(StatementSyntax s) =>
        s.DescendantNodesAndSelf(n => !(n is AnonymousFunctionExpressionSyntax) && !(n is LocalFunctionStatementSyntax))
         .Any(n => n is ReturnStatementSyntax || n is ThrowStatementSyntax || n is GotoStatementSyntax ||
                   n is ThrowExpressionSyntax || n is InvocationExpressionSyntax inv && TerminatorCall(inv));
    static bool UncertainActivation(SyntaxNode node) => node.Ancestors().Any(a=>a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax || a is ForStatementSyntax || a is WhileStatementSyntax || a is DoStatementSyntax || a is ForEachStatementSyntax || a is SwitchStatementSyntax || a is SwitchExpressionSyntax || a is TryStatementSyntax ||
        a is BinaryExpressionSyntax binary && (binary.IsKind(SyntaxKind.LogicalAndExpression)||binary.IsKind(SyntaxKind.LogicalOrExpression)||binary.IsKind(SyntaxKind.CoalesceExpression))) ||
        (!node.Ancestors().OfType<MethodDeclarationSyntax>().Any() && node.SyntaxTree.GetRoot().DescendantNodes().OfType<GlobalStatementSyntax>().Where(g => g.Span.End <= node.SpanStart).Any(g => ContainsTerminator(g.Statement))) ||
        node.Ancestors().TakeWhile(a => !(a is AnonymousFunctionExpressionSyntax) && !(a is LocalFunctionStatementSyntax)).OfType<BlockSyntax>().Any(b => b.Statements.Where(s => s.Span.End <= node.SpanStart).Any(ContainsTerminator));
    // An early validation return does not alter an already constructed readonly
    // field. Calls inside feature branches/conditions remain activation-uncertain.
    static bool GuardedFieldCall(InvocationExpressionSyntax call) {
        var method = call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        if (method?.Body == null || call.Ancestors().TakeWhile(a => a != method).Any(a =>
            a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax ||
            a is ForStatementSyntax || a is WhileStatementSyntax || a is DoStatementSyntax || a is ForEachStatementSyntax ||
            a is SwitchStatementSyntax || a is SwitchExpressionSyntax || a is TryStatementSyntax ||
            a is BinaryExpressionSyntax binary && (binary.IsKind(SyntaxKind.LogicalAndExpression) || binary.IsKind(SyntaxKind.LogicalOrExpression) || binary.IsKind(SyntaxKind.CoalesceExpression)))) return false;
        bool Exit(StatementSyntax s) => s is ReturnStatementSyntax || s is ThrowStatementSyntax ||
            s is BlockSyntax block && block.Statements.Count == 1 && (block.Statements[0] is ReturnStatementSyntax || block.Statements[0] is ThrowStatementSyntax);
        return method.Body.Statements.Where(s => s.Span.End <= call.SpanStart).All(s => !ContainsTerminator(s) ||
            s is IfStatementSyntax guard && guard.Else == null && Exit(guard.Statement));
    }
    static object Target(IMethodSymbol symbol) {
        symbol = symbol.ReducedFrom ?? symbol;
        var declaration = symbol.OriginalDefinition.DeclaringSyntaxReferences.FirstOrDefault()?.GetSyntax() as MethodDeclarationSyntax;
        return new {
            type = TypeName(symbol.ContainingType), name = symbol.Name,
            parameterTypes = symbol.Parameters.Select(p => TypeName(p.Type)).ToArray(),
            file = declaration?.SyntaxTree.FilePath,
            column = declaration == null ? (int?)null : declaration.SpanStart,
            line = declaration == null ? (int?)null : (declaration.Modifiers.Count > 0 ? declaration.Modifiers[0] : declaration.ReturnType.GetFirstToken()).GetLocation().GetLineSpan().StartLinePosition.Line + 1,
            assembly = symbol.ContainingAssembly.Identity.Name,
            extension = symbol.IsExtensionMethod
        };
    }
    static bool FrameworkMinimalRoute(InvocationExpressionSyntax call, IMethodSymbol chosen, Diagnostic[] diagnostics, Model model) =>
        new[]{"AVAILABLE","TARGET_FRAMEWORK_SUBSTITUTED","PACKAGE_REFERENCES_PARTIAL"}.Contains(model.state) && chosen != null &&
        new[]{"MapGet","MapPost","MapPut","MapDelete","MapPatch","MapHead","MapOptions","MapGroup"}.Contains(chosen.Name) &&
        TypeName(chosen.ContainingType) == "Microsoft.AspNetCore.Builder.EndpointRouteBuilderExtensions" &&
        model.frameworkNames.Contains(chosen.ContainingAssembly.Identity.Name) &&
        !diagnostics.Any(d=>d.Location.SourceTree==call.SyntaxTree&&d.Location.SourceSpan.IntersectsWith(call.Span)) &&
        !diagnostics.Any(d=>new[]{"CS0101","CS0104","CS0111","CS0433","CS0436","CS0121"}.Contains(d.Id));
    // Bind the delegate declaration independently from its body's package proofs.
    // Even an overload Roslyn can select is outside R54's unique-member contract.
    static object MinimalHandlerTarget(InvocationExpressionSyntax call, IMethodSymbol chosen, SemanticModel semantic, Model model, bool verified) {
        if (!verified || chosen == null || !model.frameworkNames.Contains(chosen.ContainingAssembly.Identity.Name) ||
            TypeName(chosen.ContainingType) != "Microsoft.AspNetCore.Builder.EndpointRouteBuilderExtensions" ||
            !new[]{"MapGet","MapPost","MapPut","MapDelete","MapPatch","MapHead","MapOptions"}.Contains(chosen.Name) || call.ArgumentList.Arguments.Count != 2) return null;
        var expression=call.ArgumentList.Arguments[1].Expression;
        if (!(expression is IdentifierNameSyntax || expression is MemberAccessExpressionSyntax)) return null;
        var members=semantic.GetMemberGroup(expression);
        if (members.Length != 1 || !(members[0] is IMethodSymbol handler) || !handler.IsStatic || handler.IsGenericMethod || handler.DeclaringSyntaxReferences.Length != 1) return null;
        return Target(handler);
    }
    static object MinimalApiProofs(object record, object handlerTarget, bool sourceSetupBound) {
        if (handlerTarget == null && !sourceSetupBound) return record;
        var enriched = Newtonsoft.Json.Linq.JObject.FromObject(record);
        if (handlerTarget != null) enriched["minimalHandlerTarget"] = Newtonsoft.Json.Linq.JToken.FromObject(handlerTarget);
        if (sourceSetupBound) enriched["sourceMinimalSetupBound"] = true;
        return enriched;
    }
    static bool SourceMinimalSetup(InvocationExpressionSyntax call, IMethodSymbol chosen, Diagnostic[] diagnostics, Model model) {
        var method=chosen?.ReducedFrom ?? chosen;
        if (method == null || !method.IsExtensionMethod || method.IsGenericMethod || method.Parameters.Length != 1 ||
            !SourceGraphAvailable(model) || UncertainActivation(call) ||
            !new[]{"Microsoft.AspNetCore.Builder.WebApplication","Microsoft.AspNetCore.Routing.IEndpointRouteBuilder"}.Contains(TypeName(method.Parameters[0].Type)) ||
            !model.frameworkNames.Contains(method.Parameters[0].Type.ContainingAssembly.Identity.Name)) return false;
        var declaration=method.DeclaringSyntaxReferences.SingleOrDefault()?.GetSyntax() as MethodDeclarationSyntax;
        if (declaration?.Body == null || !ReferencedSourceTree(model.compilation,declaration.SyntaxTree) || declaration.SyntaxTree.GetDiagnostics().Any(d=>d.Severity==DiagnosticSeverity.Error)) return false;
        var header=Microsoft.CodeAnalysis.Text.TextSpan.FromBounds(declaration.SpanStart,declaration.Body.SpanStart);
        return !diagnostics.Any(d=>d.Location.SourceTree==call.SyntaxTree&&d.Location.SourceSpan.IntersectsWith(call.Span) ||
            d.Location.SourceTree==declaration.SyntaxTree&&d.Location.SourceSpan.IntersectsWith(header) ||
            new[]{"CS0101","CS0104","CS0111","CS0433","CS0436","CS0121"}.Contains(d.Id));
    }
    // Identity only: JS must expand the complete source setup body separately.
    static bool SourceServiceSetup(InvocationExpressionSyntax call, IMethodSymbol chosen, Diagnostic[] diagnostics, Model model) {
        var method = chosen?.ReducedFrom ?? chosen;
        if (method == null || !method.IsExtensionMethod || method.IsGenericMethod || method.Parameters.Length != 1 ||
            !SourceGraphAvailable(model) || !model.sourceTargetPackagesAvailable || UncertainActivation(call) ||
            TypeName(method.ReturnType) != "Microsoft.Extensions.DependencyInjection.IServiceCollection" ||
            TypeName(method.Parameters[0].Type) != "Microsoft.Extensions.DependencyInjection.IServiceCollection" ||
            method.Parameters[0].Type.ContainingAssembly.Identity.Name != "Microsoft.Extensions.DependencyInjection.Abstractions") return false;
        var declaration = method.DeclaringSyntaxReferences.SingleOrDefault()?.GetSyntax() as MethodDeclarationSyntax;
        if (declaration?.Body == null || !ReferencedSourceTree(model.compilation, declaration.SyntaxTree) ||
            declaration.SyntaxTree.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error)) return false;
        var header = Microsoft.CodeAnalysis.Text.TextSpan.FromBounds(declaration.SpanStart, declaration.Body.SpanStart);
        return !diagnostics.Any(d => d.Location.SourceTree == call.SyntaxTree && d.Location.SourceSpan.IntersectsWith(call.Span) ||
            d.Location.SourceTree == declaration.SyntaxTree && d.Location.SourceSpan.IntersectsWith(header) ||
            new[] { "CS0101", "CS0104", "CS0111", "CS0433", "CS0436", "CS0121" }.Contains(d.Id));
    }
    // A source declaration can retain its identity when an unrelated package or
    // target pack is absent. This is deliberately distinct from RESOLVED: it
    // does not certify framework calls, overload selection or generic effects.
    static bool UrlVersionAttribute(AttributeSyntax attribute, Model model) {
        // R37 + R39: the package-free 6.4.1 source contract uses these same
        // literal URL-version attributes. Keep all identity/shadowing guards.
        if (!Elements(model,"PackageReference").Any(e => (string)e.Attribute("Include")=="Asp.Versioning.Mvc" &&
            !e.AncestorsAndSelf().Any(a=>a.Attribute("Condition")!=null) && System.Text.RegularExpressions.Regex.IsMatch((string)e.Attribute("Version") ?? e.Elements().FirstOrDefault(c=>c.Name.LocalName=="Version")?.Value ?? "",@"^(?:6\.4\.1|[78]\.\d+\.\d+)$"))) return false;
        var name=attribute.Name.ToString().Replace("global::","");
        if(name.StartsWith("Asp.Versioning."))name=name.Substring("Asp.Versioning.".Length);
        else if(!attribute.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias==null && u.Name.ToString()=="Asp.Versioning"))return false;
        if(name.EndsWith("Attribute"))name=name.Substring(0,name.Length-9);
        if(!new[]{"ApiVersion","MapToApiVersion","ApiVersionNeutral"}.Contains(name) || SourceNameCounts.ContainsKey(name) || SourceNameCounts.ContainsKey(name+"Attribute") ||
            attribute.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias?.Name.Identifier.ValueText==name || u.Alias?.Name.Identifier.ValueText==name+"Attribute" || u.Alias?.Name.Identifier.ValueText=="Asp"))return false;
        if(name=="ApiVersionNeutral")return attribute.ArgumentList==null || attribute.ArgumentList.Arguments.Count==0;
        return attribute.ArgumentList?.Arguments.Count==1 && attribute.ArgumentList.Arguments[0].NameEquals==null && attribute.ArgumentList.Arguments[0].NameColon==null &&
            attribute.ArgumentList.Arguments[0].Expression is LiteralExpressionSyntax literal && (literal.IsKind(SyntaxKind.StringLiteralExpression)||literal.IsKind(SyntaxKind.NumericLiteralExpression)) &&
            System.Text.RegularExpressions.Regex.IsMatch(literal.Token.ValueText,@"^(0|[1-9]\d*)(\.(0|[1-9]\d*))?$");
    }
    static bool UrlVersionHeaderDiagnostic(Diagnostic diagnostic, TypeDeclarationSyntax owner, MethodDeclarationSyntax method, Model model) =>
        new[]{"CS0246","CS0234","CS0616"}.Contains(diagnostic.Id) && owner.AttributeLists.Concat(method.AttributeLists).SelectMany(l=>l.Attributes)
            .Any(a=>a.Span.Contains(diagnostic.Location.SourceSpan) && UrlVersionAttribute(a,model));
    static bool SourceIdentity(IMethodSymbol symbol, Diagnostic[] diagnostics, Model model, Request request, bool allowGenericOwner = false, ParameterSyntax[] actionParameters = null) {
        if (symbol == null || symbol.IsGenericMethod || symbol.IsExtensionMethod || symbol.ContainingType.IsGenericType && !allowGenericOwner ||
            !SourceGraphAvailable(model)) return false;
        var declaration = symbol.DeclaringSyntaxReferences.SingleOrDefault()?.GetSyntax() as MethodDeclarationSyntax;
        var owner = declaration?.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
        if (owner == null || !ReferencedSourceTree(model.compilation,declaration.SyntaxTree) ||
            declaration.SyntaxTree.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia)) ||
            !SourceNameCounts.TryGetValue(owner.Identifier.ValueText, out var count) || count != 1 &&
                !(owner.AttributeLists.SelectMany(l=>l.Attributes).Any(a=>UrlVersionAttribute(a,model)) &&
                    SymbolEqualityComparer.Default.Equals(model.compilation.GetTypeByMetadataName(symbol.ContainingType.ToDisplayString()),symbol.ContainingType)) ||
            symbol.Parameters.Any(p => TypeName(p.Type) == null && !(actionParameters?.Contains(declaration.ParameterList.Parameters[p.Ordinal]) == true)) || declaration.SyntaxTree.GetDiagnostics().Any(d=>d.Severity==DiagnosticSeverity.Error)) return false;
        var ownerHeader = Microsoft.CodeAnalysis.Text.TextSpan.FromBounds(owner.SpanStart, owner.OpenBraceToken.Span.End);
        var header = Microsoft.CodeAnalysis.Text.TextSpan.FromBounds(declaration.SpanStart, declaration.Body?.SpanStart ?? declaration.ExpressionBody?.SpanStart ?? declaration.Span.End);
        if (diagnostics.Any(d => d.Location.SourceTree == declaration.SyntaxTree &&
            (d.Location.SourceSpan.IntersectsWith(header) || d.Location.SourceSpan.IntersectsWith(ownerHeader)) &&
            !LegacyMvcHeaderDiagnostic(d, owner, declaration, model) && !UrlVersionHeaderDiagnostic(d,owner,declaration,model) &&
            !(owner.ParameterList?.Span.Contains(d.Location.SourceSpan)==true && MissingConstructionContract(d,owner,model)))) return false;
        // Duplicate source identities and ambiguous overloads never qualify.
        return !diagnostics.Any(d => new[] { "CS0101", "CS0104", "CS0111", "CS0433", "CS0436", "CS0121" }.Contains(d.Id));
    }
    // R35: expose a bounded action-header candidate, never general method/call
    // identity. The consumer must still prove an active source DI registration.
    static string[] SourceActionServiceParameters(IMethodSymbol symbol, Diagnostic[] diagnostics, Model model, Request request) {
        if (symbol == null || symbol.IsStatic || symbol.DeclaredAccessibility != Accessibility.Public) return null;
        var method = symbol.DeclaringSyntaxReferences.SingleOrDefault()?.GetSyntax() as MethodDeclarationSyntax;
        if (method == null) return null;
        var parameters = new List<ParameterSyntax>();
        var types = new List<string>();
        foreach (var parameter in symbol.Parameters) {
            var attributes = parameter.GetAttributes();
            if (!attributes.Any(a => TypeName(a.AttributeClass) == "Microsoft.AspNetCore.Mvc.FromServicesAttribute")) continue;
            var declaration = parameter.DeclaringSyntaxReferences.SingleOrDefault()?.GetSyntax() as ParameterSyntax;
            if (attributes.Length != 1 || parameter.RefKind != RefKind.None || declaration?.Type is not NameSyntax ||
                declaration.Type.DescendantNodesAndSelf().OfType<GenericNameSyntax>().Any()) return null;
            parameters.Add(declaration);
            // Let Roslyn apply lexical namespace, alias and global-using lookup.
            // This proves only a source type's name, never its missing base API.
            var sourceName = SourceServiceType(parameter.Type, model.compilation);
            if (sourceName == null) return null;
            types.Add(sourceName);
        }
        if (parameters.Count == 0) return null;
        // Only an absent assembly contract on the source parameter's type can
        // be bypassed. Attribute, return/base type and other header errors veto.
        var retained = diagnostics.Where(d => !(new[] { "CS0012", "CS0234", "CS0246", "CS1069" }.Contains(d.Id) && d.Location.SourceTree == method.SyntaxTree &&
            parameters.Any(p => p.Type.Span.Contains(d.Location.SourceSpan)))).ToArray();
        return SourceIdentity(symbol, retained, model, request, actionParameters: parameters.ToArray()) ? types.ToArray() : null;
    }
    static string SourceServiceType(ITypeSymbol type, Compilation compilation) =>
        type is INamedTypeSymbol named && !named.IsGenericType &&
        named.DeclaringSyntaxReferences.Length == 1 &&
        ReferencedSourceTree(compilation, named.DeclaringSyntaxReferences[0].SyntaxTree)
        ? TypeName(named) : null;
    static bool SourceServiceAlias(ISymbol symbol, Compilation compilation) =>
        SourceServiceType(symbol as ITypeSymbol, compilation) != null ||
        symbol is INamespaceSymbol ns && ns.Locations.Any(l => l.IsInSource && ReferencedSourceTree(compilation, l.SourceTree));
    // Missing awaitable contracts may obscure a source call without changing its
    // identity. Only the GetAwaiter diagnostic on the directly awaited call qualifies.
    static bool MissingAwaiter(Diagnostic d, InvocationExpressionSyntax call, Compilation compilation) {
        if (d.Id != "CS1061" || !(call.Parent is AwaitExpressionSyntax) || !call.Parent.Span.Contains(d.Location.SourceSpan) ||
            !d.GetMessage(System.Globalization.CultureInfo.InvariantCulture).Contains("'GetAwaiter'")) return false;
        if (!compilation.SyntaxTrees.Contains(call.SyntaxTree))
            return compilation.References.OfType<CompilationReference>().Any(r=>MissingAwaiter(d,call,r.Compilation));
        var type=compilation.GetSemanticModel(call.SyntaxTree).GetTypeInfo(call).Type;
        // A fully known non-awaitable type is a real program error, not a
        // missing reference. Keep it outside this narrow exception.
        return type?.TypeKind==TypeKind.Error || type is INamedTypeSymbol named &&
            (named.BaseType?.TypeKind==TypeKind.Error || named.TypeArguments.Any(t=>TypeName(t)==null));
    }
    static bool SourceCall(InvocationExpressionSyntax call, IMethodSymbol chosen, SemanticModel semantic, Diagnostic[] diagnostics, Model model, Request request, bool requireBody = true, bool allowDispatch = false) {
        if (!SourceIdentity(chosen, diagnostics, model, request, !requireBody) || chosen.IsStatic || !allowDispatch && (chosen.IsVirtual || chosen.IsOverride) || chosen.IsAbstract ||
            chosen.ContainingType.TypeArguments.Any(t=>t.TypeKind==TypeKind.TypeParameter||TypeName(t)==null) ||
            chosen.ContainingType.GetMembers(chosen.Name).OfType<IMethodSymbol>().Any(m => m.IsGenericMethod || m.Parameters.Any(p => TypeName(p.Type) == null)) ||
            diagnostics.Any(d => d.Location.SourceTree == call.SyntaxTree && d.Location.SourceSpan.IntersectsWith(call.Span) &&
                (requireBody || !MissingAwaiter(d, call, model.compilation)))) return false;
        var declaration = chosen.DeclaringSyntaxReferences.Single().GetSyntax();
        var bodySpan = (declaration as MethodDeclarationSyntax)?.Body?.Span ?? (declaration as MethodDeclarationSyntax)?.ExpressionBody?.Span ?? declaration.Span;
        var bodyErrors=diagnostics.Where(d=>d.Location.SourceTree==declaration.SyntaxTree&&d.Location.SourceSpan.IntersectsWith(bodySpan)).ToArray();
        if (requireBody ? bodyErrors.Length>0 : bodyErrors.Any(d=>!(declaration.DescendantNodes().OfType<InvocationExpressionSyntax>().Any(c=>MissingAwaiter(d,c,model.compilation)) || new[]{"CS1061","CS1929"}.Contains(d.Id)&&declaration.DescendantNodes().OfType<InvocationExpressionSyntax>().Any(c=>c.Span.Contains(d.Location.SourceSpan)) ||
            LegacyFrameworkVersion(model) && new[]{"CS0103","CS0234","CS0246","CS1061","CS1929","CS0012","CS1069"}.Contains(d.Id) && bodySpan.Contains(d.Location.SourceSpan)))) return false;
        if (call.ArgumentList.Arguments.Count != chosen.Parameters.Length) return false;
        return call.ArgumentList.Arguments.Select((a,i) => {
            var parameter = a.NameColon == null ? chosen.Parameters[i] : chosen.Parameters.FirstOrDefault(p => p.Name == a.NameColon.Name.Identifier.ValueText);
            return ArgumentMatchesParameter(a, parameter, chosen, semantic, model);
        }).All(v => v);
    }
    static bool SourceInterfaceCall(InvocationExpressionSyntax call, IMethodSymbol chosen, SemanticModel semantic, Diagnostic[] diagnostics, Model model, Request request) {
        if (chosen?.ContainingType.TypeKind != TypeKind.Interface || !SourceIdentity(chosen, diagnostics, model, request, true) ||
            chosen.ContainingType.TypeArguments.Any(t=>t.TypeKind==TypeKind.TypeParameter || TypeName(t)==null) ||
            chosen.IsStatic || chosen.IsGenericMethod || call.ArgumentList.Arguments.Count != chosen.Parameters.Length ||
            diagnostics.Any(d => d.Location.SourceTree == call.SyntaxTree && d.Location.SourceSpan.IntersectsWith(call.Span))) return false;
        return call.ArgumentList.Arguments.Select((a,i) => {
            var parameter = a.NameColon == null ? chosen.Parameters[i] : chosen.Parameters.FirstOrDefault(p => p.Name == a.NameColon.Name.Identifier.ValueText);
            return ArgumentMatchesParameter(a, parameter, chosen, semantic, model);
        }).All(v => v);
    }
    // Binding a source call does not require certifying its implementation body.
    // Never manufacture a symbol for a missing package: all signature types,
    // overload selection and argument conversions must already be known to Roslyn.
    static bool KnownType(ITypeSymbol type, bool allowParameters = false) =>
        type != null && type.TypeKind != TypeKind.Error && type.TypeKind != TypeKind.Dynamic &&
        (type.TypeKind != TypeKind.TypeParameter || allowParameters) &&
        (!(type is IArrayTypeSymbol array) || KnownType(array.ElementType, allowParameters)) &&
        (!(type is IPointerTypeSymbol pointer) || KnownType(pointer.PointedAtType, allowParameters)) &&
        (!(type is INamedTypeSymbol named) || named.TypeArguments.All(t => KnownType(t, allowParameters)) &&
            (named.ContainingType == null || KnownType(named.ContainingType, allowParameters)));
    // R47: partial package closure is never project-wide semantic availability.
    // Certify only a locally bound symbol whose complete type contract is known.
    static bool PartialType(ITypeSymbol type, HashSet<ITypeSymbol> seen = null) {
        if (!KnownType(type, true)) return false;
        seen ??= new HashSet<ITypeSymbol>(SymbolEqualityComparer.Default);
        // Legal recursive constructed bases can expand forever (A<T> :
        // B<A<List<T>>>). An unbounded contract cannot supply local proof.
        if (seen.Count >= 256) return false;
        if (!seen.Add(type)) return true;
        if (type is IArrayTypeSymbol array) return PartialType(array.ElementType, seen);
        if (type is IPointerTypeSymbol pointer) return PartialType(pointer.PointedAtType, seen);
        if (type is ITypeParameterSymbol parameter && parameter.ConstraintTypes.Any(t => !PartialType(t, seen))) return false;
        if (type is INamedTypeSymbol named &&
            (named.BaseType != null && !PartialType(named.BaseType, seen) ||
             named.Interfaces.Any(t => !PartialType(t, seen)) || named.TypeArguments.Any(t => !PartialType(t, seen)) ||
             named.ContainingType != null && !PartialType(named.ContainingType, seen))) return false;
        // A source receiver also depends on its construction contract. A
        // controller -> repository -> missing DbContext contract is not made
        // complete merely because the selected action takes only an int.
        if (type is INamedTypeSymbol source && source.DeclaringSyntaxReferences.Length > 0 &&
            (source.InstanceConstructors.Any(c => c.Parameters.Any(p => !PartialType(p.Type, seen))) ||
             source.GetMembers().OfType<IFieldSymbol>().Any(f => !f.IsStatic && !PartialType(f.Type, seen)))) return false;
        return type.GetAttributes().All(a => PartialType(a.AttributeClass, seen));
    }
    static bool PartialSymbol(ISymbol symbol) {
        if (symbol == null || symbol.ContainingType != null && !PartialType(symbol.ContainingType) ||
            symbol.GetAttributes().Any(a => !PartialType(a.AttributeClass))) return false;
        if (symbol is IMethodSymbol method) return PartialType(method.ReturnType) && method.GetReturnTypeAttributes().All(a => PartialType(a.AttributeClass)) &&
            method.Parameters.All(p => PartialType(p.Type) && p.GetAttributes().All(a => PartialType(a.AttributeClass))) &&
            method.TypeArguments.All(t => PartialType(t));
        return symbol is ITypeSymbol type && PartialType(type);
    }
    // Diagnostic witness only; never relax PartialType on a missing contract.
    static string[] PartialTypeFailure(ITypeSymbol type, List<string> path = null, HashSet<ITypeSymbol> seen = null) {
        path ??= new List<string>(); seen ??= new HashSet<ITypeSymbol>(SymbolEqualityComparer.Default);
        if (path.Count > 32) return path.Concat(new[] { "DEPTH_LIMIT" }).ToArray();
        var label = type?.ToDisplayString() ?? "NULL_TYPE";
        var next = path.Concat(new[] { label.Length > 256 ? label.Substring(0, 256) : label }).ToList();
        if (!KnownType(type, true)) return next.ToArray();
        if (!seen.Add(type)) return null;
        var related = new List<(string, ITypeSymbol)>();
        if (type is IArrayTypeSymbol array) related.Add(("element", array.ElementType));
        if (type is INamedTypeSymbol named) {
            if (named.BaseType != null) related.Add(("base", named.BaseType));
            if (named.ContainingType != null) related.Add(("owner", named.ContainingType));
            related.AddRange(named.Interfaces.Select(t => ("interface", (ITypeSymbol)t)));
            related.AddRange(named.TypeArguments.Select(t => ("argument", t)));
            if (named.DeclaringSyntaxReferences.Length > 0) {
                related.AddRange(named.InstanceConstructors.SelectMany(c => c.Parameters).Select(p => ("constructor:" + p.Name, p.Type)));
                related.AddRange(named.GetMembers().OfType<IFieldSymbol>().Where(f => !f.IsStatic).Select(f => ("field:" + f.Name, f.Type)));
            }
        }
        foreach (var (edge, target) in related) {
            var error = PartialTypeFailure(target, next.Concat(new[] { edge }).ToList(), seen);
            if (error != null) return error;
        }
        return null;
    }
    static bool FrameworkMissingFactoryScope(InvocationExpressionSyntax call, SemanticModel semantic, SymbolInfo info, Model model, Request request) {
        if (!(call.Expression is MemberAccessExpressionSyntax member) || member.Name.Identifier.ValueText != "AddSingleton" ||
            !model.frameworkNames.Contains("Microsoft.Extensions.DependencyInjection.Abstractions") ||
            TypeName(semantic.GetTypeInfo(member.Expression).Type) != "Microsoft.Extensions.DependencyInjection.IServiceCollection") return false;
        var imports = call.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>()
            .Concat(model.compilation.SyntaxTrees.SelectMany(t => t.GetRoot().ChildNodes().OfType<UsingDirectiveSyntax>()).Where(u => u.GlobalKeyword.IsKind(SyntaxKind.GlobalKeyword)));
        foreach (var import in imports) {
            if (import.Name == null) return false;
            var imported = model.compilation.GetSemanticModel(import.SyntaxTree).GetSymbolInfo(import.Name);
            if (imported.CandidateSymbols.Length > 0) return false;
            if (imported.Symbol is INamespaceSymbol || imported.Symbol is ITypeSymbol type && KnownType(type, true)) continue;
            if (import.Alias != null || import.StaticKeyword.IsKind(SyntaxKind.StaticKeyword) ||
                !(request.diFactoryImportNamespaces ?? Array.Empty<string>()).Contains(import.Name.ToString())) return false;
        }
        IEnumerable<ISymbol> pool = info.Symbol == null ? info.CandidateSymbols.AsEnumerable() : new[] { info.Symbol };
        var candidates = pool.OfType<IMethodSymbol>().ToArray();
        if (!candidates.Any(m => m.Arity == 1) || candidates.Any(m => m.Name != "AddSingleton" ||
            m.ContainingAssembly.Identity.Name != "Microsoft.Extensions.DependencyInjection.Abstractions" ||
            TypeName(m.ContainingType) != "Microsoft.Extensions.DependencyInjection.ServiceCollectionServiceExtensions")) return false;
        var creations = call.ArgumentList.DescendantNodes().OfType<ObjectCreationExpressionSyntax>().ToArray();
        return creations.Length == 1 && semantic.GetTypeInfo(creations[0]).Type?.TypeKind == TypeKind.Error;
    }
    static readonly List<Newtonsoft.Json.Linq.JObject> PartialRejections = new List<Newtonsoft.Json.Linq.JObject>();
    static readonly Dictionary<Compilation, Diagnostic[]> PartialDiagnostics = new Dictionary<Compilation, Diagnostic[]>();
    static Microsoft.CodeAnalysis.Text.TextSpan PartialHeader(TypeDeclarationSyntax declaration) =>
        Microsoft.CodeAnalysis.Text.TextSpan.FromBounds(declaration.SpanStart,
            declaration.OpenBraceToken.IsKind(SyntaxKind.OpenBraceToken) ? declaration.OpenBraceToken.Span.End : declaration.Span.End);
    static Compilation SourceCompilation(Compilation compilation, SyntaxTree tree, HashSet<Compilation> seen = null) {
        seen ??= new HashSet<Compilation>();
        if (!seen.Add(compilation)) return null;
        if (compilation.SyntaxTrees.Contains(tree)) return compilation;
        foreach (var reference in compilation.References.OfType<CompilationReference>()) {
            var owner = SourceCompilation(reference.Compilation, tree, seen);
            if (owner != null) return owner;
        }
        return null;
    }
    // A ProjectReference's unrelated diagnostics do not invalidate its source
    // base. Its own declaration header must still be free of errors.
    static string PartialDeclarationError(ITypeSymbol type, Compilation compilation, HashSet<ITypeSymbol> seen = null) {
        if (type == null) return null;
        seen ??= new HashSet<ITypeSymbol>(SymbolEqualityComparer.Default);
        if (!seen.Add(type)) return null;
        if (seen.Count > 256) return "SYMBOL_CHAIN_ERROR";
        foreach (var syntax in type.DeclaringSyntaxReferences) {
            if (!(syntax.GetSyntax() is TypeDeclarationSyntax declaration)) continue;
            var owner = SourceCompilation(compilation, declaration.SyntaxTree);
            if (owner == null) return "PROJECT_REFERENCE_PARTIAL";
            if (!PartialDiagnostics.TryGetValue(owner, out var errors)) {
                errors = owner.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).ToArray();
                PartialDiagnostics[owner] = errors;
            }
            var header = PartialHeader(declaration);
            var local = errors.Where(d => d.Location.SourceTree == declaration.SyntaxTree && d.Location.SourceSpan.IntersectsWith(header)).ToArray();
            if (local.Length > 0) return local.Any(d => d.Id == "CS0012") ? "CS0012_IN_CHAIN" : "OWNER_DECLARATION_ERROR";
            if (!PartialImportsSafe(declaration, header, owner)) return "CANDIDATE_SET_AFFECTED";
        }
        if (type is INamedTypeSymbol named) {
            foreach (var related in new[] { named.BaseType, named.ContainingType }.Concat(named.Interfaces).Concat(named.TypeArguments)) {
                var error = PartialDeclarationError(related, compilation, seen);
                if (error != null) return error;
            }
        }
        return null;
    }
    // Missing namespace candidates are bounded only by the versioned existing
    // EF/Refit recipes. No prefix matching, alias/static import, or invented shim.
    static bool PartialImportsSafe(SyntaxNode node, Microsoft.CodeAnalysis.Text.TextSpan span, Compilation compilation, ISymbol bound = null) {
        var imports = node.SyntaxTree.GetRoot().ChildNodes().OfType<UsingDirectiveSyntax>()
            .Concat(node.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(n => n.Usings))
            .Concat(compilation.SyntaxTrees.SelectMany(t => t.GetRoot().ChildNodes().OfType<UsingDirectiveSyntax>()).Where(u => u.GlobalKeyword.IsKind(SyntaxKind.GlobalKeyword)));
        var names = node.DescendantNodesAndSelf().OfType<SimpleNameSyntax>().Where(n => span.Contains(n.Span)).Select(n => n.Identifier.ValueText)
            .Concat(node.Ancestors().OfType<TypeDeclarationSyntax>().SelectMany(t => t.DescendantNodes().OfType<SimpleNameSyntax>().Where(n => PartialHeader(t).Contains(n.Span)).Select(n => n.Identifier.ValueText)))
            .ToHashSet(StringComparer.Ordinal);
        var seen = new HashSet<ITypeSymbol>(SymbolEqualityComparer.Default);
        void ContractNames(ITypeSymbol type) {
            if (type == null || !seen.Add(type) || seen.Count > 256) return;
            names.Add(type.Name);
            if (type is IArrayTypeSymbol array) ContractNames(array.ElementType);
            if (type is INamedTypeSymbol named) {
                ContractNames(named.BaseType); ContractNames(named.ContainingType);
                foreach (var related in named.TypeArguments.Concat(named.Interfaces)) ContractNames(related);
                if (named.DeclaringSyntaxReferences.Length > 0) {
                    foreach (var parameter in named.InstanceConstructors.SelectMany(c => c.Parameters)) ContractNames(parameter.Type);
                    foreach (var field in named.GetMembers().OfType<IFieldSymbol>().Where(f => !f.IsStatic)) ContractNames(field.Type);
                }
            }
        }
        ContractNames(bound as ITypeSymbol ?? bound?.ContainingType);
        if (bound is IMethodSymbol method) {
            names.Add(method.Name); ContractNames(method.ReturnType);
            foreach (var parameter in method.Parameters) ContractNames(parameter.Type);
        }
        if (node is InvocationExpressionSyntax call) {
            var semantic = compilation.GetSemanticModel(node.SyntaxTree);
            foreach (var argument in call.ArgumentList.Arguments) {
                var info = semantic.GetTypeInfo(argument.Expression); ContractNames(info.Type); ContractNames(info.ConvertedType);
            }
            if (call.Expression is MemberAccessExpressionSyntax access) ContractNames(semantic.GetTypeInfo(access.Expression).Type);
        }
        if (seen.Count > 256) return false;
        foreach (var import in imports) {
            if (import.Name == null) return false;
            var info = compilation.GetSemanticModel(import.SyntaxTree).GetSymbolInfo(import.Name);
            if (info.CandidateSymbols.Length != 0) return false;
            var symbol = info.Symbol;
            if (symbol is INamespaceSymbol || symbol is ITypeSymbol type && KnownType(type, true)) continue;
            if (import.Alias != null || import.StaticKeyword.IsKind(SyntaxKind.StaticKeyword) ||
                PartialImportInventory?.version != "trace-known-api/1" || PartialImportInventory.namespaces == null ||
                !PartialImportInventory.namespaces.TryGetValue(import.Name.ToString().Replace("global::", ""), out var candidates) ||
                node is InvocationExpressionSyntax && !(PartialImportInventory.invocationNamespaces ?? Array.Empty<string>()).Contains(import.Name.ToString().Replace("global::", "")) ||
                candidates == null || candidates.Any(n => names.Contains(n) || n.EndsWith("Attribute", StringComparison.Ordinal) && names.Contains(n.Substring(0, n.Length - 9)))) return false;
        }
        return true;
    }
    static bool PartialLocal(SyntaxNode node, ISymbol symbol, SemanticModel semantic, Diagnostic[] diagnostics, Model model) {
        if (model.state != "PACKAGE_REFERENCES_PARTIAL" && !model.packageSubstituted) return false;
        bool Reject(string reason) {
            var rejection = Newtonsoft.Json.Linq.JObject.FromObject(new { project = model.project.path, file = node.SyntaxTree.FilePath, column = node.SpanStart,
                line = Line(node), character = Column(node), nodeKind = node.Kind().ToString(),
                reason = "PACKAGE_PARTIAL_REJECTED_" + reason });
            if (reason == "SYMBOL_CHAIN_ERROR" || reason == "BASE_TYPE_ERROR" || reason == "OWNER_DECLARATION_ERROR") {
                var failure = PartialTypeFailure(symbol as ITypeSymbol ?? symbol?.ContainingType);
                if (failure != null) rejection["typeChain"] = Newtonsoft.Json.Linq.JArray.FromObject(failure);
            }
            PartialRejections.Add(rejection);
            return false;
        }
        // Route/method identity depends on its declaration, attributes and type
        // contract. Executable body calls have their own independent evidence.
        var bindingSpan = node is TypeDeclarationSyntax typeNode ? PartialHeader(typeNode) : node is MethodDeclarationSyntax methodNode ?
            Microsoft.CodeAnalysis.Text.TextSpan.FromBounds(node.SpanStart, methodNode.Body?.SpanStart ?? methodNode.ExpressionBody?.SpanStart ?? node.Span.End) : node.Span;
        var localErrors = diagnostics.Where(d => d.Location.SourceTree == node.SyntaxTree && d.Location.SourceSpan.IntersectsWith(bindingSpan)).ToArray();
        if (localErrors.Any(d => d.Id == "CS0012")) return Reject("CS0012_IN_CHAIN");
        if (!PartialSymbol(symbol)) {
            var ownerType = symbol as INamedTypeSymbol ?? symbol?.ContainingType;
            var seenBases = new HashSet<ITypeSymbol>(SymbolEqualityComparer.Default);
            for (var current = ownerType; current != null && seenBases.Add(current); current = current.BaseType)
                if (current.TypeKind == TypeKind.Error) return Reject("BASE_TYPE_ERROR");
            return Reject(symbol == null ? "SYMBOL_UNRESOLVED" : "SYMBOL_CHAIN_ERROR");
        }
        if (localErrors.Length > 0) return Reject("NODE_DIAGNOSTIC");
        var contractTypes = symbol is IMethodSymbol boundMethod ?
            new[] { boundMethod.ContainingType, boundMethod.ReturnType }.Concat(boundMethod.Parameters.Select(p => p.Type)) : new[] { symbol as ITypeSymbol };
        foreach (var contractType in contractTypes) {
            var error = PartialDeclarationError(contractType, model.compilation);
            if (error != null) return Reject(error);
        }
        // Missing imports can hide extension methods/overloads even when Roslyn
        // selected one of the remaining source methods. Include global imports.
        if (!PartialImportsSafe(node, bindingSpan, model.compilation, symbol)) return Reject("CANDIDATE_SET_AFFECTED");
        foreach (var owner in node.Ancestors().OfType<TypeDeclarationSyntax>()) {
            if (!PartialType(semantic.GetDeclaredSymbol(owner)) ||
                diagnostics.Any(d => d.Location.SourceTree == node.SyntaxTree &&
                    PartialHeader(owner).IntersectsWith(d.Location.SourceSpan))) return Reject("OWNER_DECLARATION_ERROR");
        }
        if (node is InvocationExpressionSyntax call) {
            var info = semantic.GetSymbolInfo(call);
            if (info.CandidateSymbols.Length != 0 || info.Symbol == null ||
                call.Expression is MemberAccessExpressionSyntax member && !PartialType(semantic.GetTypeInfo(member.Expression).Type) ||
                call.ArgumentList.Arguments.Any(a => !PartialType(semantic.GetTypeInfo(a.Expression).Type ?? semantic.GetTypeInfo(a.Expression).ConvertedType))) return Reject("CANDIDATE_SET_AFFECTED");
        }
        return true;
    }
    // R43: missing package contracts in a different constructor slot cannot
    // invalidate a source field's assignment. Only these imported contracts
    // qualify; syntax, conversions and executable constructor errors remain.
    static bool MissingConstructionContract(Diagnostic d, TypeDeclarationSyntax owner, Model model) {
        if (!model.sourceTargetPackagesAvailable || !new[] { "CS0246", "CS0234" }.Contains(d.Id)) return false;
        var types = owner.Members.OfType<FieldDeclarationSyntax>().Select(f => f.Declaration.Type)
            .Concat(owner.Members.OfType<ConstructorDeclarationSyntax>().SelectMany(c => c.ParameterList.Parameters).Select(p => p.Type))
            .Concat(owner.ParameterList?.Parameters.Select(p=>p.Type) ?? Enumerable.Empty<TypeSyntax>());
        var contracts = new Dictionary<string,string> { ["IMapper"]="AutoMapper", ["IConfigurationProvider"]="AutoMapper", ["IMediator"]="MediatR", ["ISender"]="MediatR" };
        return types.Where(t=>t!=null && t.Span.Contains(d.Location.SourceSpan)).Any(t=> {
            var name=t is GenericNameSyntax g ? g.Identifier.ValueText : t.ToString();
            return contracts.TryGetValue(name,out var ns) && !SourceNameCounts.ContainsKey(name) && Imported(owner,ns) &&
                model.sourcePackages.Any(p=>p==ns||p.StartsWith(ns+".",StringComparison.Ordinal));
        });
    }
    static bool Imported(SyntaxNode node,string ns) => node.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias==null && u.Name.ToString()==ns);
    static bool SourceTargetCall(InvocationExpressionSyntax call, IMethodSymbol chosen, SemanticModel semantic, Diagnostic[] diagnostics, Model model, Request request) {
        if (!SourceIdentity(chosen, diagnostics, model, request, true) || !model.sourceTargetPackagesAvailable || chosen.IsStatic || chosen.IsGenericMethod || chosen.IsExtensionMethod ||
            chosen.ContainingType.TypeKind != TypeKind.Interface && (chosen.IsVirtual || chosen.IsOverride || chosen.IsAbstract) ||
            !KnownType(chosen.ContainingType) || !KnownType(chosen.ReturnType) || chosen.Parameters.Any(p => !KnownType(p.Type)) ||
            diagnostics.Any(d => d.Location.SourceTree == call.SyntaxTree && d.Location.SourceSpan.IntersectsWith(call.Span)) ||
            call.ArgumentList.Arguments.Count != chosen.Parameters.Length) return false;
        return call.ArgumentList.Arguments.Select((a, i) => ArgumentMatchesParameter(a,
            a.NameColon == null ? chosen.Parameters[i] : chosen.Parameters.FirstOrDefault(p => p.Name == a.NameColon.Name.Identifier.ValueText),
            chosen, semantic, model)).All(v => v);
    }
    static object[] ImplementedInterfaces(IMethodSymbol method) => method == null ? Array.Empty<object>() :
        method.ContainingType.AllInterfaces.SelectMany(i => i.GetMembers().OfType<IMethodSymbol>())
            .Where(m => SymbolEqualityComparer.Default.Equals(method.ContainingType.FindImplementationForInterfaceMember(m), method))
            .Select(m => Target(m)).ToArray();
    static bool SlugConvention(ObjectCreationExpressionSyntax creation, SemanticModel semantic, Model model, bool projectSafe) {
        if (!projectSafe || TypeName(semantic.GetTypeInfo(creation).Type)!="Microsoft.AspNetCore.Mvc.ApplicationModels.RouteTokenTransformerConvention" ||
            creation.ArgumentList?.Arguments.Count!=1 || !(creation.ArgumentList.Arguments[0].Expression is ObjectCreationExpressionSyntax transformer) ||
            transformer.ArgumentList?.Arguments.Count!=0 || transformer.Initializer!=null || creation.Initializer!=null ||
            !(creation.Parent is ArgumentSyntax) || !(creation.Parent.Parent?.Parent is InvocationExpressionSyntax add) ||
            !(add.Expression is MemberAccessExpressionSyntax access) || access.Name.Identifier.ValueText!="Add" ||
            !(access.Expression is MemberAccessExpressionSyntax conventions) || conventions.Name.Identifier.ValueText!="Conventions" ||
            !(conventions.Expression is IdentifierNameSyntax options))return false;
        var lambda=add.Ancestors().OfType<SimpleLambdaExpressionSyntax>().FirstOrDefault();
        if(lambda==null || lambda.Parameter.Identifier.ValueText!=options.Identifier.ValueText ||
            !(lambda.Body==add || lambda.Body is BlockSyntax block && block.Statements.Count==1 && block.Statements[0] is ExpressionStatementSyntax es && es.Expression==add) ||
            !(lambda.Parent is ArgumentSyntax) || !(lambda.Parent.Parent?.Parent is InvocationExpressionSyntax mvc) ||
            (UncertainActivation(mvc) || mvc.Ancestors().Any(n=>n is MethodDeclarationSyntax)))return false;
        var registration=semantic.GetSymbolInfo(mvc).Symbol as IMethodSymbol;
        var conventionType=semantic.GetTypeInfo(creation).Type;
        if(registration==null || !new[]{"AddControllers","AddControllersWithViews","AddMvc"}.Contains(registration.Name) ||
            registration.DeclaringSyntaxReferences.Length!=0 || conventionType.DeclaringSyntaxReferences.Length!=0 ||
            !model.frameworkNames.Contains(registration.ContainingAssembly.Identity.Name) ||
            !model.frameworkNames.Contains(conventionType.ContainingAssembly.Identity.Name))return false;
        // Other convention writes make ordering and replacement uncertain.
        if(model.compilation.SyntaxTrees.Sum(t=>t.GetRoot().DescendantNodes().OfType<MemberAccessExpressionSyntax>().Count(m=>m.Name.Identifier.ValueText=="Conventions"))!=1)return false;
        var symbol=semantic.GetTypeInfo(transformer).Type as INamedTypeSymbol;
        var declaration=symbol?.DeclaringSyntaxReferences.Length==1 ? symbol.DeclaringSyntaxReferences[0].GetSyntax() as ClassDeclarationSyntax : null;
        if(declaration==null || symbol.BaseType?.SpecialType!=SpecialType.System_Object || declaration.Members.Count!=1 || !(declaration.Members[0] is MethodDeclarationSyntax method) ||
            method.Identifier.ValueText!="TransformOutbound" || method.ParameterList.Parameters.Count!=1 ||
            !symbol.AllInterfaces.Any(i=>TypeName(i)=="Microsoft.AspNetCore.Routing.IOutboundParameterTransformer" && model.frameworkNames.Contains(i.ContainingAssembly.Identity.Name)))return false;
        var value=method.ParameterList.Parameters[0].Identifier.ValueText;
        ExpressionSyntax result=method.ExpressionBody?.Expression;
        if(method.Body is BlockSyntax body) {
            if(body.Statements.Count==1 && body.Statements[0] is ReturnStatementSyntax only)result=only.Expression;
            else if(body.Statements.Count==2 && body.Statements[0] is IfStatementSyntax guard && guard.Else==null &&
                guard.Condition is BinaryExpressionSyntax condition && condition.IsKind(SyntaxKind.EqualsExpression) && condition.Left.ToString()==value && condition.Right.IsKind(SyntaxKind.NullLiteralExpression) &&
                (guard.Statement is ReturnStatementSyntax r && r.Expression?.IsKind(SyntaxKind.NullLiteralExpression)==true ||
                 guard.Statement is BlockSyntax gb && gb.Statements.Count==1 && gb.Statements[0] is ReturnStatementSyntax gr && gr.Expression?.IsKind(SyntaxKind.NullLiteralExpression)==true) &&
                body.Statements[1] is ReturnStatementSyntax last)result=last.Expression;
            else return false;
        }
        if(!(result is InvocationExpressionSyntax lower) || lower.ArgumentList.Arguments.Count!=0 ||
            !(lower.Expression is MemberAccessExpressionSyntax lowerAccess) || lowerAccess.Name.Identifier.ValueText!="ToLowerInvariant" ||
            !(lowerAccess.Expression is InvocationExpressionSyntax replace) || replace.ArgumentList.Arguments.Count!=3 ||
            !(replace.ArgumentList.Arguments[0].Expression is InvocationExpressionSyntax toString) || toString.Expression.ToString()!=value+".ToString" || toString.ArgumentList.Arguments.Count!=0 ||
            !(replace.ArgumentList.Arguments[1].Expression is LiteralExpressionSyntax pattern) || pattern.Token.ValueText!="([a-z])([A-Z])" ||
            !(replace.ArgumentList.Arguments[2].Expression is LiteralExpressionSyntax replacement) || replacement.Token.ValueText!="$1-$2")return false;
        var sourceSemantic=model.compilation.GetSemanticModel(declaration.SyntaxTree);
        var regex=sourceSemantic.GetSymbolInfo(replace).Symbol as IMethodSymbol;
        var casing=sourceSemantic.GetSymbolInfo(lower).Symbol as IMethodSymbol;
        return regex?.Name=="Replace" && regex.DeclaringSyntaxReferences.Length==0 && TypeName(regex.ContainingType)=="System.Text.RegularExpressions.Regex" && model.frameworkNames.Contains(regex.ContainingAssembly.Identity.Name) &&
            casing?.Name=="ToLowerInvariant" && TypeName(casing.ContainingType)=="string" && model.frameworkNames.Contains(casing.ContainingAssembly.Identity.Name);
    }
    static void Main() {
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        var request = JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());
        PartialImportInventory = request.partialImportInventory;
        SourceNameCounts = request.sources.SelectMany(s => CSharpSyntaxTree.ParseText(s.text).GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>())
            .GroupBy(t=>t.Identifier.ValueText).ToDictionary(g=>g.Key,g=>g.Count());
        var models = request.projects.Select(p => new Model { project = p }).ToArray();
        var common = request.references.Select(p => MetadataReference.CreateFromImage(File.ReadAllBytes(p), filePath: Path.GetFileName(p))).ToArray();
        var aspnet = request.aspNetReferences.Select(p => MetadataReference.CreateFromImage(File.ReadAllBytes(p), filePath: Path.GetFileName(p))).ToArray();
        var binaryReferences = new List<(Binary binary, PortableExecutableReference reference, string name)>();
        var invalidProjects = new HashSet<string>();
        foreach (var binary in request.binaries) {
            try {
                var reference = MetadataReference.CreateFromImage(Convert.FromBase64String(binary.image), filePath: binary.file);
                var identity = CSharpCompilation.Create("BinaryIdentity", references: new[] { reference }).GetAssemblyOrModuleSymbol(reference) as IAssemblySymbol;
                if (identity == null) throw new BadImageFormatException();
                binaryReferences.Add((binary, reference, identity.Identity.Name));
            }
            catch (Exception e) when (e is BadImageFormatException || e is ArgumentException || e is FormatException) {
                foreach (var project in binary.projects) invalidProjects.Add(project);
            }
        }
        void Evaluate(Model model, string targetFramework) {
            model.targetFramework = targetFramework;
            model.xml = ConfidenceTargetFrameworks.Evaluate(model.rawXml, targetFramework, out var supported);
            model.state = supported ? "AVAILABLE" : "PROJECT_EVALUATION_UNSUPPORTED";
        }
        var variants = new Dictionary<(string path, string framework), Model>();
        foreach (var model in models) {
            try {
                model.rawXml = XDocument.Parse(model.project.text);
                Evaluate(model, ConfidenceTargetFrameworks.Select(model.rawXml));
                variants[(model.project.path, model.targetFramework ?? "")] = model;
            }
            catch { model.state = "PROJECT_INVALID"; }
        }
        Model ForConsumer(Model model, string framework) {
            if (model?.rawXml == null || ConfidenceTargetFrameworks.Value(model.rawXml, "TargetFrameworks") == null) return model;
            var selected = ConfidenceTargetFrameworks.Select(model.rawXml, framework);
            var key = (model.project.path, selected ?? "");
            if (!variants.TryGetValue(key, out var variant)) {
                variant = new Model { project = model.project, rawXml = model.rawXml };
                Evaluate(variant, selected);
                variants[key] = variant;
            }
            return variant;
        }
        object[] ReferenceEvidence(Model model, HashSet<Model> seen = null) {
            seen ??= new HashSet<Model>();
            if (!seen.Add(model)) return Array.Empty<object>();
            return model.projectReferences.Select(m => (object)new {
                file = m.project.path, targetFramework = m.targetFramework, status = m.state,
                evaluatedXml = new[] { "AVAILABLE", "TARGET_FRAMEWORK_UNAVAILABLE", "TARGET_FRAMEWORK_SUBSTITUTED", "PACKAGE_REFERENCES_PARTIAL" }.Contains(m.state) ? m.xml.ToString() : null,
                projectReferences = ReferenceEvidence(m, new HashSet<Model>(seen))
            }).ToArray();
        }
        CSharpCompilation Build(Model model) {
            try {
            if (model.compilation != null) return model.compilation;
            if (model.building || model.xml == null) { model.state = "PROJECT_UNAVAILABLE"; return null; }
            model.building = true;
            // Unevaluated MSBuild can select different sources/dependencies. Fall
            // back explicitly rather than claiming an evaluated project universe.
            var referenceSet = (request.referenceSets ?? Array.Empty<ReferenceSet>()).FirstOrDefault(r=>r.framework==Value(model,"TargetFramework"));
            if (referenceSet == null && Value(model, "TargetFramework") != request.framework && model.state == "AVAILABLE")
                model.state = SubstitutableFramework(model, request) ? "TARGET_FRAMEWORK_SUBSTITUTED" : "TARGET_FRAMEWORK_UNAVAILABLE";
            model.frameworkSubstituted = model.state == "TARGET_FRAMEWORK_SUBSTITUTED";
            model.packageSubstituted = binaryReferences.Any(b => b.binary.projects.Contains(model.project.path) && b.binary.evidence == "PACKAGE_VERSION_SUBSTITUTED" && b.binary.substitutions != null);
            var folder = Folder(model.project.path);
            if (invalidProjects.Contains(model.project.path)) model.state = "REFERENCE_INVALID";
            if (request.configurationFiles.Any(f => folder.StartsWith(Folder(f), StringComparison.Ordinal))) model.state = "PROJECT_EVALUATION_UNSUPPORTED";
            var constants = Value(model, "DefineConstants") ?? "";
            if (constants.Contains('$')) model.state = "PROJECT_EVALUATION_UNSUPPORTED";
            var symbols = constants.Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries).Where(s => !s.Contains('$')).Select(s => s.Trim()).ToArray();
            var parse = new CSharpParseOptions(LanguageVersion.Latest, preprocessorSymbols: symbols);
            var trees = request.sources.Where(s => s.path.StartsWith(folder, StringComparison.Ordinal) &&
                models.Where(m => m != model && Folder(m.project.path).Length > folder.Length).All(m => !s.path.StartsWith(Folder(m.project.path), StringComparison.Ordinal)))
                .Select(s => CSharpSyntaxTree.ParseText(s.text, parse, s.path)).ToList();
            if (Value(model, "ImplicitUsings") == "enable") {
                var names = new List<string> { "System", "System.Collections.Generic", "System.IO", "System.Linq", "System.Net.Http", "System.Threading", "System.Threading.Tasks" };
                if ((string)model.xml.Root.Attribute("Sdk") == "Microsoft.NET.Sdk.Web") names.AddRange(new[] { "Microsoft.AspNetCore.Builder", "Microsoft.AspNetCore.Hosting", "Microsoft.AspNetCore.Http", "Microsoft.AspNetCore.Routing", "Microsoft.Extensions.Configuration", "Microsoft.Extensions.DependencyInjection", "Microsoft.Extensions.Hosting", "Microsoft.Extensions.Logging" });
                trees.Add(CSharpSyntaxTree.ParseText(string.Join("\n", names.Select(n => "global using " + n + ";")), parse, "__implicit__.cs"));
            }
            // The syntax catalog has no per-target compiler-symbol projection.
            // Never certify a target-dependent base/signature from its default
            // preprocessor branch, even if Roslyn can compile that branch.
            if (ConfidenceTargetFrameworks.Value(model.rawXml, "TargetFrameworks") != null &&
                trees.Any(t => t.GetRoot().DescendantTrivia(descendIntoTrivia: true).Any(d => d.IsKind(SyntaxKind.IfDirectiveTrivia))))
                model.state = "PROJECT_EVALUATION_UNSUPPORTED";
            var useDefaultReferences=referenceSet==null||referenceSet.framework==request.framework&&referenceSet.source!="TARGET_FRAMEWORK_REFERENCE_PACK";
            var references = useDefaultReferences ? new List<MetadataReference>(common) : referenceSet.references.Select(p=>(MetadataReference)MetadataReference.CreateFromImage(File.ReadAllBytes(p),filePath:Path.GetFileName(p))).ToList();
            if ((string)model.xml.Root.Attribute("Sdk") == "Microsoft.NET.Sdk.Web" || Elements(model, "FrameworkReference").Any(e => (string)e.Attribute("Include") == "Microsoft.AspNetCore.App")) {
                if(useDefaultReferences)references.AddRange(aspnet);
                else references.AddRange(referenceSet.aspNetReferences.Select(p=>(MetadataReference)MetadataReference.CreateFromImage(File.ReadAllBytes(p),filePath:Path.GetFileName(p))));
            }
            var frameworkModel=CSharpCompilation.Create("FrameworkIdentities",references:references);
            model.frameworkNames = references.Select(r => (frameworkModel.GetAssemblyOrModuleSymbol(r) as IAssemblySymbol)?.Identity.Name).Where(n => n != null).ToHashSet();
            var namesSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var sourceNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var ambiguousNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            // Missing framework packs in a fully present source project graph
            // do not erase Roslyn's source symbol identities. This never makes
            // framework calls or project-wide semantics RESOLVED.
            model.sourceBindingsAvailable = new[] { "AVAILABLE", "TARGET_FRAMEWORK_UNAVAILABLE", "TARGET_FRAMEWORK_SUBSTITUTED", "PACKAGE_REFERENCES_PARTIAL" }.Contains(model.state);
            // An unknown absent package is an unbounded dependency universe.
            // Preserve its existing cap, including through project references.
            model.sourcePackages = Elements(model,"PackageReference").Select(e=>((string)e.Attribute("Include")??"").Trim()).ToHashSet();
            model.sourceTargetPackagesAvailable = model.sourcePackages.All(p =>
                p.Length > 0 && (binaryReferences.Any(b => b.binary.projects.Contains(model.project.path) && string.Equals(b.name, p, StringComparison.OrdinalIgnoreCase)) ||
                KnownSourcePackages.Any(k => string.Equals(p, k, StringComparison.OrdinalIgnoreCase) || p.StartsWith(k + ".", StringComparison.OrdinalIgnoreCase))));
            // A package with no supplied compile asset contributes no assembly.
            // Keep framework and source compilations; never synthesize a package.
            if (!request.disablePartialBindings && System.Text.RegularExpressions.Regex.IsMatch(model.targetFramework ?? "", @"^net[5-8]\.0(?:-windows(?:\d+(?:\.\d+)*)?)?$") &&
                new[] { "AVAILABLE", "TARGET_FRAMEWORK_SUBSTITUTED" }.Contains(model.state) &&
                (request.missingPackageProjects != null ? request.missingPackageProjects.Contains(model.project.path) : Elements(model, "PackageReference").Any(e => {
                    var id = ((string)e.Attribute("Include") ?? "").Trim();
                    return !binaryReferences.Any(b => b.binary.projects.Contains(model.project.path) &&
                        (string.Equals(b.name, id, StringComparison.OrdinalIgnoreCase) ||
                         b.binary.file.StartsWith("NUGET: " + id + "/", StringComparison.OrdinalIgnoreCase)));
                }))) model.state = "PACKAGE_REFERENCES_PARTIAL";
            var disableTransitive = Value(model, "DisableTransitiveProjectReferences");
            model.disableTransitiveReferences = string.Equals(disableTransitive, "true", StringComparison.OrdinalIgnoreCase);
            model.transitiveMetadataKnown = disableTransitive == null || new[] { "true", "false" }.Contains(disableTransitive.ToLowerInvariant());
            foreach (var dependency in Elements(model, "ProjectReference")) {
                var path = Norm(folder + (string)dependency.Attribute("Include"));
                var target = ForConsumer(models.FirstOrDefault(m => m.project.path == path), model.targetFramework);
                if (target != null) {
                    model.projectReferences.Add(target);
                    string Metadata(string key) => ((string)dependency.Attribute(key) ?? dependency.Elements().LastOrDefault(e => e.Name.LocalName == key)?.Value)?.Trim();
                    var privateAssets = (Metadata("PrivateAssets") ?? "none").Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries).Select(s => s.Trim().ToLowerInvariant()).ToArray();
                    var outputAssembly = Metadata("ReferenceOutputAssembly");
                    var aliases = Metadata("Aliases");
                    model.transitiveMetadataKnown &= privateAssets.All(p => new[] { "none", "all", "compile", "runtime", "native", "contentfiles", "analyzers", "build", "buildmultitargeting", "buildtransitive" }.Contains(p)) &&
                        (outputAssembly == null || new[] { "true", "false" }.Contains(outputAssembly.ToLowerInvariant())) &&
                        (aliases == null || aliases == "global");
                    if (!string.Equals(outputAssembly, "false", StringComparison.OrdinalIgnoreCase)) {
                        model.transitiveRoots.Add(target);
                        if (!privateAssets.Any(p => p == "all" || p == "compile")) model.publicProjectReferences.Add(target);
                    }
                }
                var compilation = target == null ? null : Build(target);
                if (compilation == null) {
                    model.sourceTargetPackagesAvailable = false;
                    model.sourceBindingsAvailable = false;
                    var name = Path.GetFileNameWithoutExtension(path);
                    if (target != null || !binaryReferences.Any(b => b.binary.projects.Contains(model.project.path) &&
                        b.name == name)) model.state = "PROJECT_REFERENCE_UNAVAILABLE";
                }
                else {
                    model.frameworkSubstituted |= target.frameworkSubstituted;
                    model.packageSubstituted |= target.packageSubstituted;
                    model.sourceBindingsAvailable &= SourceGraphAvailable(target);
                    model.sourceTargetPackagesAvailable &= target.sourceTargetPackagesAvailable;
                    model.sourcePackages.UnionWith(target.sourcePackages);
                    references.Add(compilation.ToMetadataReference()); namesSeen.Add(AssemblyName(target)); sourceNames.Add(AssemblyName(target));
                    if (target.state != "AVAILABLE") {
                        // A missing supported target pack preserves exact source
                        // identities through a complete graph, never full semantics.
                        if ((target.state == "PACKAGE_REFERENCES_PARTIAL" || target.state == "TARGET_FRAMEWORK_SUBSTITUTED" || target.state == "TARGET_FRAMEWORK_UNAVAILABLE" && SourceFrameworkVersion(target)) && target.sourceBindingsAvailable) {
                            if (model.state == "AVAILABLE" || target.state == "PACKAGE_REFERENCES_PARTIAL" && model.state == "TARGET_FRAMEWORK_SUBSTITUTED" || model.state == "TARGET_FRAMEWORK_SUBSTITUTED" && target.state == "TARGET_FRAMEWORK_UNAVAILABLE") model.state = target.state;
                        } else model.state = "PROJECT_REFERENCE_UNAVAILABLE";
                    }
                }
            }
            foreach (var dependency in Elements(model, "Reference")) {
                var name = ((string)dependency.Attribute("Include") ?? "").Split(',')[0];
                var target = models.Where(m => m.project.path != model.project.path && m.xml != null && AssemblyName(m) == name).Select(m => ForConsumer(m, model.targetFramework)).ToArray();
                if (target.Length == 1 && namesSeen.Add(name)) {
                    model.projectReferences.Add(target[0]);
                    var compilation = Build(target[0]);
                    if (compilation != null) {
                        model.frameworkSubstituted |= target[0].frameworkSubstituted;
                        model.packageSubstituted |= target[0].packageSubstituted;
                        model.sourceBindingsAvailable &= SourceGraphAvailable(target[0]);
                        model.sourceTargetPackagesAvailable &= target[0].sourceTargetPackagesAvailable;
                        model.sourcePackages.UnionWith(target[0].sourcePackages);
                        references.Add(compilation.ToMetadataReference()); sourceNames.Add(name);
                        if (target[0].state != "AVAILABLE") {
                            if ((target[0].state == "PACKAGE_REFERENCES_PARTIAL" || target[0].state == "TARGET_FRAMEWORK_SUBSTITUTED" || target[0].state == "TARGET_FRAMEWORK_UNAVAILABLE" && SourceFrameworkVersion(target[0])) && target[0].sourceBindingsAvailable) {
                                if (model.state == "AVAILABLE" || target[0].state == "PACKAGE_REFERENCES_PARTIAL" && model.state == "TARGET_FRAMEWORK_SUBSTITUTED" || model.state == "TARGET_FRAMEWORK_SUBSTITUTED" && target[0].state == "TARGET_FRAMEWORK_UNAVAILABLE") model.state = target[0].state;
                            } else model.state = "PROJECT_REFERENCE_UNAVAILABLE";
                        }
                    }
                    else { model.state = "PROJECT_REFERENCE_UNAVAILABLE"; model.sourceBindingsAvailable = false; }
                }
                if (target.Length > 1) model.state = "REFERENCE_IDENTITY_AMBIGUOUS";
            }
            // R47 source compilations must also be direct Roslyn references in
            // the consuming compilation: CompilationReference does not flatten
            // its own references. Preserve the legacy view/complete-package
            // snapshots and add only the partial-package proof's public closure.
            if (!request.disablePartialBindings && model.state == "PACKAGE_REFERENCES_PARTIAL" && model.sourceBindingsAvailable && !model.disableTransitiveReferences) {
                var visited = new HashSet<Model>();
                void AddTransitive(Model current) {
                    if (!visited.Add(current)) return; // shared/diamond dependency
                    if (!current.transitiveMetadataKnown) { model.state = "PROJECT_EVALUATION_UNSUPPORTED"; model.sourceBindingsAvailable = false; return; }
                    if (current.disableTransitiveReferences) return;
                    foreach (var dependency in current.publicProjectReferences) {
                        var compilation = dependency.compilation;
                        if (compilation == null || !SourceGraphAvailable(dependency) || !dependency.sourceBindingsAvailable) {
                            model.state = "PROJECT_REFERENCE_UNAVAILABLE"; model.sourceBindingsAvailable = false; continue;
                        }
                        var existing = references.OfType<CompilationReference>().FirstOrDefault(r => r.Compilation.AssemblyName == compilation.AssemblyName);
                        if (existing != null && existing.Compilation != compilation || model.frameworkNames.Contains(compilation.AssemblyName)) {
                            model.state = "REFERENCE_IDENTITY_AMBIGUOUS"; model.sourceBindingsAvailable = false; continue;
                        }
                        if (existing == null) {
                            references.Add(compilation.ToMetadataReference()); namesSeen.Add(compilation.AssemblyName); sourceNames.Add(compilation.AssemblyName);
                        }
                        AddTransitive(dependency);
                    }
                }
                if (!model.transitiveMetadataKnown) { model.state = "PROJECT_EVALUATION_UNSUPPORTED"; model.sourceBindingsAvailable = false; }
                else foreach (var target in model.transitiveRoots) AddTransitive(target);
            }
            // A CompilationReference does not carry its metadata references.
            // R49 adds only the declared public closure, with direct consumer
            // selections taking precedence; conflicting signatures fail binding.
            if (model.packageSubstituted && !model.disableTransitiveReferences && model.transitiveMetadataKnown) {
                var packageOwners = new HashSet<Model>();
                void PackageOwners(Model current) {
                    if (!packageOwners.Add(current) || current.disableTransitiveReferences || !current.transitiveMetadataKnown) return;
                    foreach (var target in current.publicProjectReferences) PackageOwners(target);
                }
                foreach (var target in model.transitiveRoots) PackageOwners(target);
                foreach (var entry in binaryReferences.Where(b => packageOwners.Any(p => b.binary.projects.Contains(p.project.path)))) {
                    if (model.frameworkNames.Contains(entry.name) || sourceNames.Contains(entry.name) ||
                        binaryReferences.Any(b => b.name == entry.name && b.binary.projects.Contains(model.project.path))) continue;
                    if (namesSeen.Add(entry.name)) references.Add(entry.reference);
                    else if (!references.Contains(entry.reference)) ambiguousNames.Add(entry.name);
                }
            }
            foreach (var entry in binaryReferences.Where(b => b.binary.projects.Contains(model.project.path))) {
                var name = entry.name;
                if (sourceNames.Contains(name)) continue;
                // Reference packs already provide these compile contracts. A
                // transitive package carrying the same framework identity must
                // not turn a single reference into a duplicate assembly.
                if (model.frameworkNames.Contains(name)) continue;
                if (namesSeen.Add(name)) references.Add(entry.reference);
                else ambiguousNames.Add(name);
            }
            var outputKind = trees.Any(t => t.GetRoot().DescendantNodes().OfType<GlobalStatementSyntax>().Any()) ? OutputKind.ConsoleApplication : OutputKind.DynamicallyLinkedLibrary;
            model.compilation = CSharpCompilation.Create(AssemblyName(model), trees, references,
                new CSharpCompilationOptions(outputKind, allowUnsafe: true));
            // An unused transitive assembly cannot affect source bindings. A
            // conflicting assembly actually used by this compilation remains
            // an explicit fallback; filesystem order never certifies it.
            if (model.compilation.GetUsedAssemblyReferences().Any(r => ambiguousNames.Contains((model.compilation.GetAssemblyOrModuleSymbol(r) as IAssemblySymbol)?.Identity.Name ?? ""))) model.state = "REFERENCE_IDENTITY_AMBIGUOUS";
            model.building = false;
            return model.compilation;
            } catch {
                model.building = false;
                model.state = "PROJECT_UNAVAILABLE";
                return null;
            }
        }
        var methods = new List<object>(); var calls = new List<object>(); var projects = new List<object>(); var routeTransformers=new List<object>();
        var types = new List<object>(); var accesses = new List<object>(); var registrations = new List<object>(); var constructions = new List<object>();
        foreach (var model in models) {
            try {
            var compilation = Build(model);
            if (compilation == null) { projects.Add(new { file = model.project.path, status = model.state, errors = -1 }); continue; }
            var diagnostics = compilation.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).ToArray();
            var projectEvidence = Newtonsoft.Json.Linq.JObject.FromObject(new { file = model.project.path, status = model.state, errors = diagnostics.Length, codes = diagnostics.Select(d => d.Id).Distinct().OrderBy(s => s).ToArray(),
                targetFramework = model.targetFramework, evaluatedXml = new[] { "AVAILABLE", "TARGET_FRAMEWORK_UNAVAILABLE", "TARGET_FRAMEWORK_SUBSTITUTED", "PACKAGE_REFERENCES_PARTIAL" }.Contains(model.state) ? model.xml.ToString() : null,
                projectReferences = ReferenceEvidence(model),
                references = compilation.References.Select(r=>(compilation.GetAssemblyOrModuleSymbol(r) as IAssemblySymbol)?.Identity.Name).Where(n=>n!=null).Distinct().ToArray(),
                // R35-only name evidence; no invocation or activation upgrade.
                sourceServiceTypeBindings = compilation.SyntaxTrees.SelectMany(t => {
                    var sm = compilation.GetSemanticModel(t);
                    return t.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>()
                        .Where(c => c.Expression is MemberAccessExpressionSyntax m && m.Name is GenericNameSyntax g && g.Identifier.ValueText == "AddDbContext" && g.TypeArgumentList.Arguments.Count == 1)
                        .Select(c => new { file = t.FilePath, column = c.SpanStart,
                            type = SourceServiceType(sm.GetTypeInfo(((GenericNameSyntax)((MemberAccessExpressionSyntax)c.Expression).Name).TypeArgumentList.Arguments[0]).Type, compilation) });
                }).ToArray(),
                sourceServiceAliasesSafe = compilation.SyntaxTrees.All(t => {
                    var sm = compilation.GetSemanticModel(t);
                    return t.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Where(u => u.Alias != null).All(u =>
                        u.Name != null &&
                        !new[] { "Microsoft", "System", "WebApplication", "WebApplicationBuilder", "IServiceCollection", "DbContext", "DbContextOptions", "DbSet" }.Contains(u.Alias.Name.Identifier.ValueText) &&
                        SourceServiceAlias(sm.GetSymbolInfo(u.Name).Symbol, compilation));
                }) });
            if (model.state == "PACKAGE_REFERENCES_PARTIAL") projectEvidence["frameworkSubstituted"] = model.frameworkSubstituted;
            if (model.packageSubstituted) {
                // Record the actual bound assembly/type contract at each source
                // location. Unrelated calls never inherit a project-wide penalty.
                var affected = binaryReferences.Where(b => b.binary.projects.Contains(model.project.path) && b.binary.evidence == "PACKAGE_VERSION_SUBSTITUTED" && b.binary.substitutions != null)
                    .GroupBy(b => b.name).ToDictionary(g => g.Key, g => g.Any(b => (b.binary.substitutions ?? Array.Empty<Substitution>()).Any(v => v.file == model.project.path && v.majorSubstituted)) ? 2 : 1);
                var contractOwners = new HashSet<Model>();
                void ContractOwners(Model current) {
                    if (!contractOwners.Add(current) || current.disableTransitiveReferences || !current.transitiveMetadataKnown) return;
                    foreach (var target in current.publicProjectReferences) ContractOwners(target);
                }
                foreach (var reference in model.transitiveRoots) ContractOwners(reference);
                foreach (var reference in contractOwners) {
                    // ProjectReference contracts retain the dependency's own
                    // package selection; never select a consumer's version here.
                    foreach (var b in binaryReferences.Where(b => b.binary.projects.Contains(reference.project.path) && b.binary.evidence == "PACKAGE_VERSION_SUBSTITUTED" && b.binary.substitutions != null))
                        affected[b.name] = Math.Max(affected.TryGetValue(b.name, out var old) ? old : 0,
                            (b.binary.substitutions ?? Array.Empty<Substitution>()).Any(v => v.file == reference.project.path && v.majorSubstituted) ? 2 : 1);
                }
                int Contract(ISymbol symbol, HashSet<ISymbol> seen = null) {
                    if (symbol == null) return 0;
                    seen ??= new HashSet<ISymbol>(SymbolEqualityComparer.Default);
                    if (!seen.Add(symbol)) return 0;
                    if (seen.Count > 256) return 2; // unbounded provenance fails closed at the lower tier
                    int result = symbol.ContainingAssembly != null && affected.TryGetValue(symbol.ContainingAssembly.Identity.Name, out var tier) ? tier : 0;
                    void Add(ISymbol next) { result = Math.Max(result, Contract(next, seen)); }
                    if (symbol is IArrayTypeSymbol array) Add(array.ElementType);
                    if (symbol is INamedTypeSymbol named) {
                        Add(named.BaseType); Add(named.ContainingType);
                        foreach (var t in named.Interfaces.Concat(named.TypeArguments)) Add(t);
                        if (named.DeclaringSyntaxReferences.Length > 0) {
                            foreach (var p in named.InstanceConstructors.SelectMany(c => c.Parameters)) Add(p.Type);
                            foreach (var f in named.GetMembers().OfType<IFieldSymbol>().Where(f => !f.IsStatic)) Add(f.Type);
                        }
                    } else if (symbol is IMethodSymbol method) {
                        Add(method.ContainingType); Add(method.ReturnType);
                        foreach (var p in method.Parameters) Add(p.Type);
                        foreach (var t in method.TypeArguments) Add(t);
                    }
                    foreach (var a in symbol.GetAttributes()) Add(a.AttributeClass);
                    return result;
                }
                var bindings = new List<object>();
                foreach (var tree in compilation.SyntaxTrees.Where(t => t.FilePath != "__implicit__.cs")) {
                    var sm = compilation.GetSemanticModel(tree);
                    foreach (var node in tree.GetRoot().DescendantNodes().Where(n => n is TypeDeclarationSyntax || n is MethodDeclarationSyntax || n is InvocationExpressionSyntax)) {
                        var symbol = node is InvocationExpressionSyntax ? sm.GetSymbolInfo(node).Symbol : sm.GetDeclaredSymbol(node);
                        var tier = Contract(symbol);
                        if (tier > 0) bindings.Add(new { file = tree.FilePath, line = Line(node),
                            endLine = node.GetLocation().GetLineSpan().EndLinePosition.Line + 1, major = tier == 2 });
                    }
                }
                projectEvidence["packageBindings"] = Newtonsoft.Json.Linq.JArray.FromObject(bindings);
            }
            projects.Add(projectEvidence);
            foreach (var tree in compilation.SyntaxTrees.Where(t => t.FilePath != "__implicit__.cs")) {
                var semantic = compilation.GetSemanticModel(tree);
                var projectSafe = model.state == "AVAILABLE" && diagnostics.Length == 0;
                foreach(var creation in tree.GetRoot().DescendantNodes().OfType<ObjectCreationExpressionSyntax>().Where(c=>c.Type.ToString().Split('.').Last()=="RouteTokenTransformerConvention"))
                    routeTransformers.Add(new{file=tree.FilePath,proven=SlugConvention(creation,semantic,model,projectSafe),kind="ASCII_SLUG"});
                foreach (var call in tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>().Where(c => !c.Ancestors().Any(n=>n is MethodDeclarationSyntax || n is LambdaExpressionSyntax))) {
                    var info = semantic.GetSymbolInfo(call); var chosen = info.Symbol as IMethodSymbol;
                    bool ConstantString(ExpressionSyntax expr) => expr != null && semantic.GetConstantValue(expr) is Optional<object> c && c.HasValue && c.Value is string;
                    ExpressionSyntax RouteArg(string name, int index) => call.ArgumentList.Arguments.FirstOrDefault(a => a.NameColon?.Name.Identifier.ValueText == name)?.Expression ??
                        call.ArgumentList.Arguments.ElementAtOrDefault(index)?.Expression;
                    bool ConstantDefaults(ExpressionSyntax expr) => expr == null || expr is LiteralExpressionSyntax lit && lit.IsKind(SyntaxKind.NullLiteralExpression) ||
                        expr is AnonymousObjectCreationExpressionSyntax anon && anon.Initializers.All(i => i.NameEquals != null && ConstantString(i.Expression));
                    var knownOfflinePackages = KnownSourcePackages;
                    var knownPackageClosure = Elements(model, "PackageReference").Select(e => ((string)e.Attribute("Include") ?? "").Trim())
                        .Where(p => p.Length > 0)
                        .All(p => binaryReferences.Any(b => b.binary.projects.Contains(model.project.path) && string.Equals(b.name, p, StringComparison.OrdinalIgnoreCase)) ||
                                  knownOfflinePackages.Any(k => string.Equals(p, k, StringComparison.OrdinalIgnoreCase) || p.StartsWith(k + ".", StringComparison.OrdinalIgnoreCase)));
                    var safeUsings = tree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().All(u =>
                        u.Name != null && (semantic.GetSymbolInfo(u.Name).Symbol is INamespaceOrTypeSymbol ||
                        knownOfflinePackages.Any(k =>
                            (string.Equals(u.Name.ToString(), k, StringComparison.Ordinal) || u.Name.ToString().StartsWith(k + ".", StringComparison.Ordinal)) &&
                            Elements(model, "PackageReference").Any(e =>
                                string.Equals((string)e.Attribute("Include"), k, StringComparison.OrdinalIgnoreCase) ||
                                ((string)e.Attribute("Include") ?? "").StartsWith(k + ".", StringComparison.OrdinalIgnoreCase)))));
                    var mvcFrameworkRoute = chosen != null && knownPackageClosure && safeUsings &&
                        new[] { "MapControllerRoute", "MapDefaultControllerRoute", "MapAreaControllerRoute" }.Contains(chosen.Name) &&
                        TypeName(chosen.ContainingType) == "Microsoft.AspNetCore.Builder.ControllerEndpointRouteBuilderExtensions" &&
                        !UncertainActivation(call) && !tree.GetDiagnostics().Any(d => d.Severity == DiagnosticSeverity.Error) &&
                        !tree.GetRoot().DescendantTrivia(descendIntoTrivia: true).Any(t => t.IsKind(SyntaxKind.IfDirectiveTrivia)) &&
                        tree.GetRoot().DescendantNodes().OfType<GlobalStatementSyntax>().Where(g => g.Span.End <= call.SpanStart)
                            .All(g => !g.Statement.DescendantNodesAndSelf(n => !(n is AnonymousFunctionExpressionSyntax) && !(n is LocalFunctionStatementSyntax)).Any(n => n is ReturnStatementSyntax || n is ThrowStatementSyntax || n is GotoStatementSyntax)) &&
                        !request.sources.SelectMany(s => CSharpSyntaxTree.ParseText(s.text).GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>())
                            .Any(m => m.Identifier.ValueText == chosen.Name) &&
                        call.ArgumentList.Arguments.All(a => a.RefKindKeyword.IsKind(SyntaxKind.None)) &&
                        (chosen.Name == "MapDefaultControllerRoute" ? call.ArgumentList.Arguments.Count == 0 :
                         chosen.Name == "MapControllerRoute" ? call.ArgumentList.Arguments.Count >= 2 && call.ArgumentList.Arguments.Count <= 3 &&
                            ConstantString(RouteArg("name", 0)) && ConstantString(RouteArg("pattern", 1)) && ConstantDefaults(RouteArg("defaults", 2)) :
                         call.ArgumentList.Arguments.Count >= 3 && call.ArgumentList.Arguments.Count <= 4 &&
                            ConstantString(RouteArg("name", 0)) && ConstantString(RouteArg("areaName", 1)) && ConstantString(RouteArg("pattern", 2)) && ConstantDefaults(RouteArg("defaults", 3)));
                    var frameworkRoute = new[] { "AVAILABLE", "TARGET_FRAMEWORK_SUBSTITUTED", "PACKAGE_REFERENCES_PARTIAL" }.Contains(model.state) && chosen != null &&
                        (chosen.Name == "MapRazorPages" && TypeName(chosen.ContainingType) == "Microsoft.AspNetCore.Builder.RazorPagesEndpointRouteBuilderExtensions" ||
                         mvcFrameworkRoute ||
                         new[]{"MapGet","MapPost","MapPut","MapDelete","MapPatch","MapHead","MapOptions","MapGroup"}.Contains(chosen.Name) &&
                         TypeName(chosen.ContainingType) == "Microsoft.AspNetCore.Builder.EndpointRouteBuilderExtensions") &&
                        model.frameworkNames.Contains(chosen.ContainingAssembly.Identity.Name) &&
                        call.Expression is MemberAccessExpressionSyntax routeReceiver && TypeName(semantic.GetTypeInfo(routeReceiver.Expression).Type) != null &&
                        !diagnostics.Any(d => d.Location.SourceTree == tree && d.Location.SourceSpan.IntersectsWith(call.Span)) &&
                        !diagnostics.Any(d => new[] { "CS0101", "CS0104", "CS0111", "CS0433", "CS0436", "CS0121" }.Contains(d.Id));
                    // A missing unrelated NuGet reference must not erase the
                    // exact framework identity of an effect-bounded HTTP setup.
                    // Callback effects are checked separately by supplementDi.
                    var frameworkHttpBuilder = new[] { "AVAILABLE", "TARGET_FRAMEWORK_UNAVAILABLE", "TARGET_FRAMEWORK_SUBSTITUTED", "PACKAGE_REFERENCES_PARTIAL" }.Contains(model.state) && chosen != null &&
                        chosen.ContainingAssembly.Identity.Name == "Microsoft.Extensions.Http" && model.frameworkNames.Contains("Microsoft.Extensions.Http") &&
                        (chosen.Name == "AddHttpClient" && TypeName(chosen.ContainingType) == "Microsoft.Extensions.DependencyInjection.HttpClientFactoryServiceCollectionExtensions" ||
                         new[] { "ConfigureHttpClient", "ConfigurePrimaryHttpMessageHandler", "AddHttpMessageHandler", "SetHandlerLifetime" }.Contains(chosen.Name) &&
                         TypeName(chosen.ContainingType) == "Microsoft.Extensions.DependencyInjection.HttpClientBuilderExtensions") &&
                        !diagnostics.Any(d => d.Location.SourceTree == tree && d.Location.SourceSpan.IntersectsWith(call.Span)) &&
                        !diagnostics.Any(d => new[] { "CS0101", "CS0104", "CS0111", "CS0433", "CS0436", "CS0121" }.Contains(d.Id));
                    var verified = (projectSafe || frameworkRoute || frameworkHttpBuilder || PartialLocal(call, chosen, semantic, diagnostics, model)) && chosen != null && TypeName(chosen.ContainingType) != null;
                    var sourceServiceSetupBound = !verified && SourceServiceSetup(call, chosen, diagnostics, model);
                    var sourceMinimalSetupBound = !verified && SourceMinimalSetup(call, chosen, diagnostics, model);
                    var minimalHandlerTarget = MinimalHandlerTarget(call, chosen, semantic, model, frameworkRoute);
                    calls.Add(MinimalApiProofs(new { file = tree.FilePath, line = Line(call), column = Column(call), spanLength = call.Span.Length,
                        activationRoot = !UncertainActivation(call),
                        frameworkMissingFactoryScope = FrameworkMissingFactoryScope(call, semantic, info, model, request),
                        serviceTypeArguments = verified ? (chosen.TypeArguments.Length > 0 ? chosen.TypeArguments.Select(TypeName) :
                            call.ArgumentList.Arguments.Where(a => a.Expression is TypeOfExpressionSyntax).Select(a => TypeName(semantic.GetTypeInfo(((TypeOfExpressionSyntax)a.Expression).Type).Type))).ToArray() : null,
                        scopeValidation = verified && chosen.Name == "UseDefaultServiceProvider" && chosen.ContainingNamespace.ToDisplayString() == "Microsoft.Extensions.Hosting" &&
                            model.frameworkNames.Contains(chosen.ContainingAssembly.Identity.Name) ?
                            call.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a => a.Left is MemberAccessExpressionSyntax ma && ma.Name.Identifier.ValueText == "ValidateScopes").Select(a =>
                                semantic.GetSymbolInfo(a.Left).Symbol is IPropertySymbol property && TypeName(property.ContainingType) == "Microsoft.Extensions.DependencyInjection.ServiceProviderOptions" &&
                                !a.Ancestors().TakeWhile(n => n != call).Any(n => n is IfStatementSyntax || n is ConditionalExpressionSyntax) &&
                                a.Right is LiteralExpressionSyntax literal && literal.IsKind(SyntaxKind.TrueLiteralExpression) ? "TRUE" : "UNKNOWN").ToArray() : null,
                        status = verified ? "RESOLVED" : info.CandidateSymbols.Length > 1 ? "AMBIGUOUS" : "UNAVAILABLE",
                        sourceServiceSetupBound,
                        observedServiceTypeArguments = chosen != null && chosen.ContainingAssembly.Identity.Name == "Microsoft.Extensions.DependencyInjection.Abstractions" &&
                            new[] { "AddSingleton", "TryAddSingleton" }.Contains(chosen.Name) ? chosen.TypeArguments.Select(TypeName).ToArray() : null,
                        target = verified || sourceServiceSetupBound || sourceMinimalSetupBound ? Target(chosen) : null, framework = verified && model.frameworkNames.Contains(chosen.ContainingAssembly.Identity.Name),
                        receiverType = (verified || sourceServiceSetupBound) && call.Expression is MemberAccessExpressionSyntax receiver ? TypeName(semantic.GetTypeInfo(receiver.Expression).Type) : null }, minimalHandlerTarget, sourceMinimalSetupBound));
                }
                foreach (var declaration in tree.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>()) {
                    var symbol = semantic.GetDeclaredSymbol(declaration);
                    if (symbol == null) continue;
                    var typeEvidence = Newtonsoft.Json.Linq.JObject.FromObject(new { file = tree.FilePath, column = declaration.SpanStart, status = projectSafe || PartialLocal(declaration, symbol, semantic, diagnostics, model) ? "RESOLVED" : "UNAVAILABLE",
                        name = TypeName(symbol), bases = (symbol.BaseType == null ? Array.Empty<ITypeSymbol>() : new ITypeSymbol[] { symbol.BaseType }).Concat(symbol.Interfaces).Select(TypeName).ToArray(),
                        constructionSafe = !diagnostics.Any(d=>d.Location.SourceTree==tree && declaration.Members.Where(m=>m is FieldDeclarationSyntax || m is ConstructorDeclarationSyntax).Any(m=>m.Span.IntersectsWith(d.Location.SourceSpan)) && !MissingConstructionContract(d,declaration,model)),
                        genericReferenceParameters = symbol.TypeParameters.Where(p=>p.HasReferenceTypeConstraint).Select(p=>p.Name).ToArray(),
                        keyedParameters = declaration.DescendantNodes().OfType<ParameterSyntax>().Where(p => p.AttributeLists.Count > 0).Select(p => new {
                            column = p.SpanStart,
                            key = p.AttributeLists.SelectMany(l => l.Attributes).Count() == 1 && p.AttributeLists.SelectMany(l => l.Attributes).Single() is AttributeSyntax attribute &&
                                semantic.GetSymbolInfo(attribute).Symbol is IMethodSymbol attributeConstructor &&
                                TypeName(attributeConstructor.ContainingType) == "Microsoft.Extensions.DependencyInjection.FromKeyedServicesAttribute" &&
                                attributeConstructor.ContainingAssembly.Identity.Name == "Microsoft.Extensions.DependencyInjection.Abstractions" &&
                                attribute.ArgumentList?.Arguments.Count == 1 && attribute.ArgumentList.Arguments[0].Expression is LiteralExpressionSyntax keyLiteral ? keyLiteral.IsKind(SyntaxKind.StringLiteralExpression) ? JsonConvert.SerializeObject(keyLiteral.Token.ValueText) :
                                    keyLiteral.Token.Value is int keyNumber ? keyNumber.ToString(System.Globalization.CultureInfo.InvariantCulture) : keyLiteral.IsKind(SyntaxKind.CharacterLiteralExpression) ? "'" + keyLiteral.Token.ValueText.Replace("\\", "\\\\").Replace("'", "\\'") + "'" : null : null
                        }).ToArray(),
                        fields = symbol.GetMembers().OfType<IFieldSymbol>().Where(f => !f.IsImplicitlyDeclared).ToDictionary(f => f.Name, f => TypeName(f.Type)),
                        properties = symbol.GetMembers().OfType<IPropertySymbol>().Select(p => new { name = p.Name, type = TypeName(p.Type) }).ToArray() });
                    if (model.state == "TARGET_FRAMEWORK_SUBSTITUTED" || model.state == "PACKAGE_REFERENCES_PARTIAL") typeEvidence["sourceNonTagHelper"] = SourceNonTagHelper(symbol, declaration);
                    if (model.state == "PACKAGE_REFERENCES_PARTIAL" && PartialType(symbol) && PartialDeclarationError(symbol, compilation) == null) {
                        for (var current = symbol.BaseType; current != null; current = current.BaseType)
                            if (model.frameworkNames.Contains(current.ContainingAssembly.Identity.Name) &&
                                new[] { "Microsoft.AspNetCore.Mvc.Controller", "Microsoft.AspNetCore.Mvc.ControllerBase" }.Contains(TypeName(current))) {
                                typeEvidence["partialControllerFrameworkBase"] = TypeName(current);
                                break;
                            }
                    }
                    types.Add(typeEvidence);
                }
                foreach (var invocation in tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>()) {
                    var factory=semantic.GetSymbolInfo(invocation).Symbol as IMethodSymbol;
                    var factoryDeclaration=factory?.DeclaringSyntaxReferences.SingleOrDefault()?.GetSyntax();
                    var configInitializer=(factoryDeclaration as MethodDeclarationSyntax)?.Body?.Statements.FirstOrDefault() is LocalDeclarationStatementSyntax configLocal && configLocal.Declaration.Variables.Count==1 ? configLocal.Declaration.Variables[0].Initializer?.Value : null;
                    if(factoryDeclaration!=null)constructions.Add(new{file=tree.FilePath,column=invocation.SpanStart,
                        configurationBound=factory.IsStatic && !factory.IsGenericMethod && SourceGraphAvailable(model) && configInitializer!=null &&
                            !diagnostics.Any(d=>d.Location.SourceTree==tree && d.Location.SourceSpan.IntersectsWith(invocation.Span) ||
                                d.Location.SourceTree==factoryDeclaration.SyntaxTree && d.Location.SourceSpan.IntersectsWith(factoryDeclaration.Span) &&
                                !(new[]{"CS0103","CS0234","CS0012","CS1069"}.Contains(d.Id) && configInitializer.Span.Contains(d.Location.SourceSpan))),
                        bound=factory.IsStatic && !factory.IsGenericMethod && SourceGraphAvailable(model) &&
                            !diagnostics.Any(d=>d.Location.SourceTree==tree && d.Location.SourceSpan.IntersectsWith(invocation.Span) ||
                                d.Location.SourceTree==factoryDeclaration.SyntaxTree && d.Location.SourceSpan.IntersectsWith(factoryDeclaration.Span))});
                    if (!(invocation.Expression is MemberAccessExpressionSyntax member) ||
                        !new[] { "AddScoped", "AddTransient", "AddSingleton", "AddHttpClient", "AddKeyedScoped", "AddKeyedTransient", "AddKeyedSingleton", "TryAddScoped", "TryAddTransient", "TryAddSingleton", "TryAddKeyedScoped", "TryAddKeyedTransient", "TryAddKeyedSingleton" }.Contains(member.Name.Identifier.ValueText)) continue;
                    var info = semantic.GetSymbolInfo(invocation).Symbol as IMethodSymbol;
                    var arguments = member.Name is GenericNameSyntax generic ? generic.TypeArgumentList.Arguments.Select(a => TypeName(semantic.GetTypeInfo(a).Type)).ToArray() :
                        invocation.ArgumentList.Arguments.Where(a => a.Expression is TypeOfExpressionSyntax).Select(a => a.Expression is TypeOfExpressionSyntax t ? TypeName(semantic.GetTypeInfo(t.Type).Type) : null).ToArray();
                    if (arguments.Length == 1) arguments = new[] { arguments[0], arguments[0] };
                    var registrationAssembly = member.Name.Identifier.ValueText == "AddHttpClient" ? "Microsoft.Extensions.Http" : "Microsoft.Extensions.DependencyInjection.Abstractions";
                    var frameworkRegistration = info != null && (info.ContainingNamespace.ToDisplayString() == "Microsoft.Extensions.DependencyInjection" || info.ContainingNamespace.ToDisplayString() == "Microsoft.Extensions.DependencyInjection.Extensions") &&
                        info.ContainingAssembly.Identity.Name == registrationAssembly && model.frameworkNames.Contains(registrationAssembly);
                    SyntaxNode httpScope = invocation;
                    while (httpScope.Parent is MemberAccessExpressionSyntax configureMember &&
                           new[] { "ConfigureHttpClient", "SetHandlerLifetime", "AddHttpMessageHandler", "ConfigurePrimaryHttpMessageHandler", "AddPolicyHandler" }.Contains(configureMember.Name.Identifier.ValueText) &&
                           configureMember.Parent is InvocationExpressionSyntax configureCall) {
                        httpScope = configureCall;
                    }
                    bool IsConfigAccessNode(SyntaxNode n) => n is ElementAccessExpressionSyntax ||
                        n is InvocationExpressionSyntax ci && ci.Expression is MemberAccessExpressionSyntax cm && new[] { "GetSection", "GetRequiredSection", "GetValue" }.Contains(cm.Name.Identifier.ValueText);
                    var scopeRoot = invocation.AncestorsAndSelf().OfType<BaseMethodDeclarationSyntax>().FirstOrDefault() ?? (SyntaxNode)tree.GetRoot();
                    var referencedLocals = httpScope.DescendantNodes().OfType<IdentifierNameSyntax>().Select(id => id.Identifier.ValueText).ToHashSet();
                    var localInitializers = scopeRoot.DescendantNodes().OfType<VariableDeclaratorSyntax>()
                        .Where(v => v.SpanStart < httpScope.SpanStart && referencedLocals.Contains(v.Identifier.ValueText) && v.Initializer?.Value != null)
                        .Select(v => v.Initializer.Value).ToArray();
                    var configAccesses = httpScope.DescendantNodes().Concat(localInitializers.SelectMany(init => init.DescendantNodesAndSelf()))
                        .Where(IsConfigAccessNode).ToArray();
                    var configurationVerified = frameworkRegistration && configAccesses.Length > 0 && configAccesses.All(n => {
                        var symbol = semantic.GetSymbolInfo(n).Symbol;
                        return symbol != null && symbol.ContainingNamespace?.ToDisplayString() == "Microsoft.Extensions.Configuration" &&
                            new[] { "Microsoft.Extensions.Configuration.Abstractions", "Microsoft.Extensions.Configuration", "Microsoft.Extensions.Configuration.Binder" }.Contains(symbol.ContainingAssembly?.Identity.Name) &&
                            !diagnostics.Any(d => d.Location.SourceTree == tree && d.Location.SourceSpan.IntersectsWith(n.Span));
                    });
                    if (arguments.Length != 2) {
                        if (member.Name.Identifier.ValueText == "AddHttpClient" && arguments.Length == 0 && configurationVerified) {
                            registrations.Add(new { file = tree.FilePath, line = Line(invocation), column = invocation.SpanStart, spanLength = invocation.Span.Length, status = "UNAVAILABLE", sourceBound = false, configurationVerified, contract = (string)null, implementation = (string)null });
                        }
                        continue;
                    }
                    var safe = (projectSafe || PartialLocal(invocation, info, semantic, diagnostics, model)) && frameworkRegistration && arguments.All(a => a != null);
                    var serviceTypes = member.Name is GenericNameSyntax genericTypes ? genericTypes.TypeArgumentList.Arguments.Select(a => semantic.GetTypeInfo(a).Type).ToArray() :
                        invocation.ArgumentList.Arguments.Where(a => a.Expression is TypeOfExpressionSyntax).Select(a => a.Expression is TypeOfExpressionSyntax t ? semantic.GetTypeInfo(t.Type).Type : null).ToArray();
                    if (serviceTypes.Length == 1) serviceTypes = new[] { serviceTypes[0], serviceTypes[0] };
                    var assignable = serviceTypes.Length == 2 && serviceTypes.All(t => t != null && t.TypeKind != TypeKind.Error && !(t is INamedTypeSymbol n && n.IsUnboundGenericType)) &&
                        serviceTypes[1] is INamedTypeSymbol concrete && concrete.TypeKind==TypeKind.Class && !concrete.IsAbstract &&
                        compilation.ClassifyConversion(serviceTypes[1], serviceTypes[0]) is Conversion conversion && conversion.IsImplicit && (conversion.IsIdentity || conversion.IsReference);
                    // Open DI registration: prove the original interface and the
                    // positional T substitution; typeof alone is not assignability.
                    var openAssignable = serviceTypes.Length == 2 && serviceTypes[0] is INamedTypeSymbol contract && contract.IsUnboundGenericType && contract.TypeKind == TypeKind.Interface &&
                        serviceTypes[1] is INamedTypeSymbol implementation && implementation.IsUnboundGenericType && implementation.TypeKind == TypeKind.Class && !implementation.IsAbstract &&
                        contract.Arity == implementation.Arity && implementation.OriginalDefinition.TypeParameters.All(p=>!p.HasValueTypeConstraint&&!p.HasNotNullConstraint&&!p.HasUnmanagedTypeConstraint&&!p.HasConstructorConstraint&&p.ConstraintTypes.Length==0) &&
                        implementation.OriginalDefinition.AllInterfaces.Any(i=>SymbolEqualityComparer.Default.Equals(i.OriginalDefinition,contract.OriginalDefinition)&&
                            i.TypeArguments.Select((a,index)=>SymbolEqualityComparer.Default.Equals(a,implementation.OriginalDefinition.TypeParameters[index])).All(v=>v));
                    safe &= assignable || openAssignable;
                    var sourceBound = new[] { "AVAILABLE", "TARGET_FRAMEWORK_UNAVAILABLE", "TARGET_FRAMEWORK_SUBSTITUTED", "PACKAGE_REFERENCES_PARTIAL" }.Contains(model.state) && info != null &&
                        frameworkRegistration &&
                        (assignable || openAssignable) && arguments.All(a => a != null) && !diagnostics.Any(d => d.Location.SourceTree == tree && d.Location.SourceSpan.IntersectsWith(invocation.Span)) &&
                        !diagnostics.Any(d => new[] { "CS0101", "CS0104", "CS0111", "CS0433", "CS0436", "CS0121" }.Contains(d.Id));
                    registrations.Add(new { file = tree.FilePath, line = Line(invocation), column = invocation.SpanStart, spanLength = invocation.Span.Length, status = safe ? "RESOLVED" : "UNAVAILABLE", sourceBound, configurationVerified, contract = arguments[0], implementation = arguments[1] });
                }
                foreach (var method in tree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>()) {
                    var symbol = semantic.GetDeclaredSymbol(method);
                    var safe = (projectSafe || PartialLocal(method, symbol, semantic, diagnostics, model)) && symbol != null && TypeName(symbol.ContainingType) != null && symbol.Parameters.All(p => TypeName(p.Type) != null);
                    var methodSpan = model.state == "PACKAGE_REFERENCES_PARTIAL" ? Microsoft.CodeAnalysis.Text.TextSpan.FromBounds(method.SpanStart, method.Body?.SpanStart ?? method.ExpressionBody?.SpanStart ?? method.Span.End) : method.Span;
                    var errors = diagnostics.Where(d => d.Location.SourceTree == tree && d.Location.SourceSpan.IntersectsWith(methodSpan)).ToArray();
                    methods.Add(new { file = tree.FilePath, column = method.SpanStart, line = (method.Modifiers.Count > 0 ? method.Modifiers[0] : method.ReturnType.GetFirstToken()).GetLocation().GetLineSpan().StartLinePosition.Line + 1,
                        status = safe && errors.Length == 0 ? "RESOLVED" : "UNAVAILABLE", sourceIdentity = SourceIdentity(symbol, diagnostics, model, request),
                        sourceActionServiceParameters = SourceActionServiceParameters(symbol, diagnostics, model, request),
                        sourceActionServiceParameterOrdinals = symbol?.Parameters.Where(p => p.GetAttributes().Any(a => TypeName(a.AttributeClass) == "Microsoft.AspNetCore.Mvc.FromServicesAttribute")).Select(p => p.Ordinal).ToArray(),
                        sourceTargetIdentity = SourceIdentity(symbol, diagnostics, model, request, true) && KnownType(symbol?.ReturnType, true),
                        implementedInterfaces = ImplementedInterfaces(symbol),
                        sourceGenericIdentity = symbol?.ContainingType.IsGenericType == true && SourceIdentity(symbol, diagnostics, model, request, true), overriddenMethod = safe && symbol?.OverriddenMethod != null ? Target(symbol.OverriddenMethod) : null, target = safe ? Target(symbol) : null });
                }
                foreach (var lambda in tree.GetRoot().DescendantNodes().OfType<ParenthesizedLambdaExpressionSyntax>()) {
                    var symbol = semantic.GetSymbolInfo(lambda).Symbol as IMethodSymbol;
                    methods.Add(new { file=tree.FilePath, column=lambda.SpanStart, line=Line(lambda),
                        status=projectSafe && symbol!=null ? "RESOLVED" : "UNAVAILABLE", sourceIdentity=false,
                        target=projectSafe && symbol!=null ? Target(symbol) : null });
                }
                foreach (var body in tree.GetRoot().DescendantNodes().Where(n=>n is MethodDeclarationSyntax || n is LambdaExpressionSyntax)) {
                    foreach (var call in body.DescendantNodes(n=>n==body || !(n is LambdaExpressionSyntax) && !(n is LocalFunctionStatementSyntax)).OfType<InvocationExpressionSyntax>()) {
                        var info = semantic.GetSymbolInfo(call);
                        var chosen = info.Symbol as IMethodSymbol;
                        var frameworkHttpCall = SourceGraphAvailable(model) && model.sourceTargetPackagesAvailable && chosen != null &&
                            new[] { "System.Net.Http", "System.Net.Http.Json", "Microsoft.Extensions.Http" }.Contains(chosen.ContainingAssembly?.Identity.Name) &&
                            model.frameworkNames.Contains(chosen.ContainingAssembly.Identity.Name) &&
                            TypeName(chosen.ContainingType) != null && chosen.Parameters.All(p => TypeName(p.Type) != null) &&
                            chosen.TypeArguments.All(t => TypeName(t) != null) &&
                            !diagnostics.Any(d => d.Location.SourceTree == tree && d.Location.SourceSpan.IntersectsWith(body.Span)) &&
                            !diagnostics.Any(d => new[] { "CS0101", "CS0104", "CS0111", "CS0433", "CS0436", "CS0121" }.Contains(d.Id));
                        var verified = (projectSafe || frameworkHttpCall || FrameworkMinimalRoute(call, chosen, diagnostics, model) || PartialLocal(call, chosen, semantic, diagnostics, model)) && chosen != null && TypeName(chosen.ContainingType) != null && chosen.Parameters.All(p => TypeName(p.Type) != null) &&
                            !diagnostics.Any(d => d.Location.SourceTree == tree && d.Location.SourceSpan.IntersectsWith(call.Span));
                        var sourceBound = (!verified || model.state == "PACKAGE_REFERENCES_PARTIAL") && SourceCall(call, chosen, semantic, diagnostics, model, request);
                        var sourceServiceSetupBound = !verified && SourceServiceSetup(call, chosen, diagnostics, model);
                        var sourceMinimalSetupBound = !verified && SourceMinimalSetup(call, chosen, diagnostics, model);
                        var receiverIdentity = call.Expression is MemberAccessExpressionSyntax receiverAccess ? semantic.GetTypeInfo(receiverAccess.Expression).Type : null;
                        var minimalHandlerTarget = MinimalHandlerTarget(call, chosen, semantic, model, verified);
                        calls.Add(MinimalApiProofs(new { file = tree.FilePath, line = Line(call), column = Column(call), spanLength = call.Span.Length, status = verified ? "RESOLVED" : info.CandidateSymbols.Length > 1 ? "AMBIGUOUS" : "UNAVAILABLE",
                            materializedLinqPure = MaterializedLinq(call, semantic, diagnostics, model),
                            frameworkMissingFactoryScope = FrameworkMissingFactoryScope(call, semantic, info, model, request),
                            activationUncertain = UncertainActivation(call),
                            fieldConstructionActivationSafe = !UncertainActivation(call) || model.sourceTargetPackagesAvailable && GuardedFieldCall(call),
                            activationRoot = body is MethodDeclarationSyntax mdEntry && (new[] { "Configure", "ConfigureServices" }.Contains(mdEntry.Identifier.ValueText) && (mdEntry.Parent as TypeDeclarationSyntax)?.Identifier.ValueText == "Startup" || mdEntry.Identifier.ValueText == "Main" && mdEntry.Modifiers.Any(SyntaxKind.StaticKeyword) && (mdEntry.Parent as TypeDeclarationSyntax)?.Identifier.ValueText == "Program") && !UncertainActivation(call),
                            serviceTypeArguments = verified ? (chosen.TypeArguments.Length > 0 ? chosen.TypeArguments.Select(TypeName) : call.ArgumentList.Arguments.Where(a => a.Expression is TypeOfExpressionSyntax).Select(a => TypeName(semantic.GetTypeInfo(((TypeOfExpressionSyntax)a.Expression).Type).Type))).ToArray() : null,
                            sourceBound, sourceServiceSetupBound, target = verified || sourceBound || sourceServiceSetupBound || sourceMinimalSetupBound ? Target(chosen) : null,
                            observedServiceTypeArguments = chosen != null && chosen.ContainingAssembly.Identity.Name == "Microsoft.Extensions.DependencyInjection.Abstractions" &&
                                new[] { "AddSingleton", "TryAddSingleton" }.Contains(chosen.Name) ? chosen.TypeArguments.Select(TypeName).ToArray() : null,
                            sourceTargetBound = info.CandidateSymbols.Length == 0 && SourceTargetCall(call, chosen, semantic, diagnostics, model, request),
                            // Local R47 binding must not erase the independent
                            // signature evidence consumed by existing package recipes.
                            sourceSignatureBound = (!verified || model.state == "PACKAGE_REFERENCES_PARTIAL") && SourceCall(call, chosen, semantic, diagnostics, model, request, false),
                            // Signature proof only: the JS mapper separately proves closed generic dispatch and forwarding overrides.
                            sourceDispatchSignatureBound = (!verified || model.state == "PACKAGE_REFERENCES_PARTIAL") && chosen != null && (chosen.IsVirtual || chosen.IsOverride) && SourceCall(call, chosen, semantic, diagnostics, model, request, false, true),
                            sourceInterfaceBound = (!verified || model.state == "PACKAGE_REFERENCES_PARTIAL") && SourceInterfaceCall(call, chosen, semantic, diagnostics, model, request),
                            errorCodes = diagnostics.Where(d=>d.Location.SourceTree==tree&&d.Location.SourceSpan.IntersectsWith(call.Span)).Select(d=>d.Id).Distinct().ToArray(),
                            argumentErrors = diagnostics.Any(d=>d.Location.SourceTree==tree&&call.ArgumentList.Arguments.Any(a=>a.Span.IntersectsWith(d.Location.SourceSpan))),
                            observedTarget = chosen == null ? null : Target(chosen),
                            receiverFieldReadonly = call.Expression is MemberAccessExpressionSyntax fieldReceiver &&
                                semantic.GetSymbolInfo(fieldReceiver.Expression).Symbol is IFieldSymbol receiverField && receiverField.IsReadOnly,
                            observedReceiver = receiverIdentity == null ? null : new { type = TypeName(receiverIdentity), assembly = receiverIdentity.ContainingAssembly?.Identity.Name, kind = receiverIdentity.TypeKind.ToString() },
                            framework = verified && model.frameworkNames.Contains(chosen.ContainingAssembly.Identity.Name),
                            receiverType = (verified || sourceBound || sourceServiceSetupBound) && call.Expression is MemberAccessExpressionSyntax access ? TypeName(semantic.GetTypeInfo(access.Expression).Type) : null,
                            // Expression types are useful for View(model) overload
                            // discrimination even when the call target is unavailable.
                            argumentTypes = call.ArgumentList.Arguments.Select(a => TypeName(semantic.GetTypeInfo(a.Expression).Type)).ToArray(),
                            genericArguments = verified ? chosen.TypeArguments.Select(TypeName).ToArray() : null,
                            candidateCount = info.CandidateSymbols.Length }, minimalHandlerTarget, sourceMinimalSetupBound));
                    }
                    foreach (var access in body.DescendantNodes(n=>n==body || !(n is LambdaExpressionSyntax) && !(n is LocalFunctionStatementSyntax)).OfType<MemberAccessExpressionSyntax>()) {
                        var chosen = semantic.GetSymbolInfo(access).Symbol;
                        var receiver = TypeName(semantic.GetTypeInfo(access.Expression).Type);
                        accesses.Add(new { file = tree.FilePath, line = Line(access), column = Column(access), spanLength = access.Span.Length,
                            status = projectSafe && chosen != null && receiver != null ? "RESOLVED" : "UNAVAILABLE", receiverType = receiver });
                    }
                }
            }
            } catch {
                projects.Add(new { file = model.project.path, status = "UNAVAILABLE", errors = -1, reason = "PROJECT_ANALYSIS_FAILED" });
            }
        }
        foreach (var project in projects.OfType<Newtonsoft.Json.Linq.JObject>()) {
            var rejections = PartialRejections.Where(r => (string)r["project"] == (string)project["file"]).ToArray();
            if (rejections.Length > 0) project["partialRejections"] = Newtonsoft.Json.Linq.JArray.FromObject(rejections);
        }
        // Keep the guarded conf-efmodel output hook intact.
        Console.Write(JsonConvert.SerializeObject(new { projects, types, methods, calls, accesses, registrations, constructions, routeTransformers }));
    }
}

// Bounded, offline R44 evaluation. Never execute MSBuild or expand environment
// properties. Every condition is validated, including in an inactive branch.
static class ConfidenceTargetFrameworks
{
    public static string Value(XDocument xml, string name) => xml.Descendants().LastOrDefault(e => e.Name.LocalName == name)?.Value.Trim();
    static int Modern(string tfm) => System.Text.RegularExpressions.Regex.IsMatch(tfm ?? "", @"^net[5-9]\.0$") ? tfm[3] - '0' : -1;
    static int Legacy(string tfm) => System.Text.RegularExpressions.Regex.IsMatch(tfm ?? "", @"^net4\d{1,2}$") ? int.Parse(tfm.Substring(3).PadRight(3, '0')) : -1;
    static int Rank(string tfm) => Modern(tfm) >= 0 ? 10000 + Modern(tfm) : Legacy(tfm);
    static bool Compatible(string target, string consumer) => target == consumer ||
        Modern(target) >= 0 && Modern(consumer) >= Modern(target) ||
        Legacy(target) >= 0 && Legacy(consumer) >= Legacy(target);

    public static string Select(XDocument xml, string consumer = null) {
        var plural = Value(xml, "TargetFrameworks");
        if (plural == null) {
            var single = Value(xml, "TargetFramework");
            var legacy = Value(xml, "TargetFrameworkVersion");
            return single ?? (System.Text.RegularExpressions.Regex.IsMatch(legacy ?? "", @"^v4\.\d(?:\.\d)?$") ? "net" + legacy.Substring(1).Replace(".", "") : null);
        }
        var targets = plural.Split(';').Select(t => t.Trim()).ToArray();
        if (targets.Any(t => Rank(t) < 0) || targets.Distinct().Count() != targets.Length || Value(xml, "TargetFramework") != null) return null;
        return targets.Where(t => consumer == null || Compatible(t, consumer)).OrderByDescending(Rank).FirstOrDefault();
    }

    static bool? Condition(string condition, string target) {
        var comparison = System.Text.RegularExpressions.Regex.Match(condition.Trim(), "^(['\"])\\$\\(TargetFramework\\)\\1\\s*(==|!=)\\s*(['\"])([A-Za-z0-9.\\-]+)\\3$");
        if (comparison.Success) {
            bool equal = string.Equals(target, comparison.Groups[4].Value, StringComparison.OrdinalIgnoreCase);
            return comparison.Groups[2].Value == "==" ? equal : !equal;
        }
        var starts = System.Text.RegularExpressions.Regex.Match(condition.Trim(), "^\\$\\(TargetFramework\\.StartsWith\\((['\"])([A-Za-z0-9.\\-]+)\\1\\)\\)$");
        if (starts.Success) return (target ?? "").StartsWith(starts.Groups[2].Value, StringComparison.Ordinal);
        return null;
    }

    public static XDocument Evaluate(XDocument raw, string target, out bool supported) {
        var xml = new XDocument(raw);
        var nodes = xml.Root.DescendantsAndSelf().ToArray();
        supported = !nodes.Any(e => new[] { "Import", "Choose", "Compile" }.Contains(e.Name.LocalName)) &&
            !nodes.Any(e => e.Attribute("Condition") != null && (e == xml.Root || target == null ||
                Condition((string)e.Attribute("Condition"), target) == null)) &&
            !nodes.Any(e => new[] { "TargetFramework", "TargetFrameworks" }.Contains(e.Name.LocalName) &&
                e.AncestorsAndSelf().Any(a => a.Attribute("Condition") != null));
        if (Value(xml, "TargetFrameworks") != null && target == null) supported = false;
        if (!supported) return xml;
        foreach (var node in nodes.Where(e => e.Attribute("Condition") != null)) {
            if (Condition((string)node.Attribute("Condition"), target) == false) node.Remove();
            else node.Attribute("Condition").Remove();
        }
        if (Value(xml, "TargetFrameworks") != null) {
            foreach (var node in xml.Descendants().Where(e => e.Name.LocalName == "TargetFrameworks").ToArray()) {
                node.Name = node.Name.Namespace + "TargetFramework";
                node.Value = target;
            }
        }
        // Two active versions are not a unique dependency contract.
        if (xml.Descendants().Where(e => e.Name.LocalName == "PackageReference")
            .GroupBy(e => (string)e.Attribute("Include"), StringComparer.OrdinalIgnoreCase)
            .Any(g => g.Count() != 1)) supported = false;
        if (Value(xml, "EnableDefaultCompileItems") == "false") supported = false;
        return xml;
    }
}
