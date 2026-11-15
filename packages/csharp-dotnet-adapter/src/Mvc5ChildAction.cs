// Bounded MVC5 startup model used only for child-action render scope.
partial class ConfidenceCatalog
{
    static bool Mvc5WebApiSetup(InvocationExpressionSyntax setup) {
        if(setup.Expression.ToString()!="GlobalConfiguration.Configure" || setup.ArgumentList.Arguments.Count!=1 ||
            !(setup.ArgumentList.Arguments[0].Expression is MemberAccessExpressionSyntax callback) ||
            SourceTypes.Any(t=>new[]{"GlobalConfiguration","HttpConfiguration","RouteParameter"}.Contains(t.Identifier.ValueText)))return false;
        var owners=SourceTypes.Where(t=>t.Identifier.ValueText==callback.Expression.ToString()).ToArray();
        if(owners.Length!=1 || owners[0].Modifiers.Any(SyntaxKind.PartialKeyword))return false;
        var methods=owners[0].Members.OfType<MethodDeclarationSyntax>().Where(m=>m.Identifier.ValueText==callback.Name.Identifier.ValueText).ToArray();
        if(methods.Length!=1)return false;
        var method=methods[0];
        if(SourceTypes.Any(t=>new[]{"RouteAttribute","RoutePrefixAttribute","Route","RoutePrefix"}.Contains(t.Identifier.ValueText)))return false;
        foreach(var api in SourceTypes.Where(t=>t.BaseList?.Types.Any(b=>new[]{"ApiController","System.Web.Http.ApiController"}.Contains(b.Type.ToString()))==true)) {
            var prefixes=api.AttributeLists.SelectMany(l=>l.Attributes).Where(a=>a.Name.ToString().Split('.').Last()=="RoutePrefix").ToArray();
            string prefix=prefixes.Length==1 && prefixes[0].ArgumentList?.Arguments.Count==1 ? Literal(prefixes[0].ArgumentList.Arguments[0].Expression) : null;
            foreach(var route in api.Members.OfType<MethodDeclarationSyntax>().SelectMany(m=>m.AttributeLists).SelectMany(l=>l.Attributes).Where(a=>a.Name.ToString().Split('.').Last()=="Route")) {
                var pattern=route.ArgumentList?.Arguments.Count==1?Literal(route.ArgumentList.Arguments[0].Expression):null;
                if(pattern==null || pattern.StartsWith("~") || pattern.StartsWith("/") ||
                    !((prefix==null?"":prefix.Trim('/')+"/")+pattern).StartsWith("api/",StringComparison.OrdinalIgnoreCase))return false;
            }
        }
        if(!method.Modifiers.Any(SyntaxKind.StaticKeyword) || method.ParameterList.Parameters.Count!=1 || method.Body==null ||
            !new[]{"HttpConfiguration","System.Web.Http.HttpConfiguration"}.Contains(method.ParameterList.Parameters[0].Type.ToString()) ||
            new[]{setup.SyntaxTree,method.SyntaxTree}.Any(t=>!t.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Name.ToString()=="System.Web.Http"&&u.Alias==null) ||
                t.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null) || t.GetDiagnostics().Any(d=>d.Severity==DiagnosticSeverity.Error) ||
                t.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(tr=>tr.IsKind(SyntaxKind.IfDirectiveTrivia))) ||
            SourceTypes.SelectMany(t=>t.Members.OfType<MethodDeclarationSyntax>()).Any(m=>new[]{"MapHttpAttributeRoutes","MapHttpRoute"}.Contains(m.Identifier.ValueText)))return false;
        var receiver=method.ParameterList.Parameters[0].Identifier.ValueText;
        return method.Body.Statements.All(s=>{
            if(!(s is ExpressionStatementSyntax expression) || !(expression.Expression is InvocationExpressionSyntax call))return false;
            if(call.Expression.ToString()==receiver+".MapHttpAttributeRoutes")return call.ArgumentList.Arguments.Count==0;
            if(call.Expression.ToString()!=receiver+".Routes.MapHttpRoute" || call.ArgumentList.Arguments.Count!=3)return false;
            ExpressionSyntax Argument(string name,int index)=>call.ArgumentList.Arguments.FirstOrDefault(a=>a.NameColon?.Name.Identifier.ValueText==name)?.Expression ?? call.ArgumentList.Arguments[index].Expression;
            return Literal(Argument("name",0))!=null && Literal(Argument("routeTemplate",1))=="api/{controller}/{id}" &&
                Argument("defaults",2) is AnonymousObjectCreationExpressionSyntax defaults && defaults.Initializers.Count==1 &&
                defaults.Initializers[0].NameEquals?.Name.Identifier.ValueText=="id" && defaults.Initializers[0].Expression.ToString()=="RouteParameter.Optional";
        });
    }
    static string Mvc5AreaName(TypeDeclarationSyntax controller) {
        try {
        var match=System.Text.RegularExpressions.Regex.Match(controller.SyntaxTree.FilePath,@"(?:^|/)Areas/([^/]+)/Controllers/");
        if(!match.Success)return "";
        var area=match.Groups[1].Value;
        var project=ProjectFor(controller.SyntaxTree.FilePath);
        var registrations=SourceTypes.Where(t=>ProjectFor(t.SyntaxTree.FilePath)?.path==project?.path && t.BaseList?.Types.Any(b=>
            b.Type.ToString()=="System.Web.Mvc.AreaRegistration" || b.Type.ToString()=="AreaRegistration" && t.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Name.ToString()=="System.Web.Mvc"&&u.Alias==null))==true).ToArray();
        var proven=new List<string>();
        foreach(var type in registrations) {
            if(type.Modifiers.Any(SyntaxKind.PartialKeyword) || type.SyntaxTree.GetDiagnostics().Any(d=>d.Severity==DiagnosticSeverity.Error) ||
                type.SyntaxTree.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(t=>t.IsKind(SyntaxKind.IfDirectiveTrivia)) ||
                type.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null))continue;
            var property=type.Members.OfType<PropertyDeclarationSyntax>().SingleOrDefault(p=>p.Identifier.ValueText=="AreaName");
            var expression=property?.ExpressionBody?.Expression ?? property?.AccessorList?.Accessors.SingleOrDefault()?.ExpressionBody?.Expression;
            if(expression==null && property?.AccessorList?.Accessors.SingleOrDefault()?.Body is BlockSyntax getter && getter.Statements.Count==1 && getter.Statements[0] is ReturnStatementSyntax ret)expression=ret.Expression;
            var name=Literal(expression);
            var method=type.Members.OfType<MethodDeclarationSyntax>().SingleOrDefault(m=>m.Identifier.ValueText=="RegisterArea");
            if(!string.Equals(name,area,StringComparison.OrdinalIgnoreCase) || property?.Modifiers.Any(SyntaxKind.OverrideKeyword)!=true || property?.Modifiers.Any(SyntaxKind.PublicKeyword)!=true ||
                method?.Modifiers.Any(SyntaxKind.OverrideKeyword)!=true || method?.Modifiers.Any(SyntaxKind.PublicKeyword)!=true || method?.Body?.Statements.Count!=1 || method.ParameterList.Parameters.Count!=1 ||
                !new[]{"AreaRegistrationContext","System.Web.Mvc.AreaRegistrationContext"}.Contains(method.ParameterList.Parameters[0].Type.ToString()) ||
                !(method.Body.Statements[0] is ExpressionStatementSyntax statement) || !(statement.Expression is InvocationExpressionSyntax call) ||
                !(call.Expression is MemberAccessExpressionSyntax access) || access.Name.Identifier.ValueText!="MapRoute" || access.Expression.ToString()!=method.ParameterList.Parameters[0].Identifier.ValueText ||
                call.ArgumentList.Arguments.Count!=3 || Literal(call.ArgumentList.Arguments[0].Expression)==null || Literal(call.ArgumentList.Arguments[1].Expression)!=name+"/{controller}/{action}/{id}" ||
                !(call.ArgumentList.Arguments[2].Expression is AnonymousObjectCreationExpressionSyntax defaults) || defaults.Initializers.Any(i=>i.NameEquals==null ||
                    !(i.NameEquals.Name.Identifier.ValueText=="action" && Literal(i.Expression)!=null || i.NameEquals.Name.Identifier.ValueText=="id" && i.Expression.ToString()=="UrlParameter.Optional")))continue;
            proven.Add(name);
        }
        return proven.Count==1 ? proven[0] : null;
        } catch {return null;}
    }
    static bool Mvc5RouteActivation(InvocationExpressionSyntax call) {
        if(Input.sources.Any(s=>System.Text.RegularExpressions.Regex.IsMatch(s.text,@"\busing\s+(?:Controller|AreaRegistration|RouteTable|HttpApplication|RouteCollection|GlobalConfiguration|HttpConfiguration|RouteParameter|UrlParameter)\s*=")))return false;
        var method=call.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
        var type=method?.Parent as TypeDeclarationSyntax;
        bool FrameworkName(TypeSyntax syntax,string name,string ns)=>syntax.ToString()==ns+"."+name || syntax.ToString()==name &&
            syntax.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Name.ToString()==ns&&u.Alias==null);
        if(type==null || type.Modifiers.Any(SyntaxKind.PartialKeyword) || !method.Modifiers.Any(SyntaxKind.StaticKeyword) || method.ParameterList.Parameters.Count!=1 ||
            !FrameworkType(method.ParameterList.Parameters[0].Type,"RouteCollection","System.Web.Routing.RouteCollection") ||
            !FrameworkName(method.ParameterList.Parameters[0].Type,"RouteCollection","System.Web.Routing") ||
            !(call.Parent is ExpressionStatementSyntax statement) || statement.Parent!=method.Body ||
            type.Members.OfType<ConstructorDeclarationSyntax>().Any() ||
            SourceTypes.Any(t=>new[]{"RouteCollection","RouteTable","UrlParameter","HttpApplication","AreaRegistration"}.Contains(t.Identifier.ValueText)) ||
            SourceTypes.SelectMany(t=>t.Members.OfType<MethodDeclarationSyntax>()).Any(m=>new[]{"MapRoute","IgnoreRoute"}.Contains(m.Identifier.ValueText)) ||
            SourceTypes.Count(t=>t.Identifier.ValueText==type.Identifier.ValueText)!=1)return false;
        var receiver=method.ParameterList.Parameters[0].Identifier.ValueText;
        if(method.Body.Statements.Any(s=>!(s is ExpressionStatementSyntax es) || !(es.Expression is InvocationExpressionSyntax c) ||
            !(c.Expression is MemberAccessExpressionSyntax a) || a.Expression.ToString()!=receiver || !new[]{"IgnoreRoute","MapRoute"}.Contains(a.Name.Identifier.ValueText) ||
            a.Name.Identifier.ValueText=="IgnoreRoute" && (c.ArgumentList.Arguments.Count!=1 || Literal(c.ArgumentList.Arguments[0].Expression)!="{resource}.axd/{*pathInfo}")))return false;
        var starts=SourceTypes.SelectMany(t=>t.Members.OfType<MethodDeclarationSyntax>()).Where(m=>m.Identifier.ValueText=="Application_Start").ToArray();
        if(starts.Length!=1)return false;
        var start=starts[0];var application=start.Parent as TypeDeclarationSyntax;
        if(application==null || application.Modifiers.Any(SyntaxKind.PartialKeyword) || application.BaseList?.Types.Count!=1 ||
            !FrameworkName(application.BaseList.Types[0].Type,"HttpApplication","System.Web") ||
            start.ParameterList.Parameters.Count!=0 || start.Body==null || start.Modifiers.Any(SyntaxKind.StaticKeyword) ||
            start.SyntaxTree.GetDiagnostics().Any(d=>d.Severity==DiagnosticSeverity.Error) ||
            new[]{method.SyntaxTree,start.SyntaxTree}.Any(t=>t.GetRoot().DescendantTrivia(descendIntoTrivia:true).Any(tr=>tr.IsKind(SyntaxKind.IfDirectiveTrivia)) || t.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null)))return false;
        var project=ProjectFor(start.SyntaxTree.FilePath);
        if(project==null || ProjectFor(call.SyntaxTree.FilePath)?.path!=project.path)return false;
        var directives=(Input.applicationFiles??Array.Empty<Source>()).Where(s=>s.path==Folder(project.path)+"Global.asax").ToArray();
        var applicationName=string.Join(".",application.Ancestors().OfType<BaseNamespaceDeclarationSyntax>().Reverse().Select(n=>n.Name.ToString()).Concat(new[]{application.Identifier.ValueText}));
        if(directives.Length!=1)return false;
        var inherits=System.Text.RegularExpressions.Regex.Matches(directives[0].text,@"\bInherits\s*=\s*[""']([^""']+)[""']");
        if(inherits.Count!=1 || inherits[0].Groups[1].Value!=applicationName || !directives[0].text.Trim().StartsWith("<%@ Application",System.StringComparison.Ordinal))return false;
        var expected=type.Identifier.ValueText+"."+method.Identifier.ValueText;
        var reserved=new[]{type.Identifier.ValueText,"AreaRegistration","RouteTable","GlobalConfiguration"};
        if(application.Members.OfType<FieldDeclarationSyntax>().Any(f=>f.Declaration.Variables.Any(v=>reserved.Contains(v.Identifier.ValueText))) ||
            application.Members.OfType<PropertyDeclarationSyntax>().Any(p=>reserved.Contains(p.Identifier.ValueText)))return false;
        var setup=start.Body.Statements.OfType<ExpressionStatementSyntax>().Select(s=>s.Expression as InvocationExpressionSyntax).ToArray();
        if(setup.Length!=start.Body.Statements.Count || setup.Any(c=>c==null))return false;
        return setup.Count(c=>c.Expression.ToString()==expected && c.ArgumentList.Arguments.Count==1 &&
            new[]{"RouteTable.Routes","System.Web.Routing.RouteTable.Routes"}.Contains(c.ArgumentList.Arguments[0].Expression.ToString()))==1 &&
            setup.All(c=>c.Expression.ToString()==expected || c.Expression.ToString()=="AreaRegistration.RegisterAllAreas" && c.ArgumentList.Arguments.Count==0 || Mvc5WebApiSetup(c));
    }
}
