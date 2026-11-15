// Syntax catalog for confidence estimates. This is not runtime/semantic proof.
// Uses the existing offline Roslyn toolchain; never builds or executes input code.
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json;

partial class ConfidenceCatalog
{
    class Source { public string path; public string text; }
    class Request { public Source[] sources; public Source[] projects; public Source[] razorViews; public string[] configurationFiles; public Source[] configurationSources; public Source[] applicationFiles; }
    static Request Input;
    static TypeDeclarationSyntax[] SourceTypes;
    static HashSet<string> SourceTypeNames;
    static Dictionary<SyntaxTree, int> TreeErrorCounts;
    static Dictionary<SyntaxTree, bool> TreeHasErrors;
    static CompilationUnitSyntax[] SourceRoots;
    static ILookup<string, TypeDeclarationSyntax> SourceTypesByName;
    static Dictionary<string, List<TypeDeclarationSyntax>> SourceOwners, SourceNestedOwners;
    static bool GuidFactoryShadowed;
    static SyntaxTree FlowModelTree;
    static SemanticModel FlowModel;
    static readonly Dictionary<(ExpressionSyntax expression, SyntaxNode method, Dictionary<string, string> fields, int depth), string> ExpressionTypes = new();
    // All indexes belong to one immutable catalog request. Lookup order and
    // duplicate declarations match the original SourceTypes.Where predicates.
    static void ClearAnalysisIndexes() {
        SourceTypesByName = null; SourceOwners = null; SourceNestedOwners = null;
        FlowModelTree = null; FlowModel = null; GuidFactoryShadowed = false;
        ExpressionTypes.Clear();
    }
    static IEnumerable<TypeDeclarationSyntax> Owners(string name, bool nested = false) {
        var index = nested ? SourceNestedOwners : SourceOwners;
        return name != null && index.TryGetValue(name, out var result) ? result : Enumerable.Empty<TypeDeclarationSyntax>();
    }
    static bool SourceMapperData(TypeDeclarationSyntax type, bool allowComposition = false) => (type.BaseList==null || allowComposition) && type.TypeParameterList==null && type.AttributeLists.Count==0 && !type.Modifiers.Any(SyntaxKind.PartialKeyword) &&
        (type.ParameterList==null||type.ParameterList.Parameters.All(p=>p.AttributeLists.Count==0&&p.Modifiers.Count==0)) &&
        type.Members.All(m=>m is PropertyDeclarationSyntax p && p.AttributeLists.Count==0 && !p.Modifiers.Any(SyntaxKind.StaticKeyword) && p.AccessorList!=null && p.AccessorList.Accessors.All(a=>a.Body==null&&a.ExpressionBody==null) &&
            (p.Initializer==null || p.Initializer.Value is LiteralExpressionSyntax || p.Initializer.Value.ToString()=="null!" ||
             (allowComposition || p.Type.ToString().StartsWith("List<",StringComparison.Ordinal)) && (p.Initializer.Value is ImplicitObjectCreationExpressionSyntax ic && ic.ArgumentList.Arguments.Count==0 && ic.Initializer==null ||
             p.Initializer.Value is ObjectCreationExpressionSyntax oc && oc.ArgumentList?.Arguments.Count==0 && oc.Initializer==null && oc.Type.ToString()==p.Type.ToString())));
    // R43 source recipes expose syntax facts; consumers still bind the package,
    // source hierarchy, composition root and any competing declarations.
    static bool SourceContextConstruction(TypeDeclarationSyntax type) {
        if (!(type is ClassDeclarationSyntax) || type.ContainsDiagnostics || type.AttributeLists.Count!=0 ||
            type.Modifiers.Any(m=>m.IsKind(SyntaxKind.PartialKeyword)||m.IsKind(SyntaxKind.StaticKeyword)) || type.BaseList?.Types.Count!=1) return false;
        var constructors=type.Members.OfType<ConstructorDeclarationSyntax>().ToArray();
        var parameters=type.ParameterList?.Parameters ?? (constructors.Length==1 ? constructors[0].ParameterList.Parameters : default);
        if (parameters.Count!=1 || parameters[0].AttributeLists.Count!=0 || parameters[0].Modifiers.Count!=0 || parameters[0].Default!=null ||
            !System.Text.RegularExpressions.Regex.IsMatch(parameters[0].Type?.ToString()??"",@"^(?:Microsoft\.EntityFrameworkCore\.)?DbContextOptions(?:<[\w.]+>)?$")) return false;
        var input=parameters[0].Identifier.ValueText;
        bool Forward(ArgumentListSyntax args) => args?.Arguments.Count==1 && args.Arguments[0].NameColon==null && args.Arguments[0].RefKindKeyword.RawKind==0 && args.Arguments[0].Expression is IdentifierNameSyntax id && id.Identifier.ValueText==input;
        if (type.ParameterList!=null) {
            if (constructors.Length!=0 || !(type.BaseList.Types[0] is PrimaryConstructorBaseTypeSyntax primary) || !Forward(primary.ArgumentList)) return false;
        } else {
            var ctor=constructors[0];
            if (ctor.Modifiers.Any(SyntaxKind.StaticKeyword) || !ctor.Modifiers.Any(m=>m.IsKind(SyntaxKind.PublicKeyword)||m.IsKind(SyntaxKind.ProtectedKeyword)) ||
                ctor.Initializer?.ThisOrBaseKeyword.IsKind(SyntaxKind.BaseKeyword)!=true || !Forward(ctor.Initializer.ArgumentList) || ctor.Body?.Statements.Count!=0) return false;
        }
        return type.Members.All(member=>member is ConstructorDeclarationSyntax || member is MethodDeclarationSyntax method && method.Identifier.ValueText=="OnModelCreating" ||
            member is PropertyDeclarationSyntax p && p.AttributeLists.Count==0 && p.Modifiers.Any(SyntaxKind.PublicKeyword) && !p.Modifiers.Any(SyntaxKind.StaticKeyword) &&
            System.Text.RegularExpressions.Regex.IsMatch(p.Type.ToString(),@"^(?:Microsoft\.EntityFrameworkCore\.)?DbSet<[\w.]+>$") &&
            (p.ExpressionBody?.Expression is InvocationExpressionSyntax call && call.ArgumentList.Arguments.Count==0 && call.Expression is GenericNameSyntax name && name.Identifier.ValueText=="Set" && name.TypeArgumentList.Arguments.Count==1 &&
                name.TypeArgumentList.Arguments[0].ToString()==((GenericNameSyntax)(p.Type is QualifiedNameSyntax q ? q.Right : p.Type)).TypeArgumentList.Arguments[0].ToString() ||
             p.ExpressionBody==null && p.AccessorList!=null && p.AccessorList.Accessors.Count==2 && p.AccessorList.Accessors.Any(a=>a.IsKind(SyntaxKind.GetAccessorDeclaration)) && p.AccessorList.Accessors.Any(a=>a.IsKind(SyntaxKind.SetAccessorDeclaration)) &&
             p.AccessorList.Accessors.All(a=>a.Body==null&&a.ExpressionBody==null&&a.Modifiers.Count==0) && (p.Initializer==null||new[]{"null!","default!"}.Contains(p.Initializer.Value.ToString()))));
    }
    static bool MediatorContinuation(MethodDeclarationSyntax method) {
        var parameters=method.ParameterList.Parameters;
        if (method.Identifier.ValueText!="Handle" || parameters.Count!=3 || method.TypeParameterList!=null || method.AttributeLists.Count!=0 || !method.Modifiers.Any(SyntaxKind.PublicKeyword) || method.ContainsDiagnostics || method.Modifiers.Any(m=>m.IsKind(SyntaxKind.VirtualKeyword)||m.IsKind(SyntaxKind.OverrideKeyword)||m.IsKind(SyntaxKind.StaticKeyword)) ||
            parameters.Any(p=>p.Modifiers.Count!=0||p.AttributeLists.Count!=0) ||
            !System.Text.RegularExpressions.Regex.IsMatch(parameters[1].Type?.ToString()??"",@"^(?:MediatR\.)?RequestHandlerDelegate<\w+>$")) return false;
        var next=parameters[1].Identifier.ValueText;
        var response=((parameters[1].Type is QualifiedNameSyntax qualified ? qualified.Right : parameters[1].Type) as GenericNameSyntax)?.TypeArgumentList.Arguments[0].ToString();
        var owner=method.Parent as TypeDeclarationSyntax;
        var frameworkNames=new[]{"Console","ArgumentNullException","Task","System","MediatR","RequestHandlerDelegate","CancellationToken"};
        if(owner?.TypeParameterList?.Parameters.Count!=2 || parameters[0].Type?.ToString()!=owner.TypeParameterList.Parameters[0].Identifier.ValueText ||
            response!=owner.TypeParameterList.Parameters[1].Identifier.ValueText || !new[]{"CancellationToken","System.Threading.CancellationToken"}.Contains(parameters[2].Type?.ToString()) ||
            parameters.Any(p=>frameworkNames.Contains(p.Identifier.ValueText)) || owner.TypeParameterList.Parameters.Any(p=>frameworkNames.Contains(p.Identifier.ValueText)))return false;
        if(response==null || !new[]{"Task<"+response+">","System.Threading.Tasks.Task<"+response+">"}.Contains(method.ReturnType.ToString()))return false;
        bool Next(ExpressionSyntax e) { if((e is AwaitExpressionSyntax)!=method.Modifiers.Any(SyntaxKind.AsyncKeyword))return false; if(e is AwaitExpressionSyntax awaited)e=awaited.Expression; return e is InvocationExpressionSyntax c && c.ArgumentList.Arguments.Count==0 && c.Expression is IdentifierNameSyntax id && id.Identifier.ValueText==next; }
        if (method.ExpressionBody!=null) return Next(method.ExpressionBody.Expression);
        if (method.Body==null || method.Body.Statements.Count==0 || !(method.Body.Statements.Last() is ReturnStatementSyntax ret) || !Next(ret.Expression)) return false;
        foreach(var s in method.Body.Statements.Take(method.Body.Statements.Count-1)) {
            if(s is IfStatementSyntax guard && guard.Else==null &&
                new[]{parameters[0].Identifier.ValueText+"==null",parameters[0].Identifier.ValueText+"isnull"}.Contains(guard.Condition.ToString().Replace(" ","")) &&
                guard.Statement is ThrowStatementSyntax thrown && thrown.Expression is ObjectCreationExpressionSyntax exception &&
                new[]{"ArgumentNullException","System.ArgumentNullException"}.Contains(exception.Type.ToString()) && exception.ArgumentList?.Arguments.Count<=1 &&
                exception.ArgumentList.Arguments.All(a=>a.Expression is LiteralExpressionSyntax || a.Expression is InvocationExpressionSyntax nameofCall && nameofCall.Expression.ToString()=="nameof" && nameofCall.ArgumentList.Arguments.Count==1 && nameofCall.ArgumentList.Arguments[0].Expression.ToString()==parameters[0].Identifier.ValueText))continue;
            if(s is ExpressionStatementSyntax log && log.Expression is InvocationExpressionSyntax logging && logging.Expression is MemberAccessExpressionSyntax logger &&
                new[]{"Console","System.Console"}.Contains(logger.Expression.ToString()) && logger.Name.Identifier.ValueText=="WriteLine" && logging.ArgumentList.Arguments.Count==1 &&
                logging.ArgumentList.Arguments[0].Expression is LiteralExpressionSyntax message && message.IsKind(SyntaxKind.StringLiteralExpression))continue;
            if (!(s is ExpressionStatementSyntax es) || !(es.Expression is InvocationExpressionSyntax call) || !(call.Expression is MemberAccessExpressionSyntax access) ||
                access.Expression.ToString()!="ArgumentNullException" && access.Expression.ToString()!="System.ArgumentNullException" || access.Name.Identifier.ValueText!="ThrowIfNull" ||
                call.ArgumentList.Arguments.Count!=1 || !(call.ArgumentList.Arguments[0].Expression is IdentifierNameSyntax request) || request.Identifier.ValueText!=parameters[0].Identifier.ValueText) return false;
        }
        return true;
    }
    static string Folder(string path) => path.Contains('/') ? path.Substring(0, path.LastIndexOf('/') + 1) : "";
    static int Line(SyntaxNode n) => n.GetLocation().GetLineSpan().StartLinePosition.Line + 1;
    static int TokenLine(SyntaxToken n) => n.GetLocation().GetLineSpan().StartLinePosition.Line + 1;
    // Only a source-certain constant branch may be omitted. Unknown conditions
    // retain both candidates; customer code is never evaluated.
    static bool? Boolean(ExpressionSyntax n) => n is ParenthesizedExpressionSyntax p ? Boolean(p.Expression) :
        n is PrefixUnaryExpressionSyntax u && u.IsKind(SyntaxKind.LogicalNotExpression) ? !Boolean(u.Operand) :
        n != null && n.IsKind(SyntaxKind.TrueLiteralExpression) ? true : n != null && n.IsKind(SyntaxKind.FalseLiteralExpression) ? false : (bool?)null;
    static bool DeadBranch(SyntaxNode n) => n.Ancestors().Any(a =>
        a is IfStatementSyntax i && (Boolean(i.Condition) == false && i.Statement.Span.Contains(n.Span) || Boolean(i.Condition) == true && i.Else?.Span.Contains(n.Span) == true) ||
        a is WhileStatementSyntax w && Boolean(w.Condition) == false && w.Statement.Span.Contains(n.Span) ||
        a is ConditionalExpressionSyntax c && (Boolean(c.Condition) == false && c.WhenTrue.Span.Contains(n.Span) || Boolean(c.Condition) == true && c.WhenFalse.Span.Contains(n.Span)));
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
    static bool UnconditionalTerminator(StatementSyntax s) =>
        s is ReturnStatementSyntax || s is ThrowStatementSyntax || s is GotoStatementSyntax ||
        s is ExpressionStatementSyntax es && (es.Expression is AwaitExpressionSyntax aw ? aw.Expression : es.Expression) is InvocationExpressionSyntax inv && TerminatorCall(inv) ||
        s is BlockSyntax b && b.Statements.Any(UnconditionalTerminator);
    static bool ContainsTerminator(StatementSyntax s) =>
        s.DescendantNodesAndSelf(n => !(n is AnonymousFunctionExpressionSyntax) && !(n is LocalFunctionStatementSyntax))
         .Any(n => n is ReturnStatementSyntax || n is ThrowStatementSyntax || n is GotoStatementSyntax ||
                   n is ThrowExpressionSyntax || n is InvocationExpressionSyntax inv && TerminatorCall(inv));
    static bool DeadHostCall(SyntaxNode call, SyntaxNode root) {
        if (!call.Ancestors().OfType<MethodDeclarationSyntax>().Any()) {
            if (root.DescendantNodes().OfType<GlobalStatementSyntax>().Where(g => g.Span.End <= call.SpanStart).Any(g => UnconditionalTerminator(g.Statement)))
                return true;
        }
        foreach (var block in call.Ancestors().TakeWhile(a => !(a is AnonymousFunctionExpressionSyntax) && !(a is LocalFunctionStatementSyntax)).OfType<BlockSyntax>()) {
            if (block.Statements.Where(s => s.Span.End <= call.SpanStart).Any(UnconditionalTerminator))
                return true;
        }
        return false;
    }
    static CSharpCompilation FlowCompilation;
    static readonly Dictionary<StatementSyntax, bool?> StatementReachability = new Dictionary<StatementSyntax, bool?>();
    // Flow analysis needs no customer binaries. It proves statement reachability,
    // not symbol identity or unconditional execution of a conditional effect.
    static bool? MethodCallReachability(InvocationExpressionSyntax call, MethodDeclarationSyntax method) {
        if (call.Ancestors().TakeWhile(a => a != method).Any(a => a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax)) return null;
        if (method.ExpressionBody != null) return true;
        var statement = call.Ancestors().OfType<StatementSyntax>().FirstOrDefault();
        if (statement == null) return null;
        if (StatementReachability.TryGetValue(statement, out var reachable)) return reachable;
        try {
            if (FlowModelTree != call.SyntaxTree) {
                FlowModelTree = call.SyntaxTree;
                FlowModel = FlowCompilation.GetSemanticModel(call.SyntaxTree);
            }
            var flow = FlowModel.AnalyzeControlFlow(statement);
            reachable = flow != null && flow.Succeeded ? (bool?)flow.StartPointIsReachable : null;
        } catch (ArgumentException) { reachable = null; }
          catch (InvalidOperationException) { reachable = null; }
        StatementReachability[statement] = reachable;
        return reachable;
    }
    // Navigation upgrades require the same flat method block as the effects.
    // Unknown flow falls back only to this restricted source contract.
    static bool StraightMethodCall(InvocationExpressionSyntax call, MethodDeclarationSyntax method) {
        if (call.Ancestors().TakeWhile(a => a != method).Any(a =>
            a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax || a is ConditionalExpressionSyntax ||
            a is SwitchExpressionSyntax || a is BinaryExpressionSyntax binary &&
                (binary.IsKind(SyntaxKind.LogicalAndExpression) || binary.IsKind(SyntaxKind.LogicalOrExpression) || binary.IsKind(SyntaxKind.CoalesceExpression)))) return false;
        if (method.ExpressionBody != null) return true;
        var statement = call.Ancestors().OfType<StatementSyntax>().FirstOrDefault();
        if (statement?.Parent != method.Body || method.Body == null) return false;
        return method.Body.Statements.Where(s => s.SpanStart < statement.SpanStart).All(s =>
            (s is ExpressionStatementSyntax || s is LocalDeclarationStatementSyntax || s is EmptyStatementSyntax) &&
            !s.DescendantNodes().Any(n => n is ConditionalExpressionSyntax || n is SwitchExpressionSyntax || n is ThrowExpressionSyntax ||
                n is AnonymousFunctionExpressionSyntax || n is BinaryExpressionSyntax binary &&
                (binary.IsKind(SyntaxKind.LogicalAndExpression) || binary.IsKind(SyntaxKind.LogicalOrExpression) || binary.IsKind(SyntaxKind.CoalesceExpression))));
    }
    static string Identity(SyntaxNode n) => n == null ? null : string.Concat(n.DescendantTokens().Select(t => t.Text));
    static string Literal(ExpressionSyntax n) => n is LiteralExpressionSyntax l && l.IsKind(SyntaxKind.StringLiteralExpression) ? l.Token.ValueText : null;
    static string ServiceKeyLiteral(ExpressionSyntax expr) => expr is LiteralExpressionSyntax key && key.IsKind(SyntaxKind.StringLiteralExpression) ? JsonConvert.SerializeObject(key.Token.ValueText) :
        expr is LiteralExpressionSyntax number && number.Token.Value is int value ? value.ToString(System.Globalization.CultureInfo.InvariantCulture) :
        expr is LiteralExpressionSyntax character && character.IsKind(SyntaxKind.CharacterLiteralExpression) ? "'" + character.Token.ValueText.Replace("\\", "\\\\").Replace("'", "\\'") + "'" : null;
    // Only startup statements and the one synchronous UseEndpoints callback are
    // executable registration evidence. An arbitrary lambda/helper is not.
    static bool CoreRouteActivation(InvocationExpressionSyntax call, SyntaxNode root) {
        bool Flow(SyntaxNode node) {
            foreach (var ancestor in node.Ancestors()) {
                if (ancestor is GlobalStatementSyntax) return true;
                if (ancestor is MethodDeclarationSyntax method)
                    return method.Identifier.ValueText == "Main" && method.Modifiers.Any(SyntaxKind.StaticKeyword) && (method.Parent as TypeDeclarationSyntax)?.Identifier.ValueText == "Program" ||
                        method.Identifier.ValueText == "Configure" && (method.Parent as TypeDeclarationSyntax)?.Identifier.ValueText == "Startup";
                if (!(ancestor is ExpressionStatementSyntax) && !(ancestor is BlockSyntax) && !(ancestor is EqualsValueClauseSyntax) &&
                    !(ancestor is VariableDeclaratorSyntax) && !(ancestor is VariableDeclarationSyntax) && !(ancestor is LocalDeclarationStatementSyntax)) return false;
                if (ancestor is BlockSyntax block && block.Statements.Where(s=>s.Span.End<=node.SpanStart).Any(ContainsTerminator)) return false;
            }
            return false;
        }
        bool App(ExpressionSyntax receiver, SyntaxNode site) {
            if (!(receiver is IdentifierNameSyntax id)) return false;
            var name=id.Identifier.ValueText;
            var configure=site.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
            if (configure?.Identifier.ValueText == "Configure" && (configure.Parent as TypeDeclarationSyntax)?.Identifier.ValueText == "Startup")
                return configure.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==name && FrameworkType(p.Type,"IApplicationBuilder","Microsoft.AspNetCore.Builder.IApplicationBuilder")) &&
                    !configure.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>Identity(a.Left)==name);
            var declarations=root.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(d=>d.Identifier.ValueText==name).ToArray();
            if (declarations.Length!=1 || declarations[0].Span.End>=site.SpanStart || !(declarations[0].Initializer?.Value is InvocationExpressionSyntax build) ||
                !(build.Expression is MemberAccessExpressionSyntax access) || access.Name.Identifier.ValueText!="Build" || build.ArgumentList.Arguments.Count!=0 ||
                !(access.Expression is IdentifierNameSyntax builder) || !Flow(build)) return false;
            var builders=root.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(d=>d.Identifier.ValueText==builder.Identifier.ValueText).ToArray();
            if (builders.Length!=1 || builders[0].Span.End>=build.SpanStart || !(builders[0].Initializer?.Value is InvocationExpressionSyntax create) ||
                !(create.Expression is MemberAccessExpressionSyntax factory) || Identity(factory.Expression)!="WebApplication" || factory.Name.Identifier.ValueText!="CreateBuilder" || !Flow(create) ||
                (SourceTypeNames != null ? SourceTypeNames.Contains("WebApplication") : SourceTypes.Any(t=>t.Identifier.ValueText=="WebApplication")) || root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias?.Name.Identifier.ValueText=="WebApplication")) return false;
            return !root.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>new[]{name,builder.Identifier.ValueText}.Contains(Identity(a.Left))) &&
                !root.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>!a.RefKindKeyword.IsKind(SyntaxKind.None) && new[]{name,builder.Identifier.ValueText}.Contains(Identity(a.Expression)));
        }
        if (DeadHostCall(call,root) || (TreeHasErrors != null && TreeHasErrors.TryGetValue(root.SyntaxTree, out var hasErr) ? hasErr : root.SyntaxTree.GetDiagnostics().Any(d=>d.Severity==DiagnosticSeverity.Error)) ||
            root.DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia)) || !(call.Expression is MemberAccessExpressionSyntax route)) return false;
        if (call.Parent is ExpressionStatementSyntax && Flow(call)) return App(route.Expression,call);
        var lambda=call.Ancestors().OfType<LambdaExpressionSyntax>().FirstOrDefault();
        if (lambda==null || !lambda.AsyncKeyword.IsKind(SyntaxKind.None) || !(lambda.Parent is ArgumentSyntax arg) || !(arg.Parent?.Parent is InvocationExpressionSyntax outer) ||
            !(outer.Expression is MemberAccessExpressionSyntax endpoints) || endpoints.Name.Identifier.ValueText!="UseEndpoints" ||
            outer.ArgumentList.Arguments.Count!=1 || !(outer.Parent is ExpressionStatementSyntax) || !Flow(outer) || !App(endpoints.Expression,outer)) return false;
        var parameter=lambda is SimpleLambdaExpressionSyntax simple ? simple.Parameter : lambda is ParenthesizedLambdaExpressionSyntax parens && parens.ParameterList.Parameters.Count==1 ? parens.ParameterList.Parameters[0] : null;
        if (parameter==null || Identity(route.Expression)!=parameter.Identifier.ValueText) return false;
        for (var parent=call.Parent; parent!=lambda; parent=parent?.Parent) {
            if (!(parent is ExpressionStatementSyntax) && !(parent is BlockSyntax)) return false;
            if (parent is BlockSyntax block && block.Statements.Where(s=>s.Span.End<=call.SpanStart).Any(ContainsTerminator)) return false;
        }
        return !lambda.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>Identity(a.Left)==parameter.Identifier.ValueText) &&
            !lambda.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>!a.RefKindKeyword.IsKind(SyntaxKind.None) && Identity(a.Expression)==parameter.Identifier.ValueText);
    }
    // Only a preceding, unique top-level const string literal extends the
    // startup route recipe. StaticText's broader folding is not authority.
    static string CoreRouteText(ExpressionSyntax expression, InvocationExpressionSyntax call, SyntaxNode root) {
        if (Literal(expression) is string literal) return literal;
        if (!(expression is IdentifierNameSyntax id) || !(call.Parent is ExpressionStatementSyntax statement) ||
            !(statement.Parent is GlobalStatementSyntax) || root.DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia))) return null;
        var declarations = root.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==id.Identifier.ValueText).ToArray();
        if (declarations.Length!=1 || declarations[0].SpanStart>=call.SpanStart ||
            !(declarations[0].Parent is VariableDeclarationSyntax declaration) || !(declaration.Type is PredefinedTypeSyntax keyword) || !keyword.Keyword.IsKind(SyntaxKind.StringKeyword) ||
            !(declaration.Parent is LocalDeclarationStatementSyntax local) || !local.Modifiers.Any(SyntaxKind.ConstKeyword) || !(local.Parent is GlobalStatementSyntax)) return null;
        bool ContainsName(SyntaxNode node) => node.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().Any(n=>n.Identifier.ValueText==id.Identifier.ValueText);
        if (root.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>ContainsName(a.Left)) ||
            root.DescendantNodes().OfType<PrefixUnaryExpressionSyntax>().Any(p=>(p.IsKind(SyntaxKind.PreIncrementExpression)||p.IsKind(SyntaxKind.PreDecrementExpression))&&ContainsName(p.Operand)) ||
            root.DescendantNodes().OfType<PostfixUnaryExpressionSyntax>().Any(p=>ContainsName(p.Operand)) ||
            root.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>!a.RefKindKeyword.IsKind(SyntaxKind.None)&&ContainsName(a.Expression))) return null;
        return Literal(declarations[0].Initializer?.Value);
    }
    static bool FrameworkType(TypeSyntax type, string name, string qualified) {
        var text = type?.ToString().Replace("global::", "");
        if (text != name && text != qualified) return false;
        var root = text.Split('.')[0];
        if (type.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias?.Name.Identifier.ValueText==root)) return false;
        return text != name || !(SourceTypeNames != null ? SourceTypeNames.Contains(name) : SourceTypes.Any(t=>t.Identifier.ValueText==name));
    }
    // Restricted constant folding: no evaluation of input assemblies or code.
    static string StaticText(ExpressionSyntax n, SyntaxNode scope, bool dynamic = false, int depth = 0) {
        if (n == null || depth > 8) return null;
        if (Literal(n) is string literal) return literal;
        if (n is ParenthesizedExpressionSyntax par) return StaticText(par.Expression, scope, dynamic, depth + 1);
        if (n is InterpolatedStringExpressionSyntax interpolation) {
            var parts = interpolation.Contents.Select(c => c is InterpolatedStringTextSyntax text ? text.TextToken.ValueText :
                c is InterpolationSyntax value ? StaticText(value.Expression, scope, dynamic, depth + 1) ?? (dynamic ? "{dynamic}" : null) : null).ToArray();
            return parts.Any(p => p == null) ? null : string.Concat(parts);
        }
        if (n is BinaryExpressionSyntax binary && binary.IsKind(SyntaxKind.AddExpression)) {
            var left = StaticText(binary.Left, scope, dynamic, depth + 1); var right = StaticText(binary.Right, scope, dynamic, depth + 1);
            return left == null || right == null ? null : left + right;
        }
        if (n is MemberAccessExpressionSyntax memberConstant) {
            var rootName = memberConstant.Expression.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().FirstOrDefault()?.Identifier.ValueText;
            var currentMethod = scope.AncestorsAndSelf().OfType<MethodDeclarationSyntax>().FirstOrDefault();
            var currentType = scope.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault();
            if (rootName != null && (currentMethod?.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==rootName)==true ||
                currentMethod?.DescendantNodes().OfType<VariableDeclaratorSyntax>().Any(v=>v.Identifier.ValueText==rootName)==true ||
                currentType?.Members.OfType<PropertyDeclarationSyntax>().Any(p=>p.Identifier.ValueText==rootName)==true ||
                currentType?.Members.OfType<FieldDeclarationSyntax>().SelectMany(f=>f.Declaration.Variables).Any(v=>v.Identifier.ValueText==rootName)==true)) return null;
            var ownerName = memberConstant.Expression.ToString().Replace("global::", "");
            var owners = SourceTypes.Where(t => t.Identifier.ValueText == ownerName ||
                string.Join(".", t.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(p => p.Name.ToString()).Concat(new[] { t.Identifier.ValueText })) == ownerName).ToArray();
            if (owners.Length == 1 && !owners[0].SyntaxTree.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(t => t.IsKind(SyntaxKind.IfDirectiveTrivia))) {
                var constants = owners[0].Members.OfType<FieldDeclarationSyntax>().Where(f => f.Modifiers.Any(SyntaxKind.ConstKeyword)).SelectMany(f => f.Declaration.Variables).Where(v => v.Identifier.ValueText == memberConstant.Name.Identifier.ValueText).ToArray();
                if (constants.Length == 1) return StaticText(constants[0].Initializer?.Value, owners[0], dynamic, depth + 1);
            }
        }
        if (n is IdentifierNameSyntax id) {
            // Parameters and mutable locals shadow class constants.
            var method = scope.AncestorsAndSelf().OfType<MethodDeclarationSyntax>().FirstOrDefault();
            if (method?.ParameterList.Parameters.Any(p => p.Identifier.ValueText == id.Identifier.ValueText) == true) return dynamic ? "{dynamic}" : null;
            var locals = method?.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v => v.Identifier.ValueText == id.Identifier.ValueText).ToArray();
            if (locals?.Length > 0) {
                if (locals.Length != 1 || !(locals[0].Parent?.Parent is LocalDeclarationStatementSyntax local) || !local.Modifiers.Any(SyntaxKind.ConstKeyword)) return null;
                return StaticText(locals[0].Initializer?.Value, scope, dynamic, depth + 1);
            }
            var owner = scope.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault();
            var fields = owner?.Members.OfType<FieldDeclarationSyntax>().Where(f => f.Modifiers.Any(SyntaxKind.ConstKeyword))
                .SelectMany(f => f.Declaration.Variables).Where(v => v.Identifier.ValueText == id.Identifier.ValueText).ToArray();
            if (fields?.Length == 1) return StaticText(fields[0].Initializer?.Value, scope, dynamic, depth + 1);
            if (method == null && owner == null) {
                var globals = scope.SyntaxTree.GetRoot().DescendantNodes().OfType<GlobalStatementSyntax>().Select(g => g.Statement).OfType<LocalDeclarationStatementSyntax>()
                    .Where(l => l.Modifiers.Any(SyntaxKind.ConstKeyword)).SelectMany(l => l.Declaration.Variables).Where(v => v.Identifier.ValueText == id.Identifier.ValueText).ToArray();
                if (globals.Length == 1) return StaticText(globals[0].Initializer?.Value, scope, dynamic, depth + 1);
            }
        }
        return null;
    }
    static string ExtractHttpAddress(ExpressionSyntax expr, SyntaxNode scope, int depth = 0) {
        if (expr == null || depth > 6) return null;
        if (expr is ParenthesizedExpressionSyntax par) return ExtractHttpAddress(par.Expression, scope, depth + 1);
        if (expr is PostfixUnaryExpressionSyntax post && post.IsKind(SyntaxKind.SuppressNullableWarningExpression)) return ExtractHttpAddress(post.Operand, scope, depth + 1);
        var text = StaticText(expr, scope);
        if (text != null) return text;
        if (expr is IdentifierNameSyntax id) {
            var rootNode = ConfigScope(scope);
            var name = id.Identifier.ValueText;
            var locals = rootNode.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v => v.Identifier.ValueText == name).ToArray();
            if (locals.Length == 1 && !rootNode.DescendantNodes().OfType<ParameterSyntax>().Any(p => p.Identifier.ValueText == name) &&
                ConfigVariableStable(name, rootNode) && locals[0].SpanStart < expr.SpanStart && locals[0].Initializer?.Value != null &&
                !locals[0].Ancestors().TakeWhile(a => a != rootNode).Any(a => a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is SwitchStatementSyntax || a is SwitchExpressionSyntax))
                return ExtractHttpAddress(locals[0].Initializer.Value, locals[0], depth + 1);
        }
        return null;
    }
    static SyntaxNode ConfigScope(SyntaxNode scope) =>
        scope.AncestorsAndSelf().OfType<BaseMethodDeclarationSyntax>().FirstOrDefault() ?? (SyntaxNode)scope.SyntaxTree.GetRoot();
    static bool ConfigType(TypeSyntax type) => type != null &&
        (FrameworkType(type, "IConfiguration", "Microsoft.Extensions.Configuration.IConfiguration") ||
         FrameworkType(type, "ConfigurationManager", "Microsoft.Extensions.Configuration.ConfigurationManager"));
    static bool ConfigVariableStable(string name, SyntaxNode root) =>
        !root.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => a.Left.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().Any(id => id.Identifier.ValueText == name)) &&
        !root.DescendantNodes().OfType<ArgumentSyntax>().Any(a => !a.RefKindKeyword.IsKind(SyntaxKind.None) && a.Expression.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().Any(id => id.Identifier.ValueText == name)) &&
        !root.DescendantNodes().OfType<RefExpressionSyntax>().Any(r => r.Expression.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().Any(id => id.Identifier.ValueText == name));
    static bool IsRootConfigReceiver(ExpressionSyntax receiver, SyntaxNode scope) {
        var rootNode = ConfigScope(scope);
        var owner = scope.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault();
        if (receiver is InvocationExpressionSyntax reqCall && reqCall.ArgumentList.Arguments.Count == 0 &&
            reqCall.Expression is MemberAccessExpressionSyntax reqMa && reqMa.Name is GenericNameSyntax reqGen &&
            reqGen.Identifier.ValueText == "GetRequiredService" && reqGen.TypeArgumentList.Arguments.Count == 1 &&
            ConfigType(reqGen.TypeArgumentList.Arguments[0]) && reqMa.Expression is IdentifierNameSyntax spId) {
            var lambda = scope.AncestorsAndSelf().OfType<ParenthesizedLambdaExpressionSyntax>().FirstOrDefault();
            if (lambda != null && lambda.ParameterList.Parameters.Count == 2 &&
                lambda.ParameterList.Parameters[0].Identifier.ValueText == spId.Identifier.ValueText &&
                ConfigVariableStable(spId.Identifier.ValueText, rootNode)) return true;
        }
        if (receiver is MemberAccessExpressionSyntax member && member.Name.Identifier.ValueText == "Configuration" &&
            member.Expression is IdentifierNameSyntax builder) {
            var name = builder.Identifier.ValueText;
            var locals = rootNode.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v => v.Identifier.ValueText == name).ToArray();
            if (locals.Length != 1 || !ConfigVariableStable(name, rootNode) ||
                rootNode.DescendantNodes().OfType<ParameterSyntax>().Any(p => p.Identifier.ValueText == name) ||
                locals[0].SpanStart >= receiver.SpanStart ||
                !(locals[0].Initializer?.Value is InvocationExpressionSyntax create) ||
                !(create.Expression is MemberAccessExpressionSyntax factory)) return false;
            // Bounded builder recipe: exact framework factory, never a name substring.
            var type = factory.Expression.ToString().Replace("global::", "");
            var method = factory.Name.Identifier.ValueText;
            var factoryName = type.Split('.').Last();
            if ((SourceTypeNames != null ? SourceTypeNames.Contains(factoryName) : SourceTypes.Any(t => t.Identifier.ValueText == factoryName)) ||
                rootNode.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u => u.Alias?.Name.Identifier.ValueText == type.Split('.')[0]) ||
                rootNode.DescendantNodes().OfType<VariableDeclaratorSyntax>().Any(v => v.Identifier.ValueText == factoryName) ||
                rootNode.DescendantNodes().OfType<ParameterSyntax>().Any(p => p.Identifier.ValueText == factoryName)) return false;
            return method == "CreateBuilder" && (type == "WebApplication" || type == "Microsoft.AspNetCore.Builder.WebApplication") ||
                method == "CreateApplicationBuilder" && (type == "Host" || type == "Microsoft.Extensions.Hosting.Host");
        }
        var id = receiver as IdentifierNameSyntax;
        var thisMember = receiver as MemberAccessExpressionSyntax;
        var memberName = id?.Identifier.ValueText ?? (thisMember?.Expression is ThisExpressionSyntax ? thisMember.Name.Identifier.ValueText : null);
        if (memberName == null) return false;
        // Locals and lambda parameters shadow fields/properties, regardless of spelling.
        if (id != null) {
            if (rootNode.DescendantNodes().OfType<VariableDeclaratorSyntax>().Any(v => v.Identifier.ValueText == memberName)) return false;
            var parameters = rootNode.DescendantNodes().OfType<ParameterSyntax>().Where(p => p.Identifier.ValueText == memberName).ToArray();
            if (parameters.Length > 0) return parameters.Length == 1 && ConfigType(parameters[0].Type) && ConfigVariableStable(memberName, rootNode);
        }
        var prop = owner?.Members.OfType<PropertyDeclarationSyntax>().FirstOrDefault(p => p.Identifier.ValueText == memberName);
        if (prop != null) return ConfigType(prop.Type) && prop.Initializer == null && prop.ExpressionBody == null &&
            prop.AccessorList != null && prop.AccessorList.Accessors.All(a => a.Body == null && a.ExpressionBody == null);
        var field = owner?.Members.OfType<FieldDeclarationSyntax>().FirstOrDefault(f => f.Declaration.Variables.Any(v => v.Identifier.ValueText == memberName));
        return field != null && ConfigType(field.Declaration.Type) && field.Declaration.Variables.All(v => v.Initializer == null);
    }
    static string ConfigPrefix(ExpressionSyntax receiver, SyntaxNode scope, int depth = 0) {
        if (receiver == null || depth > 6) return null;
        if (receiver is ParenthesizedExpressionSyntax par) return ConfigPrefix(par.Expression, scope, depth + 1);
        if (IsRootConfigReceiver(receiver, scope)) return "";
        if (receiver is InvocationExpressionSyntax call && call.Expression is MemberAccessExpressionSyntax ma &&
            new[] { "GetSection", "GetRequiredSection" }.Contains(ma.Name.Identifier.ValueText) && call.ArgumentList.Arguments.Count == 1) {
            var prefix = ConfigPrefix(ma.Expression, scope, depth + 1);
            var section = StaticText(call.ArgumentList.Arguments[0].Expression, scope);
            return prefix == null || section == null ? null : prefix.Length == 0 ? section : prefix + ":" + section;
        }
        if (receiver is IdentifierNameSyntax id) {
            var rootNode = ConfigScope(scope);
            var name = id.Identifier.ValueText;
            var locals = rootNode.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v => v.Identifier.ValueText == name).ToArray();
            if (locals.Length != 1 || rootNode.DescendantNodes().OfType<ParameterSyntax>().Any(p => p.Identifier.ValueText == name) ||
                !ConfigVariableStable(name, rootNode) || locals[0].SpanStart >= receiver.SpanStart ||
                !(locals[0].Parent?.Parent is LocalDeclarationStatementSyntax declaration) ||
                !(declaration.Parent is GlobalStatementSyntax || declaration.Parent is BlockSyntax block && block.Span.Contains(receiver.Span))) return null;
            return ConfigPrefix(locals[0].Initializer?.Value, scope, depth + 1);
        }
        return null;
    }
    static string ExtractConfigKey(ExpressionSyntax expr, SyntaxNode scope, int depth = 0) {
        if (expr == null || depth > 6) return null;
        if (expr is ParenthesizedExpressionSyntax par) return ExtractConfigKey(par.Expression, scope, depth + 1);
        if (expr is PostfixUnaryExpressionSyntax post && post.IsKind(SyntaxKind.SuppressNullableWarningExpression)) return ExtractConfigKey(post.Operand, scope, depth + 1);
        if (expr is BinaryExpressionSyntax coalesce && coalesce.IsKind(SyntaxKind.CoalesceExpression) && ExtractHttpAddress(coalesce.Right, scope, depth + 1) != null)
            return ExtractConfigKey(coalesce.Left, scope, depth + 1);
        if (expr is IdentifierNameSyntax id) {
            var rootNode = ConfigScope(scope);
            var name = id.Identifier.ValueText;
            var locals = rootNode.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v => v.Identifier.ValueText == name).ToArray();
            if (locals.Length == 1 && !rootNode.DescendantNodes().OfType<ParameterSyntax>().Any(p => p.Identifier.ValueText == name) &&
                ConfigVariableStable(name, rootNode) && locals[0].SpanStart < expr.SpanStart && locals[0].Initializer?.Value != null &&
                !locals[0].Ancestors().TakeWhile(a => a != rootNode).Any(a => a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is SwitchStatementSyntax || a is SwitchExpressionSyntax))
                return ExtractConfigKey(locals[0].Initializer.Value, locals[0], depth + 1);
            return null;
        }
        if (expr is ElementAccessExpressionSyntax elem && elem.ArgumentList.Arguments.Count == 1) {
            if (elem.Expression.ToString().Contains("Environment")) return null;
            var key = StaticText(elem.ArgumentList.Arguments[0].Expression, scope);
            if (key == null) return null;
            var prefix = ConfigPrefix(elem.Expression, scope);
            return prefix == null ? null : prefix.Length == 0 ? key : prefix + ":" + key;
        }
        if (expr is InvocationExpressionSyntax inv && inv.Expression is MemberAccessExpressionSyntax ma) {
            if (ma.Name.Identifier.ValueText == "GetEnvironmentVariable" || ma.Expression.ToString().Contains("Environment")) return null;
            if (ma.Name.Identifier.ValueText == "GetValue" && inv.ArgumentList.Arguments.Count >= 1) {
                var key = StaticText(inv.ArgumentList.Arguments[0].Expression, scope);
                if (key == null) return null;
                var prefix = ConfigPrefix(ma.Expression, scope);
                return prefix == null ? null : prefix.Length == 0 ? key : prefix + ":" + key;
            }
        }
        if (expr is MemberAccessExpressionSyntax valMa && valMa.Name.Identifier.ValueText == "Value" && valMa.Expression is InvocationExpressionSyntax secCall2 && secCall2.Expression is MemberAccessExpressionSyntax secMa2 && new[] { "GetSection", "GetRequiredSection" }.Contains(secMa2.Name.Identifier.ValueText) && secCall2.ArgumentList.Arguments.Count == 1)
            return ConfigPrefix(secCall2, scope);
        return null;
    }
    static bool RegistrationTerminator(StatementSyntax statement) => statement
        .DescendantNodesAndSelf(n => !(n is AnonymousFunctionExpressionSyntax) && !(n is LocalFunctionStatementSyntax))
        .Any(n => n is ReturnStatementSyntax || n is ThrowStatementSyntax || n is ThrowExpressionSyntax || n is GotoStatementSyntax);
    static bool RegistrationActivationUncertain(SyntaxNode node) => node.Ancestors().Any(a =>
        a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax ||
        a is BinaryExpressionSyntax binary && (binary.IsKind(SyntaxKind.LogicalAndExpression) || binary.IsKind(SyntaxKind.LogicalOrExpression) || binary.IsKind(SyntaxKind.CoalesceExpression))) ||
        node.Ancestors().OfType<BlockSyntax>().Any(b => b.Statements.Where(s => s.Span.End <= node.SpanStart).Any(RegistrationTerminator)) ||
        (!node.Ancestors().OfType<MethodDeclarationSyntax>().Any() && node.SyntaxTree.GetRoot().DescendantNodes().OfType<GlobalStatementSyntax>()
            .Where(g => g.Span.End <= node.SpanStart).Any(g => RegistrationTerminator(g.Statement)));
    static object HttpCall(InvocationExpressionSyntax call, MethodDeclarationSyntax method, Dictionary<string,string> fields) {
        if (!(call.Expression is MemberAccessExpressionSyntax access)) return null;
        var name = access.Name.Identifier.ValueText;
        if (!new[] { "GetAsync", "GetStringAsync", "GetFromJsonAsync", "PostAsync", "PostAsJsonAsync", "PutAsync", "PutAsJsonAsync", "DeleteAsync", "DeleteFromJsonAsync", "PatchAsync", "SendAsync" }.Contains(name)) return null;
        var receiver = ExpressionType(access.Expression, method, fields);
        ExpressionSyntax initializer = access.Expression as InvocationExpressionSyntax;
        var receiverKey = access.Expression.ToString().Replace("this.", "");
        if (access.Expression is IdentifierNameSyntax || access.Expression is MemberAccessExpressionSyntax thisField && thisField.Expression is ThisExpressionSyntax) {
            var variables = method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v => v.Identifier.ValueText == receiverKey).ToArray();
            if (variables.Length == 1) initializer = variables[0].Initializer?.Value;
            else {
                var type = method.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
                var assignments = type?.Members.OfType<ConstructorDeclarationSyntax>().SelectMany(c => c.DescendantNodes().OfType<AssignmentExpressionSyntax>())
                    .Where(a => a.Left.ToString().Replace("this.", "") == receiverKey).ToArray();
                if (assignments?.Length == 1) initializer = assignments[0].Right;
                else if ((assignments == null || assignments.Length == 0) && type != null) initializer = type.Members.OfType<FieldDeclarationSyntax>().SelectMany(f => f.Declaration.Variables).FirstOrDefault(v => v.Identifier.ValueText == receiverKey)?.Initializer?.Value;
            }
        }
        var factory = initializer as InvocationExpressionSyntax;
        var factoryAccess = factory?.Expression as MemberAccessExpressionSyntax;
        var factoryType = factoryAccess == null ? null : ExpressionType(factoryAccess.Expression, method, fields);
        if (factoryType == null && factoryAccess?.Expression is IdentifierNameSyntax factoryId) {
            var constructor = factory.Ancestors().OfType<ConstructorDeclarationSyntax>().FirstOrDefault();
            factoryType = constructor?.ParameterList.Parameters.FirstOrDefault(p => p.Identifier.ValueText == factoryId.Identifier.ValueText)?.Type?.ToString();
        }
        var viaFactory = factoryAccess?.Name.Identifier.ValueText == "CreateClient" &&
            new[] { "IHttpClientFactory", "System.Net.Http.IHttpClientFactory" }.Contains(factoryType);
        if (!new[] { "HttpClient", "System.Net.Http.HttpClient" }.Contains(receiver) && !viaFactory) return null;
        var verb = name.StartsWith("Get") ? "GET" : name.StartsWith("Post") ? "POST" : name.StartsWith("Put") ? "PUT" : name.StartsWith("Delete") ? "DELETE" : name.StartsWith("Patch") ? "PATCH" : null;
        var destination = call.ArgumentList.Arguments.FirstOrDefault()?.Expression;
        if (name == "SendAsync") {
            var request = destination as ObjectCreationExpressionSyntax;
            if (destination is IdentifierNameSyntax requestId) {
                var declarations = method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v => v.Identifier.ValueText == requestId.Identifier.ValueText).ToArray();
                if (declarations.Length == 1 && !method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => a.Left.ToString().StartsWith(requestId.Identifier.ValueText))) request = declarations[0].Initializer?.Value as ObjectCreationExpressionSyntax;
            }
            if (request != null && FrameworkType(request.Type,"HttpRequestMessage","System.Net.Http.HttpRequestMessage") && request.ArgumentList?.Arguments.Count == 2 &&
                request.Initializer?.Expressions.OfType<AssignmentExpressionSyntax>().Any(a => new[] { "RequestUri", "Method" }.Contains(a.Left.ToString())) != true) {
                var httpMethod = request.ArgumentList.Arguments[0].Expression as MemberAccessExpressionSyntax;
                var root = httpMethod?.Expression.ToString().Split('.')[0];
                var shadowed = root != null && (method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==root) || method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Any(v=>v.Identifier.ValueText==root) ||
                    fields.ContainsKey(root) || (SourceTypeNames != null ? SourceTypeNames.Contains(root) : SourceTypes.Any(t=>t.Identifier.ValueText==root)) || method.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias?.Name.Identifier.ValueText==root));
                if (!shadowed && (httpMethod?.Expression.ToString() == "HttpMethod" || httpMethod?.Expression.ToString() == "System.Net.Http.HttpMethod")) verb = httpMethod.Name.Identifier.ValueText.ToUpperInvariant();
                destination = request.ArgumentList.Arguments[1].Expression;
            } else destination = null;
        }
        var mutated = method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => a.Left.ToString() == access.Expression.ToString());
        var receiverName = access.Expression.ToString().Replace("this.", "");
        var ownerType = method.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
        var addressAssignments = method.DescendantNodes().OfType<AssignmentExpressionSyntax>()
            .Concat(ownerType?.Members.OfType<ConstructorDeclarationSyntax>().SelectMany(c => c.DescendantNodes().OfType<AssignmentExpressionSyntax>()) ?? Enumerable.Empty<AssignmentExpressionSyntax>())
            .Where(a => a.Left.ToString().Replace("this.", "") == receiverName + ".BaseAddress").ToArray();
        if (initializer is ObjectCreationExpressionSyntax clientCreation && clientCreation.Initializer != null)
            addressAssignments = addressAssignments.Concat(clientCreation.Initializer.Expressions.OfType<AssignmentExpressionSyntax>().Where(a => a.Left.ToString() == "BaseAddress")).ToArray();
        var addressExpression = addressAssignments.Length == 1 && addressAssignments[0].Right is ObjectCreationExpressionSyntax addressUri && FrameworkType(addressUri.Type,"Uri","System.Uri") ? addressUri.ArgumentList?.Arguments.FirstOrDefault()?.Expression : null;
        var otherAddressWrites = ownerType?.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => a.Left.ToString().Replace("this.", "") == receiverName + ".BaseAddress" &&
            a.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault() is MethodDeclarationSyntax other && other != method) == true;
        var addressUncertain = otherAddressWrites || addressAssignments.Length > 1 || addressAssignments.Any(a =>
            a.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault() == method && a.SpanStart > call.SpanStart ||
            a.Ancestors().TakeWhile(p => !(p is MethodDeclarationSyntax) && !(p is ConstructorDeclarationSyntax)).Any(p => p is IfStatementSyntax || p is LambdaExpressionSyntax || p is LocalFunctionStatementSyntax || p is ConditionalExpressionSyntax));
        var pathTypes = destination is InterpolatedStringExpressionSyntax interpolated ? interpolated.Contents.OfType<InterpolationSyntax>()
            .Where(i => StaticText(i.Expression, call) == null).Select(i => i.FormatClause == null && i.AlignmentClause == null && (i.Expression is IdentifierNameSyntax || i.Expression is MemberAccessExpressionSyntax) ? ExpressionType(i.Expression, method, fields) : null).ToArray() : Array.Empty<string>();
        var parameterInterpolated = StaticText(destination, call, false) != null || (destination is InterpolatedStringExpressionSyntax paramInterp &&
            paramInterp.Contents.OfType<InterpolationSyntax>().Where(i => StaticText(i.Expression, call, false) == null).All(i => {
                if (i.FormatClause != null || i.AlignmentClause != null) return false;
                ExpressionSyntax rootExpr = i.Expression;
                while (rootExpr is MemberAccessExpressionSyntax rMa) rootExpr = rMa.Expression;
                if (!(rootExpr is IdentifierNameSyntax rId)) return false;
                var pName = rId.Identifier.ValueText;
                return method?.ParameterList.Parameters.Any(p => p.Identifier.ValueText == pName) == true &&
                    !method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => a.Left.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().Any(id => id.Identifier.ValueText == pName));
            }));
        var typedOwner = fields.ContainsKey(receiverKey) && initializer is IdentifierNameSyntax injected &&
            initializer.Ancestors().OfType<ConstructorDeclarationSyntax>().FirstOrDefault()?.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==injected.Identifier.ValueText &&
                p.Type != null && FrameworkType(p.Type,"HttpClient","System.Net.Http.HttpClient")) == true ||
            fields.ContainsKey(receiverKey) && ownerType?.ParameterList != null && !ownerType.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => a.Left.ToString().Replace("this.", "") == receiverKey) &&
            ownerType.ParameterList.Parameters.Any(p => (p.Identifier.ValueText == receiverKey || initializer is IdentifierNameSyntax initId && p.Identifier.ValueText == initId.Identifier.ValueText) && p.Type != null && FrameworkType(p.Type,"HttpClient","System.Net.Http.HttpClient"));
        return new { verb, path = mutated ? null : StaticText(destination, call, true), pathTypes, parameterInterpolated, baseAddress = StaticText(addressExpression, call), baseAddressUncertain = addressUncertain, typedOwner,
            activationUncertain = call.Ancestors().TakeWhile(a=>a!=method).Any(a=>a is LambdaExpressionSyntax || a is LocalFunctionStatementSyntax || a is IfStatementSyntax || a is ConditionalExpressionSyntax),
            clientName = viaFactory && factory.ArgumentList.Arguments.Count == 1 ? StaticText(factory.ArgumentList.Arguments[0].Expression, factory) : null,
            clientNameUncertain = viaFactory && factory.ArgumentList.Arguments.Count > 0 && StaticText(factory.ArgumentList.Arguments[0].Expression, factory) == null,
            setupLine = viaFactory ? Line(factory) : 0, setupColumn = viaFactory ? factory.GetLocation().GetLineSpan().StartLinePosition.Character : 0, setupSpanLength = viaFactory ? factory.Span.Length : 0,
            factory = viaFactory, receiverType = receiver };
    }
    static AssignmentExpressionSyntax OutputTagAssignment(TypeDeclarationSyntax type) {
        var assignments = type.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a => {
            var method = a.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
            return method != null && new[] { "Process", "ProcessAsync" }.Contains(method.Identifier.ValueText) &&
                a.Left is MemberAccessExpressionSyntax ma && ma.Name.Identifier.ValueText == "TagName" &&
                ma.Expression is IdentifierNameSyntax receiver && receiver.Identifier.ValueText == method.ParameterList.Parameters.LastOrDefault()?.Identifier.ValueText;
        }).ToArray();
        if (assignments.Length != 1 || assignments[0].Ancestors().TakeWhile(n => !(n is MethodDeclarationSyntax)).Any(n => !(n is BlockSyntax) && !(n is ExpressionStatementSyntax))) return null;
        return assignments[0];
    }
    static string OutputTagName(TypeDeclarationSyntax type) => Literal(OutputTagAssignment(type)?.Right);
    static bool VisibilityOnly(SyntaxNode call, TypeDeclarationSyntax type) {
        // A literal fragment has a fixed origin even if a simple if determines
        // whether it is visible. Replacement branches/loops/opaque producers
        // cannot use this rule. Never evaluate the visibility condition.
        var method = call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        if (method == null || !new[] { "Process", "ProcessAsync" }.Contains(method.Identifier.ValueText)) return false;
        var output = method.ParameterList.Parameters.LastOrDefault()?.Identifier.ValueText;
        bool HasOutput(SyntaxNode n) => n != null && n.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().Any(i => i.Identifier.ValueText == output);
        if (output == null || method.DescendantNodes().OfType<InvocationExpressionSyntax>().Any(c =>
            c.ArgumentList.Arguments.Any(a => HasOutput(a.Expression)) ||
            c.Expression is MemberAccessExpressionSyntax member && HasOutput(member.Expression) &&
            !new[] { "AppendHtml", "SetHtmlContent", "SetAttribute" }.Contains(member.Name.Identifier.ValueText))) return false;
        if (method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => HasOutput(a.Left) &&
            !(a.Left is MemberAccessExpressionSyntax tag && tag.Name.Identifier.ValueText == "TagName" && OutputTagName(type) != null))) return false;
        if (call.Ancestors().TakeWhile(n => n != method).Any(n =>
            n is ElseClauseSyntax || n is IfStatementSyntax branch && branch.Else != null || n is SwitchStatementSyntax || n is ConditionalExpressionSyntax ||
            n is SwitchExpressionSyntax || n is ForStatementSyntax || n is ForEachStatementSyntax || n is WhileStatementSyntax || n is DoStatementSyntax || n is TryStatementSyntax || n is AnonymousFunctionExpressionSyntax)) return false;
        if (type.DescendantNodes().OfType<InvocationExpressionSyntax>().Any(c => c.Expression is MemberAccessExpressionSyntax ma && new[] { "SuppressOutput", "Clear", "RemoveAll" }.Contains(ma.Name.Identifier.ValueText))) return false;
        var writes = type.DescendantNodes().OfType<InvocationExpressionSyntax>().Where(c => c.Expression is MemberAccessExpressionSyntax ma && new[] { "AppendHtml", "SetHtmlContent" }.Contains(ma.Name.Identifier.ValueText)).ToArray();
        if (writes.Any(c => c.ArgumentList.Arguments.Any(a => Literal(a.Expression) == null))) return false;
        if (writes.Any(c => c.Expression is MemberAccessExpressionSyntax ma && ma.Name.Identifier.ValueText == "SetHtmlContent") && writes.Length > 1) return false;
        if (call is InvocationExpressionSyntax invocation && invocation.Expression is MemberAccessExpressionSyntax setter && setter.Name.Identifier.ValueText == "SetAttribute") {
            var attribute = invocation.ArgumentList.Arguments.Count == 2 ? Literal(invocation.ArgumentList.Arguments[0].Expression) : null;
            if (attribute == null || type.DescendantNodes().OfType<InvocationExpressionSyntax>().Count(c => c.Expression is MemberAccessExpressionSyntax ma && ma.Name.Identifier.ValueText == "SetAttribute" && c.ArgumentList.Arguments.Count > 0 && Literal(c.ArgumentList.Arguments[0].Expression) == attribute) != 1) return false;
        }
        return true;
    }
    static bool ContainerSafe(TypeDeclarationSyntax type) {
        if (type.BaseList == null || !type.BaseList.Types.Any(b => Identity(b.Type) == "TagHelper" || Identity(b.Type) == "Microsoft.AspNetCore.Razor.TagHelpers.TagHelper")) return false;
        var methods = type.Members.OfType<MethodDeclarationSyntax>().Where(m => new[] { "Process", "ProcessAsync" }.Contains(m.Identifier.ValueText)).ToArray();
        if (methods.Length != 1) return false;
        var method = methods[0];
        var output = method.ParameterList.Parameters.LastOrDefault()?.Identifier.ValueText;
        if (output == null) return false;
        bool HasOutput(SyntaxNode n) => n != null && n.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().Any(i => i.Identifier.ValueText == output);
        if (type.DescendantNodes().OfType<InvocationExpressionSyntax>().Any(c =>
            c.Expression is MemberAccessExpressionSyntax ma && new[] { "SuppressOutput", "GetChildContentAsync", "Reinitialize" }.Contains(ma.Name.Identifier.ValueText) ||
            c.ArgumentList.Arguments.Any(a => HasOutput(a.Expression)))) return false;
        if (method.DescendantNodes().OfType<IdentifierNameSyntax>().Where(i => i.Identifier.ValueText == output).Any(i =>
            !(i.Parent is MemberAccessExpressionSyntax ma && ma.Expression == i && new[] { "TagName", "Attributes", "PreElement", "PostElement", "PreContent", "PostContent" }.Contains(ma.Name.Identifier.ValueText)))) return false;
        if (method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => HasOutput(a.Left) &&
            !(a.Left is MemberAccessExpressionSyntax tag && tag.Expression is IdentifierNameSyntax id && id.Identifier.ValueText == output && tag.Name.Identifier.ValueText == "TagName" && !string.IsNullOrEmpty(Literal(a.Right))))) return false;
        return true;
    }
    static string SourceProject(string file)
    {
        var owners = (Input.projects ?? Array.Empty<Source>()).Where(p => file.StartsWith(Folder(p.path), StringComparison.Ordinal))
            .OrderByDescending(p => Folder(p.path).Length).ToArray();
        return owners.Length > 0 && owners.Count(p => Folder(p.path) == Folder(owners[0].path)) == 1 ? owners[0].path : null;
    }
    static bool ImplicitSystemUsing(string project)
    {
        var source = (Input.projects ?? Array.Empty<Source>()).SingleOrDefault(p => p.path == project);
        if (source == null || (Input.configurationFiles ?? Array.Empty<string>()).Any(f => project.StartsWith(Folder(f), StringComparison.Ordinal))) return false;
        try {
            var xml = XDocument.Parse(source.text);
            var sdk = (string)xml.Root.Attribute("Sdk");
            if (!new[] { "Microsoft.NET.Sdk", "Microsoft.NET.Sdk.Web", "Microsoft.NET.Sdk.Razor" }.Contains(sdk) ||
                xml.Descendants().Any(e => e.Attribute("Condition") != null || new[] { "Import", "Choose", "Using", "TargetFrameworks", "Sdk" }.Contains(e.Name.LocalName))) return false;
            var settings = xml.Descendants().Where(e => e.Name.LocalName == "ImplicitUsings").ToArray();
            return settings.Length == 1 && new[] { "enable", "true" }.Contains(settings[0].Value.Trim().ToLowerInvariant());
        } catch { return false; }
    }
    // Only the exact, unshadowed static factory contract supplies this hint.
    // ADO.NET receiver flow stays with inferAdoReaderTypes and its escape guards.
    static string GuidFactoryReturn(InvocationExpressionSyntax call, SyntaxNode method, Dictionary<string, string> fields)
    {
        if (call.ContainsDiagnostics || call.ArgumentList.Arguments.Count != 0 ||
            !(call.Expression is MemberAccessExpressionSyntax member) || !(member.Name is IdentifierNameSyntax) ||
            member.Name.Identifier.ValueText != "NewGuid") return null;
        var spelling = member.Expression.ToString().Replace("global::", "");
        if (spelling != "Guid" && spelling != "System.Guid") return null;
        var root = spelling.Split('.')[0];
        if (fields.ContainsKey(root) || method.DescendantNodes().Any(n =>
            n is VariableDeclaratorSyntax local && local.Identifier.ValueText == root ||
            n is ParameterSyntax parameter && parameter.Identifier.ValueText == root ||
            n is SingleVariableDesignationSyntax designation && designation.Identifier.ValueText == root ||
            n is ForEachStatementSyntax loop && loop.Identifier.ValueText == root)) return null;
        if (GuidFactoryShadowed) return null;
        var project = SourceProject(method.SyntaxTree.FilePath);
        var imports = method.AncestorsAndSelf().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(n => n.Usings)
            .Concat(method.SyntaxTree.GetCompilationUnitRoot().Usings)
            .Concat(SourceRoots.Where(source => project != null && SourceProject(source.SyntaxTree.FilePath) == project)
                .SelectMany(source => source.Usings).Where(u => u.GlobalKeyword.IsKind(SyntaxKind.GlobalKeyword)))
            .Where(u => u.Alias == null && u.StaticKeyword.IsKind(SyntaxKind.None)).Select(u => u.Name.ToString());
        return spelling == "System.Guid" || imports.Contains("System") || ImplicitSystemUsing(project) ? "System.Guid" : null;
    }
    static string ExpressionType(ExpressionSyntax expression, SyntaxNode method, Dictionary<string, string> fields, int depth = 0)
    {
        if (expression == null || depth > 8) return null;
        var key = (expression, method, fields, depth);
        if (!ExpressionTypes.TryGetValue(key, out var result)) {
            result = ExpressionTypeCore(expression, method, fields, depth);
            ExpressionTypes[key] = result;
        }
        return result;
    }
    static string ExpressionTypeCore(ExpressionSyntax expression, SyntaxNode method, Dictionary<string, string> fields, int depth)
    {
        if (expression is ConditionalExpressionSyntax conditional) {
            var trueType = ExpressionType(conditional.WhenTrue, method, fields, depth + 1);
            var falseType = ExpressionType(conditional.WhenFalse, method, fields, depth + 1);
            return trueType != null && trueType == falseType ? trueType : (trueType ?? falseType);
        }
        if (expression is BinaryExpressionSyntax binary && binary.IsKind(SyntaxKind.CoalesceExpression)) {
            var left = ExpressionType(binary.Left, method, fields, depth + 1);
            var right = ExpressionType(binary.Right, method, fields, depth + 1);
            return left != null && left == right ? left : (left ?? right);
        }
        if (expression is AwaitExpressionSyntax awaitExpression) {
            var awaited = ExpressionType(awaitExpression.Expression, method, fields, depth + 1);
            var match = System.Text.RegularExpressions.Regex.Match(awaited ?? "", @"^(?:(?:System\.Threading\.Tasks\.)?(?:Task|ValueTask))<(.+)>$");
            return match.Success ? match.Groups[1].Value : null;
        }
        if (expression is InvocationExpressionSyntax invocation && invocation.Expression is MemberAccessExpressionSyntax member) {
            var factoryReturn = GuidFactoryReturn(invocation, method, fields);
            if (factoryReturn != null) return factoryReturn;
            var mName = member.Name.Identifier.ValueText;
            if (mName == "ToString") return "string";
            var receiver = ExpressionType(member.Expression, method, fields, depth + 1);
            if (new[] { "IHttpClientFactory", "System.Net.Http.IHttpClientFactory" }.Contains(receiver) && mName == "CreateClient") return "System.Net.Http.HttpClient";
            if (receiver != null && System.Text.RegularExpressions.Regex.IsMatch(receiver, @"(?:^|\.)(?:SqlDataReader|DbDataReader|IDataReader|IDataRecord)$") &&
                !(SourceTypeNames != null ? SourceTypeNames.Contains("SqlDataReader") : SourceTypes.Any(t => t.Identifier.ValueText == "SqlDataReader"))) {
                if (new[] { "Read", "IsDBNull", "NextResult" }.Contains(mName)) return "bool";
                if (new[] { "ReadAsync", "IsDBNullAsync", "NextResultAsync" }.Contains(mName)) return "System.Threading.Tasks.Task<bool>";
                if (new[] { "GetString", "GetName", "GetDataTypeName" }.Contains(mName)) return "string";
                if (new[] { "GetInt32", "GetOrdinal", "GetValues" }.Contains(mName)) return "int";
                if (mName == "GetInt64") return "long";
                if (mName == "GetInt16") return "short";
                if (mName == "GetByte") return "byte";
                if (mName == "GetBoolean") return "bool";
                if (mName == "GetDecimal") return "decimal";
                if (mName == "GetDouble") return "double";
                if (mName == "GetFloat") return "float";
                if (mName == "GetGuid") return "System.Guid";
                if (mName == "GetDateTime") return "System.DateTime";
                if (mName == "GetChar") return "char";
                if (mName == "GetValue") return "object";
            }
            if (receiver == "string" || receiver == "System.String") {
                if (new[] { "Substring", "Trim", "TrimStart", "TrimEnd", "ToUpper", "ToUpperInvariant", "ToLower", "ToLowerInvariant", "Replace", "PadLeft", "PadRight", "Insert", "Remove" }.Contains(mName)) return "string";
                if (mName == "Split") return "string[]";
                if (new[] { "Contains", "StartsWith", "EndsWith", "Equals" }.Contains(mName)) return "bool";
                if (new[] { "IndexOf", "LastIndexOf", "CompareTo" }.Contains(mName)) return "int";
            }
            if (receiver == null) {
                var rawStatic = member.Expression.ToString().Replace("global::", "");
                var rootStatic = rawStatic.Split('.')[0];
                var staticShadowed = (method is MethodDeclarationSyntax smd && smd.ParameterList.Parameters.Any(p => p.Identifier.ValueText == rootStatic)) ||
                    method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Any(v => v.Identifier.ValueText == rootStatic) ||
                    fields.ContainsKey(rootStatic) ||
                    SourceTypes.Any(t => t.Identifier.ValueText == rootStatic || t.Identifier.ValueText == rawStatic.Split('.').Last()) ||
                    expression.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u => u.Alias != null && (u.Alias.Name.Identifier.ValueText == rootStatic || u.Alias.Name.Identifier.ValueText == rawStatic.Split('.').Last()));
                if (!staticShadowed) {
                    if ((rawStatic == "Guid" || rawStatic == "System.Guid") && new[] { "Parse", "ParseExact" }.Contains(mName)) return "System.Guid";
                    if ((rawStatic == "DateTime" || rawStatic == "System.DateTime") && new[] { "Parse", "ParseExact" }.Contains(mName)) return "System.DateTime";
                    if ((rawStatic == "string" || rawStatic == "String" || rawStatic == "System.String") && new[] { "Format", "Concat", "Join" }.Contains(mName)) return "string";
                    if (rawStatic == "Convert" || rawStatic == "System.Convert") {
                        if (new[] { "ToString", "ToBase64String" }.Contains(mName)) return "string";
                        if (mName == "ToInt32") return "int";
                        if (mName == "ToInt64") return "long";
                        if (mName == "ToInt16") return "short";
                        if (mName == "ToUInt32") return "uint";
                        if (mName == "ToUInt64") return "ulong";
                        if (mName == "ToUInt16") return "ushort";
                        if (mName == "ToDecimal") return "decimal";
                        if (mName == "ToDouble") return "double";
                        if (mName == "ToSingle") return "float";
                        if (new[] { "ToBoolean", "IsDBNull" }.Contains(mName)) return "bool";
                        if (mName == "ToByte") return "byte";
                        if (mName == "ToSByte") return "sbyte";
                        if (mName == "ToChar") return "char";
                        if (mName == "ToDateTime") return "System.DateTime";
                        if (mName == "FromBase64String") return "byte[]";
                        if (mName == "ChangeType") return "object";
                    }
                }
            }
            if (member.Name.Identifier.ValueText == "BeginTransaction" && receiver != null && System.Text.RegularExpressions.Regex.IsMatch(receiver, @"(?:SqlConnection|DbConnection|IDbConnection)$")) {
                return receiver.Contains("System.Data.SqlClient") ? "System.Data.SqlClient.SqlTransaction" :
                       receiver.Contains("Microsoft.Data.SqlClient") ? "Microsoft.Data.SqlClient.SqlTransaction" :
                       "System.Data.Common.DbTransaction";
            }
            if ((member.Name.Identifier.ValueText == "BeginTransaction" || member.Name.Identifier.ValueText == "BeginTransactionAsync") && receiver != null && receiver.Contains("DatabaseFacade")) {
                return member.Name.Identifier.ValueText.EndsWith("Async")
                    ? "System.Threading.Tasks.Task<Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction>"
                    : "Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction";
            }
            if (member.Name is GenericNameSyntax genericFind && new[]{"Find","FindAsync"}.Contains(genericFind.Identifier.ValueText) && genericFind.TypeArgumentList.Arguments.Count == 1) {
                var foundType = Identity(genericFind.TypeArgumentList.Arguments[0]);
                return genericFind.Identifier.ValueText.EndsWith("Async") ? "System.Threading.Tasks.Task<" + foundType + ">" : foundType;
            }
            if (member.Name.Identifier.ValueText != null && receiver != null &&
                (receiver.StartsWith("IQueryable<") || receiver.StartsWith("System.Linq.IQueryable<") ||
                 receiver.StartsWith("IEnumerable<") || receiver.StartsWith("System.Collections.Generic.IEnumerable<") ||
                 receiver.StartsWith("DbSet<") || receiver.StartsWith("Microsoft.EntityFrameworkCore.DbSet<") ||
                 receiver.StartsWith("List<") || receiver.StartsWith("System.Collections.Generic.List<"))) {
                if (new[]{"Where","OrderBy","OrderByDescending","ThenBy","ThenByDescending","AsNoTracking","AsTracking","AsQueryable","Skip","Take","Distinct","Include","ThenInclude","Select","SelectMany","OfType","Cast","DefaultIfEmpty"}.Contains(member.Name.Identifier.ValueText)) {
                    return receiver;
                }
                if (member.Name.Identifier.ValueText == "AsEnumerable") {
                    var mType = System.Text.RegularExpressions.Regex.Match(receiver, @"<(.*)>$");
                    return mType.Success ? "System.Collections.Generic.IEnumerable<" + mType.Groups[1].Value + ">" : "System.Collections.Generic.IEnumerable";
                }
                if (new[]{"ToList","ToListAsync"}.Contains(member.Name.Identifier.ValueText)) {
                    var mType = System.Text.RegularExpressions.Regex.Match(receiver, @"<(.*)>$");
                    var listType = mType.Success ? "System.Collections.Generic.List<" + mType.Groups[1].Value + ">" : "System.Collections.Generic.List";
                    return member.Name.Identifier.ValueText.EndsWith("Async") ? "System.Threading.Tasks.Task<" + listType + ">" : listType;
                }
                if (new[]{"ToArray","ToArrayAsync"}.Contains(member.Name.Identifier.ValueText)) {
                    var mType = System.Text.RegularExpressions.Regex.Match(receiver, @"<(.*)>$");
                    var arrayType = mType.Success ? mType.Groups[1].Value + "[]" : "System.Array";
                    return member.Name.Identifier.ValueText.EndsWith("Async") ? "System.Threading.Tasks.Task<" + arrayType + ">" : arrayType;
                }
                if (new[]{"First","FirstOrDefault","Single","SingleOrDefault","Find","FirstAsync","FirstOrDefaultAsync","SingleAsync","SingleOrDefaultAsync","FindAsync"}.Contains(member.Name.Identifier.ValueText)) {
                    var mType = System.Text.RegularExpressions.Regex.Match(receiver, @"<(.*)>$");
                    if (!mType.Success) return null;
                    return member.Name.Identifier.ValueText.EndsWith("Async") ? "System.Threading.Tasks.Task<" + mType.Groups[1].Value + ">" : mType.Groups[1].Value;
                }
                if (new[]{"Count","LongCount","Any","CountAsync","LongCountAsync","AnyAsync"}.Contains(member.Name.Identifier.ValueText)) {
                    var scalarType = member.Name.Identifier.ValueText.Contains("Count") ? "int" : "bool";
                    return member.Name.Identifier.ValueText.EndsWith("Async") ? "System.Threading.Tasks.Task<" + scalarType + ">" : scalarType;
                }
                if (new[]{"BeginTransaction","BeginTransactionAsync"}.Contains(member.Name.Identifier.ValueText)) {
                    return "Microsoft.EntityFrameworkCore.Storage.IDbContextTransaction";
                }
            }
            var owners = Owners(receiver, true).ToArray();
            if (owners.Length != 1) return null;
            var candidates = owners[0].Members.OfType<MethodDeclarationSyntax>().Where(m => m.Identifier.ValueText == member.Name.Identifier.ValueText &&
                invocation.ArgumentList.Arguments.Count <= m.ParameterList.Parameters.Count &&
                invocation.ArgumentList.Arguments.Count >= m.ParameterList.Parameters.Count(p => p.Default == null)).ToArray();
            return candidates.Length == 1 ? candidates[0].ReturnType.ToString() : null;
        }
        if (expression is InvocationExpressionSyntax bareInvocation && bareInvocation.Expression is IdentifierNameSyntax idMethod) {
            var methodName = idMethod.Identifier.ValueText;
            var currentType = method.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault();
            if (currentType != null) {
                var targetTypes = SourceTypesByName[currentType.Identifier.ValueText].ToList();
                var visited = new HashSet<string>();
                int idx = 0;
                while (idx < targetTypes.Count) {
                    var t = targetTypes[idx++];
                    var candidates = t.Members.OfType<MethodDeclarationSyntax>().Where(m => m.Identifier.ValueText == methodName &&
                        bareInvocation.ArgumentList.Arguments.Count <= m.ParameterList.Parameters.Count &&
                        bareInvocation.ArgumentList.Arguments.Count >= m.ParameterList.Parameters.Count(p => p.Default == null && !p.Modifiers.Any(SyntaxKind.ParamsKeyword))).ToArray();
                    if (candidates.Length >= 1) return Identity(candidates[0].ReturnType);
                    if (t.BaseList != null) {
                        foreach (var bt in t.BaseList.Types) {
                            var bName = Identity(bt.Type);
                            if (bName != null && visited.Add(bName)) {
                                targetTypes.AddRange(SourceTypesByName[bName]);
                            }
                        }
                    }
                }
            }
        }
        if (expression is ArrayCreationExpressionSyntax ac) return ac.Type.ToString();
        if (expression is ImplicitArrayCreationExpressionSyntax iac) {
            var first = iac.Initializer.Expressions.FirstOrDefault();
            var elType = first != null ? ExpressionType(first, method, fields, depth + 1) : "object";
            return (elType ?? "object") + "[]";
        }
        if (expression is CollectionExpressionSyntax ce) {
            var first = ce.Elements.OfType<ExpressionElementSyntax>().FirstOrDefault()?.Expression;
            var elType = first != null ? ExpressionType(first, method, fields, depth + 1) : "object";
            return (elType ?? "object") + "[]";
        }
        if (expression is CastExpressionSyntax cast) return cast.Type.ToString();
        if (expression is BinaryExpressionSyntax asExpr && asExpr.IsKind(SyntaxKind.AsExpression)) return asExpr.Right.ToString();
        if (expression is ThisExpressionSyntax) {
            var owner = method.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault();
            if (owner != null) return owner.Identifier.ValueText;
        }
        if (expression is BaseExpressionSyntax) {
            var owner = method.AncestorsAndSelf().OfType<TypeDeclarationSyntax>().FirstOrDefault();
            if (owner?.BaseList?.Types.Count > 0) return Identity(owner.BaseList.Types[0].Type);
        }
        if (expression is ElementAccessExpressionSyntax elementAccess) {
            var inner = ExpressionType(elementAccess.Expression, method, fields, depth + 1);
            if (inner == "string" || inner == "System.String") return "string";
            if (inner != null && System.Text.RegularExpressions.Regex.IsMatch(inner, @"(?:^|\.)(?:SqlDataReader|DbDataReader|IDataReader|IDataRecord)$") &&
                elementAccess.ArgumentList.Arguments.Count == 1 &&
                new[] { "string", "System.String", "int", "System.Int32" }.Contains(ExpressionType(elementAccess.ArgumentList.Arguments[0].Expression, method, fields, depth + 1)) &&
                !(SourceTypeNames != null ? SourceTypeNames.Contains("SqlDataReader") : SourceTypes.Any(t => t.Identifier.ValueText == "SqlDataReader"))) return "System.Object";
            if (inner != null && inner.EndsWith("[]")) {
                if (elementAccess.ArgumentList?.Arguments.Count == 1 && elementAccess.ArgumentList.Arguments[0].Expression is RangeExpressionSyntax) return inner;
                return inner.Substring(0, inner.Length - 2);
            }
            var match = System.Text.RegularExpressions.Regex.Match(inner ?? "", @"^(?:(?:System\.Collections\.Generic\.)?(?:List|IList|IReadOnlyList))<(.+)>$");
            if (match.Success) return match.Groups[1].Value;
        }
        if (expression is ObjectCreationExpressionSyntax creation) return creation.Type.ToString();
        if (expression is ParenthesizedExpressionSyntax parenthesized) return ExpressionType(parenthesized.Expression, method, fields, depth + 1);
        if (expression is MemberAccessExpressionSyntax propertyAccess) {
            var receiver = ExpressionType(propertyAccess.Expression, method, fields, depth + 1);
            if (propertyAccess.Name.Identifier.ValueText == "Parameters" && (receiver == "SqlCommand" || receiver == "System.Data.SqlClient.SqlCommand" || receiver == "Microsoft.Data.SqlClient.SqlCommand" || receiver == "DbCommand" || receiver == "IDbCommand")) {
                return receiver != null && receiver.Contains("Microsoft.Data.SqlClient") ? "Microsoft.Data.SqlClient.SqlParameterCollection" : "System.Data.SqlClient.SqlParameterCollection";
            }
            var owners = Owners(receiver).ToList();
            var visitedTypes = new HashSet<string>();
            while (owners.Count > 0) {
                var currentOwners = owners.ToArray();
                owners.Clear();
                foreach (var owner in currentOwners) {
                    var property = owner.Members.OfType<PropertyDeclarationSyntax>().FirstOrDefault(p => p.Identifier.ValueText == propertyAccess.Name.Identifier.ValueText);
                    if (property != null) return property.Type.ToString();
                    var field = owner.Members.OfType<FieldDeclarationSyntax>().FirstOrDefault(f => f.Declaration.Variables.Any(v => v.Identifier.ValueText == propertyAccess.Name.Identifier.ValueText));
                    if (field != null) return field.Declaration.Type.ToString();
                    if (owner.BaseList != null) {
                        foreach (var baseType in owner.BaseList.Types) {
                            var baseName = Identity(baseType.Type);
                            if (baseName != null && visitedTypes.Add(baseName)) {
                                owners.AddRange(Owners(baseName));
                            }
                        }
                    }
                }
            }
            if (propertyAccess.Name.Identifier.ValueText == "Database") {
                return "Microsoft.EntityFrameworkCore.Infrastructure.DatabaseFacade";
            }
            if (propertyAccess.Name.Identifier.ValueText == "Value" && receiver != null) {
                var lazyMatch = System.Text.RegularExpressions.Regex.Match(receiver, @"^(?:System\.)?Lazy<(.+)>$");
                if (lazyMatch.Success && !(SourceTypeNames != null ? SourceTypeNames.Contains("Lazy") : SourceTypes.Any(t => t.Identifier.ValueText == "Lazy"))) return lazyMatch.Groups[1].Value;
            }
        }
        if (expression is LiteralExpressionSyntax literal) {
            if (literal.IsKind(SyntaxKind.NullLiteralExpression)) return "null";
            if (literal.IsKind(SyntaxKind.StringLiteralExpression)) return "string";
            if (literal.IsKind(SyntaxKind.CharacterLiteralExpression)) return "char";
            if (literal.IsKind(SyntaxKind.TrueLiteralExpression) || literal.IsKind(SyntaxKind.FalseLiteralExpression)) return "bool";
            var value = literal.Token.Value;
            if (value is int) return "int"; if (value is long) return "long";
            if (value is uint) return "uint"; if (value is ulong) return "ulong";
            if (value is decimal) return "decimal"; if (value is double) return "double"; if (value is float) return "float";
        }
        var name = expression.ToString().Replace("this.", "");
        var parameters = method is MethodDeclarationSyntax md ? md.ParameterList.Parameters : method is ParenthesizedLambdaExpressionSyntax lambda ? lambda.ParameterList.Parameters : default;
        var parameter = parameters.FirstOrDefault(p => p.Identifier.ValueText == name);
        if (parameter != null) return parameter.Type?.ToString();
        var local = method.DescendantNodes().OfType<VariableDeclaratorSyntax>().FirstOrDefault(v => v.Identifier.ValueText == name);
        if (local?.Parent is VariableDeclarationSyntax declaration) {
            if (!declaration.Type.IsVar) return declaration.Type.ToString();
            return ExpressionType(local.Initializer?.Value, method, fields, depth + 1);
        }
        var designation = method.DescendantNodes().OfType<SingleVariableDesignationSyntax>().FirstOrDefault(d => d.Identifier.ValueText == name);
        if (designation != null) {
            if (designation.Parent is DeclarationPatternSyntax dp) return dp.Type.ToString();
            if (designation.Parent is RecursivePatternSyntax rp && rp.Type != null) return rp.Type.ToString();
            if (designation.Parent is DeclarationExpressionSyntax de && !de.Type.IsVar) return de.Type.ToString();
        }
        var forEach = method.DescendantNodes().OfType<ForEachStatementSyntax>().FirstOrDefault(fe => fe.Identifier.ValueText == name);
        if (forEach != null) {
            if (!forEach.Type.IsVar) return forEach.Type.ToString();
            var collType = ExpressionType(forEach.Expression, method, fields, depth + 1);
            if (collType != null) {
                if (collType.EndsWith("[]")) return collType.Substring(0, collType.Length - 2);
                var match = System.Text.RegularExpressions.Regex.Match(collType, @"<(.*)>$");
                if (match.Success) return match.Groups[1].Value.Split(',')[0].Trim();
            }
        }
        return fields.TryGetValue(name, out var type) ? type : null;
    }
    static object[] Attributes(SyntaxList<AttributeListSyntax> lists) => lists.SelectMany(l => l.Attributes).Select(a => {
        int? order = null;
        var orderArg = a.ArgumentList?.Arguments.FirstOrDefault(arg => arg.NameEquals?.Name.Identifier.ValueText == "Order");
        if (orderArg != null) {
            if (orderArg.Expression is LiteralExpressionSyntax num && int.TryParse(num.Token.ValueText, out var v))
                order = v;
            else if (orderArg.Expression is PrefixUnaryExpressionSyntax neg && neg.IsKind(SyntaxKind.UnaryMinusExpression) && neg.Operand is LiteralExpressionSyntax negNum && int.TryParse(negNum.Token.ValueText, out var nv))
                order = -nv;
        }
        return (object)new {
            name = a.Name.ToString().Split('.').Last().Replace("Attribute", ""),
            versionValue = new[]{"ApiVersion","ApiVersionAttribute","MapToApiVersion","MapToApiVersionAttribute"}.Contains(a.Name.ToString().Split('.').Last()) && a.ArgumentList?.Arguments.Count == 1 &&
                a.ArgumentList.Arguments[0].NameEquals == null && a.ArgumentList.Arguments[0].NameColon == null &&
                a.ArgumentList.Arguments[0].Expression is LiteralExpressionSyntax versionNumber && versionNumber.IsKind(SyntaxKind.NumericLiteralExpression)
                    ? versionNumber.Token.ValueText : null,
            value = a.ArgumentList?.Arguments.FirstOrDefault(arg => arg.NameEquals == null && (arg.NameColon == null || arg.NameColon.Name.Identifier.ValueText == "template")) is AttributeArgumentSyntax arg ? Literal(arg.Expression) : null,
            named = a.ArgumentList?.Arguments.Where(arg=>arg.NameEquals!=null).GroupBy(arg=>arg.NameEquals.Name.Identifier.ValueText)
                .ToDictionary(g=>g.Key,g=>g.Count()==1?StaticText(g.First().Expression,a):null) ?? new Dictionary<string,string>(),
            order,
            line = Line(a),
            hasArguments = a.ArgumentList?.Arguments.Count > 0
        };
    }).ToArray();
    static string Kebab(string s) => System.Text.RegularExpressions.Regex.Replace(s, "([a-z0-9])([A-Z])", "$1-$2").ToLowerInvariant();
    static string QueryRoot(ExpressionSyntax expr, SyntaxNode scope) {
        if (expr is InvocationExpressionSyntax call) {
            if (call.Expression is MemberAccessExpressionSyntax set && set.Name is GenericNameSyntax setName &&
                setName.Identifier.ValueText == "Set" && setName.TypeArgumentList.Arguments.Count == 1 && call.ArgumentList.Arguments.Count == 0)
                return call.ToString();
            ExpressionSyntax receiver = call.Expression is MemberAccessExpressionSyntax member ? member.Expression : null;
            while (receiver is InvocationExpressionSyntax nested && nested.Expression is MemberAccessExpressionSyntax query &&
                new[]{"Where","OrderBy","OrderByDescending","ThenBy","ThenByDescending","AsNoTracking","AsTracking","AsQueryable","Skip","Take",
                      "Select","SelectMany","Include","ThenInclude","Distinct","GroupBy","AsEnumerable","OfType","Cast","DefaultIfEmpty"}.Contains(query.Name.Identifier.ValueText))
                receiver = query.Expression;
            return QueryRoot(receiver, scope);
        }
        if (expr is QueryExpressionSyntax qe) {
            return QueryRoot(qe.FromClause.Expression, scope);
        }
        if (expr is IdentifierNameSyntax id && scope != null) {
            var local = scope.DescendantNodes().OfType<VariableDeclaratorSyntax>().FirstOrDefault(v => v.Identifier.ValueText == id.Identifier.ValueText);
            if (local?.Initializer?.Value != null) {
                var resolved = QueryRoot(local.Initializer.Value, scope);
                if (resolved != null) return resolved;
            }
        }
        return expr is MemberAccessExpressionSyntax || expr is IdentifierNameSyntax ? expr.ToString() : null;
    }
    static object MinimalEndpoint(InvocationExpressionSyntax route, Source source, SyntaxNode root) {
        if(!(route.Expression is MemberAccessExpressionSyntax member) || !(member.Expression is IdentifierNameSyntax app) ||
            !new[]{"MapGet","MapPost","MapPut","MapDelete","MapPatch"}.Contains(member.Name.Identifier.ValueText) ||
            route.ArgumentList.Arguments.Count!=2 || Literal(route.ArgumentList.Arguments[0].Expression)==null ||
            !(route.ArgumentList.Arguments[1].Expression is ParenthesizedLambdaExpressionSyntax lambda) ||
            lambda.ParameterList.Parameters.Any(p=>p.Type==null) || lambda.ParameterList.Parameters.Select(p=>p.Identifier.ValueText).Distinct().Count()!=lambda.ParameterList.Parameters.Count ||
            route.Ancestors().Any(n=>n is MethodDeclarationSyntax || n is AnonymousFunctionExpressionSyntax || n is LocalFunctionStatementSyntax))return null;
        // Only the direct WebApplication builder/build pattern is modeled here.
        // Custom mapping methods, route groups and factories stay unsupported.
        if((SourceTypeNames != null ? (SourceTypeNames.Contains("WebApplication") || SourceTypeNames.Contains("WebApplicationBuilder")) : SourceTypes.Any(t=>new[]{"WebApplication","WebApplicationBuilder"}.Contains(t.Identifier.ValueText))) ||
            SourceTypes.Any(t=>t.Members.OfType<MethodDeclarationSyntax>().Any(m=>m.Identifier.ValueText==member.Name.Identifier.ValueText)))return null;
        if(root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null && new[]{"WebApplication","Microsoft"}.Contains(u.Alias.Name.Identifier.ValueText)))return null;
        var variables=root.DescendantNodes().OfType<VariableDeclaratorSyntax>().ToArray();
        var apps=variables.Where(v=>v.Identifier.ValueText==app.Identifier.ValueText).ToArray();
        if(apps.Length!=1 || !(apps[0].Initializer?.Value is InvocationExpressionSyntax build) || build.ArgumentList.Arguments.Count!=0 ||
            !(build.Expression is MemberAccessExpressionSyntax bm) || bm.Name.Identifier.ValueText!="Build" || !(bm.Expression is IdentifierNameSyntax builder))return null;
        var builders=variables.Where(v=>v.Identifier.ValueText==builder.Identifier.ValueText).ToArray();
        if(builders.Length!=1 || !(builders[0].Initializer?.Value is InvocationExpressionSyntax create) ||
            !(create.Expression is MemberAccessExpressionSyntax cm) || cm.Name.Identifier.ValueText!="CreateBuilder" ||
            !new[]{"WebApplication","Microsoft.AspNetCore.Builder.WebApplication"}.Contains(cm.Expression.ToString()))return null;
        if(root.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>new[]{app.Identifier.ValueText,builder.Identifier.ValueText}.Contains(a.Left.ToString())))return null;
        var fields=lambda.ParameterList.Parameters.ToDictionary(p=>p.Identifier.ValueText,p=>Identity(p.Type));
        ExpressionSyntax delegated = lambda.Body as ExpressionSyntax;
        if (lambda.Body is BlockSyntax block && block.Statements.Count == 1)
            delegated = block.Statements[0] is ReturnStatementSyntax ret ? ret.Expression :
                (block.Statements[0] as ExpressionStatementSyntax)?.Expression;
        if (delegated is AwaitExpressionSyntax awaited) delegated = awaited.Expression;
        var singleDelegate = delegated as InvocationExpressionSyntax;
        var delegatedService = singleDelegate?.Expression is MemberAccessExpressionSyntax direct && direct.Expression is IdentifierNameSyntax parameter &&
            fields.ContainsKey(parameter.Identifier.ValueText) &&
            lambda.ParameterList.Parameters.Single(p=>p.Identifier.ValueText==parameter.Identifier.ValueText).AttributeLists.Count==0 &&
            !System.Text.RegularExpressions.Regex.IsMatch(Literal(route.ArgumentList.Arguments[0].Expression),
                "\\{[*]*"+System.Text.RegularExpressions.Regex.Escape(parameter.Identifier.ValueText)+"(?:[:?=}]|$)",System.Text.RegularExpressions.RegexOptions.IgnoreCase) &&
            singleDelegate.ArgumentList.Arguments.All(a=>a.RefKindKeyword.IsKind(SyntaxKind.None) &&
                (a.Expression is LiteralExpressionSyntax || a.Expression is IdentifierNameSyntax arg && fields.ContainsKey(arg.Identifier.ValueText))) &&
            lambda.DescendantNodes().OfType<InvocationExpressionSyntax>().Count()==1 ? parameter.Identifier.ValueText : null;
        var calls=lambda.DescendantNodes(n=>n==lambda || !(n is AnonymousFunctionExpressionSyntax) && !(n is LocalFunctionStatementSyntax)).OfType<InvocationExpressionSyntax>().Where(c=>!DeadBranch(c) && !(c.Expression is IdentifierNameSyntax intrinsic && intrinsic.Identifier.Text == "nameof")).Select(c=>{
            var conditional = c.Ancestors().OfType<ConditionalAccessExpressionSyntax>().FirstOrDefault(ca => ca.WhenNotNull.Span.Contains(c.Span));
            var name = c.Expression is MemberAccessExpressionSyntax ma ? ma.Name.Identifier.ValueText :
                       c.Expression is MemberBindingExpressionSyntax mb ? mb.Name.Identifier.ValueText :
                       c.Expression is IdentifierNameSyntax id ? id.Identifier.ValueText : "";
            var receiver = c.Expression is MemberAccessExpressionSyntax access ? access.Expression.ToString() :
                           conditional != null ? conditional.Expression.ToString() : "";
            var receiverType = c.Expression is MemberAccessExpressionSyntax member ? ExpressionType(member.Expression, lambda, fields) :
                               conditional != null ? ExpressionType(conditional.Expression, lambda, fields) : null;
            return new {
                name = name,
                receiver = receiver,
                receiverType = receiverType,
                expression = c.ToString(), queryRoot = QueryRoot(c, lambda),
                http = (object)null, line = Line(c), column = c.GetLocation().GetLineSpan().StartLinePosition.Character, spanLength = c.Span.Length,
                arguments = c.ArgumentList.Arguments.Select(a => Literal(a.Expression)).ToArray(), argumentCount = c.ArgumentList.Arguments.Count,
                argumentTypes = c.ArgumentList.Arguments.Select(a => ExpressionType(a.Expression, lambda, fields)).ToArray(), argumentNames = c.ArgumentList.Arguments.Select(a => a.NameColon?.Name.Identifier.ValueText).ToArray(),
                returnsResult = c.Ancestors().TakeWhile(n => n != lambda).Any(n => n is ReturnStatementSyntax) || lambda.Body is ExpressionSyntax,
                genericArguments = c.Expression is MemberAccessExpressionSyntax ga && ga.Name is GenericNameSyntax gn ? gn.TypeArgumentList.Arguments.Select(Identity).ToArray() : Array.Empty<string>(),
                constructedType = c.ArgumentList.Arguments.FirstOrDefault()?.Expression is ObjectCreationExpressionSyntax oc ? Identity(oc.Type) : null,
                firstIdentifier = c.ArgumentList.Arguments.FirstOrDefault()?.Expression is IdentifierNameSyntax first ? first.Identifier.ValueText : null, modelEntity = (string)null
            };
        }).ToArray();
        var method=new {name="lambda",signature=member.Name.Identifier.ValueText+" lambda",line=Line(lambda),column=lambda.SpanStart,delegatedService,
            parameterCount=fields.Count,parameterTypes=fields.Values.ToArray(),parameterNames=fields.Keys.ToArray(),publicAction=false,attributes=Array.Empty<object>(),calls,
            accesses=lambda.DescendantNodes(n=>n==lambda || !(n is AnonymousFunctionExpressionSyntax) && !(n is LocalFunctionStatementSyntax)).Where(a=>!DeadBranch(a) && (a is MemberAccessExpressionSyntax || a is MemberBindingExpressionSyntax && a.Parent is ConditionalAccessExpressionSyntax)).Select(a=>{
                var ma = a as MemberAccessExpressionSyntax;
                var mb = a as MemberBindingExpressionSyntax;
                var conditional = mb != null ? a.Parent as ConditionalAccessExpressionSyntax : null;
                var recv = ma != null ? ma.Expression.ToString() : (conditional != null ? conditional.Expression.ToString() : "");
                var rType = ma != null ? ExpressionType(ma.Expression, lambda, fields) : (conditional != null ? ExpressionType(conditional.Expression, lambda, fields) : null);
                var aName = ma != null ? ma.Name.Identifier.ValueText : (mb != null ? mb.Name.Identifier.ValueText : "");
                return new { receiver = recv, receiverType = rType, name = aName, line = Line(a), column = a.GetLocation().GetLineSpan().StartLinePosition.Character, spanLength = a.Span.Length };
            }).ToArray()};
        var type=new {file=source.path,name="Program",qualifiedName="Program@"+lambda.SpanStart,line=Line(lambda),column=lambda.SpanStart,kind="ClassDeclaration",isAbstract=false,minimalApi=true,fields,
            bases=Array.Empty<string>(),properties=Array.Empty<object>(),methods=new[]{method},attributes=Array.Empty<object>(),syntaxErrors=root.ContainsDiagnostics?1:0,
            usings=root.DescendantNodes().OfType<UsingDirectiveSyntax>().Where(u=>u.Alias==null).Select(u=>u.Name.ToString()).ToArray()};
        return new {type,method,route=Literal(route.ArgumentList.Arguments[0].Expression),verb=member.Name.Identifier.ValueText.Substring(3).ToUpperInvariant(),minimal=true};
    }
    static void Main()
    {
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        var request = JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());
        Input = request;
        // Use the same explicit project symbol universe as the offline semantic
        // host. Never combine default-parse #else declarations with LIVE calls.
        (CSharpParseOptions options, bool uncertain) Environment(Source source) {
            var owners = (request.projects ?? Array.Empty<Source>()).Where(p => source.path.StartsWith(Folder(p.path), StringComparison.Ordinal))
                .OrderByDescending(p => Folder(p.path).Length).ToArray();
            if (owners.Length == 0) return (CSharpParseOptions.Default, true);
            try {
                var project = owners[0]; var xml = XDocument.Parse(project.text);
                var constants = xml.Descendants().LastOrDefault(e => e.Name.LocalName == "DefineConstants")?.Value ?? "";
                var symbols = constants.Split(new[] { ';', ',' }, StringSplitOptions.RemoveEmptyEntries).Where(s => !s.Contains('$')).Select(s => s.Trim()).ToArray();
                var folder = Folder(project.path);
                var uncertain = owners.Count(p => Folder(p.path) == folder) != 1 || constants.Contains('$') || xml.Descendants().Any(e => e.Attribute("Condition") != null || new[] { "Import", "Choose", "Compile", "TargetFrameworks" }.Contains(e.Name.LocalName)) ||
                    xml.Descendants().Any(e => e.Name.LocalName == "EnableDefaultCompileItems" && e.Value == "false") ||
                    (request.configurationFiles ?? Array.Empty<string>()).Any(f => folder.StartsWith(Folder(f), StringComparison.Ordinal)) ||
                    System.Text.RegularExpressions.Regex.IsMatch(source.text, @"(?m)^\s*#(?:if|elif)\s+.*\b(?:DEBUG|TRACE|NET\w*)\b");
                return (new CSharpParseOptions(LanguageVersion.Latest, preprocessorSymbols: symbols), uncertain);
            } catch { return (CSharpParseOptions.Default, true); }
        }
        var trees = request.sources.ToDictionary(s => s.path, s => CSharpSyntaxTree.ParseText(s.text, Environment(s).options, s.path));
        FlowCompilation = CSharpCompilation.Create("ConfidenceReachability", trees.Values,
            options: new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        SourceRoots = trees.Values.Select(t => t.GetCompilationUnitRoot()).ToArray();
        SourceTypes = trees.Values.SelectMany(t => t.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>()).ToArray();
        ClearAnalysisIndexes();
        SourceTypesByName = SourceTypes.ToLookup(t => t.Identifier.ValueText);
        SourceOwners = new Dictionary<string, List<TypeDeclarationSyntax>>(StringComparer.Ordinal);
        SourceNestedOwners = new Dictionary<string, List<TypeDeclarationSyntax>>(StringComparer.Ordinal);
        foreach (var declaration in SourceTypes) {
            var ns = declaration.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n => n.Name.ToString()).ToArray();
            var name = declaration.Identifier.ValueText;
            var qualified = string.Join(".", ns.Concat(new[] { name }));
            var nested = string.Join(".", ns.Concat(declaration.Ancestors().OfType<TypeDeclarationSyntax>().Reverse().Select(t => t.Identifier.ValueText)).Concat(new[] { name }));
            void Add(Dictionary<string, List<TypeDeclarationSyntax>> index, IEnumerable<string> keys) {
                foreach (var key in keys.Distinct(StringComparer.Ordinal)) {
                    if (!index.TryGetValue(key, out var list)) index[key] = list = new List<TypeDeclarationSyntax>();
                    list.Add(declaration);
                }
            }
            Add(SourceOwners, new[] { name, qualified });
            Add(SourceNestedOwners, new[] { name, qualified, nested });
        }
        GuidFactoryShadowed = SourceRoots.Any(source => source.DescendantNodes().Any(n =>
            n is BaseTypeDeclarationSyntax type && new[] { "Guid", "System" }.Contains(type.Identifier.ValueText) ||
            n is DelegateDeclarationSyntax del && del.Identifier.ValueText == "Guid" ||
            n is TypeParameterSyntax parameter && parameter.Identifier.ValueText == "Guid" ||
            n is UsingDirectiveSyntax directive && directive.Alias != null &&
                new[] { "Guid", "System" }.Contains(directive.Alias.Name.Identifier.ValueText)));
        SourceTypeNames = new HashSet<string>(SourceTypes.Select(t => t.Identifier.ValueText));
        TreeErrorCounts = trees.Values.ToDictionary(t => t, t => t.GetDiagnostics().Count(d => d.Severity == DiagnosticSeverity.Error));
        TreeHasErrors = trees.Values.ToDictionary(t => t, t => TreeErrorCounts[t] > 0);
        string Qualified(TypeDeclarationSyntax declaration) => string.Join(".", declaration.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n => n.Name.ToString()).Concat(new[] { declaration.Identifier.ValueText }));
        var typesByName = SourceTypes.ToLookup(t => t.Identifier.ValueText);
        var typesByQualifiedName = new Dictionary<string, List<TypeDeclarationSyntax>>();
        foreach (var t in SourceTypes) {
            var q = Qualified(t);
            if (!typesByQualifiedName.TryGetValue(q, out var list)) { list = new List<TypeDeclarationSyntax>(); typesByQualifiedName[q] = list; }
            list.Add(t);
        }
        string SimpleTypeName(TypeSyntax tSyntax) {
            if (tSyntax == null) return "";
            while (tSyntax is QualifiedNameSyntax q) tSyntax = q.Right;
            while (tSyntax is NullableTypeSyntax nl) tSyntax = nl.ElementType;
            if (tSyntax is GenericNameSyntax gn) return gn.Identifier.ValueText;
            if (tSyntax is SimpleNameSyntax sn) return sn.Identifier.ValueText;
            return tSyntax.ToString();
        }
        var allCreations = trees.Values.SelectMany(t => t.GetRoot().DescendantNodes().OfType<ObjectCreationExpressionSyntax>()).ToArray();
        var creationsBySimpleName = allCreations.ToLookup(o => SimpleTypeName(o.Type));
        var appStartCalls = SourceTypes.SelectMany(t => t.Members.OfType<MethodDeclarationSyntax>())
            .Where(m => m.Identifier.ValueText == "Application_Start")
            .SelectMany(m => m.DescendantNodes().OfType<InvocationExpressionSyntax>()).ToArray();
        bool globalAreasRegistered = appStartCalls.Any(c => c.Expression.ToString() == "AreaRegistration.RegisterAllAreas");
        bool globalWebApiConfigured = appStartCalls.Any(c => c.Expression.ToString() == "GlobalConfiguration.Configure");
        var types = new List<object>();
        var registrations = new List<object>();
        var conventionalRoutes = new List<object>();
        var minimalRoutes = new List<object>();
        var minimalEndpoints = new List<object>();
        var apiModelBlockedProjects = new List<object>();
        foreach(var project in request.projects ?? Array.Empty<Source>()) {
            try {
                var references=XDocument.Parse(project.text).Descendants().Where(e=>e.Name.LocalName=="PackageReference" && string.Equals((string)(e.Attribute("Include") ?? e.Attribute("Update")),"Dapper",StringComparison.OrdinalIgnoreCase));
                if(references.Any(e=>!System.Text.RegularExpressions.Regex.IsMatch((string)e.Attribute("Version") ?? e.Elements().FirstOrDefault(c=>c.Name.LocalName=="Version")?.Value ?? "",@"^2\.\d+\.\d+$")))
                    apiModelBlockedProjects.Add(new{file=project.path,api="Dapper"});
                var efReferences=XDocument.Parse(project.text).Descendants().Where(e=>e.Name.LocalName=="PackageReference" && System.Text.RegularExpressions.Regex.IsMatch((string)(e.Attribute("Include") ?? e.Attribute("Update")) ?? "",@"^Microsoft\.EntityFrameworkCore(?:\.[A-Za-z]+)*$",System.Text.RegularExpressions.RegexOptions.IgnoreCase));
                if(efReferences.Any(e=>!System.Text.RegularExpressions.Regex.IsMatch((string)e.Attribute("Version") ?? e.Elements().FirstOrDefault(c=>c.Name.LocalName=="Version")?.Value ?? "",@"^[5-9]\.\d+\.\d+$")))
                    apiModelBlockedProjects.Add(new{file=project.path,api="EF"});
            } catch { apiModelBlockedProjects.Add(new{file=project.path,api="Dapper"}); apiModelBlockedProjects.Add(new{file=project.path,api="EF"}); }
        }
        var httpClients = new List<object>();
        foreach (var source in request.sources.OrderBy(s => s.path, StringComparer.Ordinal)) {
            var tree = trees[source.path];
            var root = tree.GetRoot();
            var ownerProject=(request.projects ?? Array.Empty<Source>()).Where(p=>source.path.StartsWith(Folder(p.path),StringComparison.Ordinal)).OrderByDescending(p=>Folder(p.path).Length).FirstOrDefault();
            bool legacyMvcProject=false;
            try { legacyMvcProject=ownerProject!=null && XDocument.Parse(ownerProject.text).Descendants().Any(e=>
                e.Name.LocalName=="TargetFramework" && System.Text.RegularExpressions.Regex.IsMatch(e.Value.Trim(),@"^net4\d{1,2}$") ||
                e.Name.LocalName=="TargetFrameworkVersion" && System.Text.RegularExpressions.Regex.IsMatch(e.Value.Trim(),@"^v4\.[0-9.]+$")); } catch { }
            foreach (var call in root.DescendantNodes().OfType<InvocationExpressionSyntax>()) {
                if (DeadBranch(call)) continue;
                var deadHost = DeadHostCall(call, root);
                var minimal = deadHost ? null : MinimalEndpoint(call,source,root);if(minimal!=null)minimalEndpoints.Add(minimal);
                if(!deadHost && call.Expression is MemberAccessExpressionSyntax minimalAccess && new[]{"MapGet","MapPost","MapPut","MapDelete","MapPatch","MapHead","MapOptions"}.Contains(minimalAccess.Name.Identifier.ValueText)) {
                    var mappingMethod=call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
                    var mappingParameter=mappingMethod?.ParameterList.Parameters.FirstOrDefault();
                    var extensionMapping=mappingMethod?.Modifiers.Any(SyntaxKind.StaticKeyword)==true && mappingParameter?.Modifiers.Any(SyntaxKind.ThisKeyword)==true &&
                        new[]{"WebApplication","Microsoft.AspNetCore.Builder.WebApplication","IEndpointRouteBuilder","Microsoft.AspNetCore.Routing.IEndpointRouteBuilder"}.Contains(Identity(mappingParameter.Type));
                    SyntaxNode mappingScope=mappingMethod ?? root;
                    var groups=new List<InvocationExpressionSyntax>();var seen=new HashSet<string>();
                    var versionAttributes=new List<object>();
                    bool versionMetadataTrusted=false;
                    try { versionMetadataTrusted=ownerProject!=null && XDocument.Parse(ownerProject.text).Descendants().Any(e=>e.Name.LocalName=="PackageReference" &&
                        new[]{"Asp.Versioning.Mvc","Asp.Versioning.Http"}.Contains((string)e.Attribute("Include")) &&
                        !e.AncestorsAndSelf().Any(a=>a.Attribute("Condition")!=null) &&
                        System.Text.RegularExpressions.Regex.IsMatch((string)e.Attribute("Version") ?? e.Elements().FirstOrDefault(c=>c.Name.LocalName=="Version")?.Value ?? "",@"^8\.\d+\.\d+$")); } catch { }
                    void VersionMetadata(InvocationExpressionSyntax invocation) {
                        if(!(invocation.Expression is MemberAccessExpressionSyntax member))return;
                        var name=member.Name.Identifier.ValueText;
                        if(!new[]{"HasApiVersion","MapToApiVersion","IsApiVersionNeutral"}.Contains(name))return;
                        string value=null;
                        if(invocation.ArgumentList.Arguments.Count==1) {
                            var expression=invocation.ArgumentList.Arguments[0].Expression;
                            value=Literal(expression);
                            if(expression is LiteralExpressionSyntax number && number.IsKind(SyntaxKind.NumericLiteralExpression))value=number.Token.ValueText;
                            if(expression is ObjectCreationExpressionSyntax creation && creation.Type.ToString().Split('.').Last()=="ApiVersion" && creation.ArgumentList?.Arguments.Count==2 &&
                                creation.ArgumentList.Arguments.All(a=>a.Expression is LiteralExpressionSyntax n && n.IsKind(SyntaxKind.NumericLiteralExpression) && System.Text.RegularExpressions.Regex.IsMatch(n.Token.ValueText,@"^\d+$")))
                                value=string.Join(".",creation.ArgumentList.Arguments.Select(a=>((LiteralExpressionSyntax)a.Expression).Token.ValueText));
                        }
                        versionAttributes.Add(new{name=name=="HasApiVersion"?"ApiVersion":name=="IsApiVersionNeutral" && invocation.ArgumentList.Arguments.Count==0?"ApiVersionNeutral":name=="IsApiVersionNeutral"?"ApiVersion":name,value});
                    }
                    for(SyntaxNode decorated=call;decorated.Parent is MemberAccessExpressionSyntax outerMember && outerMember.Expression==decorated && outerMember.Parent is InvocationExpressionSyntax outer;decorated=outer)VersionMetadata(outer);
                    string Prefix(ExpressionSyntax receiver) {
                        if(receiver is InvocationExpressionSyntax decorated && decorated.Expression is MemberAccessExpressionSyntax decorator &&
                            new[]{"WithApiVersionSet","HasApiVersion","MapToApiVersion","IsApiVersionNeutral"}.Contains(decorator.Name.Identifier.ValueText)){
                            VersionMetadata(decorated);return Prefix(decorator.Expression);
                        }
                        if(receiver is InvocationExpressionSyntax group && group.Expression is MemberAccessExpressionSyntax groupAccess && groupAccess.Name.Identifier.ValueText=="MapGroup" && group.ArgumentList.Arguments.Count==1){
                            var prefix=Prefix(groupAccess.Expression);var suffix=StaticText(group.ArgumentList.Arguments[0].Expression,group);
                            if(prefix==null||suffix==null)return null;groups.Add(group);return prefix.TrimEnd('/')+"/"+suffix.Trim('/');
                        }
                        if(receiver is IdentifierNameSyntax identifier){
                            if(!seen.Add(identifier.Identifier.ValueText))return null;
                            if(extensionMapping && identifier.Identifier.ValueText==mappingParameter.Identifier.ValueText &&
                                !mappingScope.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString()==identifier.Identifier.ValueText) &&
                                !mappingScope.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>!a.RefKindKeyword.IsKind(SyntaxKind.None)&&a.Expression.ToString()==identifier.Identifier.ValueText))return "";
                            var locals=mappingScope.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==identifier.Identifier.ValueText).ToArray();
                            if(locals.Length!=1||locals[0].SpanStart>=call.SpanStart||mappingScope.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString()==identifier.Identifier.ValueText))return null;
                            if(locals[0].Initializer?.Value is InvocationExpressionSyntax initializer && initializer.Expression is MemberAccessExpressionSyntax member && new[]{"MapGroup","WithApiVersionSet","HasApiVersion","MapToApiVersion","IsApiVersionNeutral"}.Contains(member.Name.Identifier.ValueText))return Prefix(initializer);
                            if(locals[0].Initializer?.Value is IdentifierNameSyntax alias)return Prefix(alias);
                            if(locals[0].Initializer?.Value is InvocationExpressionSyntax build && build.Expression is MemberAccessExpressionSyntax builder && new[]{"Build","Create"}.Contains(builder.Name.Identifier.ValueText))return "";
                            return null;
                        }
                        return null;
                    }
                    var prefix=Prefix(minimalAccess.Expression);
                    var arguments=call.ArgumentList.Arguments;
                    var pattern=arguments.Count==2?StaticText(arguments[0].Expression,call):null;
                    var handler=arguments.Count==2?arguments[1].Expression:null;
                    if(!(handler is LambdaExpressionSyntax || handler is IdentifierNameSyntax || handler is MemberAccessExpressionSyntax))handler=null;
                    if(prefix!=null&&pattern!=null&&handler!=null&&!groups.Any(g=>DeadBranch(g)||DeadHostCall(g,root))) {
                        var minimalRouteRecord=new{file=source.path,line=Line(call),column=call.GetLocation().GetLineSpan().StartLinePosition.Character,spanLength=call.Span.Length,
                            kind=minimalAccess.Name.Identifier.ValueText,route="/"+(prefix.Trim('/')+"/"+pattern.Trim('/')).Trim('/'),handlerLine=Line(handler),handlerColumn=handler.SpanStart,
                            httpContextHandler=handler is SimpleLambdaExpressionSyntax || handler is ParenthesizedLambdaExpressionSyntax parameters &&
                                parameters.ParameterList.Parameters.Any(p=>p.Type==null || new[]{"HttpContext","Microsoft.AspNetCore.Http.HttpContext"}.Contains(Identity(p.Type)) ||
                                    root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias?.Name.Identifier.ValueText==Identity(p.Type) &&
                                        new[]{"HttpContext","Microsoft.AspNetCore.Http.HttpContext"}.Contains(u.Name?.ToString().Replace("global::","")))),
                            groups=groups.Select(g=>new{line=Line(g),column=g.GetLocation().GetLineSpan().StartLinePosition.Character,spanLength=g.Span.Length}).ToArray(),
                            versionAttributes=versionAttributes.ToArray(),
                            versionMetadataTrusted,
                            uncertain=Environment(source).uncertain||call.Ancestors().Any(a=>a is IfStatementSyntax||a is MethodDeclarationSyntax && !extensionMapping||a is LambdaExpressionSyntax||a is LocalFunctionStatementSyntax||a is ConditionalExpressionSyntax||a is ForStatementSyntax||a is ForEachStatementSyntax||a is WhileStatementSyntax||a is DoStatementSyntax||a is SwitchStatementSyntax||a is SwitchExpressionSyntax||a is TryStatementSyntax)||
                                extensionMapping&&call.Ancestors().OfType<BlockSyntax>().Any(b=>b.Statements.Where(s=>s.Span.End<=call.SpanStart).Any(ContainsTerminator))||
                                root.DescendantNodes().OfType<GlobalStatementSyntax>().Where(g=>g.Span.End<=call.SpanStart).Any(g=>ContainsTerminator(g.Statement))||
                                groups.Any(g=>g.Ancestors().Any(a=>a is IfStatementSyntax||a is MethodDeclarationSyntax && !extensionMapping||a is LambdaExpressionSyntax||a is LocalFunctionStatementSyntax)),
                            syntaxErrors=TreeErrorCounts[tree]};
                        object minimalRouteMetadata=minimalRouteRecord;
                        if(!(handler is LambdaExpressionSyntax)||extensionMapping) {
                            var metadata=Newtonsoft.Json.Linq.JObject.FromObject(minimalRouteRecord);
                            if(!(handler is LambdaExpressionSyntax))metadata["methodGroup"]=true;
                            if(extensionMapping)metadata["activationMethod"]=Newtonsoft.Json.Linq.JObject.FromObject(new{file=source.path,column=mappingMethod.SpanStart});
                            minimalRouteMetadata=metadata;
                        }
                        minimalRoutes.Add(minimalRouteMetadata);
                    }
                }
                if (!deadHost && call.Expression is MemberAccessExpressionSyntax routeAccess && new[] { "MapControllerRoute", "MapDefaultControllerRoute", "MapAreaControllerRoute", "MapRazorPages", "MapRoute", "IgnoreRoute" }.Contains(routeAccess.Name.Identifier.ValueText)) {
                    var routeName = routeAccess.Name.Identifier.ValueText;
                    ExpressionSyntax Argument(string name, int index) => call.ArgumentList.Arguments.FirstOrDefault(a => a.NameColon?.Name.Identifier.ValueText == name)?.Expression ??
                        (index >= 0 && call.ArgumentList.Arguments.ElementAtOrDefault(index) is ArgumentSyntax pos && pos.NameColon == null ? pos.Expression : null);
                    var defaultsExpr = Argument("defaults", routeName == "MapAreaControllerRoute" ? 3 : (routeName == "IgnoreRoute" ? -1 : 2));
                    var defaults = defaultsExpr as AnonymousObjectCreationExpressionSyntax;
                    var dynamicDefaults = defaultsExpr != null && !(defaultsExpr is LiteralExpressionSyntax dl && dl.IsKind(SyntaxKind.NullLiteralExpression)) &&
                        (defaults == null || defaults.Initializers.Any(i => i.NameEquals == null || StaticText(i.Expression, call) == null &&
                            !(i.Expression is MemberAccessExpressionSyntax optional && optional.Expression.ToString() == "UrlParameter" && optional.Name.Identifier.ValueText == "Optional")));

                    var constraintsExpr = Argument("constraints", routeName == "MapAreaControllerRoute" ? 4 : (routeName == "IgnoreRoute" ? 1 : 3));
                    var constraintsDict = new Dictionary<string, string>();
                    bool extraConstraints = false;
                    if (constraintsExpr is AnonymousObjectCreationExpressionSyntax constraintsAnon) {
                        foreach (var init in constraintsAnon.Initializers) {
                            var pName = init.NameEquals?.Name.Identifier.ValueText;
                            if (pName != null) {
                                var sVal = StaticText(init.Expression, call);
                                if (sVal != null) {
                                    constraintsDict[pName] = sVal;
                                } else {
                                    extraConstraints = true;
                                }
                            } else {
                                extraConstraints = true;
                            }
                        }
                    } else if (constraintsExpr != null) {
                        extraConstraints = true;
                    }

                    var nsExpr = Argument("namespaces", routeName == "MapAreaControllerRoute" ? 5 : 4);
                    if (nsExpr == null && routeName == "MapRoute" && call.ArgumentList.Arguments.Count == 4) {
                        var arg3 = call.ArgumentList.Arguments[3].Expression;
                        if (arg3 is ArrayCreationExpressionSyntax || arg3 is ImplicitArrayCreationExpressionSyntax || arg3 is InitializerExpressionSyntax) {
                            nsExpr = arg3;
                            if (constraintsExpr == arg3) {
                                constraintsExpr = null;
                                extraConstraints = false;
                            }
                        }
                    }
                    string[] namespaces = null;
                    if (nsExpr is ArrayCreationExpressionSyntax arr) {
                        namespaces = arr.Initializer?.Expressions.Select(e => StaticText(e, call)).Where(s => s != null).ToArray();
                    } else if (nsExpr is ImplicitArrayCreationExpressionSyntax imp) {
                        namespaces = imp.Initializer?.Expressions.Select(e => StaticText(e, call)).Where(s => s != null).ToArray();
                    } else if (nsExpr is InitializerExpressionSyntax initArr) {
                        namespaces = initArr.Expressions.Select(e => StaticText(e, call)).Where(s => s != null).ToArray();
                    }

                    if (routeName != "IgnoreRoute" && call.ArgumentList.Arguments.Count > (routeName == "MapAreaControllerRoute" ? 5 : 4)) {
                        extraConstraints = true;
                    }

                    conventionalRoutes.Add(new { file = source.path, line = Line(call), column = call.GetLocation().GetLineSpan().StartLinePosition.Character, spanLength = call.Span.Length, kind = routeName,
                        coreActivationProven = new[]{"MapControllerRoute","MapDefaultControllerRoute","MapAreaControllerRoute"}.Contains(routeName) && CoreRouteActivation(call,root) &&
                            !dynamicDefaults && !extraConstraints &&
                            call.ArgumentList.Arguments.Where(a=>a.NameColon!=null).Select(a=>a.NameColon.Name.Identifier.ValueText).Distinct().Count()==call.ArgumentList.Arguments.Count(a=>a.NameColon!=null) &&
                            call.ArgumentList.Arguments.All(a=>a.NameColon==null || new[]{"name","pattern","defaults","constraints"}.Contains(a.NameColon.Name.Identifier.ValueText) || routeName=="MapAreaControllerRoute" && a.NameColon.Name.Identifier.ValueText=="areaName") &&
                            (routeName=="MapDefaultControllerRoute" ? call.ArgumentList.Arguments.Count==0 :
                                Literal(Argument("name",0))!=null && CoreRouteText(Argument("pattern",routeName=="MapAreaControllerRoute"?2:1),call,root)!=null &&
                                (routeName!="MapAreaControllerRoute" || Literal(Argument("areaName",1))!=null)),
                        pattern = routeName == "MapDefaultControllerRoute" ? "{controller=Home}/{action=Index}/{id?}" : StaticText(Argument(routeName=="MapRoute"||routeName=="IgnoreRoute"?"url":"pattern", routeName == "MapAreaControllerRoute" ? 2 : (routeName=="IgnoreRoute" ? 0 : 1)), call),
                        area = routeName == "MapAreaControllerRoute" ? StaticText(Argument("areaName", 1), call) : null,
                        defaults = defaults?.Initializers.Where(i => i.NameEquals != null).ToDictionary(i => i.NameEquals.Name.Identifier.ValueText, i => StaticText(i.Expression, call)),
                        optionalParameters = defaults?.Initializers.Where(i=>i.NameEquals!=null && i.Expression is MemberAccessExpressionSyntax optional && optional.Expression.ToString()=="UrlParameter" && optional.Name.Identifier.ValueText=="Optional").Select(i=>i.NameEquals.Name.Identifier.ValueText).ToArray(),
                        constraints = constraintsDict.Count > 0 ? constraintsDict : null,
                        namespaces = namespaces?.Length > 0 ? namespaces : null,
                        uncertain = Environment(source).uncertain && root.DescendantTrivia(descendIntoTrivia: true).Any(t => t.IsKind(SyntaxKind.IfDirectiveTrivia)) ||
                            dynamicDefaults || routeName == "MapAreaControllerRoute" && StaticText(Argument("areaName", 1), call) == null ||
                            routeName == "MapDefaultControllerRoute" && call.ArgumentList.Arguments.Count != 0 ||
                            root.DescendantNodes().OfType<GlobalStatementSyntax>().Where(g => g.Span.End <= call.SpanStart).Any(g => ContainsTerminator(g.Statement)) ||
                            call.Ancestors().TakeWhile(a => !(a is AnonymousFunctionExpressionSyntax) && !(a is LocalFunctionStatementSyntax)).OfType<BlockSyntax>().Any(b => b.Statements.Where(s => s.Span.End <= call.SpanStart).Any(ContainsTerminator)) ||
                            call.Ancestors().Any(a => a is IfStatementSyntax || a is LambdaExpressionSyntax || a is LocalFunctionStatementSyntax || a is MethodDeclarationSyntax md && !(md.Identifier.ValueText == "Main" && md.Modifiers.Any(SyntaxKind.StaticKeyword) && (md.Parent as TypeDeclarationSyntax)?.Identifier.ValueText == "Program") || a is ConditionalExpressionSyntax || a is ForStatementSyntax || a is ForEachStatementSyntax || a is WhileStatementSyntax || a is DoStatementSyntax || a is SwitchStatementSyntax || a is SwitchExpressionSyntax || a is TryStatementSyntax ||
                                a is BinaryExpressionSyntax binary && (binary.IsKind(SyntaxKind.LogicalAndExpression) || binary.IsKind(SyntaxKind.LogicalOrExpression) || binary.IsKind(SyntaxKind.CoalesceExpression))) ||
                            TreeHasErrors[tree],
                        mvc5ActivationProven = routeName=="MapRoute" && Mvc5RouteActivation(call),
                        mvc5AreasActivated = routeName=="MapRoute" && Mvc5RouteActivation(call) && globalAreasRegistered,
                        mvc5WebApiActivated = routeName=="MapRoute" && globalWebApiConfigured,
                        extraConstraints });
                }
                if (call.Expression is MemberAccessExpressionSyntax clientAccess && clientAccess.Name.Identifier.ValueText == "AddHttpClient") {
                    var nameArgument = call.ArgumentList.Arguments.FirstOrDefault()?.Expression;
                    var clientType = clientAccess.Name is GenericNameSyntax clientGeneric ? Identity(clientGeneric.TypeArgumentList.Arguments.Last()) : null;
                    SyntaxNode addressScope = call;
                    while (addressScope.Parent is MemberAccessExpressionSyntax chainMa &&
                           new[] { "ConfigureHttpClient", "SetHandlerLifetime", "AddHttpMessageHandler", "ConfigurePrimaryHttpMessageHandler", "AddPolicyHandler" }.Contains(chainMa.Name.Identifier.ValueText) &&
                           chainMa.Parent is InvocationExpressionSyntax chainCall) {
                        addressScope = chainCall;
                    }
                    var addresses = addressScope.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a => a.Left is MemberAccessExpressionSyntax ma && ma.Name.Identifier.ValueText == "BaseAddress").ToArray();
                    var clientContract = clientAccess.Name is GenericNameSyntax clientGenericContract ? Identity(clientGenericContract.TypeArgumentList.Arguments.First()) : null;
                    var clientOwner = call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
                    var clientStartup = clientOwner != null && new[] { "Configure", "ConfigureServices" }.Contains(clientOwner.Identifier.ValueText) &&
                        clientOwner.Parent is TypeDeclarationSyntax clientStartupType && clientStartupType.Identifier.ValueText == "Startup";
                    var clientProgramMain = clientOwner != null && clientOwner.Identifier.ValueText == "Main" && clientOwner.Modifiers.Any(SyntaxKind.StaticKeyword) &&
                        clientOwner.Parent is TypeDeclarationSyntax clientProgramType && clientProgramType.Identifier.ValueText == "Program";
                    var clientTopLevel = call.Ancestors().Any(a => a is GlobalStatementSyntax);
                    var clientActivationMethod = clientOwner == null || clientStartup || clientProgramMain ? null : new { file = source.path, column = clientOwner.SpanStart };
                    foreach (var address in addresses) {
                        var value = address.Right is ObjectCreationExpressionSyntax uri && FrameworkType(uri.Type,"Uri","System.Uri") ? uri.ArgumentList?.Arguments.FirstOrDefault()?.Expression : null;
                        var extractedAddress = ExtractHttpAddress(value, address);
                        var extractedConfigKey = ExtractConfigKey(value, address);
                        httpClients.Add(new { file = source.path, line = Line(call), column = call.SpanStart, name = StaticText(nameArgument, call), type = clientType, contract = clientContract,
                            address = extractedAddress, configKey = extractedConfigKey, activationMethod = clientActivationMethod,
                            uncertain = addresses.Length != 1 || (extractedAddress == null && extractedConfigKey == null) ||
                                (clientOwner == null && !clientTopLevel) || RegistrationActivationUncertain(call) ||
                                call.Ancestors().Any(a => a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is ForStatementSyntax || a is ForEachStatementSyntax || a is WhileStatementSyntax || a is DoStatementSyntax || a is SwitchStatementSyntax || a is SwitchExpressionSyntax || a is TryStatementSyntax) ||
                                address.Ancestors().TakeWhile(a => a != addressScope).Any(a => a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is SwitchStatementSyntax || a is SwitchExpressionSyntax) });

                    }
                }
                if (!(call.Expression is MemberAccessExpressionSyntax access) ||
                    !new[] { "AddScoped", "AddTransient", "AddSingleton", "AddHttpClient", "AddKeyedScoped", "AddKeyedTransient", "AddKeyedSingleton", "TryAddScoped", "TryAddTransient", "TryAddSingleton", "TryAddKeyedScoped", "TryAddKeyedTransient", "TryAddKeyedSingleton" }.Contains(access.Name.Identifier.ValueText)) continue;
                var regKind = access.Name.Identifier.ValueText;
                var isKeyed = regKind.Contains("Keyed");
                string serviceKey = null;
                string contract = null, implementation = null;
                if (!isKeyed && access.Name is GenericNameSyntax generic && (call.ArgumentList.Arguments.Count == 0 || access.Name.Identifier.ValueText == "AddHttpClient")) {
                    var args = generic.TypeArgumentList.Arguments;
                    if (args.Count == 2) { contract = Identity(args[0]); implementation = Identity(args[1]); }
                    if (args.Count == 1) contract = implementation = Identity(args[0]);
                } else if (!isKeyed && call.ArgumentList.Arguments.Count == 2 &&
                    call.ArgumentList.Arguments[0].Expression is TypeOfExpressionSyntax service && call.ArgumentList.Arguments[1].Expression is TypeOfExpressionSyntax concrete) {
                    contract = Identity(service.Type); implementation = Identity(concrete.Type);
                } else if (isKeyed && access.Name is GenericNameSyntax keyedGeneric && call.ArgumentList.Arguments.Count == 1 && ServiceKeyLiteral(call.ArgumentList.Arguments[0].Expression) is string k1) {
                    serviceKey = k1;
                    var args = keyedGeneric.TypeArgumentList.Arguments;
                    if (args.Count == 2) { contract = Identity(args[0]); implementation = Identity(args[1]); }
                    if (args.Count == 1) contract = implementation = Identity(args[0]);
                } else if (isKeyed && call.ArgumentList.Arguments.Count == 3 &&
                    call.ArgumentList.Arguments[0].Expression is TypeOfExpressionSyntax kService && call.ArgumentList.Arguments[2].Expression is TypeOfExpressionSyntax kConcrete && ServiceKeyLiteral(call.ArgumentList.Arguments[1].Expression) is string k2) {
                    serviceKey = k2; contract = Identity(kService.Type); implementation = Identity(kConcrete.Type);
                }
                var registrationOwner = call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
                var startup = registrationOwner != null && new[] { "Configure", "ConfigureServices" }.Contains(registrationOwner.Identifier.ValueText) &&
                    registrationOwner.Parent is TypeDeclarationSyntax startupType && startupType.Identifier.ValueText == "Startup";
                var programMain = registrationOwner != null && registrationOwner.Identifier.ValueText == "Main" && registrationOwner.Modifiers.Any(SyntaxKind.StaticKeyword) &&
                    registrationOwner.Parent is TypeDeclarationSyntax programType && programType.Identifier.ValueText == "Program";
                var topLevelRegistration = call.Ancestors().Any(a => a is GlobalStatementSyntax);
                var enclosingScope = registrationOwner == null ? topLevelRegistration ? "topLevel" : null : startup || programMain ? registrationOwner.SpanStart.ToString() : null;
                if (contract != null) registrations.Add(new { file = source.path, line = Line(call), column = call.SpanStart, spanLength = call.Span.Length, contract, implementation,
                    registrationKind = access.Name.Identifier.ValueText, serviceKey, enclosingScope,
                    activationMethod = registrationOwner == null || startup || programMain ? null : new { file = source.path, column = registrationOwner.SpanStart },

                    uncertain = registrationOwner == null && !topLevelRegistration || RegistrationActivationUncertain(call) || call.Ancestors().Any(a => a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is ForStatementSyntax || a is ForEachStatementSyntax || a is WhileStatementSyntax || a is DoStatementSyntax || a is SwitchStatementSyntax || a is SwitchExpressionSyntax || a is TryStatementSyntax),
                    usings = root.DescendantNodes().OfType<UsingDirectiveSyntax>().Where(u => u.Alias == null).Select(u => u.Name.ToString()).ToArray() });
            }
            foreach (var enumeration in root.DescendantNodes().OfType<EnumDeclarationSyntax>()) {
                var ns = string.Join(".", enumeration.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n=>n.Name.ToString()));
                var qualified = string.Join(".", enumeration.Ancestors().Where(n=>n is BaseNamespaceDeclarationSyntax || n is TypeDeclarationSyntax).Reverse()
                    .Select(n=>n is BaseNamespaceDeclarationSyntax space ? space.Name.ToString() : ((TypeDeclarationSyntax)n).Identifier.ValueText).Concat(new[]{enumeration.Identifier.ValueText}));
                types.Add(new {file=source.path,name=enumeration.Identifier.ValueText,qualifiedName=qualified,@namespace=ns,kind="EnumDeclaration",line=Line(enumeration),column=enumeration.SpanStart,
                    attributes=Attributes(enumeration.AttributeLists),methods=Array.Empty<object>(),properties=Array.Empty<object>(),bases=Array.Empty<string>(),fields=new Dictionary<string,string>(),
                    mappings=Array.Empty<object>(),fragments=Array.Empty<object>(),contextSets=Array.Empty<object>(),constructorBindings=Array.Empty<object>(),constructionProofs=Array.Empty<object>(),
                    typeParameters=Array.Empty<string>(),usings=Array.Empty<string>(),aliases=Array.Empty<string>(),usingAliases=Array.Empty<object>(),staticUsings=Array.Empty<string>(),
                    syntaxErrors=TreeErrorCounts[tree],preprocessorUncertain=Environment(source).uncertain&&root.DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia))});
            }
            foreach (var type in root.DescendantNodes().OfType<TypeDeclarationSyntax>()) {
                var fields = new Dictionary<string, string>();
                foreach (var f in type.Members.OfType<FieldDeclarationSyntax>())
                    foreach (var v in f.Declaration.Variables) fields[v.Identifier.ValueText] = Identity(f.Declaration.Type);
                foreach (var p in type.Members.OfType<PropertyDeclarationSyntax>()) fields[p.Identifier.ValueText] = Identity(p.Type);
                if (type.ParameterList != null) foreach (var p in type.ParameterList.Parameters) fields[p.Identifier.ValueText] = Identity(p.Type);
                var declaredFields = new Dictionary<string, string>(fields);
                var partials = typesByName[type.Identifier.ValueText].Where(st => st != type).ToArray();
                foreach (var part in partials) {
                    foreach (var f in part.Members.OfType<FieldDeclarationSyntax>())
                        foreach (var v in f.Declaration.Variables)
                            if (!fields.ContainsKey(v.Identifier.ValueText)) fields[v.Identifier.ValueText] = Identity(f.Declaration.Type);
                    foreach (var p in part.Members.OfType<PropertyDeclarationSyntax>())
                        if (!fields.ContainsKey(p.Identifier.ValueText)) fields[p.Identifier.ValueText] = Identity(p.Type);
                    if (part.ParameterList != null)
                        foreach (var p in part.ParameterList.Parameters)
                            if (!fields.ContainsKey(p.Identifier.ValueText)) fields[p.Identifier.ValueText] = Identity(p.Type);
                }
                var baseHierarchy = new List<TypeDeclarationSyntax>();
                var genericMaps = new List<Dictionary<string, string>>();
                void CollectBases(TypeDeclarationSyntax currentType, Dictionary<string, string> currentMap) {
                    if (currentType.BaseList == null) return;
                    foreach (var baseTypeSyntax in currentType.BaseList.Types) {
                        var baseName = baseTypeSyntax.Type is GenericNameSyntax gn ? gn.Identifier.ValueText :
                                       baseTypeSyntax.Type is SimpleNameSyntax sn ? sn.Identifier.ValueText :
                                       baseTypeSyntax.Type.ToString();
                        var target = typesByName[baseName].FirstOrDefault(st => st != currentType);
                        if (target != null && target.Kind() == SyntaxKind.ClassDeclaration && !baseHierarchy.Contains(target)) {
                            var map = new Dictionary<string, string>();
                            if (baseTypeSyntax.Type is GenericNameSyntax genBase && target.TypeParameterList != null) {
                                for (int i = 0; i < Math.Min(genBase.TypeArgumentList.Arguments.Count, target.TypeParameterList.Parameters.Count); i++) {
                                    var argText = Identity(genBase.TypeArgumentList.Arguments[i]);
                                    if (currentMap != null && currentMap.TryGetValue(argText, out var mapped)) argText = mapped;
                                    map[target.TypeParameterList.Parameters[i].Identifier.ValueText] = argText;
                                }
                            }
                            baseHierarchy.Add(target);
                            genericMaps.Add(map);
                            CollectBases(target, map);
                        }
                    }
                }
                CollectBases(type, null);
                for (int bIdx = 0; bIdx < baseHierarchy.Count; bIdx++) {
                    var bType = baseHierarchy[bIdx];
                    var bMap = genericMaps[bIdx];
                    string Sub(string s) {
                        if (string.IsNullOrEmpty(s) || bMap == null || bMap.Count == 0) return s;
                        foreach (var kvp in bMap) s = System.Text.RegularExpressions.Regex.Replace(s, @"\b" + kvp.Key + @"\b", kvp.Value);
                        return s;
                    }
                    foreach (var f in bType.Members.OfType<FieldDeclarationSyntax>().Where(f => !f.Modifiers.Any(SyntaxKind.PrivateKeyword)))
                        foreach (var v in f.Declaration.Variables)
                            if (!fields.ContainsKey(v.Identifier.ValueText)) fields[v.Identifier.ValueText] = Sub(Identity(f.Declaration.Type));
                    foreach (var p in bType.Members.OfType<PropertyDeclarationSyntax>().Where(p => !p.Modifiers.Any(SyntaxKind.PrivateKeyword)))
                        if (!fields.ContainsKey(p.Identifier.ValueText)) fields[p.Identifier.ValueText] = Sub(Identity(p.Type));
                }
                var contextSets = new List<object>();
                for (int bIdx = 0; bIdx < baseHierarchy.Count; bIdx++) {
                    var bType = baseHierarchy[bIdx];
                    var bMap = genericMaps[bIdx];
                    string Sub(string s) {
                        if (string.IsNullOrEmpty(s) || bMap == null || bMap.Count == 0) return s;
                        foreach (var kvp in bMap) s = System.Text.RegularExpressions.Regex.Replace(s, @"\b" + kvp.Key + @"\b", kvp.Value);
                        return s;
                    }
                    foreach (var field in bType.Members.OfType<FieldDeclarationSyntax>().Where(f => !f.Modifiers.Any(SyntaxKind.PrivateKeyword))) {
                        foreach (var variable in field.Declaration.Variables) {
                            var assignments = bType.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a => a.Left.ToString().Replace("this.", "") == variable.Identifier.ValueText).ToArray();
                            if (assignments.Length == 1 && assignments[0].Right is InvocationExpressionSyntax set && set.Expression is MemberAccessExpressionSyntax setAccess &&
                                setAccess.Name is GenericNameSyntax setName && setName.Identifier.ValueText == "Set" && setName.TypeArgumentList.Arguments.Count == 1 && set.ArgumentList.Arguments.Count == 0) {
                                var receiver = setAccess.Expression.ToString().Replace("this.", "");
                                var contextField = bType.Members.OfType<FieldDeclarationSyntax>().FirstOrDefault(f => f.Declaration.Variables.Any(v => v.Identifier.ValueText == receiver));
                                var ctxType = contextField != null ? Identity(contextField.Declaration.Type) : null;
                                if (ctxType != null) {
                                    contextSets.Add(new { field = variable.Identifier.ValueText, contextType = Sub(ctxType), entity = Sub(Identity(setName.TypeArgumentList.Arguments[0])), line = Line(set) });
                                }
                            }
                        }
                    }
                }
                var constructorBindings = new List<object>();
                // A candidate is retained for diagnostics; promotion requires a
                // separate, deliberately narrow source construction proof.
                var constructionProofs = new List<object>();
                bool StableSyntax(SyntaxNode node) => !TreeHasErrors[node.SyntaxTree] &&
                    !node.SyntaxTree.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia)) &&
                    !node.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null);
                TypeDeclarationSyntax SourceType(string name, SyntaxNode context) {
                    if (string.IsNullOrEmpty(name)) return null;
                    if (name.Contains('.')) { return typesByQualifiedName.TryGetValue(name, out var qm) && qm.Count == 1 ? qm[0] : null; }
                    var ns = string.Join(".", context.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n => n.Name.ToString()));
                    var imports = context.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Where(u => u.Alias == null && !u.StaticKeyword.IsKind(SyntaxKind.StaticKeyword)).Select(u => u.Name.ToString()).Append(ns).ToArray();
                    var matches = typesByName[name].Where(t => imports.Contains(string.Join(".", t.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n => n.Name.ToString())))).ToArray();
                    return matches.Length == 1 ? matches[0] : null;
                }
                ObjectCreationExpressionSyntax ConcreteCreation(ExpressionSyntax expression) {
                    if (expression is ObjectCreationExpressionSyntax creation) {
                        if (creation.Initializer != null) return null;
                        if (System.Text.RegularExpressions.Regex.IsMatch(Identity(creation.Type) ?? "", @"^(?:System\.)?Lazy<.+>$") &&
                            !(SourceTypeNames != null ? SourceTypeNames.Contains("Lazy") : SourceTypes.Any(t => t.Identifier.ValueText == "Lazy")) &&
                            creation.ArgumentList?.Arguments.Count == 1 && creation.ArgumentList.Arguments[0].NameColon == null &&
                            creation.ArgumentList.Arguments[0].Expression is ParenthesizedLambdaExpressionSyntax lazyLambda &&
                            lazyLambda.ParameterList.Parameters.Count == 0 && lazyLambda.AsyncKeyword.RawKind == 0) {
                            var bodyExpr = lazyLambda.ExpressionBody ?? (lazyLambda.Block?.Statements.Count == 1 && lazyLambda.Block.Statements[0] is ReturnStatementSyntax lazyRet ? lazyRet.Expression : null);
                            return bodyExpr != null ? ConcreteCreation(bodyExpr) : null;
                        }
                        return creation;
                    }
                    if (!(expression is InvocationExpressionSyntax invocation) || invocation.ArgumentList.Arguments.Count>0 ||
                        !(invocation.Expression is MemberAccessExpressionSyntax access)) return null;
                    var owner=SourceType(access.Expression.ToString(),invocation);
                    var owners=owner==null ? Array.Empty<TypeDeclarationSyntax>() : new[]{owner};
                    if(owners.Length!=1 || !StableSyntax(owners[0]) || owners[0].Modifiers.Any(SyntaxKind.PartialKeyword))return null;
                    var methods=owners[0].Members.OfType<MethodDeclarationSyntax>().Where(m=>m.Identifier.ValueText==access.Name.Identifier.ValueText).ToArray();
                    if(methods.Length!=1 || !methods[0].Modifiers.Any(SyntaxKind.StaticKeyword) || methods[0].ParameterList.Parameters.Count!=0 || methods[0].TypeParameterList!=null)return null;
                    var method=methods[0];
                    var result=method.ExpressionBody?.Expression ?? (method.Body?.Statements.Count==1 && method.Body.Statements[0] is ReturnStatementSyntax ret ? ret.Expression : null);
                    return result is ObjectCreationExpressionSyntax created && created.Initializer==null ? created : null;
                }
                bool PlainArguments(ObjectCreationExpressionSyntax creation) => creation.ArgumentList==null || creation.ArgumentList.Arguments.All(a=>a.NameColon==null &&
                    (a.Expression is LiteralExpressionSyntax || a.Expression is ObjectCreationExpressionSyntax nested && PlainArguments(nested)));
                var constructors=type.Members.OfType<ConstructorDeclarationSyntax>().Where(c=>!c.Modifiers.Any(SyntaxKind.StaticKeyword)).ToArray();
                bool hasStaticCtor=type.Members.OfType<ConstructorDeclarationSyntax>().Any(c=>c.Modifiers.Any(SyntaxKind.StaticKeyword));
                var candidateCreations = creationsBySimpleName[type.Identifier.ValueText];
                if(StableSyntax(type) && !type.Modifiers.Any(SyntaxKind.PartialKeyword) && typesByQualifiedName.TryGetValue(Qualified(type), out var qSelf) && qSelf.Count == 1)
                foreach(var field in type.Members.OfType<FieldDeclarationSyntax>().Where(f=>(f.Modifiers.Any(SyntaxKind.PrivateKeyword) || !f.Modifiers.Any(m=>m.IsKind(SyntaxKind.PublicKeyword)||m.IsKind(SyntaxKind.ProtectedKeyword)||m.IsKind(SyntaxKind.InternalKeyword))) && f.Modifiers.Any(SyntaxKind.ReadOnlyKeyword)))
                foreach(var variable in field.Declaration.Variables) {
                    var isStaticField=field.Modifiers.Any(SyntaxKind.StaticKeyword);
                    if(isStaticField && (variable.Initializer==null || hasStaticCtor))continue;
                    var fieldName=variable.Identifier.ValueText;
                    var uses=type.DescendantNodes().OfType<IdentifierNameSyntax>().Where(n=>n.Identifier.ValueText==fieldName).ToArray();
                    if(uses.Any(n=>n.Ancestors().OfType<ArgumentSyntax>().Any(a=>a.RefOrOutKeyword.RawKind!=0)))continue;
                    var writes=type.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a=>a.Left.ToString().Replace("this.","")==fieldName).ToArray();
                    void Record(ExpressionSyntax expression, bool needsDefault) {
                        var created=ConcreteCreation(expression);
                        if(created==null || !PlainArguments(created))return;
                        var concrete=SourceType(Identity(created.Type),created);
                        if(concrete==null || concrete.Kind()!=SyntaxKind.ClassDeclaration || concrete.Modifiers.Any(SyntaxKind.AbstractKeyword) || !StableSyntax(concrete))return;
                        bool hasParameterlessCtor=concrete.Members.OfType<ConstructorDeclarationSyntax>().Any(c=>!c.Modifiers.Any(SyntaxKind.StaticKeyword) && c.ParameterList.Parameters.Count==0);
                        constructionProofs.Add(new{field=fieldName,implementation=Qualified(concrete),needsDefault,singleConcrete=true,
                            createdWithDefault=created.ArgumentList==null || created.ArgumentList.Arguments.Count==0 || (PlainArguments(created) && !hasParameterlessCtor),
                            factory=expression is InvocationExpressionSyntax, configuration=false, file=expression.SyntaxTree.FilePath, column=expression.SpanStart, line=Line(expression)});
                    }
                    if(variable.Initializer!=null) { if(writes.Length==0)Record(variable.Initializer.Value,false); continue; }
                    if(writes.Length!=1 || !writes[0].IsKind(SyntaxKind.SimpleAssignmentExpression) ||
                        !(writes[0].Parent is ExpressionStatementSyntax statement) || !(statement.Parent is BlockSyntax body) ||
                        !(body.Parent is ConstructorDeclarationSyntax ctor) || ctor.Initializer!=null ||
                        body.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>a.RefOrOutKeyword.RawKind!=0) ||
                        body.Statements.Any(s=>!(s is ExpressionStatementSyntax es && es.Expression is AssignmentExpressionSyntax)))continue;
                    if(body.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>ctor.ParameterList.Parameters.Any(p=>a.Left.ToString()==p.Identifier.ValueText)) ||
                        ctor.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==fieldName) && writes[0].Left is IdentifierNameSyntax)continue;
                    if(constructors.Length==1)Record(writes[0].Right,false);
                    if(!(writes[0].Right is IdentifierNameSyntax parameter))continue;
                    var index=ctor.ParameterList.Parameters.IndexOf(ctor.ParameterList.Parameters.FirstOrDefault(p=>p.Identifier.ValueText==parameter.Identifier.ValueText));
                    if(index<0 || constructors.Count(c=>c.ParameterList.Parameters.Count==ctor.ParameterList.Parameters.Count)!=1)continue;
                    if(constructors.Length==2) {
                        foreach(var delegating in constructors.Where(c=>c.Modifiers.Any(SyntaxKind.PublicKeyword) && c.ParameterList.Parameters.Count==0 &&
                            c.Body?.Statements.Count==0 && c.Initializer?.ThisOrBaseKeyword.IsKind(SyntaxKind.ThisKeyword)==true)) {
                            var args=delegating.Initializer.ArgumentList.Arguments;
                            if(args.Count==ctor.ParameterList.Parameters.Count && args.All(a=>a.NameColon==null && (a.Expression is LiteralExpressionSyntax || ConcreteCreation(a.Expression) is ObjectCreationExpressionSyntax c && PlainArguments(c))))Record(args[index].Expression,true);
                        }
                    } else if(constructors.Length==1 && ctor.Modifiers.Any(SyntaxKind.PublicKeyword) && ctor.ParameterList.Parameters.Count>0) {
                        var externalCreations = candidateCreations.Where(o => SourceType(Identity(o.Type), o) == type).ToArray();
                        if(externalCreations.Length>=1 && externalCreations.All(o=>o.Initializer==null &&
                            o.ArgumentList?.Arguments.Count==ctor.ParameterList.Parameters.Count && PlainArguments(o) &&
                            o.Ancestors().Any(a=>a is ConstructorInitializerSyntax || a is EqualsValueClauseSyntax || a is AssignmentExpressionSyntax || a is ReturnStatementSyntax) &&
                            ConcreteCreation(o.ArgumentList.Arguments[index].Expression) is ObjectCreationExpressionSyntax argCreated && PlainArguments(argCreated) &&
                            SourceType(Identity(argCreated.Type),argCreated) is TypeDeclarationSyntax argConcrete &&
                            argConcrete.Kind()==SyntaxKind.ClassDeclaration && !argConcrete.Modifiers.Any(SyntaxKind.AbstractKeyword) && StableSyntax(argConcrete))) {
                            var distinctConcretes=externalCreations.Select(o=>Qualified(SourceType(Identity(ConcreteCreation(o.ArgumentList.Arguments[index].Expression).Type),o))).Distinct().ToArray();
                            if(distinctConcretes.Length==1)Record(externalCreations[0].ArgumentList.Arguments[index].Expression,true);
                        }
                    }
                }
                void AddFactoryBindings(List<object> list, string fieldName, InvocationExpressionSyntax invocation) {
                    string mName = null; string rName = null;
                    if (invocation.Expression is MemberAccessExpressionSyntax ma) {
                        mName = ma.Name.Identifier.ValueText;
                        rName = ma.Expression.ToString();
                    } else if (invocation.Expression is IdentifierNameSyntax id) {
                        mName = id.Identifier.ValueText;
                        rName = type.Identifier.ValueText;
                    }
                    if (string.IsNullOrEmpty(mName)) return;
                    var fDecl = rName.Contains('.') ? (typesByQualifiedName.TryGetValue(rName, out var fdq) ? fdq.FirstOrDefault() : null) : typesByName[rName].FirstOrDefault();
                    var fMethod = fDecl?.Members.OfType<MethodDeclarationSyntax>().FirstOrDefault(m => m.Identifier.ValueText == mName);
                    if (fMethod == null) return;
                    if (fMethod.ExpressionBody?.Expression != null) {
                        if (fMethod.ExpressionBody.Expression is ObjectCreationExpressionSyntax exprCreated) {
                            bool cond = fMethod.ParameterList.Parameters.Count > 0;
                            list.Add(new { field = fieldName, implementation = Identity(exprCreated.Type), singleConcrete = !cond, conditional = cond });
                        } else {
                            foreach (var branchObj in fMethod.ExpressionBody.Expression.DescendantNodes().OfType<ObjectCreationExpressionSyntax>().Where(o => !(o.Parent is ArgumentSyntax))) {
                                list.Add(new { field = fieldName, implementation = Identity(branchObj.Type), singleConcrete = false, conditional = true });
                            }
                        }
                        return;
                    }
                    var rets = fMethod.DescendantNodes().OfType<ReturnStatementSyntax>().ToArray();
                    bool anyConditional = rets.Any(r => r.Ancestors().Any(a => (a is IfStatementSyntax || a is SwitchStatementSyntax || a is ConditionalExpressionSyntax) && a.Ancestors().Contains(fMethod))) ||
                        fMethod.ParameterList.Parameters.Count > 0 || (fMethod.Body?.Statements.Count ?? 0) > 1;
                    bool isSingle = rets.Length == 1 && !anyConditional;
                    foreach (var ret in rets) {
                        if (ret.Expression is ObjectCreationExpressionSyntax createdObj) {
                            list.Add(new { field = fieldName, implementation = Identity(createdObj.Type), singleConcrete = isSingle, conditional = (rets.Length > 1 || anyConditional) });
                        } else if (ret.Expression != null) {
                            foreach (var branchObj in ret.Expression.DescendantNodes().OfType<ObjectCreationExpressionSyntax>().Where(o => !(o.Parent is ArgumentSyntax))) {
                                list.Add(new { field = fieldName, implementation = Identity(branchObj.Type), singleConcrete = false, conditional = true });
                            }
                        }
                    }
                }
                foreach(var field in type.Members.OfType<FieldDeclarationSyntax>().Where(f=>f.Modifiers.Any(SyntaxKind.ReadOnlyKeyword)))foreach(var variable in field.Declaration.Variables) {
                    var writes=type.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a=>a.Left.ToString().Replace("this.","")==variable.Identifier.ValueText).ToArray();
                    var initial=variable.Initializer?.Value!=null ? (ConcreteCreation(variable.Initializer.Value) ?? variable.Initializer.Value as ObjectCreationExpressionSyntax) : null;
                    if(initial!=null && writes.Length==0)constructorBindings.Add(new{field=variable.Identifier.ValueText,implementation=Identity(initial.Type),singleConcrete=true,conditional=false});
                    else if(variable.Initializer?.Value is InvocationExpressionSyntax initCall && writes.Length==0)AddFactoryBindings(constructorBindings, variable.Identifier.ValueText, initCall);
                    if(variable.Initializer!=null || writes.Length!=1 || !(writes[0].Parent?.Parent is BlockSyntax body) || !(body.Parent is ConstructorDeclarationSyntax constructor))continue;
                    var directCreated = ConcreteCreation(writes[0].Right) ?? writes[0].Right as ObjectCreationExpressionSyntax;
                    if(directCreated!=null && !(writes[0].Right is InvocationExpressionSyntax))constructorBindings.Add(new{field=variable.Identifier.ValueText,implementation=Identity(directCreated.Type),singleConcrete=true,conditional=false});
                    else if(writes[0].Right is InvocationExpressionSyntax directCall)AddFactoryBindings(constructorBindings, variable.Identifier.ValueText, directCall);
                    if(!(writes[0].Right is IdentifierNameSyntax parameter))continue;
                    var index=constructor.ParameterList.Parameters.IndexOf(constructor.ParameterList.Parameters.FirstOrDefault(p=>p.Identifier.ValueText==parameter.Identifier.ValueText));
                    if(index<0)continue;
                    foreach(var delegating in type.Members.OfType<ConstructorDeclarationSyntax>().Where(c=>c.ParameterList.Parameters.Count==0 && c.Initializer?.ThisOrBaseKeyword.IsKind(SyntaxKind.ThisKeyword)==true)) {
                        var args=delegating.Initializer.ArgumentList.Arguments;
                        if(args.Count==constructor.ParameterList.Parameters.Count && args.All(a=>a.NameColon==null)) {
                            var createdArg = ConcreteCreation(args[index].Expression) ?? args[index].Expression as ObjectCreationExpressionSyntax;
                            if (createdArg != null && !(args[index].Expression is InvocationExpressionSyntax))
                                constructorBindings.Add(new{field=variable.Identifier.ValueText,implementation=Identity(createdArg.Type),singleConcrete=true,conditional=false});
                            else if (args[index].Expression is InvocationExpressionSyntax chainedCall)
                                AddFactoryBindings(constructorBindings, variable.Identifier.ValueText, chainedCall);
                        }
                    }
                    if(constructors.Length==1 && constructor.ParameterList.Parameters.Count>0) {
                        var externalCreations = candidateCreations.Where(o => SourceType(Identity(o.Type), o) == type && o.ArgumentList?.Arguments.Count == constructor.ParameterList.Parameters.Count).ToArray();
                        var argTypes=externalCreations.Select(o=>ConcreteCreation(o.ArgumentList.Arguments[index].Expression) ?? o.ArgumentList.Arguments[index].Expression as ObjectCreationExpressionSyntax)
                            .Where(c=>c!=null).Select(c=>Identity(c.Type)).Distinct().ToArray();
                        foreach(var argType in argTypes)
                            constructorBindings.Add(new{field=variable.Identifier.ValueText,implementation=argType,singleConcrete=argTypes.Length==1 && externalCreations.Length>=1,conditional=argTypes.Length>1});
                    }
                }
                var contextFieldBindings = new List<object>();
                foreach (var field in type.Members.OfType<FieldDeclarationSyntax>().Where(f=>f.Modifiers.Any(SyntaxKind.ReadOnlyKeyword))) foreach (var variable in field.Declaration.Variables) {
                    if(variable.Initializer!=null || type.Members.OfType<ConstructorDeclarationSyntax>().Count()!=1)continue;
                    var assignments = type.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a=>a.Left.ToString().Replace("this.","")==variable.Identifier.ValueText).ToArray();
                    // A base-typed context field is not evidence of which model
                    // it holds. Publish only a direct, immutable constructor input.
                    var inputConstructor=type.Members.OfType<ConstructorDeclarationSyntax>().Single();
                    if(!type.Modifiers.Any(SyntaxKind.PartialKeyword) && !field.Modifiers.Any(SyntaxKind.StaticKeyword) &&
                        assignments.Length==1 && assignments[0].IsKind(SyntaxKind.SimpleAssignmentExpression) &&
                        assignments[0].Right is IdentifierNameSyntax contextInput && inputConstructor.Initializer==null &&
                        inputConstructor.Body?.Statements.Count==1 && inputConstructor.Body.Statements[0] is ExpressionStatementSyntax onlyAssignment &&
                        onlyAssignment.Expression==assignments[0]) {
                        var inputParameters=inputConstructor.ParameterList.Parameters.Where(p=>p.Identifier.ValueText==contextInput.Identifier.ValueText).ToArray();
                        if(inputParameters.Length==1 && inputParameters[0].Modifiers.Count==0)
                            contextFieldBindings.Add(new { field=variable.Identifier.ValueText, contextType=Identity(inputParameters[0].Type) });
                    }
                    if (assignments.Length != 1 || !(assignments[0].Right is InvocationExpressionSyntax set) || !(set.Expression is MemberAccessExpressionSyntax setAccess) ||
                        !(setAccess.Name is GenericNameSyntax setName) || setName.Identifier.ValueText!="Set" || setName.TypeArgumentList.Arguments.Count!=1 || set.ArgumentList.Arguments.Count!=0) continue;
                    var assignment=assignments[0];var constructor=assignment.Ancestors().OfType<ConstructorDeclarationSyntax>().First();
                    if (!(assignment.Parent?.Parent is BlockSyntax block) || block!=constructor.Body) continue;
                    if(constructor.DescendantNodes().Any(n=>n.SpanStart<assignment.SpanStart&&(n is ReturnStatementSyntax||n is ThrowStatementSyntax||n is GotoStatementSyntax)))continue;
                    var receiver=setAccess.Expression.ToString().Replace("this.","");
                    var parameter=constructor.ParameterList.Parameters.FirstOrDefault(p=>p.Identifier.ValueText==receiver);
                    string contextFieldName=null;
                    if(parameter==null) {
                        var contextField=type.Members.OfType<FieldDeclarationSyntax>().FirstOrDefault(f=>f.Modifiers.Any(SyntaxKind.ReadOnlyKeyword)&&f.Declaration.Variables.Any(v=>v.Identifier.ValueText==receiver&&v.Initializer==null));
                        var writes=type.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a=>a.Left.ToString().Replace("this.","")==receiver).ToArray();
                        if(contextField!=null&&writes.Length==1&&writes[0].SpanStart<assignment.SpanStart&&writes[0].Parent?.Parent==constructor.Body&&writes[0].Right is IdentifierNameSyntax input) {
                            parameter=constructor.ParameterList.Parameters.FirstOrDefault(p=>p.Identifier.ValueText==input.Identifier.ValueText&&Identity(p.Type)==Identity(contextField.Declaration.Type));
                            if(parameter!=null)contextFieldName=receiver;
                        }
                    } else {
                        var cf=type.Members.OfType<FieldDeclarationSyntax>().Where(f=>f.Modifiers.Any(SyntaxKind.ReadOnlyKeyword)).SelectMany(f=>f.Declaration.Variables).FirstOrDefault(v=>v.Initializer==null &&
                            type.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a=>a.Left.ToString().Replace("this.","")==v.Identifier.ValueText).ToArray() is var w &&
                            w.Length==1 && w[0].Parent?.Parent==constructor.Body && w[0].Right is IdentifierNameSyntax rhs && rhs.Identifier.ValueText==parameter.Identifier.ValueText);
                        if(cf!=null)contextFieldName=cf.Identifier.ValueText;
                    }
                    if(parameter!=null&&!constructor.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString()==parameter.Identifier.ValueText)&&
                        !constructor.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>!a.RefKindKeyword.IsKind(SyntaxKind.None)&&
                            new[]{parameter.Identifier.ValueText,receiver,variable.Identifier.ValueText}.Contains(a.Expression.ToString().Replace("this.",""))))
                        contextSets.Add(new { field=variable.Identifier.ValueText, contextField=contextFieldName, contextType=Identity(parameter.Type),entity=Identity(setName.TypeArgumentList.Arguments[0]),line=Line(set) });
                }
                var methods = type.Members.OfType<MethodDeclarationSyntax>().Select(m => new {
                    mediatorContinuation = MediatorContinuation(m),
                    name = m.Identifier.ValueText, returnType = Identity(m.ReturnType), column = m.SpanStart, line = TokenLine(m.Modifiers.Count > 0 ? m.Modifiers[0] : m.ReturnType.GetFirstToken()), signature = m.Identifier.ValueText + "(" + string.Join(", ", m.ParameterList.Parameters.Select(p => Identity(p.Type) + " " + p.Identifier.ValueText)) + ")",
                    attributes = Attributes(m.AttributeLists),
                    isOverride = m.Modifiers.Any(SyntaxKind.OverrideKeyword),
                    parameterCount = m.ParameterList.Parameters.Count,
                    requiredParameterCount = m.ParameterList.Parameters.Count(p => p.Default == null && !p.Modifiers.Any(SyntaxKind.ParamsKeyword)),
                    hasParams = m.ParameterList.Parameters.Any(p => p.Modifiers.Any(SyntaxKind.ParamsKeyword)),
                    genericArity = m.TypeParameterList?.Parameters.Count ?? 0,
                    parameterTypes = m.ParameterList.Parameters.Select(p => Identity(p.Type)).ToArray(),
                    parameterNames = m.ParameterList.Parameters.Select(p => p.Identifier.ValueText).ToArray(),
                    publicAction = m.Modifiers.Any(SyntaxKind.PublicKeyword) && !m.Modifiers.Any(SyntaxKind.StaticKeyword),
                    isStatic = m.Modifiers.Any(SyntaxKind.StaticKeyword),
                    isExtension = m.Modifiers.Any(SyntaxKind.StaticKeyword) && m.ParameterList.Parameters.FirstOrDefault()?.Modifiers.Any(SyntaxKind.ThisKeyword) == true,
                    thisType = m.Modifiers.Any(SyntaxKind.StaticKeyword) && m.ParameterList.Parameters.FirstOrDefault()?.Modifiers.Any(SyntaxKind.ThisKeyword) == true ? Identity(m.ParameterList.Parameters[0].Type) : null,
                    localFunctions = m.DescendantNodes().OfType<LocalFunctionStatementSyntax>().Select(lf => lf.Identifier.ValueText).ToArray(),
                    localVariables = m.DescendantNodes().OfType<VariableDeclaratorSyntax>().Select(v => v.Identifier.ValueText)
                        .Concat(m.DescendantNodes().OfType<ForEachStatementSyntax>().Select(fe => fe.Identifier.ValueText))
                        .Concat(m.DescendantNodes().OfType<SingleVariableDesignationSyntax>().Select(sv => sv.Identifier.ValueText))
                        .Distinct().ToArray(),
                    unreachableCalls = m.DescendantNodes().OfType<InvocationExpressionSyntax>().Where(c=>DeadBranch(c) && c.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault()==m).Select(c=>new{name=c.Expression is MemberAccessExpressionSyntax a?a.Name.Identifier.ValueText:"",line=Line(c)}).ToArray(),
                    calls = m.DescendantNodes().OfType<InvocationExpressionSyntax>().Where(c => !DeadBranch(c) && c.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault() == m && !(c.Expression is IdentifierNameSyntax intrinsic && intrinsic.Identifier.Text == "nameof")).Select(c => {
                        var conditional = c.Ancestors().OfType<ConditionalAccessExpressionSyntax>().FirstOrDefault(ca => ca.WhenNotNull.Span.Contains(c.Span));
                        var name = c.Expression is MemberAccessExpressionSyntax ma ? ma.Name.Identifier.ValueText :
                                   c.Expression is MemberBindingExpressionSyntax mb ? mb.Name.Identifier.ValueText :
                                   c.Expression is IdentifierNameSyntax id ? id.Identifier.ValueText : "";
                        var receiver = c.Expression is MemberAccessExpressionSyntax access ? access.Expression.ToString() :
                                       conditional != null ? conditional.Expression.ToString() : "";
                        var receiverType = c.Expression is MemberAccessExpressionSyntax member ? ExpressionType(member.Expression, m, fields) :
                                           conditional != null ? ExpressionType(conditional.Expression, m, fields) : null;
                        return new {
                            name = name,
                            receiver = receiver,
                            receiverType = receiverType,
                            expression = c.ToString(), queryRoot = QueryRoot(c, m),
                            // Keep the call for diagnostics, but never treat a
                            // statement after an unconditional exit as an effect.
                            executionUnreachable = MethodCallReachability(c, m) == false,
                            navigationFlowSafe = StraightMethodCall(c, m) && (MethodCallReachability(c, m) ?? true),
                            http = HttpCall(c, m, fields),
                            line = Line(c), column = c.GetLocation().GetLineSpan().StartLinePosition.Character, spanLength = c.Span.Length, arguments = c.ArgumentList.Arguments.Select(a => Literal(a.Expression)).ToArray(),
                            argumentCount = c.ArgumentList.Arguments.Count,
                            argumentTypes = c.ArgumentList.Arguments.Select(a => ExpressionType(a.Expression, m, fields)).ToArray(),
                            argumentNames = c.ArgumentList.Arguments.Select(a => a.NameColon?.Name.Identifier.ValueText).ToArray(),
                            returnsResult = c.Ancestors().TakeWhile(n => n != m).Any(n => n is ReturnStatementSyntax || n == m.ExpressionBody),
                            genericArguments = c.Expression is MemberAccessExpressionSyntax ga && ga.Name is GenericNameSyntax gn ? gn.TypeArgumentList.Arguments.Select(a => Identity(a)).ToArray() : Array.Empty<string>(),
                            constructedType = c.ArgumentList.Arguments.FirstOrDefault()?.Expression is ObjectCreationExpressionSyntax creation ? Identity(creation.Type) : null,
                            resultLocal = c.Parent is EqualsValueClauseSyntax eq && eq.Parent is VariableDeclaratorSyntax local ? local.Identifier.ValueText : null,
                            modelEntity = c.Expression is MemberAccessExpressionSyntax tableAccess && tableAccess.Name.Identifier.ValueText=="ToTable" && tableAccess.Expression is InvocationExpressionSyntax entityCall &&
                                entityCall.Expression is MemberAccessExpressionSyntax entityAccess && entityAccess.Name is GenericNameSyntax entityName && entityName.Identifier.ValueText=="Entity" && entityName.TypeArgumentList.Arguments.Count==1 && entityCall.ArgumentList.Arguments.Count==0 ? Identity(entityName.TypeArgumentList.Arguments[0]) : null,
                            firstIdentifier = c.ArgumentList.Arguments.FirstOrDefault()?.Expression is IdentifierNameSyntax ident ? ident.Identifier.ValueText : null
                        };
                    }).ToArray(),
                    accesses = m.DescendantNodes().Where(a => !DeadBranch(a) && (a is MemberAccessExpressionSyntax || a is MemberBindingExpressionSyntax && a.Parent is ConditionalAccessExpressionSyntax)).Select(a => {
                        var ma = a as MemberAccessExpressionSyntax;
                        var mb = a as MemberBindingExpressionSyntax;
                        var conditional = mb != null ? a.Parent as ConditionalAccessExpressionSyntax : null;
                        var recv = ma != null ? ma.Expression.ToString() : (conditional != null ? conditional.Expression.ToString() : "");
                        var rType = ma != null ? ExpressionType(ma.Expression, m, fields) : (conditional != null ? ExpressionType(conditional.Expression, m, fields) : null);
                        var aName = ma != null ? ma.Name.Identifier.ValueText : (mb != null ? mb.Name.Identifier.ValueText : "");
                        return new { receiver = recv, receiverType = rType, name = aName, line = Line(a), column = a.GetLocation().GetLineSpan().StartLinePosition.Character, spanLength = a.Span.Length };
                    }).ToArray()
                }).ToArray();
                // Only declarative, source-visible effects are exposed. Conditional effects remain candidates.
                var mappings = new List<object>();
                foreach (var call in type.DescendantNodes().OfType<InvocationExpressionSyntax>()) {
                    if (!(call.Expression is MemberAccessExpressionSyntax member) || member.Name.Identifier.ValueText != "SetAttribute") continue;
                    var args = call.ArgumentList.Arguments;
                    if (args.Count != 2 || Literal(args[0].Expression) is not string attr || !(args[1].Expression is IdentifierNameSyntax prop)) continue;
                    var decl = type.Members.OfType<PropertyDeclarationSyntax>().FirstOrDefault(p => p.Identifier.ValueText == prop.Identifier.ValueText);
                    if (decl == null) continue;
                    var explicitName = decl.AttributeLists.SelectMany(a => a.Attributes).FirstOrDefault(a => a.Name.ToString().EndsWith("HtmlAttributeName"));
                    var input = explicitName?.ArgumentList?.Arguments.FirstOrDefault()?.Expression;
                    mappings.Add(new { input = input == null ? Kebab(prop.Identifier.ValueText) : Literal(input), output = attr, line = Line(call), visibilityOnly = VisibilityOnly(call, type) });
                }
                var fragments = type.DescendantNodes().OfType<InvocationExpressionSyntax>()
                    .Where(c => c.Expression is MemberAccessExpressionSyntax ma && new[] { "AppendHtml", "SetHtmlContent" }.Contains(ma.Name.Identifier.ValueText))
                    .SelectMany(c => c.ArgumentList.Arguments.Select(a => new { text = Literal(a.Expression), line = Line(c), visibilityOnly = VisibilityOnly(c, type) }))
                    .Where(f => f.text != null && f.text.Contains("<")).ToArray();
                var ns = string.Join(".", type.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n => n.Name.ToString()));
                var enclosing = string.Join(".", type.Ancestors().OfType<TypeDeclarationSyntax>().Reverse().Select(t => t.Identifier.ValueText));
                var qualifiedName = string.IsNullOrEmpty(enclosing)
                    ? (string.IsNullOrEmpty(ns) ? type.Identifier.ValueText : ns + "." + type.Identifier.ValueText)
                    : (string.IsNullOrEmpty(ns) ? enclosing + "." + type.Identifier.ValueText : ns + "." + enclosing + "." + type.Identifier.ValueText);
                types.Add(new { file = source.path, name = type.Identifier.ValueText, qualifiedName = qualifiedName, @namespace = ns,
                    typeParameters = type.TypeParameterList?.Parameters.Select(p => p.Identifier.ValueText).ToArray() ?? Array.Empty<string>(),
                    line = Line(type), declarationLine = TokenLine(type.Modifiers.Count > 0 ? type.Modifiers[0] : type.Keyword), column = type.SpanStart, isAbstract = type.Modifiers.Any(SyntaxKind.AbstractKeyword), kind = type.Kind().ToString(), attributes = Attributes(type.AttributeLists), methods, mappings, fragments, outputTagName = OutputTagName(type),
                    outputTagNameResolved = OutputTagAssignment(type) is AssignmentExpressionSyntax tagAssignment && VisibilityOnly(tagAssignment, type),
                    containerSafe = ContainerSafe(type),
                    fields, declaredFields, contextSets, contextFieldBindings, constructorBindings, constructionProofs,
                    keyedParameters = type.Members.OfType<ConstructorDeclarationSyntax>().SelectMany(c => c.ParameterList.Parameters).Where(p => p.AttributeLists.Count > 0).Select(p => new {
                        column = p.SpanStart,
                        key = p.AttributeLists.SelectMany(l => l.Attributes).Count() == 1 && p.AttributeLists.SelectMany(l => l.Attributes).Single() is AttributeSyntax attr &&
                            !attr.Name.GetFirstToken().Text.StartsWith("@") &&
                            new[] { "FromKeyedServices", "FromKeyedServicesAttribute", "Microsoft.Extensions.DependencyInjection.FromKeyedServices", "Microsoft.Extensions.DependencyInjection.FromKeyedServicesAttribute" }.Contains(attr.Name.ToString().Replace("global::", "")) &&
                            attr.ArgumentList?.Arguments.Count == 1 && attr.ArgumentList.Arguments[0].Expression is LiteralExpressionSyntax keyLit &&
                            (keyLit.IsKind(SyntaxKind.StringLiteralExpression) || keyLit.IsKind(SyntaxKind.NumericLiteralExpression) || keyLit.IsKind(SyntaxKind.CharacterLiteralExpression)) ? ServiceKeyLiteral(keyLit) : null
                    }).ToArray(),
                    mvc5AreaName = legacyMvcProject ? Mvc5AreaName(type) : null,
                    mvc5ChildActivationProven = legacyMvcProject && type is ClassDeclarationSyntax childController && childController.ParameterList==null && type.TypeParameterList==null && StableSyntax(type) &&
                        type.Modifiers.Any(SyntaxKind.PublicKeyword) && !type.Modifiers.Any(SyntaxKind.PartialKeyword) &&
                        !type.Modifiers.Any(SyntaxKind.StaticKeyword) &&
                        !type.Ancestors().OfType<TypeDeclarationSyntax>().Any() &&
                        (constructors.Length==0 || constructors.Any(c=>c.Modifiers.Any(SyntaxKind.PublicKeyword)&&c.ParameterList.Parameters.Count==0&&!c.Modifiers.Any(SyntaxKind.ExternKeyword)&&(c.Body!=null||c.ExpressionBody!=null))),
                    mvc5DefaultActivation = legacyMvcProject && StableSyntax(type) &&
                        !root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Name.ToString()=="Microsoft.AspNetCore.Mvc") &&
                        type.BaseList?.Types.Any(b=>FrameworkType(b.Type,"Controller","System.Web.Mvc.Controller") &&
                            (b.Type.ToString().Contains("System.Web.Mvc.") || root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Name.ToString()=="System.Web.Mvc")) ||
                            FrameworkType(b.Type,"ApiController","System.Web.Http.ApiController") &&
                            (b.Type.ToString().Contains("System.Web.Http.") || root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Name.ToString()=="System.Web.Http")))==true &&
                        constructors.Any(c=>c.Modifiers.Any(SyntaxKind.PublicKeyword)&&c.ParameterList.Parameters.Count==0),
                    properties = type.Members.OfType<PropertyDeclarationSyntax>()
                        .Concat(partials.SelectMany(p => p.Members.OfType<PropertyDeclarationSyntax>()))
                        .GroupBy(p => p.Identifier.ValueText)
                        .Select(g => g.First())
                        .Select(p => new { name = p.Identifier.ValueText, type = Identity(p.Type), line = TokenLine(p.Modifiers.Count > 0 ? p.Modifiers[0] : p.Type.GetFirstToken()),
                            @namespace=string.Join(".",p.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n=>n.Name.ToString())),
                            usings=((CompilationUnitSyntax)p.SyntaxTree.GetRoot()).Usings.Concat(p.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(n=>n.Usings)).Where(u=>u.Alias==null&&!u.StaticKeyword.IsKind(SyntaxKind.StaticKeyword)).Select(u=>u.Name.ToString()).ToArray(),
                            aliases=((CompilationUnitSyntax)p.SyntaxTree.GetRoot()).Usings.Concat(p.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(n=>n.Usings)).Where(u=>u.Alias!=null).Select(u=>u.Alias.Name.Identifier.ValueText).ToArray() }).ToArray(),
                    usings = ((CompilationUnitSyntax)root).Usings.Concat(type.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(n=>n.Usings)).Where(u => u.Alias == null && !u.StaticKeyword.IsKind(SyntaxKind.StaticKeyword)).Select(u => u.Name.ToString()).ToArray(),
                    staticUsings = root.DescendantNodes().OfType<UsingDirectiveSyntax>().Where(u => u.StaticKeyword.IsKind(SyntaxKind.StaticKeyword)).Select(u => u.Name.ToString().Replace("global::", "")).ToArray(),
                    aliases = ((CompilationUnitSyntax)root).Usings.Concat(type.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(n=>n.Usings)).Where(u => u.Alias != null).Select(u => u.Alias.Name.Identifier.ValueText).ToArray(),
                    usingAliases = root.DescendantNodes().OfType<UsingDirectiveSyntax>().Where(u => u.Alias != null).Select(u => new { alias = u.Alias.Name.Identifier.ValueText, target = u.Name.ToString().Replace("global::", "") }).ToArray(),
                    preprocessorUncertain = Environment(source).uncertain && root.DescendantTrivia(descendIntoTrivia: true).Any(t => t.IsKind(SyntaxKind.IfDirectiveTrivia)),
                    syntaxErrors = TreeErrorCounts[tree],
                    sourceContextConstruction = SourceContextConstruction(type), sourceMapperData = SourceMapperData(type), sourceMapperAutoMembers = SourceMapperData(type, true), sourcePublicType = type.Modifiers.Any(SyntaxKind.PublicKeyword),
                    pipelineConstructionSafe = type.AttributeLists.Count==0 && !type.Modifiers.Any(SyntaxKind.PartialKeyword) && type.Members.All(m=>m is MethodDeclarationSyntax handled && handled.Identifier.ValueText=="Handle" ||
                        m is ConstructorDeclarationSyntax ctor && ctor.Modifiers.Any(SyntaxKind.PublicKeyword) && ctor.ParameterList.Parameters.Count==0 && ctor.Initializer==null && ctor.Body?.Statements.Count==0),
                    bases = type.BaseList?.Types.Select(b => Identity(b.Type)).ToArray() ?? Array.Empty<string>() });
            }
        }
        var preprocessorUncertainFiles = request.sources.Where(s => Environment(s).uncertain &&
            trees[s.path].GetRoot().DescendantTrivia(descendIntoTrivia: true).Any(t => t.IsKind(SyntaxKind.IfDirectiveTrivia))).Select(s => s.path).OrderBy(s => s).ToArray();
        var razorBindings = new List<object>();
        foreach (var view in request.razorViews ?? Array.Empty<Source>()) {
            // Parse only standalone Razor code blocks and simple foreach headers.
            // Roslyn supplies declaration/type identity; HTML is never C# input.
            foreach (System.Text.RegularExpressions.Match match in System.Text.RegularExpressions.Regex.Matches(view.text, @"@\{")) {
                var prefix = System.Text.RegularExpressions.Regex.Replace(view.text.Substring(0, match.Index), @"(?m)^[ \t]*@(?:model|using|inject|inherits|namespace)\b[^\r\n]*", "");
                if (prefix.Contains('<') || System.Text.RegularExpressions.Regex.IsMatch(prefix, @"@(?:if|foreach|for|while|switch|functions|code)\b")) continue;
                var statement = SyntaxFactory.ParseStatement(view.text, match.Index + 1, consumeFullText: false) as BlockSyntax;
                if (statement == null || statement.ContainsDiagnostics) continue;
                foreach (var local in statement.Statements.OfType<LocalDeclarationStatementSyntax>())
                    foreach (var variable in local.Declaration.Variables) {
                        var type = local.Declaration.Type.IsVar ? variable.Initializer?.Value is LiteralExpressionSyntax literal && literal.IsKind(SyntaxKind.NumericLiteralExpression) && literal.Token.Value is int ? "int" : null : Identity(local.Declaration.Type);
                        if (variable.Initializer == null || variable.Initializer.Value is LiteralExpressionSyntax initial && initial.IsKind(SyntaxKind.NullLiteralExpression) || variable.Initializer.Value is DefaultExpressionSyntax || variable.Initializer.Value.IsKind(SyntaxKind.DefaultLiteralExpression)) type=null;
                        if (type != null) razorBindings.Add(new { file = view.path, name = variable.Identifier.ValueText, type, start = match.Index + statement.FullSpan.Length, end = view.text.Length, collection = (string)null });
                    }
            }
            // Foreach bindings come from the consumer's Razor/C# token stream,
            // which owns both the declaration and its exact closing boundary.
        }
        var customControllerActivation = preprocessorUncertainFiles.Length>0 || SourceTypes.Any(t=>t.BaseList?.Types.Any(b=>new[]{"IControllerFactory","DefaultControllerFactory","IDependencyResolver","IHttpControllerActivator","DefaultHttpControllerActivator"}.Any(n=>b.Type.ToString().Split('.').Last()==n))==true) ||
            trees.Values.Any(t=>t.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>().Any(c=>c.Expression is MemberAccessExpressionSyntax m && new[]{"SetControllerFactory","SetResolver"}.Contains(m.Name.Identifier.ValueText)));
        Console.Write(JsonConvert.SerializeObject(new { types, registrations, customControllerActivation, preprocessorUncertainFiles, conventionalRoutes, minimalRoutes, minimalEndpoints, apiModelBlockedProjects, httpClients, razorBindings }));
    }
}
