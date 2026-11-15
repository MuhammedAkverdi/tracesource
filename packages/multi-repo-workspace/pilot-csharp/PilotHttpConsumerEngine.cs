using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Trace.Pilot.CSharp
{
    class Program
    {
        static string s_roslynDir;
        static string s_facadeDir;

        static Program()
        {
            s_roslynDir = Environment.GetEnvironmentVariable("ROSLYN_DIR") 
                ?? @"C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\Roslyn";
            s_facadeDir = Environment.GetEnvironmentVariable("FACADE_DIR")
                ?? @"C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\TestWindow\VsTest\TestHostNetFramework";

            AppDomain.CurrentDomain.AssemblyResolve += (sender, args) =>
            {
                try
                {
                    string name = new AssemblyName(args.Name).Name + ".dll";
                    string p1 = Path.Combine(s_roslynDir, name);
                    if (File.Exists(p1)) return Assembly.LoadFrom(p1);
                    string p2 = Path.Combine(s_facadeDir, name);
                    if (File.Exists(p2)) return Assembly.LoadFrom(p2);
                }
                catch { }
                return null;
            };
        }

        static int Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);

            string line;
            while ((line = Console.ReadLine()) != null)
            {
                line = line.Trim();
                if (string.IsNullOrEmpty(line)) continue;

                JObject request;
                try
                {
                    request = JObject.Parse(line);
                }
                catch (Exception ex)
                {
                    var errObj = new JObject
                    {
                        ["id"] = 0,
                        ["status"] = "error",
                        ["error"] = "Invalid JSON: " + ex.Message
                    };
                    Console.WriteLine(errObj.ToString(Formatting.None));
                    continue;
                }

                long id = (long)(request["id"] ?? 0);
                string action = (string)request["action"];
                var response = new JObject { ["id"] = id };

                try
                {
                    if (action == "analyze_pilot_evidence")
                    {
                        var filesToken = (JArray)request["files"];
                        var result = AnalyzePilotEvidence(filesToken);
                        response["status"] = "ok";
                        response["result"] = result;
                    }
                    else if (action == "verify_pilot_evidence")
                    {
                        var claim = (JObject)request["claim"];
                        var filesToken = (JArray)request["files"];
                        var result = VerifyPilotEvidence(claim, filesToken);
                        response["status"] = "ok";
                        response["result"] = result;
                    }
                    else
                    {
                        response["status"] = "error";
                        response["error"] = "Unknown action: " + action;
                    }
                }
                catch (Exception ex)
                {
                    response["status"] = "error";
                    response["error"] = ex.Message;
                }

                Console.WriteLine(response.ToString(Formatting.None));
            }

            return 0;
        }

        static string PublicKeyToken(IAssemblySymbol assembly)
        {
            if (assembly == null) return "";
            var pkt = assembly.Identity.PublicKeyToken;
            if (pkt.IsDefaultOrEmpty) return "";
            return BitConverter.ToString(pkt.ToArray()).Replace("-", "").ToLowerInvariant();
        }

        static bool IsTrustedHttpClientType(INamedTypeSymbol symbol)
        {
            return symbol != null && symbol.Name == "HttpClient" &&
                symbol.ContainingNamespace?.ToDisplayString() == "System.Net.Http" &&
                symbol.DeclaringSyntaxReferences.Length == 0 &&
                !symbol.Locations.Any(location => location.IsInSource) &&
                symbol.ContainingAssembly?.Identity.Name == "System.Net.Http" &&
                PublicKeyToken(symbol.ContainingAssembly) == "b03f5f7f11d50a3a";
        }

        static bool IsTrustedTableAttribute(INamedTypeSymbol symbol)
        {
            return symbol != null && symbol.Name == "TableAttribute" &&
                symbol.ContainingNamespace?.ToDisplayString() == "System.ComponentModel.DataAnnotations.Schema" &&
                symbol.DeclaringSyntaxReferences.Length == 0 &&
                !symbol.Locations.Any(location => location.IsInSource) &&
                // Same genuine .NET reference-pack identity as TraceCSharpEngine; the
                // .NET Framework GAC assembly is not part of the coherent universe.
                symbol.ContainingAssembly?.Identity.Name == "System.ComponentModel.Annotations" &&
                PublicKeyToken(symbol.ContainingAssembly) == "b03f5f7f11d50a3a";
        }

        static bool IsCanonicalPilotPath(string value)
        {
            if (string.IsNullOrEmpty(value) || !value.StartsWith("/") || value.StartsWith("//")) return false;
            if (value.Contains("?") || value.Contains("#") || value.Contains("\\")) return false;
            if (value.Length > 1 && value.EndsWith("/")) return false;
            return !value.Contains("//");
        }

        static string ExtractLiteralUriString(ExpressionSyntax expr, SemanticModel model)
        {
            if (expr == null) return null;
            if (expr is ObjectCreationExpressionSyntax creation)
            {
                var typeInfo = model.GetTypeInfo(creation);
                bool isUri = (typeInfo.Type != null && typeInfo.Type.Name == "Uri" &&
                    typeInfo.Type.ContainingNamespace?.ToDisplayString() == "System") ||
                    (creation.Type != null && creation.Type.ToString().EndsWith("Uri"));
                if (isUri && creation.ArgumentList != null && creation.ArgumentList.Arguments.Count >= 1)
                {
                    var firstArg = creation.ArgumentList.Arguments[0].Expression as LiteralExpressionSyntax;
                    if (firstArg != null && firstArg.IsKind(SyntaxKind.StringLiteralExpression))
                    {
                        string text = firstArg.Token.ValueText;
                        if (Uri.TryCreate(text, UriKind.Absolute, out Uri parsed) &&
                            (parsed.Scheme == "http" || parsed.Scheme == "https"))
                        {
                            return parsed.GetLeftPart(UriPartial.Authority);
                        }
                    }
                }
            }
            return null;
        }

        static string FindProvenBaseAddress(ISymbol clientSymbol, SemanticModel model, SyntaxTree tree)
        {
            if (clientSymbol == null) return null;
            var root = tree.GetRoot();
            var provenAddresses = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            // 1. Look for assignments: receiver.BaseAddress = new Uri("...")
            foreach (var assignment in root.DescendantNodes().OfType<AssignmentExpressionSyntax>())
            {
                if (assignment.Left is MemberAccessExpressionSyntax leftAccess &&
                    leftAccess.Name.Identifier.Text == "BaseAddress")
                {
                    var leftReceiver = model.GetSymbolInfo(leftAccess.Expression).Symbol;
                    if (leftReceiver != null && (leftReceiver.Equals(clientSymbol) ||
                        (leftReceiver.Name == clientSymbol.Name && leftReceiver.Kind == clientSymbol.Kind)))
                    {
                        string addr = ExtractLiteralUriString(assignment.Right, model);
                        if (addr != null) provenAddresses.Add(addr);
                        else return null;
                    }
                }
            }

            // 2. Look for object creation with initializer: new HttpClient { BaseAddress = new Uri("...") }
            foreach (var creation in root.DescendantNodes().OfType<ObjectCreationExpressionSyntax>())
            {
                if (creation.Initializer != null)
                {
                    foreach (var initExpr in creation.Initializer.Expressions.OfType<AssignmentExpressionSyntax>())
                    {
                        if (initExpr.Left is IdentifierNameSyntax id && id.Identifier.Text == "BaseAddress")
                        {
                            var parentAssign = creation.Parent as AssignmentExpressionSyntax;
                            var parentEquals = creation.Parent as EqualsValueClauseSyntax;
                            ISymbol targetSymbol = null;
                            if (parentAssign != null) targetSymbol = model.GetSymbolInfo(parentAssign.Left).Symbol;
                            else if (parentEquals != null && parentEquals.Parent is VariableDeclaratorSyntax varDecl)
                                targetSymbol = model.GetDeclaredSymbol(varDecl);

                            if (targetSymbol != null && (targetSymbol.Equals(clientSymbol) ||
                                (targetSymbol.Name == clientSymbol.Name && targetSymbol.Kind == clientSymbol.Kind)))
                            {
                                string addr = ExtractLiteralUriString(initExpr.Right, model);
                                if (addr != null) provenAddresses.Add(addr);
                                else return null;
                            }
                        }
                    }
                }
            }

            if (provenAddresses.Count == 1)
            {
                return provenAddresses.First();
            }
            return null;
        }

        static string SanitizeKey(string key)
        {
            var sb = new StringBuilder();
            foreach (char c in key)
            {
                if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                    c == '.' || c == '_' || c == ':' || c == '/' || c == '#' || c == '-')
                {
                    sb.Append(c);
                }
                else
                {
                    sb.Append('_');
                    sb.Append(((int)c).ToString("x2"));
                    sb.Append('_');
                }
            }
            return sb.ToString();
        }

        static string NormalizeRelativePath(string raw)
        {
            if (string.IsNullOrEmpty(raw)) return "";
            string p = raw.Replace('\\', '/').Trim();
            while (p.StartsWith("/")) p = p.Substring(1);
            return p;
        }

        const string ReferenceSetUnavailable = "ERR_CSHARP_REFERENCE_SET_UNAVAILABLE";
        static List<MetadataReference> s_references;
        static string s_referenceSetFailure;

        static CSharpCompilation BuildCompilation(IEnumerable<SyntaxTree> trees)
        {
            return CSharpCompilation.Create(
                "TracePilotAnalysis",
                trees,
                CoherentReferences(),
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary)
            );
        }

        // BANK HOTFIX-012: one coherent compile-time universe, built once per process:
        // the whole .NET reference pack selected by the toolchain (ref/<tfm>). The
        // runtime System.Private.CoreLib and .NET Framework GAC assemblies are never
        // referenced; anything incoherent fails every semantic request closed.
        static List<MetadataReference> CoherentReferences()
        {
            if (s_references == null && s_referenceSetFailure == null)
            {
                s_referenceSetFailure = BuildReferences(out s_references);
            }
            if (s_referenceSetFailure != null)
                throw new InvalidOperationException(ReferenceSetUnavailable + ": " + s_referenceSetFailure);
            return s_references;
        }

        static string BuildReferences(out List<MetadataReference> references)
        {
            references = null;
            string facadeDir = Environment.GetEnvironmentVariable("TRACE_FACADE_DIR")
                ?? Environment.GetEnvironmentVariable("FACADE_DIR");
            if (string.IsNullOrEmpty(facadeDir) || !File.Exists(Path.Combine(facadeDir, "System.Runtime.dll")))
                return "NETCORE_REFERENCE_PACK_MISSING";
            var candidate = new List<MetadataReference>();
            foreach (var path in Directory.GetFiles(facadeDir, "*.dll").Select(Path.GetFullPath)
                .OrderBy(p => Path.GetFileName(p), StringComparer.Ordinal))
            {
                try { candidate.Add(MetadataReference.CreateFromFile(path)); }
                catch { return "REFERENCE_ASSEMBLY_UNREADABLE"; }
            }
            var probe = CSharpCompilation.Create("TracePilotReferenceProbe", null, candidate,
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            var errors = probe.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error)
                .Select(d => d.Id).Distinct().OrderBy(id => id, StringComparer.Ordinal).ToList();
            if (errors.Count > 0) return "REFERENCE_DIAGNOSTICS_" + string.Join("_", errors);
            var assemblies = candidate.Select(reference => probe.GetAssemblyOrModuleSymbol(reference) as IAssemblySymbol).ToList();
            if (assemblies.Any(assembly => assembly == null)) return "REFERENCE_ASSEMBLY_UNREADABLE";
            if (assemblies.Any(assembly => assembly.Identity.Name == "System.Private.CoreLib")) return "RUNTIME_CORELIB_REFERENCED";
            if (assemblies.GroupBy(assembly => assembly.Identity.Name, StringComparer.OrdinalIgnoreCase).Any(group => group.Count() > 1))
                return "DUPLICATE_ASSEMBLY_IDENTITY";
            var objectType = probe.GetSpecialType(SpecialType.System_Object);
            if (objectType == null || objectType.TypeKind == TypeKind.Error) return "CORLIB_UNRESOLVED";
            if (objectType.ContainingAssembly.Identity.Name != "System.Runtime" || !objectType.ContainingAssembly.GetAttributes().Any(attribute =>
                attribute.AttributeClass?.ToDisplayString() == "System.Runtime.CompilerServices.ReferenceAssemblyAttribute"))
                return "CORLIB_NOT_REFERENCE_ASSEMBLY";
            references = candidate;
            return null;
        }

        static JObject Reject()
        {
            return new JObject
            {
                ["verified"] = false,
                ["reason"] = "ERR_SEMANTIC_REJECTED",
                ["state"] = "TRACE_STOPPED"
            };
        }

        static JObject AnalyzePilotEvidence(JArray filesToken)
        {
            var parsedFiles = new List<(string path, string content, SyntaxTree tree)>();
            foreach (JObject fileObj in filesToken)
            {
                string path = NormalizeRelativePath((string)fileObj["path"]);
                string content = (string)fileObj["content"] ?? "";
                parsedFiles.Add((path, content, CSharpSyntaxTree.ParseText(content, path: path)));
            }
            var comp = BuildCompilation(parsedFiles.Select(file => file.tree));
            var evidence = new JArray();

            foreach (var fileInfo in parsedFiles.OrderBy(file => file.path, StringComparer.Ordinal))
            {
                var root = fileInfo.tree.GetRoot();
                var model = comp.GetSemanticModel(fileInfo.tree);

                foreach (var method in root.DescendantNodes().OfType<MethodDeclarationSyntax>())
                {
                    var caller = model.GetDeclaredSymbol(method);
                    if (caller == null) continue;
                    string paramTypes = string.Join(",", caller.Parameters.Select(p => p.Type.ToDisplayString()));
                    string callerIdentity = caller.ContainingType.ToDisplayString() + "." + caller.Name + "(" + paramTypes + ")";
                    var callerSpan = method.Identifier.GetLocation().GetLineSpan();

                    foreach (var invocation in method.DescendantNodes().OfType<InvocationExpressionSyntax>())
                    {
                        var symbolInfo = model.GetSymbolInfo(invocation);
                        var target = symbolInfo.Symbol as IMethodSymbol;
                        if (target == null || symbolInfo.CandidateReason != CandidateReason.None ||
                            !IsTrustedHttpClientType(target.ContainingType)) continue;

                        var methodMap = new Dictionary<string, string>(StringComparer.Ordinal)
                        {
                            { "GetAsync", "GET" }, { "PostAsync", "POST" },
                            { "PutAsync", "PUT" }, { "DeleteAsync", "DELETE" }
                        };
                        if (!methodMap.ContainsKey(target.Name) || invocation.ArgumentList.Arguments.Count < 1) continue;
                        var literal = invocation.ArgumentList.Arguments[0].Expression as LiteralExpressionSyntax;
                        if (literal == null || !literal.IsKind(SyntaxKind.StringLiteralExpression)) continue;
                        string rawUri = literal.Token.ValueText;
                        string baseAddress = null;
                        string path = null;
                        string serviceAuthority = "UNPROVEN";

                        if (Uri.TryCreate(rawUri, UriKind.Absolute, out Uri parsedAbsoluteUri) &&
                            (parsedAbsoluteUri.Scheme == "http" || parsedAbsoluteUri.Scheme == "https"))
                        {
                            baseAddress = parsedAbsoluteUri.GetLeftPart(UriPartial.Authority);
                            path = parsedAbsoluteUri.AbsolutePath;
                            if (IsCanonicalPilotPath(path))
                            {
                                serviceAuthority = "PROVEN";
                            }
                            else
                            {
                                continue;
                            }
                        }
                        else if (IsCanonicalPilotPath(rawUri))
                        {
                            path = rawUri;
                            var memberAccess = invocation.Expression as MemberAccessExpressionSyntax;
                            if (memberAccess != null)
                            {
                                var receiverSymbol = model.GetSymbolInfo(memberAccess.Expression).Symbol;
                                if (receiverSymbol != null)
                                {
                                    string provenBase = FindProvenBaseAddress(receiverSymbol, model, fileInfo.tree);
                                    if (!string.IsNullOrEmpty(provenBase))
                                    {
                                        baseAddress = provenBase;
                                        serviceAuthority = "PROVEN";
                                    }
                                }
                            }
                        }
                        else
                        {
                            continue;
                        }

                        var span = invocation.GetLocation().GetLineSpan();
                        string httpMethod = methodMap[target.Name];
                        string key = SanitizeKey("http_consumer:" + fileInfo.path + ":" +
                            (span.StartLinePosition.Line + 1) + ":" + span.StartLinePosition.Character + ":" +
                            callerIdentity + ":" + httpMethod + ":" + (baseAddress ?? "NO_BASE") + ":" + path);
                        evidence.Add(new JObject
                        {
                            ["evidenceKey"] = key,
                            ["kind"] = "HTTP_CONSUMER",
                            ["httpMethod"] = httpMethod,
                            ["path"] = path,
                            ["baseAddress"] = baseAddress != null ? (JToken)new JValue(baseAddress) : JValue.CreateNull(),
                            ["serviceAuthority"] = serviceAuthority,
                            ["client"] = "System.Net.Http.HttpClient",
                            ["callableIdentity"] = callerIdentity,
                            ["sourceAnchor"] = new JObject
                            {
                                ["file"] = fileInfo.path,
                                ["line"] = span.StartLinePosition.Line + 1,
                                ["column"] = span.StartLinePosition.Character
                            },
                            ["callableAnchor"] = new JObject
                            {
                                ["file"] = fileInfo.path,
                                ["line"] = callerSpan.StartLinePosition.Line + 1,
                                ["column"] = callerSpan.StartLinePosition.Character
                            }
                        });
                    }
                }

                foreach (var typeDecl in root.DescendantNodes().OfType<TypeDeclarationSyntax>())
                {
                    var type = model.GetDeclaredSymbol(typeDecl);
                    if (type == null) continue;
                    var trustedTables = type.GetAttributes().Where(attribute => IsTrustedTableAttribute(attribute.AttributeClass)).ToList();
                    if (trustedTables.Count != 1) continue;
                    var tableAttribute = trustedTables[0];
                    if (tableAttribute.ConstructorArguments.Length != 1 ||
                        tableAttribute.ConstructorArguments[0].Kind != TypedConstantKind.Primitive ||
                        !(tableAttribute.ConstructorArguments[0].Value is string)) continue;
                    string tableName = (string)tableAttribute.ConstructorArguments[0].Value;
                    if (string.IsNullOrWhiteSpace(tableName) || tableName.Length > 128 ||
                        tableName.Any(character => char.IsControl(character))) continue;
                    var syntax = tableAttribute.ApplicationSyntaxReference?.GetSyntax();
                    if (syntax == null) continue;
                    var span = syntax.GetLocation().GetLineSpan();
                    string entityIdentity = type.ToDisplayString();
                    string key = SanitizeKey("ef_table:" + fileInfo.path + ":" + entityIdentity + ":" + tableName);
                    evidence.Add(new JObject
                    {
                        ["evidenceKey"] = key,
                        ["kind"] = "EFCORE_TABLE_MAPPING",
                        ["mappingAuthority"] = "System.ComponentModel.DataAnnotations.Schema.TableAttribute",
                        ["entityIdentity"] = entityIdentity,
                        ["tableName"] = tableName,
                        ["sourceAnchor"] = new JObject
                        {
                            ["file"] = fileInfo.path,
                            ["line"] = span.StartLinePosition.Line + 1,
                            ["column"] = span.StartLinePosition.Character
                        }
                    });
                }
            }

            var ordered = new JArray(evidence.OfType<JObject>()
                .OrderBy(item => (string)item["evidenceKey"], StringComparer.Ordinal));
            return new JObject { ["evidence"] = ordered };
        }

        static JObject VerifyPilotEvidence(JObject claim, JArray filesToken)
        {
            if (claim == null || claim["evidenceKey"] == null) return Reject();
            var result = AnalyzePilotEvidence(filesToken);
            var evList = ((JArray)result["evidence"]).OfType<JObject>().ToList();
            string claimKey = (string)claim["evidenceKey"];
            var matches = evList.Where(e => (string)e["evidenceKey"] == claimKey).ToList();
            if (matches.Count != 1) return Reject();
            var item = matches[0];
            if (item.ToString(Formatting.None) != claim.ToString(Formatting.None)) return Reject();
            return new JObject
            {
                ["verified"] = true,
                ["evidence"] = new JObject
                {
                    ["verifier"] = "trace.pilot.csharp-http-consumer-verifier",
                    ["established"] = claimKey,
                    ["kind"] = (string)claim["kind"]
                }
            };
        }
    }
}
