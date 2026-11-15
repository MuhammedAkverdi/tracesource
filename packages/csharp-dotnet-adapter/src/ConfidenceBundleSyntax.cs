// Bounded MVC5 bundle source facts. Never build or execute customer code.
using System;
using System.Linq;
using System.Collections.Generic;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json;
class ConfidenceBundleSyntax {
    class Source { public string path; public string text; }
    class Request { public Source[] sources; }
    static string Literal(ExpressionSyntax n) => n is LiteralExpressionSyntax l && l.IsKind(SyntaxKind.StringLiteralExpression) ? l.Token.ValueText : null;
    static bool Imported(SyntaxNode n) => n.SyntaxTree.GetCompilationUnitRoot().Usings.Concat(n.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(ns=>ns.Usings)).Any(u=>u.Alias==null&&u.Name.ToString()=="System.Web.Optimization");
    static string Namespace(SyntaxNode n) => string.Join(".",n.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(ns=>ns.Name.ToString()));
    static void Main() {
        var request=JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());
        var roots=request.sources.Select(s=>new {s.path,root=CSharpSyntaxTree.ParseText(s.text).GetRoot()}).ToArray();
        var types=roots.SelectMany(s=>s.root.DescendantNodes().OfType<TypeDeclarationSyntax>()).ToArray();
        var bundles=new List<object>();
        var names=new[]{"ScriptBundle","BundleCollection","BundleTable","Scripts","HttpApplication","System"};
        var shadow=types.Any(t=>names.Contains(t.Identifier.ValueText)) || roots.Any(s=>s.root.DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia)) || s.root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null&&names.Contains(u.Alias.Name.Identifier.ValueText)) ||
            s.root.DescendantNodes().Any(n=>n is VariableDeclaratorSyntax v&&names.Contains(v.Identifier.ValueText)||n is PropertyDeclarationSyntax p&&names.Contains(p.Identifier.ValueText)||n is ParameterSyntax a&&names.Contains(a.Identifier.ValueText)));
        if(!shadow)foreach(var source in roots)foreach(var type in source.root.DescendantNodes().OfType<ClassDeclarationSyntax>()) {
            var methods=type.Members.OfType<MethodDeclarationSyntax>().Where(m=>m.Identifier.ValueText=="RegisterBundles").ToArray();
            if(methods.Length!=1 || type.Parent is TypeDeclarationSyntax || types.Count(t=>t.Identifier.ValueText==type.Identifier.ValueText)!=1 || source.root.ContainsDiagnostics)continue;
            var method=methods[0];var parameters=method.ParameterList.Parameters;
            if(types.Any(t=>t.Members.OfType<MethodDeclarationSyntax>().Any(m=>new[]{"Add","Include"}.Contains(m.Identifier.ValueText)&&m.ParameterList.Parameters.Any(p=>p.Modifiers.Any(SyntaxKind.ThisKeyword)&&new[]{"ScriptBundle","BundleCollection"}.Contains(p.Type?.ToString())))))continue;
            if(!Imported(method)||method.ReturnType.ToString()!="void"||!method.Modifiers.Any(SyntaxKind.StaticKeyword)||method.TypeParameterList!=null||parameters.Count!=1||parameters[0].Type?.ToString()!="BundleCollection"||method.Body==null||method.Body.Statements.Count==0)continue;
            var receiver=parameters[0].Identifier.ValueText;var rows=new List<object>();bool valid=true;
            foreach(var statement in method.Body.Statements) {
                var add=(statement as ExpressionStatementSyntax)?.Expression as InvocationExpressionSyntax;
                var access=add?.Expression as MemberAccessExpressionSyntax;
                var include=add?.ArgumentList.Arguments.Count==1?add.ArgumentList.Arguments[0].Expression as InvocationExpressionSyntax:null;
                var incAccess=include?.Expression as MemberAccessExpressionSyntax;
                var create=incAccess?.Expression as ObjectCreationExpressionSyntax;
                var name=create?.ArgumentList?.Arguments.Count==1?Literal(create.ArgumentList.Arguments[0].Expression):null;
                var files=include?.ArgumentList.Arguments.Select(a=>a.NameColon==null&&a.RefKindKeyword.Kind()==SyntaxKind.None?Literal(a.Expression):null).ToArray();
                if(access?.Expression.ToString()!=receiver||access.Name.Identifier.ValueText!="Add"||incAccess?.Name.Identifier.ValueText!="Include"||create?.Type.ToString()!="ScriptBundle"||create.Initializer!=null||name==null||files==null||files.Length==0||files.Any(f=>f==null)) {valid=false;break;}
                rows.Add(new {file=source.path,line=statement.GetLocation().GetLineSpan().StartLinePosition.Line+1,name,files});
            }
            // Application_Start must invoke this exact source setup directly.
            var starts=roots.SelectMany(s=>s.root.DescendantNodes().OfType<ClassDeclarationSyntax>().Where(t=>t.BaseList?.Types.Any(b=>new[]{"System.Web.HttpApplication","HttpApplication"}.Contains(b.Type.ToString()))==true).SelectMany(t=>t.Members.OfType<MethodDeclarationSyntax>().Where(m=>m.Identifier.ValueText=="Application_Start").Select(m=>new {s.path,root=s.root,method=m}))).ToArray();
            var activations=starts.SelectMany(s=>(s.method.Body?.Statements??default(SyntaxList<StatementSyntax>)).OfType<ExpressionStatementSyntax>().Select(st=>new{s.path,s.root,s.method,call=st.Expression as InvocationExpressionSyntax})).Where(a=>a.call?.Expression.ToString()==type.Identifier.ValueText+".RegisterBundles"&&a.call.ArgumentList.Arguments.Count==1&&a.call.ArgumentList.Arguments[0].Expression.ToString()=="BundleTable.Bundles"&&Imported(a.call)&&!a.root.ContainsDiagnostics&&a.method.Body.Statements.All(st=>st is ExpressionStatementSyntax)).ToArray();
            if(valid&&activations.Length==1) {
                var activation=activations[0];var appType=(ClassDeclarationSyntax)activation.method.Parent;
                if(roots.Any(s=>s.root.DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias?.Name.Identifier.ValueText==type.Identifier.ValueText)))continue;
                var bundleNamespace=Namespace(type);var appNamespace=Namespace(appType);
                if(bundleNamespace.Length>0&&bundleNamespace!=appNamespace&&!appNamespace.StartsWith(bundleNamespace+".")&&!activation.call.SyntaxTree.GetCompilationUnitRoot().Usings.Concat(activation.call.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().SelectMany(ns=>ns.Usings)).Any(u=>u.Alias==null&&u.Name.ToString()==bundleNamespace))continue;
                // A second source access may mutate or escape the global registry.
                if(roots.SelectMany(s=>s.root.DescendantNodes().OfType<MemberAccessExpressionSyntax>()).Any(a=>a.Name.Identifier.ValueText=="Bundles"&&a.Expression.ToString().EndsWith("BundleTable")&&a!=activation.call.ArgumentList.Arguments[0].Expression))continue;
                if(types.Count(t=>t.Identifier.ValueText==appType.Identifier.ValueText)!=1||appType.Members.OfType<MethodDeclarationSyntax>().Count(m=>m.Identifier.ValueText=="Application_Start")!=1)continue;
                if(activation.method.ReturnType.ToString()!="void"||activation.method.Modifiers.Any(SyntaxKind.StaticKeyword)||activation.method.ParameterList.Parameters.Count!=0||activation.method.TypeParameterList!=null||appType.Modifiers.Any(SyntaxKind.AbstractKeyword))continue;
                if(appType.Parent is TypeDeclarationSyntax || appType.Members.OfType<FieldDeclarationSyntax>().Any(f=>f.Declaration.Variables.Any(v=>v.Identifier.ValueText==type.Identifier.ValueText)) || appType.Members.OfType<PropertyDeclarationSyntax>().Any(p=>p.Identifier.ValueText==type.Identifier.ValueText) || activation.method.DescendantNodes().OfType<VariableDeclaratorSyntax>().Any(v=>v.Identifier.ValueText==type.Identifier.ValueText))continue;
                var activationType=string.Join(".",appType.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n=>n.Name.ToString()).Concat(new[]{appType.Identifier.ValueText}));
                bundles.Add(new {file=source.path,activationFile=activation.path,activationType,rows});
            }
        }
        Console.Write(JsonConvert.SerializeObject(new {bundles}));
    }
}
