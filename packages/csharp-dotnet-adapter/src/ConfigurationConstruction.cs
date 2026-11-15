// Restricted source interpretation: no customer assembly, configuration provider,
// environment variable or application code is executed.
partial class ConfidenceCatalog
{
    static Source ProjectFor(string file) => (Input.projects ?? Array.Empty<Source>())
        .Where(p=>file.StartsWith(Folder(p.path), StringComparison.Ordinal))
        .OrderByDescending(p=>Folder(p.path).Length).FirstOrDefault();

    static bool HostSetting(string file, string key, out string value, bool core=false) {
        value=null;
        try {
            var projects=Input.projects ?? Array.Empty<Source>();
            var configs=Input.configurationSources ?? Array.Empty<Source>();
            var owner=ProjectFor(file); if(owner==null)return false;
            string Normalize(string p)=>Path.GetFullPath(p.Replace('/',Path.DirectorySeparatorChar)).Replace('\\','/');
            bool Reaches(Source project, HashSet<string> seen) {
                if(!seen.Add(project.path))return false;
                if(project.path==owner.path)return true;
                var xml=XDocument.Parse(project.text);
                foreach(var r in xml.Descendants().Where(e=>e.Name.LocalName=="ProjectReference")) {
                    if(r.AncestorsAndSelf().Any(e=>e.Attribute("Condition")!=null))throw new InvalidOperationException();
                    var include=(string)r.Attribute("Include");
                    if(include==null||include.Contains('$'))throw new InvalidOperationException();
                    var matches=projects.Where(p=>Normalize(p.path)==Normalize(Folder(project.path)+include)).ToArray();
                    if(matches.Length!=1)throw new InvalidOperationException();
                    if(Reaches(matches[0],seen))return true;
                }
                return false;
            }
            var hosts=projects.Where(p=>(core ? XDocument.Parse(p.text).Root?.Attribute("Sdk")?.Value=="Microsoft.NET.Sdk.Web" : configs.Any(c=>string.Equals(c.path,Folder(p.path)+"Web.config",StringComparison.OrdinalIgnoreCase))) && Reaches(p,new HashSet<string>())).ToArray();
            if(hosts.Length!=1)return false;
            var host=hosts[0];
            if(core)return CoreSetting(host,key,out value);
            var hostConfig=configs.Single(c=>string.Equals(c.path,Folder(host.path)+"Web.config",StringComparison.OrdinalIgnoreCase));
            var root=XDocument.Parse(hostConfig.text);
            if(root.Root?.Name.LocalName!="configuration")return false;
            var sections=root.Descendants().Where(e=>e.Name.LocalName=="appSettings").ToArray();
            if(sections.Length>1 || sections.Any(e=>e.Parent!=root.Root || e.Attributes().Any()))return false;
            var section=sections.SingleOrDefault();
            if(section!=null && section.Elements().Any(e=>e.Name.LocalName!="add" || e.Attributes().Any(a=>!new[]{"key","value"}.Contains(a.Name.LocalName))))return false;
            var entries=section?.Elements().Where(e=>string.Equals((string)e.Attribute("key"),key,StringComparison.OrdinalIgnoreCase)).ToArray() ?? Array.Empty<XElement>();
            if(entries.Length>1 || entries.Any(e=>e.Attribute("value")==null))return false;
            value=entries.SingleOrDefault()?.Attribute("value")?.Value;
            var selected=value;
            foreach(var config in configs.Where(c=>c.path!=hostConfig.path)) {
                // A library App.config is never an application configuration source.
                // Its key also prevents treating a missing host key as intentional.
                if(config.path.EndsWith(".config",StringComparison.OrdinalIgnoreCase)) {
                    var configProject=ProjectFor(config.path);
                    if(configProject!=null && configProject.path!=host.path && selected!=null)continue;
                    var xml=XDocument.Parse(config.text);
                    var settings=xml.Descendants().Where(e=>e.Name.LocalName=="appSettings").ToArray();
                    if(xml.Descendants().Any(e=>new[]{"configuration","location","appSettings"}.Contains(e.Name.LocalName) && e.Attributes().Any(a=>a.Name.LocalName=="Transform")) ||
                        settings.SelectMany(e=>e.Descendants()).Any(e=>e.Attributes().Any(a=>a.Name.LocalName=="Transform")))return false;
                    if(settings.Any(e=>e.Attributes().Any(a=>new[]{"file","configSource"}.Contains(a.Name.LocalName))))return false;
                    var matching=settings.SelectMany(e=>e.Descendants()).Where(e=>string.Equals((string)e.Attribute("key"),key,StringComparison.OrdinalIgnoreCase)).ToArray();
                    if(matching.Any(e=>e.Name.LocalName!="add" || (string)e.Attribute("value")!=selected) ||
                       settings.Any(e=>e.Elements().Any(c=>c.Name.LocalName=="clear")))return false;
                } else if(config.text.IndexOf(key,StringComparison.OrdinalIgnoreCase)>=0 &&
                    System.Text.RegularExpressions.Regex.IsMatch(config.text+config.path,@"(?i)environment|azure|appsetting|parameters|web\.config"))return false;
            }
            // Runtime replacement or mutation invalidates a static configuration claim.
            if(Input.sources.Any(s=>System.Text.RegularExpressions.Regex.IsMatch(s.text,
                @"\b(?:GetEnvironmentVariable|ExpandEnvironmentVariables|OpenExeConfiguration|OpenWebConfiguration|RefreshSection|SetEnvironmentVariable)\s*\(|AppSettings\s*\[[^\]]+\]\s*=|AppSettings\s*\.\s*(?:Set|Add|Remove|Clear)\s*\(|\bAppSettings\b(?!\s*(?:\[|\.\s*Get\s*\())")))return false;
            return true;
        } catch { value=null;return false; }
    }

    static bool CoreSetting(Source host, string key, out string value) {
        value=null;
        try {
            if((Input.configurationSources??Array.Empty<Source>()).Any(c=>ProjectFor(c.path)==null &&
                (c.text.IndexOf(key,StringComparison.OrdinalIgnoreCase)>=0 || c.text.IndexOf(key.Replace(":","__"),StringComparison.OrdinalIgnoreCase)>=0)))return false;
            var configs=(Input.configurationSources??Array.Empty<Source>()).Where(c=>ProjectFor(c.path)?.path==host.path).ToArray();
            var source=Input.sources.Where(s=>ProjectFor(s.path)?.path==host.path).ToArray();
            // Only the default host configuration pipeline is modeled.
            var builders=source.SelectMany(s=>CSharpSyntaxTree.ParseText(s.text).GetRoot().DescendantNodes().OfType<VariableDeclaratorSyntax>()).Where(v=>
                v.Initializer?.Value is InvocationExpressionSyntax call && call.Expression.ToString()=="WebApplication.CreateBuilder" &&
                call.ArgumentList.Arguments.Count==1 && call.ArgumentList.Arguments[0].Expression.ToString()=="args").ToArray();
            if(builders.Length!=1 || SourceTypes.Any(t=>new[]{"WebApplication","IConfiguration","IOptions"}.Contains(t.Identifier.ValueText)))return false;
            if(source.Any(s=>CSharpSyntaxTree.ParseText(s.text).GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null)))return false;
            if(Input.sources.Any(s=>System.Text.RegularExpressions.Regex.IsMatch(s.text,
                @"\b(?:GetEnvironmentVariable|SetEnvironmentVariable|ConfigureAppConfiguration|ConfigureHostConfiguration|UseServiceProviderFactory|BuildServiceProvider|AddJsonFile|AddXmlFile|AddIniFile|AddUserSecrets|AddConfiguration|AddEnvironmentVariables|AddCommandLine|AddInMemoryCollection|AddAzureKeyVault|PostConfigure|ConfigureAll|BindConfiguration|Reload)\s*(?:<[^>]+>)?\s*\(|(?:AddSingleton|AddScoped|AddTransient)\s*<\s*(?:[\w]+\.)*(?:IConfiguration|IOptions)\b|typeof\s*\(\s*(?:[\w]+\.)*(?:IConfiguration|IOptions)\b|\b(?:IConfigureOptions|IPostConfigureOptions|IOptionsFactory|IOptionsMonitorCache|IValidateOptions|IServiceProviderFactory)\b|Sources\s*\.\s*(?:Add|Clear|Remove)\s*\(")))return false;
            foreach(var input in Input.sources) {
                var syntax=CSharpSyntaxTree.ParseText(input.text).GetRoot();
                if(syntax.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left is ElementAccessExpressionSyntax || a.Left is MemberAccessExpressionSyntax member && member.Name.Identifier.ValueText=="Value"))return false;
                if(syntax.DescendantNodes().OfType<MemberAccessExpressionSyntax>().Any(a=>a.Name.Identifier.ValueText=="Configuration" &&
                    !(a.Parent is MemberAccessExpressionSyntax next && next.Name.Identifier.ValueText=="GetSection") && !(a.Parent is ElementAccessExpressionSyntax)))return false;
            }
            Newtonsoft.Json.Linq.JObject Parse(string text) => Newtonsoft.Json.Linq.JObject.Parse(text,new Newtonsoft.Json.Linq.JsonLoadSettings { DuplicatePropertyNameHandling=Newtonsoft.Json.Linq.DuplicatePropertyNameHandling.Error });
            string Lookup(Newtonsoft.Json.Linq.JObject root) {
                var flattened=new Dictionary<string,Newtonsoft.Json.Linq.JToken>(StringComparer.OrdinalIgnoreCase);
                void Flatten(Newtonsoft.Json.Linq.JToken token,string prefix) {
                    if(token is Newtonsoft.Json.Linq.JObject obj) {foreach(var p in obj.Properties())Flatten(p.Value,prefix.Length==0?p.Name:prefix+":"+p.Name);}
                    else if(token is Newtonsoft.Json.Linq.JArray array) {for(int i=0;i<array.Count;i++)Flatten(array[i],prefix+":"+i);}
                    else {if(flattened.ContainsKey(prefix))throw new InvalidOperationException();flattened.Add(prefix,token);}
                }
                Flatten(root,"");
                if(!flattened.TryGetValue(key,out var current))return null;
                if(current.Type!=Newtonsoft.Json.Linq.JTokenType.String)throw new InvalidOperationException();
                return (string)current;
            }
            var bases=configs.Where(c=>c.path==Folder(host.path)+"appsettings.json").ToArray();
            if(bases.Length>1)return false;
            value=bases.Length==0?null:Lookup(Parse(bases[0].text));
            foreach(var config in configs.Where(c=>!bases.Contains(c))) {
                if(System.Text.RegularExpressions.Regex.IsMatch(config.path,@"(?:^|/)appsettings\.[^/]+\.json$")) {
                    var other=Lookup(Parse(config.text));if(other!=null&&other!=value)return false;
                } else if(config.path.EndsWith("launchSettings.json",StringComparison.OrdinalIgnoreCase)) {
                    var launch=Parse(config.text);
                    if(launch.Descendants().OfType<Newtonsoft.Json.Linq.JProperty>().Any(p=>p.Name=="commandLineArgs" && p.Value.ToString().Length>0))return false;
                    foreach(var property in launch.Descendants().OfType<Newtonsoft.Json.Linq.JProperty>().Where(p=>
                        p.Ancestors().OfType<Newtonsoft.Json.Linq.JProperty>().Any(a=>a.Name=="environmentVariables") &&
                        new[]{p.Name,System.Text.RegularExpressions.Regex.Replace(p.Name,@"^(?:ASPNETCORE_|DOTNET_)","",System.Text.RegularExpressions.RegexOptions.IgnoreCase)}.Any(n=>string.Equals(n.Replace("__",":"),key,StringComparison.OrdinalIgnoreCase))))
                        if(property.Value.Type!=Newtonsoft.Json.Linq.JTokenType.String || (string)property.Value!=value)return false;
                } else if(config.text.IndexOf(key.Replace(":","__"),StringComparison.OrdinalIgnoreCase)>=0 || config.text.IndexOf(key,StringComparison.OrdinalIgnoreCase)>=0)return false;
            }
            return true;
        } catch {value=null;return false;}
    }

    static bool ConfigurationParameter(MethodDeclarationSyntax method, InvocationExpressionSyntax invocation, string receiver, string kind) {
        if(method.ParameterList.Parameters.Count!=1 || invocation.ArgumentList.Arguments.Count!=1)return false;
        var parameter=method.ParameterList.Parameters[0];
        bool Framework(ParameterSyntax p) {
            var text=Identity(p.Type);
            var ns=kind=="IConfiguration"?"Microsoft.Extensions.Configuration":"Microsoft.Extensions.Options";
            return (text==kind || text.StartsWith(kind+"<") || text==ns+"."+kind || text.StartsWith(ns+"."+kind+"<")) &&
                (text.StartsWith(ns+".") || p.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Name.ToString()==ns&&u.Alias==null));
        }
        if(parameter.Identifier.ValueText!=receiver || !Framework(parameter) || parameter.Modifiers.Count!=0 || parameter.AttributeLists.Count!=0)return false;
        var argument=invocation.ArgumentList.Arguments[0];
        if(argument.NameColon!=null || !(argument.Expression is IdentifierNameSyntax name))return false;
        var ctor=invocation.Ancestors().OfType<ConstructorDeclarationSyntax>().FirstOrDefault();
        var owner=ctor?.Parent as TypeDeclarationSyntax;
        var input=ctor?.ParameterList.Parameters.SingleOrDefault(p=>p.Identifier.ValueText==name.Identifier.ValueText);
        return input!=null&&Framework(input)&&Identity(input.Type)==Identity(parameter.Type)&&input.AttributeLists.Count==0&&input.Modifiers.Count==0&&input.Default==null&&
            ctor.Modifiers.Any(SyntaxKind.PublicKeyword)&&owner.Members.OfType<ConstructorDeclarationSyntax>().Count()==1&&
            !ctor.DescendantNodes().OfType<AssignmentExpressionSyntax>().Any(a=>a.Left.ToString()==name.Identifier.ValueText)&&
            !ctor.DescendantNodes().OfType<ArgumentSyntax>().Any(a=>a.RefOrOutKeyword.RawKind!=0)&&
            !Input.sources.Any(s=>CSharpSyntaxTree.ParseText(s.text).GetRoot().DescendantNodes().Any(n=>
                n is ObjectCreationExpressionSyntax creation && creation.Type.ToString().Split('.').Last()==owner.Identifier.ValueText || n is ImplicitObjectCreationExpressionSyntax));
    }

    static ObjectCreationExpressionSyntax ConfigurationCreation(MethodDeclarationSyntax method, InvocationExpressionSyntax invocation) {
        if(Input.sources.Any(s=>System.Text.RegularExpressions.Regex.IsMatch(s.text,@"\busing\s+(?:ConfigurationManager|IConfiguration|IOptions|String|StringComparison)\s*=")))return null;
        var body=method.Body;
        if(body==null || body.Statements.Count<2 || !(body.Statements[0] is LocalDeclarationStatementSyntax local) ||
            local.Declaration.Variables.Count!=1 || local.UsingKeyword.RawKind!=0)return null;
        var variable=local.Declaration.Variables[0];
        ExpressionSyntax read=variable.Initializer?.Value;
        string fallback=null;
        if(read is BinaryExpressionSyntax coalesce && coalesce.IsKind(SyntaxKind.CoalesceExpression)) {
            fallback=Literal(coalesce.Right);if(fallback==null)return null;read=coalesce.Left;
        }
        string key=null;ExpressionSyntax manager=null;bool core=false;
        if(read is ElementAccessExpressionSyntax coreIndex && coreIndex.Expression is IdentifierNameSyntax config && coreIndex.ArgumentList.Arguments.Count==1 && ConfigurationParameter(method,invocation,config.Identifier.ValueText,"IConfiguration")) {
            key=Literal(coreIndex.ArgumentList.Arguments[0].Expression);core=true;
        } else if(read is InvocationExpressionSyntax coreGet && coreGet.Expression is MemberAccessExpressionSyntax coreAccess &&
            coreAccess.Expression is IdentifierNameSyntax configuration && ConfigurationParameter(method,invocation,configuration.Identifier.ValueText,"IConfiguration")) {
            var getter=coreAccess.Name.Identifier.ValueText;
            if(getter=="GetValue" && coreAccess.Name is GenericNameSyntax generic && generic.TypeArgumentList.Arguments.Count==1 && generic.TypeArgumentList.Arguments[0].ToString()=="string" && coreGet.ArgumentList.Arguments.Count==1)key=Literal(coreGet.ArgumentList.Arguments[0].Expression);
            core=true;
        } else if(read is MemberAccessExpressionSyntax sectionValue && sectionValue.Name.Identifier.ValueText=="Value" && sectionValue.Expression is InvocationExpressionSyntax sectionCall &&
            sectionCall.Expression is MemberAccessExpressionSyntax sectionAccess && sectionAccess.Name.Identifier.ValueText=="GetSection" && sectionAccess.Expression is IdentifierNameSyntax sectionConfig &&
            ConfigurationParameter(method,invocation,sectionConfig.Identifier.ValueText,"IConfiguration") && sectionCall.ArgumentList.Arguments.Count==1) {
            key=Literal(sectionCall.ArgumentList.Arguments[0].Expression);core=true;
        } else if(read is MemberAccessExpressionSyntax optionProperty && optionProperty.Expression is MemberAccessExpressionSyntax optionValue && optionValue.Name.Identifier.ValueText=="Value" &&
            optionValue.Expression is IdentifierNameSyntax options && ConfigurationParameter(method,invocation,options.Identifier.ValueText,"IOptions")) {
            var optionType=method.ParameterList.Parameters[0].Type.DescendantNodesAndSelf().OfType<GenericNameSyntax>().SingleOrDefault();
            if(optionType==null||optionType.TypeArgumentList.Arguments.Count!=1)return null;
            var typeName=Identity(optionType.TypeArgumentList.Arguments[0]);
            var registrations=Input.sources.SelectMany(s=>CSharpSyntaxTree.ParseText(s.text).GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>()).Where(c=>
                c.Expression is MemberAccessExpressionSyntax a && a.Name is GenericNameSyntax g && g.Identifier.ValueText=="Configure" && g.TypeArgumentList.Arguments.Count==1 && Identity(g.TypeArgumentList.Arguments[0])==typeName).ToArray();
            if(registrations.Length!=1 || registrations[0].ArgumentList.Arguments.Count!=1 ||
                !(registrations[0].Expression is MemberAccessExpressionSyntax registration) || !(registration.Expression is MemberAccessExpressionSyntax services) || services.Name.Identifier.ValueText!="Services" ||
                !(registrations[0].ArgumentList.Arguments[0].Expression is InvocationExpressionSyntax binding) || !(binding.Expression is MemberAccessExpressionSyntax section) || section.Name.Identifier.ValueText!="GetSection" ||
                section.Expression.ToString()!=services.Expression.ToString()+".Configuration" || binding.ArgumentList.Arguments.Count!=1 || Literal(binding.ArgumentList.Arguments[0].Expression)==null ||
                SourceTypes.Any(t=>t.Members.OfType<MethodDeclarationSyntax>().Any(m=>m.Identifier.ValueText=="Configure")) ||
                Input.sources.Any(s=>System.Text.RegularExpressions.Regex.IsMatch(s.text,@"\b(?:ConfigureOptions|AddOptions|PostConfigure|ConfigureAll)\s*(?:<[^>]+>)?\s*\(")))return null;
            // Custom option getters/setters can transform a bound value.
            var optionDeclarations=SourceTypes.Where(t=>t.Identifier.ValueText==typeName).ToArray();
            if(optionDeclarations.Length!=1 || optionDeclarations[0].BaseList!=null || optionDeclarations[0].Modifiers.Any(SyntaxKind.PartialKeyword) || optionDeclarations[0].AttributeLists.Count!=0 ||
                optionDeclarations[0].Members.Any(m=>!(m is PropertyDeclarationSyntax)))return null;
            if(optionDeclarations[0].Members.OfType<PropertyDeclarationSyntax>().Any(p=>p.Type.ToString()!="string" || !p.Modifiers.Any(SyntaxKind.PublicKeyword) ||
                p.Modifiers.Any(SyntaxKind.StaticKeyword) || p.AttributeLists.Count!=0 || p.Initializer!=null || p.ExpressionBody!=null ||
                p.AccessorList?.Accessors.Count!=2 || p.AccessorList.Accessors.Any(a=>a.Body!=null||a.ExpressionBody!=null||a.Modifiers.Count!=0||!new[]{"get","set"}.Contains(a.Keyword.ValueText))))return null;
            var property=optionDeclarations[0].Members.OfType<PropertyDeclarationSyntax>().SingleOrDefault(p=>p.Identifier.ValueText==optionProperty.Name.Identifier.ValueText);
            if(property==null || property.Type.ToString()!="string" || property.AttributeLists.Count!=0 || property.Initializer!=null || property.ExpressionBody!=null ||
                property.AccessorList?.Accessors.Count!=2 || property.AccessorList.Accessors.Any(a=>a.Body!=null||a.ExpressionBody!=null||a.Modifiers.Count!=0||!new[]{"get","set"}.Contains(a.Keyword.ValueText)))return null;
            key=Literal(binding.ArgumentList.Arguments[0].Expression)+":"+optionProperty.Name.Identifier.ValueText;core=true;
        }
        if(read is ElementAccessExpressionSyntax index && index.ArgumentList.Arguments.Count==1 &&
            index.Expression is MemberAccessExpressionSyntax settings && settings.Name.Identifier.ValueText=="AppSettings") {
            key=Literal(index.ArgumentList.Arguments[0].Expression);manager=settings.Expression;
        } else if(read is InvocationExpressionSyntax get && get.ArgumentList.Arguments.Count==1 &&
            get.Expression is MemberAccessExpressionSyntax access && access.Name.Identifier.ValueText=="Get" &&
            access.Expression is MemberAccessExpressionSyntax app && app.Name.Identifier.ValueText=="AppSettings") {
            key=Literal(get.ArgumentList.Arguments[0].Expression);manager=app.Expression;
        }
        if(key==null || !core && (manager==null || !new[]{"ConfigurationManager","System.Configuration.ConfigurationManager"}.Contains(manager.ToString()) ||
            SourceTypes.Any(t=>new[]{"ConfigurationManager","String","StringComparison"}.Contains(t.Identifier.ValueText)) ||
            method.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null) ||
            manager.ToString()=="ConfigurationManager" && !method.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Name.ToString()=="System.Configuration" && u.Alias==null) ||
            method.ParameterList.Parameters.Any(p=>p.Identifier.ValueText=="ConfigurationManager") ||
            method.Ancestors().OfType<TypeDeclarationSyntax>().Any(t=>t.Members.OfType<FieldDeclarationSyntax>().Any(f=>f.Declaration.Variables.Any(v=>v.Identifier.ValueText=="ConfigurationManager")) || t.Members.OfType<PropertyDeclarationSyntax>().Any(p=>p.Identifier.ValueText=="ConfigurationManager"))))return null;
        if(core && (SourceTypes.Any(t=>new[]{"String","StringComparison"}.Contains(t.Identifier.ValueText)) || method.SyntaxTree.GetRoot().DescendantNodes().OfType<UsingDirectiveSyntax>().Any(u=>u.Alias!=null)))return null;
        if(!HostSetting(invocation.SyntaxTree.FilePath,key,out var configured,core))return null;
        var value=configured??fallback;
        if(value==null)return null;
        string name=variable.Identifier.ValueText;
        bool? Condition(ExpressionSyntax expression) {
            if(expression is ParenthesizedExpressionSyntax par)return Condition(par.Expression);
            if(expression is BinaryExpressionSyntax equal && (equal.IsKind(SyntaxKind.EqualsExpression)||equal.IsKind(SyntaxKind.NotEqualsExpression))) {
                var other=equal.Left.ToString()==name ? Literal(equal.Right) : equal.Right.ToString()==name ? Literal(equal.Left) : null;
                return other==null ? (bool?)null : equal.IsKind(SyntaxKind.EqualsExpression) ? value==other : value!=other;
            }
            if(expression is InvocationExpressionSyntax eq && eq.Expression is MemberAccessExpressionSyntax a && a.Name.Identifier.ValueText=="Equals") {
                var args=eq.ArgumentList.Arguments.Select(x=>x.Expression).ToArray();
                string other=null;ExpressionSyntax comparison=null;
                if(a.Expression.ToString()==name && args.Length>=1 && args.Length<=2){other=Literal(args[0]);comparison=args.Length==2?args[1]:null;}
                else if(new[]{"string","String","System.String"}.Contains(a.Expression.ToString()) && args.Length>=2 && args.Length<=3) {
                    other=args[0].ToString()==name?Literal(args[1]):args[1].ToString()==name?Literal(args[0]):null;comparison=args.Length==3?args[2]:null;
                }
                if(other==null)return null;
                if(comparison==null)return value==other;
                var c=comparison.ToString();
                if(c=="StringComparison.Ordinal"||c=="System.StringComparison.Ordinal")return value==other;
                if(c=="StringComparison.OrdinalIgnoreCase"||c=="System.StringComparison.OrdinalIgnoreCase")return string.Equals(value,other,StringComparison.OrdinalIgnoreCase);
            }
            return null;
        }
        bool Valid(StatementSyntax statement) {
            if(statement is ReturnStatementSyntax ret)return ret.Expression is ObjectCreationExpressionSyntax creation && creation.Initializer==null;
            if(statement is BlockSyntax block)return block.Statements.Count==1 && Valid(block.Statements[0]);
            if(statement is IfStatementSyntax branch)return Condition(branch.Condition)!=null && Valid(branch.Statement) && (branch.Else==null||Valid(branch.Else.Statement));
            if(statement is SwitchStatementSyntax sw)return sw.Expression.ToString()==name && sw.Sections.All(s=>s.Labels.Count==1 &&
                (s.Labels[0] is DefaultSwitchLabelSyntax || s.Labels[0] is CaseSwitchLabelSyntax label && Literal(label.Value)!=null) && s.Statements.Count==1 && Valid(s.Statements[0])) &&
                sw.Sections.SelectMany(s=>s.Labels).OfType<CaseSwitchLabelSyntax>().Select(l=>Literal(l.Value)).Distinct().Count()==sw.Sections.SelectMany(s=>s.Labels).OfType<CaseSwitchLabelSyntax>().Count();
            return false;
        }
        if(!body.Statements.Skip(1).All(Valid))return null;
        ObjectCreationExpressionSyntax Evaluate(StatementSyntax statement) {
            if(statement is ReturnStatementSyntax ret)return ret.Expression as ObjectCreationExpressionSyntax;
            if(statement is BlockSyntax block)return Evaluate(block.Statements[0]);
            if(statement is IfStatementSyntax branch)return Condition(branch.Condition)==true?Evaluate(branch.Statement):branch.Else==null?null:Evaluate(branch.Else.Statement);
            if(statement is SwitchStatementSyntax sw) {
                var selected=sw.Sections.FirstOrDefault(s=>s.Labels.OfType<CaseSwitchLabelSyntax>().Any(l=>Literal(l.Value)==value)) ?? sw.Sections.FirstOrDefault(s=>s.Labels.Any(l=>l is DefaultSwitchLabelSyntax));
                return selected==null?null:Evaluate(selected.Statements[0]);
            }
            return null;
        }
        foreach(var statement in body.Statements.Skip(1)){var result=Evaluate(statement);if(result!=null)return result;}
        return null;
    }
}
