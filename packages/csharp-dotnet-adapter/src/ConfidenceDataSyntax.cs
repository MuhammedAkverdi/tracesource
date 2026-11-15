// Backend-only source facts. Parse source, never execute it or emit diagnostics.
using System;
using System.Linq;
using System.Collections.Generic;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json;
class ConfidenceDataSyntax {
    class Source { public string path; public string text; }
    class Request { public Source[] sources; public Source[] projects; }
    static Source[] Projects;
    static int LineOf(SyntaxNode n) => n.GetLocation().GetLineSpan().StartLinePosition.Line+1;
    static SyntaxNode[] Roots;
    // Preserve lambda member paths as syntax facts; JavaScript never guesses
    // navigation targets from a method name or from raw source text.
    static string MemberPath(ExpressionSyntax expression, string parameter) {
        if (expression is IdentifierNameSyntax id) return id.Identifier.ValueText == parameter ? "" : null;
        if (!(expression is MemberAccessExpressionSyntax member)) return null;
        var parent = MemberPath(member.Expression, parameter);
        return parent == null ? null : (parent.Length == 0 ? "" : parent + ".") + member.Name.Identifier.ValueText;
    }
    static object QueryMembers(InvocationExpressionSyntax call) {
        var lambda = call.ArgumentList.Arguments.FirstOrDefault()?.Expression as LambdaExpressionSyntax;
        var parameter = lambda is SimpleLambdaExpressionSyntax simple ? simple.Parameter.Identifier.ValueText :
            lambda is ParenthesizedLambdaExpressionSyntax parentheses && parentheses.ParameterList.Parameters.Count == 1 ? parentheses.ParameterList.Parameters[0].Identifier.ValueText : null;
        var paths = lambda == null ? Array.Empty<string>() : lambda.Body.DescendantNodesAndSelf()
            .OfType<MemberAccessExpressionSyntax>().Select(m => MemberPath(m, parameter))
            .Where(p => !String.IsNullOrEmpty(p)).Distinct().ToArray();
        return new { paths, direct = lambda?.Body is ExpressionSyntax body ? MemberPath(body, parameter) : null,
            opaque = lambda?.Body.DescendantNodesAndSelf().Any(n => n is InvocationExpressionSyntax || n is ConditionalAccessExpressionSyntax || n is ElementAccessExpressionSyntax) == true,
            lambda = lambda != null && parameter != null };
    }
    static string Literal(ExpressionSyntax n) => n is LiteralExpressionSyntax l && l.IsKind(SyntaxKind.StringLiteralExpression) ? l.Token.ValueText : null;
    static bool Imported(SyntaxNode n,string name) => n.SyntaxTree.GetCompilationUnitRoot().Usings.Concat(n.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(ns=>ns.Usings)).Any(u=>u.Alias==null&&u.Name.ToString()==name);
    static bool Parameter(ExpressionSyntax e,string name) => e is IdentifierNameSyntax i&&i.Identifier.ValueText==name;
    static SeparatedSyntaxList<ArgumentSyntax> DataArguments(InvocationExpressionSyntax call) {
        var args=call.ArgumentList.Arguments;
        var method=call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        if(args.Count>0 && args.Last().NameColon==null && args.Last().RefKindKeyword.RawKind==0 && args.Last().Expression is IdentifierNameSyntax id &&
            method?.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==id.Identifier.ValueText && new[]{"CancellationToken","System.Threading.CancellationToken"}.Contains(p.Type?.ToString()))==true)
            return args.RemoveAt(args.Count-1);
        return args;
    }
    static bool PropertyLambda(ArgumentSyntax a) => a.NameColon==null&&a.RefKindKeyword.IsKind(SyntaxKind.None)&&a.Expression is SimpleLambdaExpressionSyntax l&&
        l.Body is MemberAccessExpressionSyntax m&&Parameter(m.Expression,l.Parameter.Identifier.ValueText)&&m.Name is IdentifierNameSyntax;
    static bool PropertyChain(InvocationExpressionSyntax call,string parameter,bool model=false) {
        if(!(call.Expression is MemberAccessExpressionSyntax m)||!(m.Name is IdentifierNameSyntax))return false;
        var args=call.ArgumentList.Arguments;var name=m.Name.Identifier.ValueText;
        if(args.Any(a=>a.NameColon!=null||!a.RefKindKeyword.IsKind(SyntaxKind.None)))return false;
        if(EntityRoot(m.Expression,parameter,model))return name=="Property"&&args.Count==1&&PropertyLambda(args[0]);
        if(!(m.Expression is InvocationExpressionSyntax previous)||!PropertyChain(previous,parameter,model))return false;
        return name=="IsRequired"&&args.Count==0||
            name=="HasMaxLength"&&args.Count==1&&args[0].Expression is LiteralExpressionSyntax value&&value.Token.Value is int length&&length>0||
            (name=="HasColumnType"||name=="HasColumnName"||name=="HasDefaultValueSql")&&args.Count==1&&Literal(args[0].Expression)!=null||
            name=="HasPrecision"&&(args.Count==1||args.Count==2)&&args.All(a=>a.Expression is LiteralExpressionSyntax pv&&pv.Token.Value is int pi&&pi>=0)||
            name=="HasDefaultValue"&&args.Count==1&&args[0].Expression is LiteralExpressionSyntax||
            (name=="ValueGeneratedOnAdd"||name=="ValueGeneratedNever"||name=="IsConcurrencyToken")&&args.Count==0||
            name=="IsUnicode"&&(args.Count==0||args.Count==1&&args[0].Expression is LiteralExpressionSyntax uv&&(uv.IsKind(SyntaxKind.TrueLiteralExpression)||uv.IsKind(SyntaxKind.FalseLiteralExpression)));
    }
    static bool EntityRoot(ExpressionSyntax expr, string parameter, bool model) =>
        !model ? Parameter(expr, parameter) :
        expr is InvocationExpressionSyntax entity && entity.ArgumentList.Arguments.Count == 0 &&
        entity.Expression is MemberAccessExpressionSyntax access && Parameter(access.Expression, parameter) &&
        access.Name is GenericNameSyntax generic && generic.Identifier.ValueText == "Entity" && generic.TypeArgumentList.Arguments.Count == 1;
    static bool NonPersisted(PropertyDeclarationSyntax property) => property.AttributeLists.SelectMany(al => al.Attributes).Any(attribute => {
        var name = attribute.Name.ToString();
        var alias = property.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>()
            .FirstOrDefault(u => u.Alias?.Name.Identifier.ValueText == name);
        name = (alias?.Name.ToString() ?? name).Split('.').Last().Replace("Attribute", "");
        return name == "NotMapped" || name == "DatabaseGenerated" &&
            attribute.ArgumentList?.Arguments.Any(arg => arg.Expression.ToString().EndsWith("Computed")) == true;
    });
    static bool DeclarativeMapping(ExpressionSyntax expression,string parameter,bool model) {
        if(!(expression is InvocationExpressionSyntax call)||!(call.Expression is MemberAccessExpressionSyntax m))return false;
        var args=call.ArgumentList.Arguments;var name=m.Name.Identifier.ValueText;
        if(args.Any(a=>a.NameColon!=null||!a.RefKindKeyword.IsKind(SyntaxKind.None)))return false;
        if(model&&name=="OnModelCreating"&&m.Expression is BaseExpressionSyntax)return args.Count==1&&Parameter(args[0].Expression,parameter);
        if(model&&name=="ApplyConfiguration"&&m.Name is IdentifierNameSyntax&&Parameter(m.Expression,parameter))return args.Count==1&&
            args[0].Expression is ObjectCreationExpressionSyntax creation&&creation.ArgumentList?.Arguments.Count==0&&creation.Initializer==null;
        if(model&&name=="ApplyConfigurationsFromAssembly"&&m.Name is IdentifierNameSyntax&&Parameter(m.Expression,parameter))return args.Count==1&&
            args[0].Expression is MemberAccessExpressionSyntax assembly&&assembly.Name.Identifier.ValueText=="Assembly"&&assembly.Expression is TypeOfExpressionSyntax;
        if(!model && Relationship(call,parameter))return true;
        if(model&&name=="Entity"&&m.Name is GenericNameSyntax gen&&gen.TypeArgumentList.Arguments.Count==1&&Parameter(m.Expression,parameter)&&args.Count==1&&args[0].Expression is SimpleLambdaExpressionSyntax el) {
            var ep=el.Parameter.Identifier.ValueText;
            return el.Body is ExpressionSyntax eb && DeclarativeMapping(eb,ep,false) ||
                   el.Body is BlockSyntax bb && bb.Statements.All(s=>s is ExpressionStatementSyntax es && DeclarativeMapping(es.Expression,ep,false));
        }
        if(name=="HasKey"&&m.Name is IdentifierNameSyntax&&EntityRoot(m.Expression,parameter,model)&&args.Count==1&&PropertyLambda(args[0])||PropertyChain(call,parameter,model))return true;
        if(name=="Ignore"&&m.Name is IdentifierNameSyntax&&args.Count==1&&PropertyLambda(args[0]))
            return EntityRoot(m.Expression,parameter,model) || m.Expression is InvocationExpressionSyntax prevIgnore && DeclarativeMapping(prevIgnore,parameter,model);
        if(name!="ToTable"||!(m.Name is IdentifierNameSyntax)||args.Count<1||args.Count>2||args.Any(a=>Literal(a.Expression)==null))return false;
        return EntityRoot(m.Expression,parameter,model);
    }
    static bool DeclarativeMethod(MethodDeclarationSyntax method) {
        if(method.ParameterList.Parameters.Count!=1||method.ParameterList.Parameters[0].Modifiers.Count!=0||method.TypeParameterList!=null||method.Body==null&&method.ExpressionBody==null||
            method.Modifiers.Any(m=>m.IsKind(SyntaxKind.StaticKeyword)||m.IsKind(SyntaxKind.AsyncKeyword))||method.ContainsDiagnostics||
            !(method.ReturnType is PredefinedTypeSyntax result)||!result.Keyword.IsKind(SyntaxKind.VoidKeyword))return false;
        if(method.Identifier.ValueText=="OnModelCreating"&&!method.Modifiers.Any(SyntaxKind.OverrideKeyword))return false;
        if(method.Identifier.ValueText=="Configure"&&(!method.Modifiers.Any(SyntaxKind.PublicKeyword)||!(method.Parent is ClassDeclarationSyntax owner)||owner.TypeParameterList!=null||
            owner.Modifiers.Any(m=>m.IsKind(SyntaxKind.AbstractKeyword)||m.IsKind(SyntaxKind.StaticKeyword))||owner.Members.Count!=1))return false;
        var parameter=method.ParameterList.Parameters[0].Identifier.ValueText;
        if(method.ExpressionBody!=null)return DeclarativeMapping(method.ExpressionBody.Expression,parameter,method.Identifier.ValueText=="OnModelCreating");
        return method.Body.Statements.All(s=>s is ExpressionStatementSyntax statement&&DeclarativeMapping(statement.Expression,parameter,method.Identifier.ValueText=="OnModelCreating"));
    }
    static bool Relationship(InvocationExpressionSyntax call,string parameter) {
        if(!(call.Expression is MemberAccessExpressionSyntax foreign)||foreign.Name.Identifier.ValueText!="HasForeignKey"||call.ArgumentList.Arguments.Count!=1||!PropertyLambda(call.ArgumentList.Arguments[0])||
            !(foreign.Expression is InvocationExpressionSyntax inverse)||!(inverse.Expression is MemberAccessExpressionSyntax with)||!new[]{"WithOne","WithMany"}.Contains(with.Name.Identifier.ValueText)||inverse.ArgumentList.Arguments.Count!=0||
            !(with.Expression is InvocationExpressionSyntax navigation)||!(navigation.Expression is MemberAccessExpressionSyntax has)||!new[]{"HasOne","HasMany"}.Contains(has.Name.Identifier.ValueText)||!Parameter(has.Expression,parameter))return false;
        return navigation.ArgumentList.Arguments.Count==1&&PropertyLambda(navigation.ArgumentList.Arguments[0]);
    }
    static object[] Relationships(MethodDeclarationSyntax method) => method.DescendantNodes().OfType<InvocationExpressionSyntax>()
        .Where(c=>Relationship(c,method.ParameterList.Parameters[0].Identifier.ValueText)).Select(c=>{
            var inverse=(InvocationExpressionSyntax)((MemberAccessExpressionSyntax)c.Expression).Expression;
            var navigation=(InvocationExpressionSyntax)((MemberAccessExpressionSyntax)inverse.Expression).Expression;
            return (object)new {many=((MemberAccessExpressionSyntax)navigation.Expression).Name.Identifier.ValueText=="HasMany",
                navigation=((MemberAccessExpressionSyntax)((SimpleLambdaExpressionSyntax)navigation.ArgumentList.Arguments[0].Expression).Body).Name.Identifier.ValueText,
                foreignKey=((MemberAccessExpressionSyntax)((SimpleLambdaExpressionSyntax)c.ArgumentList.Arguments[0].Expression).Body).Name.Identifier.ValueText};
        }).ToArray();
    static string Sql(ExpressionSyntax n, InvocationExpressionSyntax call) {
        if (Literal(n) is string text) return text;
        if (!(n is IdentifierNameSyntax id)) return null;
        var scope = call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        if (scope == null || scope.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==id.Identifier.ValueText)) return null;
        var declarations = scope.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==id.Identifier.ValueText).ToArray();
        if (declarations.Length != 1 || declarations[0].SpanStart >= call.SpanStart || !(declarations[0].Parent?.Parent is LocalDeclarationStatementSyntax local) || !(local.Parent is BlockSyntax block) || !call.Ancestors().Contains(block)) return null;
        // Reject writes, ref/out, capture and uses outside this direct SQL slot.
        var uses = scope.DescendantNodes().OfType<IdentifierNameSyntax>().Where(i=>i.Identifier.ValueText==id.Identifier.ValueText && !(i.Parent is NameColonSyntax)).ToArray();
        if (uses.Any(i=>!(i.Parent is ArgumentSyntax arg) || !(arg.Parent?.Parent is InvocationExpressionSyntax invocation) ||
            !(invocation.Expression is MemberAccessExpressionSyntax member) || !System.Text.RegularExpressions.Regex.IsMatch(member.Name.Identifier.ValueText,"^(Execute(Scalar)?|Query(First(OrDefault)?|Single(OrDefault)?)?)(Async)?$") ||
            arg.RefKindKeyword.Kind()!=SyntaxKind.None || (arg.NameColon?.Name.Identifier.ValueText!="sql" && invocation.ArgumentList.Arguments.IndexOf(arg)!=0) ||
            i.Ancestors().TakeWhile(a=>a!=scope).Any(a=>a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax))) return null;
        return Literal(declarations[0].Initializer?.Value);
    }
    // Parameter bags are local values, not application/data continuations.
    // Bind the sole local construction rather than trusting an Add/Get name.
    static bool DapperParameterCall(InvocationExpressionSyntax call, string[] declaredTypes, string[] aliases) {
        if (!(call.Expression is MemberAccessExpressionSyntax member) || !(member.Expression is IdentifierNameSyntax receiver) ||
            !new[]{"Add","Get","AddDynamicParams"}.Contains(member.Name.Identifier.ValueText) ||
            !Imported(call,"Dapper") || declaredTypes.Any(n=>new[]{"DynamicParameters","Dapper"}.Contains(n)) ||
            aliases.Any(n=>new[]{"DynamicParameters","Dapper"}.Contains(n)))return false;
        var name=member.Name.Identifier.ValueText;
        var arity=member.Name is GenericNameSyntax generic ? generic.TypeArgumentList.Arguments.Count : 0;
        var slots=name=="Add" ? new[]{"name","value","dbType","direction","size","precision","scale"} :
            name=="Get" ? new[]{"name"} : new[]{"param"};
        var args=call.ArgumentList.Arguments;
        var boundSlots=args.Select((a,i)=>a.NameColon?.Name.Identifier.ValueText ?? (i<slots.Length ? slots[i] : null)).ToArray();
        if(arity!=(name=="Get" ? 1 : 0) || args.Count<1 || args.Count>slots.Length ||
            args.Any(a=>!a.RefKindKeyword.IsKind(SyntaxKind.None)) || boundSlots.Any(s=>s==null || !slots.Contains(s)) ||
            boundSlots.Distinct().Count()!=boundSlots.Length || !boundSlots.Contains(slots[0]))return false;
        var method=call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        if(method==null || method.ContainsDiagnostics || method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==receiver.Identifier.ValueText))return false;
        var declarations=method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==receiver.Identifier.ValueText).ToArray();
        if(declarations.Length!=1 || declarations[0].SpanStart>=call.SpanStart ||
            !(declarations[0].Parent?.Parent is LocalDeclarationStatementSyntax local) || !(local.Parent is BlockSyntax block) || !call.Ancestors().Contains(block) ||
            !(declarations[0].Initializer?.Value is ObjectCreationExpressionSyntax creation) || creation.Initializer!=null ||
            !new[]{"var","DynamicParameters","Dapper.DynamicParameters","global::Dapper.DynamicParameters"}.Contains(local.Declaration.Type.ToString()) ||
            !new[]{"DynamicParameters","Dapper.DynamicParameters","global::Dapper.DynamicParameters"}.Contains(creation.Type.ToString()) ||
            method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString()==receiver.Identifier.ValueText) ||
            method.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>a.Expression.ToString()==receiver.Identifier.ValueText && !a.RefKindKeyword.IsKind(SyntaxKind.None)))return false;
        return true;
    }
    static string ConnectionContract(InvocationExpressionSyntax call) {
        if (!(call.Expression is MemberAccessExpressionSyntax member) || !(member.Expression is IdentifierNameSyntax receiver)) return null;
        var method=call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        if(method==null || method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==receiver.Identifier.ValueText))return null;
        var declarations=method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==receiver.Identifier.ValueText).ToArray();
        if(declarations.Length!=1 || declarations[0].SpanStart>=call.SpanStart ||
            !(declarations[0].Parent?.Parent is LocalDeclarationStatementSyntax local) || !(local.Parent is BlockSyntax block) || !call.Ancestors().Contains(block) ||
            !(declarations[0].Initializer?.Value is ObjectCreationExpressionSyntax creation) || creation.Initializer!=null ||
            method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString()==receiver.Identifier.ValueText) ||
            method.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>a.Expression.ToString()==receiver.Identifier.ValueText && !a.RefKindKeyword.IsKind(SyntaxKind.None)))return null;
        var type=creation.Type.ToString().Replace("global::", "");
        if(new[]{"Microsoft.Data.SqlClient.SqlConnection","System.Data.SqlClient.SqlConnection"}.Contains(type))return type;
        var imports=new[]{"Microsoft.Data.SqlClient","System.Data.SqlClient"}.Where(n=>Imported(call,n)).ToArray();
        return type=="SqlConnection" && imports.Length==1 ? imports[0]+".SqlConnection" : null;
    }
    static Source ConnectionProject(string path) => Projects.Where(p=>path.StartsWith(p.path.Substring(0,p.path.LastIndexOf('/')+1),StringComparison.Ordinal))
        .OrderByDescending(p=>p.path.LastIndexOf('/')).FirstOrDefault();
    static bool ConnectionImport(SyntaxNode node,string name) {
        if(Imported(node,name))return true;
        var project=ConnectionProject(node.SyntaxTree.FilePath);
        if(project==null)return false;
        if(Roots.Where(r=>ConnectionProject(r.SyntaxTree.FilePath)==project).SelectMany(r=>r.DescendantNodes().OfType<UsingDirectiveSyntax>())
            .Any(u=>u.GlobalKeyword.IsKind(SyntaxKind.GlobalKeyword) && u.Alias==null && u.Name.ToString()==name))return true;
        if(name!="Microsoft.Extensions.Configuration")return false;
        try {
            var xml=System.Xml.Linq.XDocument.Parse(project.text);
            var root=xml.Root;
            return root?.Name.LocalName=="Project" && (string)root.Attribute("Sdk")=="Microsoft.NET.Sdk.Web" &&
                !root.DescendantsAndSelf().Attributes().Any(a=>a.Name.LocalName=="Condition") &&
                !root.Descendants().Any(e=>e.Name.LocalName=="Using" || e.Name.LocalName=="Import") &&
                root.Descendants().Where(e=>e.Name.LocalName=="ImplicitUsings").Select(e=>e.Value.Trim()).SequenceEqual(new[]{"enable"});
        } catch { return false; }
    }
    // Connection text is not the SP target. Retain R25's locally constructed
    // receiver for literal text and readonly literal/config fields; the R34
    // DI-field upgrade must not impose a literal-only constructor argument.
    static bool ConnectionInput(ExpressionSyntax value) {
        if(Literal(value)!=null)return true;
        if(value is BinaryExpressionSyntax fallback && fallback.IsKind(SyntaxKind.CoalesceExpression))
            return ConnectionInput(fallback.Left) && Literal(fallback.Right)!=null;
        IdentifierNameSyntax receiver=null;
        string contract=null;
        if(value is InvocationExpressionSyntax call && call.Expression is MemberAccessExpressionSyntax member &&
            member.Expression is IdentifierNameSyntax config && member.Name.ToString()=="GetConnectionString" &&
            call.ArgumentList.Arguments.Count==1 && call.ArgumentList.Arguments.All(a=>a.NameColon==null && a.RefKindKeyword.IsKind(SyntaxKind.None) && Literal(a.Expression)!=null)) {
            receiver=config;contract="configuration";
        } else if(value is MemberAccessExpressionSyntax property && property.Expression is MemberAccessExpressionSyntax optionValue &&
            optionValue.Expression is IdentifierNameSyntax options && optionValue.Name.Identifier.ValueText=="Value") {
            receiver=options;contract="options";
        } else if(value is IdentifierNameSyntax text) { receiver=text;contract="string"; }
        if(receiver==null)return false;
        var owner=value.Ancestors().OfType<BaseMethodDeclarationSyntax>().FirstOrDefault();
        var parameters=owner?.ParameterList.Parameters.Where(p=>p.Identifier.ValueText==receiver.Identifier.ValueText).ToArray();
        var parameter=parameters?.FirstOrDefault();
        var type=parameter?.Type?.ToString().Replace("global::","");
        var blocked=Roots.Any(r=>r.DescendantNodes().Any(n=>n is BaseTypeDeclarationSyntax d && new[]{"IConfiguration","IOptions"}.Contains(d.Identifier.ValueText) ||
            n is UsingDirectiveSyntax u && u.Alias!=null && new[]{"IConfiguration","IOptions","Microsoft"}.Contains(u.Alias.Name.Identifier.ValueText)));
        bool matches=contract=="string" ? new[]{"string","System.String"}.Contains(type) : !blocked && (contract=="configuration" ?
            type=="Microsoft.Extensions.Configuration.IConfiguration" || type=="IConfiguration" && ConnectionImport(value,"Microsoft.Extensions.Configuration") :
            type!=null && (type.StartsWith("Microsoft.Extensions.Options.IOptions<",StringComparison.Ordinal) ||
                type.StartsWith("IOptions<",StringComparison.Ordinal) && ConnectionImport(value,"Microsoft.Extensions.Options")));
        return parameters?.Length==1 && matches &&
            !owner.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString()==receiver.Identifier.ValueText) &&
            !owner.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>a.Expression.ToString()==receiver.Identifier.ValueText && !a.RefKindKeyword.IsKind(SyntaxKind.None));
    }
    static bool ConnectionField(ExpressionSyntax value, MethodDeclarationSyntax method) {
        var name=value is IdentifierNameSyntax id ? id.Identifier.ValueText :
            value is MemberAccessExpressionSyntax access && access.Expression is ThisExpressionSyntax ? access.Name.Identifier.ValueText : null;
        var type=method.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
        if(name==null || type==null || method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==name) ||
            method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Any(v=>v.Identifier.ValueText==name))return false;
        var fields=type.Members.OfType<FieldDeclarationSyntax>().Where(f=>f.Declaration.Variables.Any(v=>v.Identifier.ValueText==name)).ToArray();
        if(fields.Length!=1 || !fields[0].Modifiers.Any(m=>m.IsKind(SyntaxKind.ReadOnlyKeyword)) ||
            !new[]{"string","System.String"}.Contains(fields[0].Declaration.Type.ToString()))return false;
        bool FieldReference(ExpressionSyntax e) => e.ToString()==name || e is MemberAccessExpressionSyntax m && m.Expression is ThisExpressionSyntax && m.Name.Identifier.ValueText==name;
        var assignments=type.DescendantNodes().OfType<AssignmentExpressionSyntax>().Where(a=>FieldReference(a.Left)).ToArray();
        if(type.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>FieldReference(a.Expression) && !a.RefKindKeyword.IsKind(SyntaxKind.None)))return false;
        var variables=fields[0].Declaration.Variables.Where(v=>v.Identifier.ValueText==name).ToArray();
        if(variables.Length!=1)return false;
        var initializer=variables[0].Initializer?.Value;
        if(initializer!=null)return assignments.Length==0 && ConnectionInput(initializer);
        var constructors=type.Members.OfType<ConstructorDeclarationSyntax>().ToArray();
        return constructors.Length==1 && assignments.Length==1 && assignments[0].Parent is ExpressionStatementSyntax statement &&
            statement.Parent==constructors[0].Body && assignments[0].IsKind(SyntaxKind.SimpleAssignmentExpression) && ConnectionInput(assignments[0].Right);
    }
    static bool? LocalConnectionSource(InvocationExpressionSyntax call) {
        if (!(call.Expression is MemberAccessExpressionSyntax member) || !(member.Expression is IdentifierNameSyntax receiver))return null;
        var method=call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        var declarations=method?.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==receiver.Identifier.ValueText).ToArray();
        if(declarations==null || declarations.Length==0)return null;
        if(ConnectionContract(call)==null || declarations.Length!=1 || !(declarations[0].Initializer?.Value is ObjectCreationExpressionSyntax creation))return false;
        var name=receiver.Identifier.ValueText;
        return creation.ArgumentList!=null && creation.ArgumentList.Arguments.Count<=1 && creation.ArgumentList.Arguments.All(a=>a.NameColon==null && a.RefKindKeyword.IsKind(SyntaxKind.None) &&
                (ConnectionInput(a.Expression) || ConnectionField(a.Expression,method))) &&
            !method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString()==name ||
                a.Left is MemberAccessExpressionSyntax access && access.Expression.ToString()==name) &&
            !method.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>a.Expression.ToString()==name && !a.RefKindKeyword.IsKind(SyntaxKind.None));
    }
    // Bind an executed local command to its sole constructor. Never infer a
    // table from an unused constructor, escaped command or mutable command text.
    static object Ado(InvocationExpressionSyntax call, string[] declaredTypes, string[] aliases) {
        if (!(call.Expression is MemberAccessExpressionSyntax member) || !(member.Expression is IdentifierNameSyntax receiver) ||
            !new[]{"ExecuteReader","ExecuteReaderAsync","ExecuteNonQuery","ExecuteNonQueryAsync","ExecuteScalar","ExecuteScalarAsync"}.Contains(member.Name.Identifier.ValueText)) return null;
        var method=call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        if(method==null || method.ContainsDiagnostics || method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==receiver.Identifier.ValueText))return null;
        SyntaxNode DeclScope(VariableDeclaratorSyntax d) => d.Parent?.Parent is UsingStatementSyntax u ? (SyntaxNode)u : d.Parent?.Parent?.Parent;
        var declarations=method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==receiver.Identifier.ValueText && v.SpanStart<call.SpanStart && DeclScope(v)!=null && call.Ancestors().Contains(DeclScope(v))).ToArray();
        if(declarations.Length!=1 || !(declarations[0].Initializer?.Value is ObjectCreationExpressionSyntax creation))return null;
        if(creation.Initializer!=null)return null;
        var type=creation.Type.ToString().Replace("global::","");
        if(type!="System.Data.SqlClient.SqlCommand" && type!="Microsoft.Data.SqlClient.SqlCommand" &&
            !(type=="SqlCommand" && (Imported(call,"System.Data.SqlClient") || Imported(call,"Microsoft.Data.SqlClient"))))return null;
        if(declaredTypes.Any(n=>new[]{"SqlCommand","CommandType","System","Microsoft"}.Contains(n)) ||
            aliases.Any(n=>new[]{"SqlCommand","CommandType","System","Microsoft"}.Contains(n)))return null;
        var scope=declarations[0].Parent?.Parent;
        var block=scope is UsingStatementSyntax use ? (SyntaxNode)use.Statement : scope?.Parent;
        if(block==null || !call.Ancestors().Contains(block))return null;
        if(!(scope is UsingStatementSyntax) && block.DescendantNodes().OfType<VariableDeclaratorSyntax>().Count(v=>v.Identifier.ValueText==receiver.Identifier.ValueText)!=1)return null;
        var usesRoot=scope is UsingStatementSyntax ? (SyntaxNode)scope : block;
        var uses=usesRoot.DescendantNodes().OfType<IdentifierNameSyntax>().Where(i=>i.Identifier.ValueText==receiver.Identifier.ValueText).ToArray();
        if(uses.Any(i=>!(i.Parent is MemberAccessExpressionSyntax access) || access.Expression!=i ||
            i.Ancestors().TakeWhile(a=>a!=method).Any(a=>a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax) ||
            !new[]{"CommandType","Transaction","Parameters","ExecuteReader","ExecuteReaderAsync","ExecuteNonQuery","ExecuteNonQueryAsync","ExecuteScalar","ExecuteScalarAsync","Dispose"}.Contains(access.Name.Identifier.ValueText)))return null;
        var txAccesses=uses.Select(i=>i.Parent).OfType<MemberAccessExpressionSyntax>().Where(a=>a.Name.Identifier.ValueText=="Transaction").ToArray();
        if(txAccesses.Any(ta=>!(ta.Parent is AssignmentExpressionSyntax taAssign && taAssign.Left==ta && taAssign.IsKind(SyntaxKind.SimpleAssignmentExpression) &&
            taAssign.SpanStart<call.SpanStart && taAssign.Right is IdentifierNameSyntax txId &&
            method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Any(v=>v.Identifier.ValueText==txId.Identifier.ValueText && v.SpanStart<taAssign.SpanStart &&
                v.Initializer?.Value is InvocationExpressionSyntax txInit && txInit.Expression is MemberAccessExpressionSyntax txMa && txMa.Name.Identifier.ValueText=="BeginTransaction"))))return null;
        var commandTypes=uses.Select(i=>i.Parent).OfType<MemberAccessExpressionSyntax>().Where(a=>a.Name.Identifier.ValueText=="CommandType").ToArray();
        var stored=false;var commandText=true;
        if(commandTypes.Length>0) {
            commandText=false;
            if(commandTypes.Length==1 && commandTypes[0].Parent is AssignmentExpressionSyntax assignment && assignment.Left==commandTypes[0] &&
                assignment.IsKind(SyntaxKind.SimpleAssignmentExpression) && assignment.Parent is ExpressionStatementSyntax statement &&
                assignment.SpanStart<call.SpanStart && call.Ancestors().Contains(statement.Parent)) {
                var value=assignment.Right.ToString();
                stored=value=="System.Data.CommandType.StoredProcedure" || value=="CommandType.StoredProcedure" && Imported(call,"System.Data");
                commandText=value=="System.Data.CommandType.Text" || value=="CommandType.Text" && Imported(call,"System.Data");
            }
        }
        var args=creation.ArgumentList?.Arguments;
        var sql=args?.FirstOrDefault(a=>a.NameColon?.Name.Identifier.ValueText=="cmdText") ?? args?.FirstOrDefault(a=>a.NameColon==null);
        var sqlText=Literal(sql?.Expression);
        if(sqlText==null && sql?.Expression is IdentifierNameSyntax sqlId && !method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==sqlId.Identifier.ValueText)) {
            var sqlDecls=method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==sqlId.Identifier.ValueText).ToArray();
            if(sqlDecls.Length==1 && sqlDecls[0].SpanStart<creation.SpanStart &&
               !method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString().Replace("this.","")==sqlId.Identifier.ValueText) &&
               !method.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>!a.RefKindKeyword.IsKind(SyntaxKind.None) && a.Expression.ToString()==sqlId.Identifier.ValueText))
                sqlText=Literal(sqlDecls[0].Initializer?.Value);
            if(sqlText==null && sqlDecls.Length==0) {
                var ownerType=method.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
                var constFields=ownerType?.Members.OfType<FieldDeclarationSyntax>().Where(f=>f.Modifiers.Any(SyntaxKind.ConstKeyword))
                    .SelectMany(f=>f.Declaration.Variables).Where(v=>v.Identifier.ValueText==sqlId.Identifier.ValueText).ToArray();
                if(constFields?.Length==1)sqlText=Literal(constFields[0].Initializer?.Value);
            }
        }
        var positionalArgs=args?.Where(a=>a.NameColon==null).ToArray() ?? Array.Empty<ArgumentSyntax>();
        var connArg=args?.FirstOrDefault(a=>a.NameColon?.Name.Identifier.ValueText=="connection") ?? (positionalArgs.Length>=2 ? positionalArgs[1] : null);
        bool hasConnection=false;
        if(!declaredTypes.Any(n=>new[]{"SqlConnection","SqlDataReader","SqlParameter"}.Contains(n)) &&
           !aliases.Any(n=>new[]{"SqlConnection","SqlDataReader","SqlParameter"}.Contains(n))) {
            if(connArg?.Expression is IdentifierNameSyntax connId && !method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==connId.Identifier.ValueText)) {
                var connDecls=method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==connId.Identifier.ValueText).ToArray();
                if(connDecls.Length==1 && connDecls[0].SpanStart<creation.SpanStart && connDecls[0].Initializer?.Value is ObjectCreationExpressionSyntax connCreation && connCreation.Initializer==null) {
                    var connType=connCreation.Type.ToString().Replace("global::","");
                    hasConnection=connType=="System.Data.SqlClient.SqlConnection" || connType=="Microsoft.Data.SqlClient.SqlConnection" ||
                        (connType=="SqlConnection" && (Imported(call,"System.Data.SqlClient") || Imported(call,"Microsoft.Data.SqlClient")));
                }
            } else if(connArg?.Expression is ObjectCreationExpressionSyntax inlineConn && inlineConn.Initializer==null) {
                var connType=inlineConn.Type.ToString().Replace("global::","");
                hasConnection=connType=="System.Data.SqlClient.SqlConnection" || connType=="Microsoft.Data.SqlClient.SqlConnection" ||
                    (connType=="SqlConnection" && (Imported(call,"System.Data.SqlClient") || Imported(call,"Microsoft.Data.SqlClient")));
            }
        }
        var paramAccesses=uses.Select(i=>i.Parent).OfType<MemberAccessExpressionSyntax>().Where(a=>a.Name.Identifier.ValueText=="Parameters").ToArray();
        var parameters=new List<string>();
        bool parametersSafe=true;
        foreach(var pa in paramAccesses) {
            if(!(pa.Parent is MemberAccessExpressionSyntax pm) || pm.Expression!=pa ||
               !new[]{"AddWithValue","Add"}.Contains(pm.Name.Identifier.ValueText) ||
               !(pm.Parent is InvocationExpressionSyntax pc) || pc.SpanStart>=call.SpanStart ||
               pc.Ancestors().TakeWhile(a=>a!=method).Any(a=>a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is SwitchStatementSyntax || a is ForStatementSyntax || a is ForEachStatementSyntax || a is WhileStatementSyntax)) {
                parametersSafe=false;
                continue;
            }
            var firstArg=pc.ArgumentList?.Arguments.FirstOrDefault()?.Expression;
            string pName=Literal(firstArg);
            if(pName==null && pm.Name.Identifier.ValueText=="Add" && firstArg is ObjectCreationExpressionSyntax paramObj) {
                var pType=paramObj.Type.ToString().Replace("global::","");
                if(pType=="SqlParameter" || pType=="System.Data.SqlClient.SqlParameter" || pType=="Microsoft.Data.SqlClient.SqlParameter")
                    pName=Literal(paramObj.ArgumentList?.Arguments.FirstOrDefault()?.Expression);
            }
            if(string.IsNullOrWhiteSpace(pName)){parametersSafe=false;continue;}
            parameters.Add(pName.StartsWith("@")?pName:"@"+pName);
        }
        bool readerSafe=true;
        if(new[]{"ExecuteReader","ExecuteReaderAsync"}.Contains(member.Name.Identifier.ValueText)) {
            ExpressionSyntax execExpr=call.Parent is AwaitExpressionSyntax aw ? (ExpressionSyntax)aw : call;
            if(execExpr.Parent is EqualsValueClauseSyntax eq && eq.Parent is VariableDeclaratorSyntax rDecl) {
                var rName=rDecl.Identifier.ValueText;
                var rDecls=method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v=>v.Identifier.ValueText==rName).ToArray();
                var rUses=method.DescendantNodes().OfType<IdentifierNameSyntax>().Where(i=>i.Identifier.ValueText==rName).ToArray();
                if(rDecls.Length!=1 || rUses.Any(u=>
                    u.Ancestors().TakeWhile(a=>a!=method).Any(a=>a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax) ||
                    !(u.Parent is MemberAccessExpressionSyntax rma && rma.Expression==u &&
                      new[]{"Read","ReadAsync","Close","Dispose","DisposeAsync","IsDBNull","IsDBNullAsync",
                            "GetInt32","GetInt64","GetInt16","GetString","GetDecimal","GetDateTime","GetValue","GetValues",
                            "GetBoolean","GetByte","GetBytes","GetChar","GetChars","GetGuid","GetDouble","GetFloat",
                            "GetOrdinal","GetName","GetDataTypeName","GetFieldType","GetFieldValue","GetFieldValueAsync",
                            "FieldCount","HasRows"}.Contains(rma.Name.Identifier.ValueText) ||
                      u.Parent is ElementAccessExpressionSyntax rea && rea.Expression==u))) {
                    readerSafe=false;
                }
            } else if(!(execExpr.Parent is ExpressionStatementSyntax) && !(execExpr.Parent is UsingStatementSyntax)) {
                readerSafe=false;
            }
        }
        return new {sql=sqlText,commandText,storedProcedure=stored,constructorLine=creation.GetLocation().GetLineSpan().StartLinePosition.Line+1,sqlLine=sql?.Expression.GetLocation().GetLineSpan().StartLinePosition.Line+1,hasConnection,
            connectionReceiver=connArg?.Expression is IdentifierNameSyntax heldConnection ? heldConnection.Identifier.ValueText : null,
            parametersSafe,parameters=parameters.Distinct(StringComparer.OrdinalIgnoreCase).ToArray(),readerSafe};
    }
    static bool SimplePredicate(ExpressionSyntax expr, out string[] properties) {
        properties = Array.Empty<string>();
        string param = null; ExpressionSyntax body = null;
        if (expr is SimpleLambdaExpressionSyntax sl && sl.AsyncKeyword.IsKind(SyntaxKind.None)) {
            param = sl.Parameter.Identifier.ValueText; body = sl.Body as ExpressionSyntax;
        } else if (expr is ParenthesizedLambdaExpressionSyntax pl && pl.AsyncKeyword.IsKind(SyntaxKind.None) && pl.ParameterList.Parameters.Count == 1 && pl.ParameterList.Parameters[0].Modifiers.Count == 0) {
            param = pl.ParameterList.Parameters[0].Identifier.ValueText; body = pl.Body as ExpressionSyntax;
        }
        if (string.IsNullOrEmpty(param) || body == null) return false;
        if (body.IsKind(SyntaxKind.TrueLiteralExpression) || body.IsKind(SyntaxKind.FalseLiteralExpression)) return true;
        if (body.DescendantNodesAndSelf().Any(n => n is InvocationExpressionSyntax || n is AssignmentExpressionSyntax || n is ObjectCreationExpressionSyntax ||
            n is AnonymousObjectCreationExpressionSyntax || n is AnonymousFunctionExpressionSyntax || n is AwaitExpressionSyntax || n is ElementAccessExpressionSyntax ||
            n is ConditionalAccessExpressionSyntax || n is CastExpressionSyntax || n is BinaryExpressionSyntax b && b.IsKind(SyntaxKind.AsExpression) ||
            n is PrefixUnaryExpressionSyntax pu && (pu.IsKind(SyntaxKind.PreIncrementExpression) || pu.IsKind(SyntaxKind.PreDecrementExpression)) ||
            n is PostfixUnaryExpressionSyntax po && (po.IsKind(SyntaxKind.PostIncrementExpression) || po.IsKind(SyntaxKind.PostDecrementExpression)))) return false;
        var paramUses = body.DescendantNodesAndSelf().OfType<IdentifierNameSyntax>().Where(i => i.Identifier.ValueText == param).ToArray();
        if (paramUses.Length == 0 || paramUses.Any(i => !(i.Parent is MemberAccessExpressionSyntax ma && ma.Expression == i && ma.Name is IdentifierNameSyntax && !(ma.Parent is MemberAccessExpressionSyntax)))) return false;
        properties = paramUses.Select(i => ((MemberAccessExpressionSyntax)i.Parent).Name.Identifier.ValueText).Distinct().ToArray();
        return properties.Length > 0;
    }
    static bool EntityNullPredicate(ExpressionSyntax expr) {
        string param = null; ExpressionSyntax body = null;
        if (expr is SimpleLambdaExpressionSyntax sl && sl.AsyncKeyword.IsKind(SyntaxKind.None)) {
            param = sl.Parameter.Identifier.ValueText; body = sl.Body as ExpressionSyntax;
        } else if (expr is ParenthesizedLambdaExpressionSyntax pl && pl.AsyncKeyword.IsKind(SyntaxKind.None) && pl.ParameterList.Parameters.Count == 1 && pl.ParameterList.Parameters[0].Modifiers.Count == 0) {
            param = pl.ParameterList.Parameters[0].Identifier.ValueText; body = pl.Body as ExpressionSyntax;
        }
        return !string.IsNullOrEmpty(param) && body != null && (NullCheck(body, param, true) || NullCheck(body, param, false));
    }
    static InvocationExpressionSyntax UnwrapAwait(ExpressionSyntax expr) =>
        expr is AwaitExpressionSyntax aw ? aw.Expression as InvocationExpressionSyntax : expr as InvocationExpressionSyntax;
    static bool NullCheck(ExpressionSyntax cond, string name, bool isNull) {
        while (cond is ParenthesizedExpressionSyntax p) cond = p.Expression;
        if (isNull && cond is IsPatternExpressionSyntax ip && ip.Expression is IdentifierNameSyntax id && id.Identifier.ValueText == name &&
            ip.Pattern is ConstantPatternSyntax cp && cp.Expression.IsKind(SyntaxKind.NullLiteralExpression)) return true;
        if (!isNull && cond is IsPatternExpressionSyntax np && np.Expression is IdentifierNameSyntax nid && nid.Identifier.ValueText == name &&
            np.Pattern is UnaryPatternSyntax up && up.OperatorToken.IsKind(SyntaxKind.NotKeyword) &&
            up.Pattern is ConstantPatternSyntax ncp && ncp.Expression.IsKind(SyntaxKind.NullLiteralExpression)) return true;
        if (!(cond is BinaryExpressionSyntax bin) || !bin.IsKind(isNull ? SyntaxKind.EqualsExpression : SyntaxKind.NotEqualsExpression)) return false;
        return bin.Left is IdentifierNameSyntax l && l.Identifier.ValueText == name && bin.Right.IsKind(SyntaxKind.NullLiteralExpression) ||
               bin.Right is IdentifierNameSyntax r && r.Identifier.ValueText == name && bin.Left.IsKind(SyntaxKind.NullLiteralExpression);
    }
    static (object info, HashSet<InvocationExpressionSyntax> guardedCalls) TrackedWrite(MethodDeclarationSyntax method) {
        var guarded = new HashSet<InvocationExpressionSyntax>();
        if (method?.Body == null || method.ContainsDiagnostics || method.Body.Statements.Count < 2) return (null, guarded);
        var stmts = method.Body.Statements;
        if (!(stmts[0] is LocalDeclarationStatementSyntax localDecl) || localDecl.Declaration.Variables.Count != 1) return (null, guarded);
        var declarator = localDecl.Declaration.Variables[0];
        var localName = declarator.Identifier.ValueText;
        var findCall = UnwrapAwait(declarator.Initializer?.Value);
        if (findCall == null || !(findCall.Expression is MemberAccessExpressionSyntax findMember) ||
            !new[]{"Find","FindAsync","First","FirstAsync","FirstOrDefault","FirstOrDefaultAsync","Single","SingleAsync","SingleOrDefault","SingleOrDefaultAsync"}.Contains(findMember.Name.Identifier.ValueText)) return (null, guarded);
        var findName = findMember.Name.Identifier.ValueText;
        var isFind = findName == "Find" || findName == "FindAsync";
        var asTracking = false;
        ExpressionSyntax chainExpr = findMember.Expression;
        while (chainExpr is InvocationExpressionSyntax prevCall && prevCall.Expression is MemberAccessExpressionSyntax prevMember) {
            var prevName = prevMember.Name.Identifier.ValueText;
            if (prevName == "AsNoTracking" || prevName == "AsNoTrackingWithIdentityResolution") return (null, guarded);
            if (prevName == "AsTracking") asTracking = true;
            chainExpr = prevMember.Expression;
        }
        if (method.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => a.Left is IdentifierNameSyntax id && id.Identifier.ValueText == localName) ||
            method.DescendantNodes().OfType<ArgumentSyntax>().Any(a => !a.RefKindKeyword.IsKind(SyntaxKind.None) && a.Expression is IdentifierNameSyntax id && id.Identifier.ValueText == localName)) return (null, guarded);
        StatementSyntax[] writeStmts = null;
        if (stmts.Count==3 && stmts[1] is IfStatementSyntax upsert && NullCheck(upsert.Condition,localName,true) &&
            upsert.Statement is ExpressionStatementSyntax insertStatement && UnwrapAwait(insertStatement.Expression) is InvocationExpressionSyntax insert &&
            insert.Expression is MemberAccessExpressionSyntax insertMember && insertMember.Name.Identifier.ValueText=="Add" && insert.ArgumentList.Arguments.Count==1 &&
            insert.ArgumentList.Arguments[0].Expression is ObjectCreationExpressionSyntax created && (created.ArgumentList==null||created.ArgumentList.Arguments.Count==0) && created.Initializer!=null &&
            upsert.Else?.Statement is ExpressionStatementSyntax updateStatement && updateStatement.Expression is AssignmentExpressionSyntax update && update.IsKind(SyntaxKind.SimpleAssignmentExpression) &&
            update.Left is MemberAccessExpressionSyntax updateMember && Parameter(updateMember.Expression,localName) &&
            stmts[2] is ReturnStatementSyntax saveReturn && UnwrapAwait(saveReturn.Expression) is InvocationExpressionSyntax upsertSave &&
            upsertSave.Expression is MemberAccessExpressionSyntax saveAccess && saveAccess.Name.Identifier.ValueText=="SaveChangesAsync" && DataArguments(upsertSave).Count==0 &&
            findMember.Expression.ToString()==insertMember.Expression.ToString() &&
            findMember.Expression is MemberAccessExpressionSyntax setAccess && setAccess.Expression.ToString()==saveAccess.Expression.ToString()) {
            bool Value(ExpressionSyntax e)=>e is LiteralExpressionSyntax || e is IdentifierNameSyntax id && method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText==id.Identifier.ValueText);
            if(!Value(update.Right) || !created.Initializer.Expressions.All(e=>e is AssignmentExpressionSyntax a && a.Left is IdentifierNameSyntax && Value(a.Right))) return (null,guarded);
            guarded.Add(insert);guarded.Add(upsertSave);
            return (new {file=method.SyntaxTree.FilePath,methodColumn=method.SpanStart,op="UPSERT",local=localName,isFind,asTracking,
                findLine=LineOf(findCall),findColumn=findCall.GetLocation().GetLineSpan().StartLinePosition.Character,
                saveLine=LineOf(upsertSave),saveColumn=upsertSave.GetLocation().GetLineSpan().StartLinePosition.Character,
                insertLine=LineOf(insert),insertColumn=insert.GetLocation().GetLineSpan().StartLinePosition.Character,
                createdType=created.Type.ToString(),properties=new[]{updateMember.Name.Identifier.ValueText},
                insertedProperties=created.Initializer.Expressions.Cast<AssignmentExpressionSyntax>().Select(a=>((IdentifierNameSyntax)a.Left).Identifier.ValueText).ToArray()},guarded);
        }
        if (stmts[1] is IfStatementSyntax guardIf) {
            if (guardIf.Else != null) return (null, guarded);
            if (NullCheck(guardIf.Condition, localName, true)) {
                var exitStmt = guardIf.Statement is BlockSyntax b && b.Statements.Count == 1 ? b.Statements[0] : guardIf.Statement;
                if (!(exitStmt is ReturnStatementSyntax)) return (null, guarded);
                writeStmts = stmts.Skip(2).ToArray();
            } else if (NullCheck(guardIf.Condition, localName, false) && guardIf.Statement is BlockSyntax guardBlock &&
                       stmts.Skip(2).All(s => s is ReturnStatementSyntax)) {
                writeStmts = guardBlock.Statements.ToArray();
            } else return (null, guarded);
        } else {
            writeStmts = stmts.Skip(1).ToArray();
        }
        if (writeStmts.Length > 0 && writeStmts.Last() is ReturnStatementSyntax) writeStmts = writeStmts.Take(writeStmts.Length - 1).ToArray();
        if (writeStmts.Length < 2 || writeStmts.Any(s => !(s is ExpressionStatementSyntax))) return (null, guarded);
        var exprs = writeStmts.Cast<ExpressionStatementSyntax>().Select(s => s.Expression).ToArray();
        var saveCall = UnwrapAwait(exprs.Last());
        if (saveCall == null || !(saveCall.Expression is MemberAccessExpressionSyntax saveMember) ||
            !new[]{"SaveChanges","SaveChangesAsync"}.Contains(saveMember.Name.Identifier.ValueText) || DataArguments(saveCall).Count != 0) return (null, guarded);
        var mutations = exprs.Take(exprs.Length - 1).ToArray();
        if (mutations.Length == 1 && UnwrapAwait(mutations[0]) is InvocationExpressionSyntax removeCall &&
            removeCall.Expression is MemberAccessExpressionSyntax removeMember && removeMember.Name.Identifier.ValueText == "Remove" &&
            removeCall.ArgumentList.Arguments.Count == 1 && removeCall.ArgumentList.Arguments[0].NameColon == null &&
            removeCall.ArgumentList.Arguments[0].RefKindKeyword.IsKind(SyntaxKind.None) &&
            removeCall.ArgumentList.Arguments[0].Expression is IdentifierNameSyntax remId && remId.Identifier.ValueText == localName) {
            guarded.Add(removeCall); guarded.Add(saveCall);
            return (new {
                file = method.SyntaxTree.FilePath, methodColumn = method.SpanStart, op = "DELETE", local = localName,
                isFind, asTracking,
                findLine = findCall.GetLocation().GetLineSpan().StartLinePosition.Line + 1, findColumn = findCall.GetLocation().GetLineSpan().StartLinePosition.Character, findSpanLength = findCall.Span.Length,
                removeLine = removeCall.GetLocation().GetLineSpan().StartLinePosition.Line + 1, removeColumn = removeCall.GetLocation().GetLineSpan().StartLinePosition.Character, removeSpanLength = removeCall.Span.Length,
                saveLine = saveCall.GetLocation().GetLineSpan().StartLinePosition.Line + 1, saveColumn = saveCall.GetLocation().GetLineSpan().StartLinePosition.Character, saveSpanLength = saveCall.Span.Length,
                properties = Array.Empty<string>()
            }, guarded);
        }
        var props = new List<string>();
        foreach (var mut in mutations) {
            if (!(mut is AssignmentExpressionSyntax assign) || !assign.IsKind(SyntaxKind.SimpleAssignmentExpression) ||
                !(assign.Left is MemberAccessExpressionSyntax propAccess) || !(propAccess.Expression is IdentifierNameSyntax targetId) ||
                targetId.Identifier.ValueText != localName || !(propAccess.Name is IdentifierNameSyntax propName) ||
                assign.Right.DescendantNodesAndSelf().Any(n => n is InvocationExpressionSyntax || n is AssignmentExpressionSyntax || n is AwaitExpressionSyntax || n is AnonymousFunctionExpressionSyntax))
                return (null, new HashSet<InvocationExpressionSyntax>());
            props.Add(propName.Identifier.ValueText);
        }
        guarded.Add(saveCall);
        return (new {
            file = method.SyntaxTree.FilePath, methodColumn = method.SpanStart, op = "UPDATE", local = localName,
            isFind, asTracking,
            findLine = findCall.GetLocation().GetLineSpan().StartLinePosition.Line + 1, findColumn = findCall.GetLocation().GetLineSpan().StartLinePosition.Character, findSpanLength = findCall.Span.Length,
            removeLine = 0, removeColumn = 0, removeSpanLength = 0,
            saveLine = saveCall.GetLocation().GetLineSpan().StartLinePosition.Line + 1, saveColumn = saveCall.GetLocation().GetLineSpan().StartLinePosition.Character, saveSpanLength = saveCall.Span.Length,
            properties = props.Distinct().ToArray()
        }, guarded);
    }
    static void Main() {
        Console.InputEncoding = new System.Text.UTF8Encoding(false); Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        var request=JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());
        Projects=request.projects ?? Array.Empty<Source>();
        var calls=new List<object>(); var tables=new List<object>(); var efTrackedWrites=new List<object>(); var untrackedMutations=new List<object>();
        var roots=request.sources.Select(s=>CSharpSyntaxTree.ParseText(s.text,path:s.path).GetRoot()).ToArray();
        Roots=roots;
        var declaredTypes=roots.SelectMany(r=>r.DescendantNodes().OfType<BaseTypeDeclarationSyntax>().Select(t=>t.Identifier.ValueText)
            .Concat(r.DescendantNodes().OfType<DelegateDeclarationSyntax>().Select(t=>t.Identifier.ValueText))
            .Concat(r.DescendantNodes().OfType<TypeParameterSyntax>().Select(t=>t.Identifier.ValueText))).Distinct().ToArray();
        var declaredMethods=roots.SelectMany(r=>r.DescendantNodes().OfType<MethodDeclarationSyntax>()).Select(m=>m.Identifier.ValueText).Distinct().ToArray();
        var declaredExtensions=roots.SelectMany(r=>r.DescendantNodes().OfType<MethodDeclarationSyntax>()).Where(m=>m.ParameterList.Parameters.FirstOrDefault()?.Modifiers.Any(SyntaxKind.ThisKeyword)==true).Select(m=>m.Identifier.ValueText).Distinct().ToArray();
        var aliases=roots.SelectMany(r=>r.DescendantNodes().OfType<UsingDirectiveSyntax>()).Where(u=>u.Alias!=null).Select(u=>u.Alias.Name.Identifier.ValueText).Distinct().ToArray();
        var usingAliases=roots.SelectMany(r=>r.DescendantNodes().OfType<UsingDirectiveSyntax>()).Where(u=>u.Alias!=null).Select(u=>new{alias=u.Alias.Name.Identifier.ValueText,target=u.Name.ToString().Replace("global::","")}).ToArray();
        var efModelMethods=roots.SelectMany(r=>r.DescendantNodes().OfType<MethodDeclarationSyntax>()).Where(m=>new[]{"Configure","OnModelCreating"}.Contains(m.Identifier.ValueText))
            .Select(m=>new{file=m.SyntaxTree.FilePath,column=m.SpanStart,safe=DeclarativeMethod(m),relationships=m.ParameterList.Parameters.Count==1?Relationships(m):Array.Empty<object>(),properties=m.DescendantNodes().OfType<SimpleLambdaExpressionSyntax>()
                .Where(l=>l.Body is MemberAccessExpressionSyntax && !l.Ancestors().OfType<InvocationExpressionSyntax>().Any(c=>c.Expression is MemberAccessExpressionSyntax a && new[]{"HasOne","HasMany","HasForeignKey"}.Contains(a.Name.Identifier.ValueText)))
                .Select(l=>((MemberAccessExpressionSyntax)l.Body).Name.Identifier.ValueText).Distinct().ToArray()}).ToArray();
        var autoProperties=roots.SelectMany(r=>r.DescendantNodes().OfType<PropertyDeclarationSyntax>()).Where(p=>
            (p.ExpressionBody==null&&p.AccessorList!=null&&(p.Initializer==null||new[]{"null","null!"}.Contains(p.Initializer.Value.ToString()))&&p.AccessorList.Accessors.All(a=>a.Body==null&&a.ExpressionBody==null)) ||
            (p.AccessorList==null&&p.ExpressionBody?.Expression is InvocationExpressionSyntax setInv&&setInv.ArgumentList.Arguments.Count==0&&(setInv.Expression is GenericNameSyntax setGn&&setGn.Identifier.ValueText=="Set"&&setGn.TypeArgumentList.Arguments.Count==1||setInv.Expression is MemberAccessExpressionSyntax setMa&&setMa.Expression is ThisExpressionSyntax&&setMa.Name is GenericNameSyntax setMgn&&setMgn.Identifier.ValueText=="Set"&&setMgn.TypeArgumentList.Arguments.Count==1)))
            .Select(p=>new{file=p.SyntaxTree.FilePath,type=(p.Parent as TypeDeclarationSyntax)?.Identifier.ValueText,name=p.Identifier.ValueText}).ToArray();
        var entityAutoProperties=roots.SelectMany(r=>r.DescendantNodes().OfType<PropertyDeclarationSyntax>()).Where(p=>p.ExpressionBody==null&&p.AccessorList!=null&&p.AccessorList.Accessors.All(a=>a.Body==null&&a.ExpressionBody==null)&&!p.AccessorList.Accessors.Any(a=>a.Keyword.IsKind(SyntaxKind.SetKeyword)&&a.Modifiers.Any(m=>m.IsKind(SyntaxKind.PrivateKeyword)||m.IsKind(SyntaxKind.ProtectedKeyword)))).Select(p=>new{file=p.SyntaxTree.FilePath,type=(p.Parent as TypeDeclarationSyntax)?.Identifier.ValueText,name=p.Identifier.ValueText,notMapped=NonPersisted(p)}).ToArray();
        var efIgnoredProperties=roots.SelectMany(r=>r.DescendantNodes().OfType<InvocationExpressionSyntax>())
            .Where(c=>c.Expression is MemberAccessExpressionSyntax ma&&ma.Name.Identifier.ValueText=="Ignore"&&c.ArgumentList.Arguments.Count==1&&PropertyLambda(c.ArgumentList.Arguments[0]))
            .Select(c=>{
                var prop=((MemberAccessExpressionSyntax)((SimpleLambdaExpressionSyntax)c.ArgumentList.Arguments[0].Expression).Body).Name.Identifier.ValueText;
                var owner=c.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
                string entity=null;
                ExpressionSyntax recv=((MemberAccessExpressionSyntax)c.Expression).Expression;
                while(recv is InvocationExpressionSyntax prev&&prev.Expression is MemberAccessExpressionSyntax pma){
                    if(pma.Name is GenericNameSyntax gn&&gn.Identifier.ValueText=="Entity"&&gn.TypeArgumentList.Arguments.Count==1){
                        entity=gn.TypeArgumentList.Arguments[0].ToString().Replace("global::","");
                        break;
                    }
                    recv=pma.Expression;
                }
                if(entity==null){
                    var entityCall=c.Ancestors().OfType<InvocationExpressionSyntax>().FirstOrDefault(ic=>ic.Expression is MemberAccessExpressionSyntax ima&&ima.Name is GenericNameSyntax ign&&ign.Identifier.ValueText=="Entity"&&ign.TypeArgumentList.Arguments.Count==1);
                    if(entityCall!=null)entity=((GenericNameSyntax)((MemberAccessExpressionSyntax)entityCall.Expression).Name).TypeArgumentList.Arguments[0].ToString().Replace("global::","");
                }
                if(entity==null){
                    var method=c.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
                    var pType=method?.ParameterList.Parameters.Count==1?method.ParameterList.Parameters[0].Type:null;
                    var pgn=pType as GenericNameSyntax ?? (pType as QualifiedNameSyntax)?.Right as GenericNameSyntax;
                    if(pgn!=null&&pgn.Identifier.ValueText=="EntityTypeBuilder"&&pgn.TypeArgumentList.Arguments.Count==1)
                        entity=pgn.TypeArgumentList.Arguments[0].ToString().Replace("global::","");
                }
                return new{file=c.SyntaxTree.FilePath,owner=owner?.Identifier.ValueText,entity,property=prop};
            }).Where(x=>x.entity!=null).ToArray();
        var noTrackingList=new List<string>();
        foreach(var call in roots.SelectMany(r=>r.DescendantNodes().OfType<InvocationExpressionSyntax>())){
            if(!(call.Expression is MemberAccessExpressionSyntax ma)||ma.Name.Identifier.ValueText!="UseQueryTrackingBehavior")continue;
            var argText=call.ArgumentList.Arguments.FirstOrDefault()?.Expression?.ToString()?.Replace("global::","")??"";
            if(argText=="QueryTrackingBehavior.TrackAll"||argText=="Microsoft.EntityFrameworkCore.QueryTrackingBehavior.TrackAll")continue;
            var added=false;
            foreach(var anc in call.Ancestors().OfType<InvocationExpressionSyntax>()){
                var gName=anc.Expression is MemberAccessExpressionSyntax ama?ama.Name as GenericNameSyntax:anc.Expression as GenericNameSyntax;
                if(gName!=null&&gName.Identifier.ValueText.Contains("DbContext")&&gName.TypeArgumentList.Arguments.Count>=1){
                    noTrackingList.Add(gName.TypeArgumentList.Arguments[0].ToString().Replace("global::",""));
                    added=true;
                }
            }
            var ownerType=call.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
            if(ownerType!=null&&ownerType.BaseList?.Types.Any(b=>b.Type.ToString().EndsWith("DbContext"))==true){
                noTrackingList.Add(ownerType.Identifier.ValueText);
                added=true;
            }
            if(!added)noTrackingList.Add("*");
        }
        foreach(var assign in roots.SelectMany(r=>r.DescendantNodes().OfType<AssignmentExpressionSyntax>())){
            if(!(assign.Left is MemberAccessExpressionSyntax ma)||ma.Name.Identifier.ValueText!="QueryTrackingBehavior")continue;
            var rhs=assign.Right?.ToString()?.Replace("global::","")??"";
            if(rhs=="QueryTrackingBehavior.TrackAll"||rhs=="Microsoft.EntityFrameworkCore.QueryTrackingBehavior.TrackAll")continue;
            var ownerType=assign.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
            if(ownerType!=null&&ownerType.BaseList?.Types.Any(b=>b.Type.ToString().EndsWith("DbContext"))==true)
                noTrackingList.Add(ownerType.Identifier.ValueText);
            else noTrackingList.Add("*");
        }
        var noTrackingContexts=noTrackingList.Distinct().ToArray();
        var assignedMembers=roots.SelectMany(r=>r.DescendantNodes().OfType<AssignmentExpressionSyntax>()).Where(a=>!(a.Parent is InitializerExpressionSyntax)).Select(a=>a.Left is MemberAccessExpressionSyntax m?m.Name.Identifier.ValueText:a.Left is IdentifierNameSyntax i?i.Identifier.ValueText:null).Where(n=>n!=null).Distinct().ToArray();
        var reassignedFields=roots.SelectMany(r=>r.DescendantNodes().OfType<TypeDeclarationSyntax>()).SelectMany(t=>{
            var fieldNames=t.Members.OfType<FieldDeclarationSyntax>().SelectMany(f=>f.Declaration.Variables).Select(v=>v.Identifier.ValueText).ToHashSet();
            return t.DescendantNodes().OfType<AssignmentExpressionSyntax>().Select(a=>{
                var name=a.Left is MemberAccessExpressionSyntax ma && ma.Expression is ThisExpressionSyntax ? ma.Name.Identifier.ValueText :
                         a.Left is IdentifierNameSyntax id && fieldNames.Contains(id.Identifier.ValueText) ? id.Identifier.ValueText : null;
                if(name==null)return null;
                var inCtor=a.Ancestors().OfType<ConstructorDeclarationSyntax>().Any() && !a.Ancestors().Any(n=>n is IfStatementSyntax||n is AnonymousFunctionExpressionSyntax||n is LocalFunctionStatementSyntax);
                var totalWrites=t.DescendantNodes().OfType<AssignmentExpressionSyntax>().Count(w=>(w.Left is MemberAccessExpressionSyntax wma && wma.Expression is ThisExpressionSyntax ? wma.Name.Identifier.ValueText : w.Left is IdentifierNameSyntax wid ? wid.Identifier.ValueText : null)==name);
                return !inCtor || totalWrites > 1 ? new{file=t.SyntaxTree.FilePath,type=t.Identifier.ValueText,name} : null;
            }).Where(x=>x!=null);
        }).ToArray();
        var typeImports=roots.SelectMany(r=>r.DescendantNodes().OfType<TypeDeclarationSyntax>()).Select(t=>new{file=t.SyntaxTree.FilePath,name=t.Identifier.ValueText,efImport=Imported(t,"Microsoft.EntityFrameworkCore")||Imported(t,"Microsoft.AspNetCore.Identity.EntityFrameworkCore"),ef6Import=Imported(t,"System.Data.Entity")}).ToArray();
        foreach(var source in request.sources) {
            var root=CSharpSyntaxTree.ParseText(source.text,path:source.path).GetRoot();
            var import=root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias==null&&u.Name.ToString()=="Dapper");
            var guardedCalls=new HashSet<InvocationExpressionSyntax>();
            foreach(var m in root.DescendantNodes().OfType<MethodDeclarationSyntax>()) {
                var (info, gCalls) = TrackedWrite(m);
                if (info != null) {
                    efTrackedWrites.Add(info);
                    foreach (var gc in gCalls) guardedCalls.Add(gc);
                } else if (m.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a => !(a.Parent is InitializerExpressionSyntax) && a.Left is MemberAccessExpressionSyntax ma &&
                    !(ma.Expression is IdentifierNameSyntax id && (new[]{"ViewBag","ViewData","TempData"}.Contains(id.Identifier.ValueText) ||
                      m.DescendantNodes().OfType<VariableDeclaratorSyntax>().Where(v => v.Identifier.ValueText == id.Identifier.ValueText).ToArray() is var decls && decls.Length == 1 && decls[0].Initializer?.Value is ObjectCreationExpressionSyntax)))) {
                    untrackedMutations.Add(new { file = source.path, column = m.SpanStart });
                }
            }
            foreach(var call in root.DescendantNodes().OfType<InvocationExpressionSyntax>()) {
                if(!(call.Expression is MemberAccessExpressionSyntax member))continue;
                var args=call.ArgumentList.Arguments;
                var sql=args.FirstOrDefault(a=>a.NameColon?.Name.Identifier.ValueText=="sql") ?? args.FirstOrDefault(a=>a.NameColon==null);
                var commandPosition=member.Name.Identifier.ValueText=="Query" ? 5 : 4;
                var command=args.FirstOrDefault(a=>a.NameColon?.Name.Identifier.ValueText=="commandType") ??
                    (args.Count>commandPosition && args.Take(commandPosition+1).All(a=>a.NameColon==null) ? args[commandPosition] : null);
                var stored=command?.Expression.ToString().EndsWith("CommandType.StoredProcedure")==true;
                var commandText=command==null||command.Expression.ToString()=="CommandType.Text"||command.Expression.ToString()=="System.Data.CommandType.Text";
                commandText &= args.Skip(2).All(a=>a.NameColon!=null) && !stored;
                var ado=Ado(call,declaredTypes,aliases);
                var uncertain=call.Ancestors().Any(a=>a is AnonymousFunctionExpressionSyntax || a is LocalFunctionStatementSyntax || a is IfStatementSyntax || a is ConditionalExpressionSyntax || a is SwitchStatementSyntax || a is SwitchExpressionSyntax || a is ForStatementSyntax || a is ForEachStatementSyntax || a is WhileStatementSyntax || a is DoStatementSyntax || (ado!=null ? (a is CatchClauseSyntax || a is FinallyClauseSyntax) : a is TryStatementSyntax) || a is BinaryExpressionSyntax b && (b.IsKind(SyntaxKind.LogicalAndExpression)||b.IsKind(SyntaxKind.LogicalOrExpression)||b.IsKind(SyntaxKind.CoalesceExpression)));
                var method=call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
                // A preceding early exit or jump can make a syntactically
                // direct SQL call conditional or unreachable as well.
                uncertain |= method?.DescendantNodes().Any(n=>n.SpanStart<call.SpanStart && !call.Ancestors().Contains(n) && (n is ReturnStatementSyntax || n is ThrowStatementSyntax || n is GotoStatementSyntax))==true;
                string[] predicateProps = Array.Empty<string>();
                var dataArgs=DataArguments(call);
                var simplePred = dataArgs.Count == 1 && dataArgs[0].NameColon == null && dataArgs[0].RefKindKeyword.IsKind(SyntaxKind.None) && SimplePredicate(dataArgs[0].Expression, out predicateProps);
                calls.Add(new {file=source.path,line=call.GetLocation().GetLineSpan().StartLinePosition.Line+1,column=call.GetLocation().GetLineSpan().StartLinePosition.Character,spanLength=call.Span.Length,dapperImport=import,sql=sql==null?null:Sql(sql.Expression,call),sqlLine=sql?.Expression.GetLocation().GetLineSpan().StartLinePosition.Line+1,commandText,storedProcedure=stored,uncertain,
                    assemblyType=args.Count==1&&args[0].Expression is MemberAccessExpressionSyntax assemblyAccess&&assemblyAccess.Expression is TypeOfExpressionSyntax assemblyType&&assemblyAccess.Name.Identifier.ValueText=="Assembly" ? assemblyType.Type.ToString().Replace("global::","") : null,
                    efNullGuarded=guardedCalls.Contains(call),simplePredicate=simplePred,predicateProperties=predicateProps,queryMembers=QueryMembers(call),
                    entityNullPredicate=args.Count==1 && args[0].NameColon==null && args[0].RefKindKeyword.IsKind(SyntaxKind.None) && EntityNullPredicate(args[0].Expression),
                    ado,dapperParameters=DapperParameterCall(call,declaredTypes,aliases),localConnectionSource=LocalConnectionSource(call),
                    effectiveDapperImport=Imported(call,"Dapper"),connectionContract=ConnectionContract(call),efImport=Imported(call,"Microsoft.EntityFrameworkCore")||Imported(call,"Microsoft.AspNetCore.Identity.EntityFrameworkCore"),ef6Import=Imported(call,"System.Data.Entity"),
                    invalidArguments=root.ContainsDiagnostics||args.Any(a=>a.RefKindKeyword.Kind()!=SyntaxKind.None)});
            }
            foreach(var type in root.DescendantNodes().OfType<TypeDeclarationSyntax>()) foreach(var attribute in type.AttributeLists.SelectMany(a=>a.Attributes)) {
                var name=attribute.Name.ToString(); if(!new[]{"Table","TableAttribute","System.ComponentModel.DataAnnotations.Schema.Table","System.ComponentModel.DataAnnotations.Schema.TableAttribute"}.Contains(name))continue;
                var args=attribute.ArgumentList?.Arguments; if(args==null)continue;
                tables.Add(new {file=source.path,type=type.Identifier.ValueText,line=attribute.GetLocation().GetLineSpan().StartLinePosition.Line+1,
                    qualifiedType=string.Join(".",type.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n=>n.Name.ToString()).Concat(new[]{type.Identifier.ValueText})),
                    qualified=name.StartsWith("System.ComponentModel.DataAnnotations.Schema."),schemaImport=Imported(attribute,"System.ComponentModel.DataAnnotations.Schema"),table=Literal(args.Value.FirstOrDefault(a=>a.NameEquals==null)?.Expression),schema=Literal(args.Value.FirstOrDefault(a=>a.NameEquals?.Name.Identifier.ValueText=="Schema")?.Expression),
                    schemaDynamic=args.Value.Any(a=>a.NameEquals?.Name.Identifier.ValueText=="Schema"&&Literal(a.Expression)==null)});
            }
        }
        Console.Write(JsonConvert.SerializeObject(new{calls,tables,declaredTypes,declaredMethods,declaredExtensions,aliases,usingAliases,efModelMethods,autoProperties,entityAutoProperties,efIgnoredProperties,noTrackingContexts,assignedMembers,reassignedFields,typeImports,efTrackedWrites,untrackedMutations}));
    }
}
