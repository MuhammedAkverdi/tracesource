// Separate Roslyn oracle: no TRACE analyzer/verifier code is linked.
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json.Linq;

class PackageOracle
{
    static bool At(SyntaxNode node, JObject anchor, bool identifier)
    {
        var method = node as MethodDeclarationSyntax;
        var span = identifier && method != null ? method.Identifier.GetLocation().GetLineSpan() : node.GetLocation().GetLineSpan();
        return node.SyntaxTree.FilePath == (string)anchor["file"] && span.StartLinePosition.Line + 1 == (int)anchor["line"] &&
            span.StartLinePosition.Character == (int)anchor["column"];
    }
    static void Main(string[] args)
    {
        Console.InputEncoding = new System.Text.UTF8Encoding(false);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            var request = JObject.Parse(line);
            var trees = ((JArray)request["files"]).OfType<JObject>().Select(file => CSharpSyntaxTree.ParseText((string)file["content"], path: (string)file["path"])).ToList();
            var references = ((JArray)request["framework"]).Values<string>().Select(path => (MetadataReference)MetadataReference.CreateFromFile(path)).ToList();
            if (args.Contains("--emit-test-packages"))
            {
                foreach (int version in new[] { 1, 2 })
                {
                    string returnType = version == 1 ? "int" : "string", value = version == 1 ? "1" : "\"two\"";
                    string source = "[assembly: System.Reflection.AssemblyVersion(\"" + version + ".0.0.0\")] namespace Versioned { public class Token { public static " + returnType + " Value() => " + value + "; } }";
                    var emitted = CSharpCompilation.Create("VersionedPackage", new[] { CSharpSyntaxTree.ParseText(source) }, references, new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
                    using (var stream = new MemoryStream())
                    {
                        if (!emitted.Emit(stream).Success) throw new Exception("fixture emit failed");
                        File.WriteAllBytes(Path.Combine((string)request["output"], "VersionedPackage" + version + ".dll"), stream.ToArray());
                    }
                }
                Console.WriteLine("{}"); continue;
            }
            var frameworkProbe = CSharpCompilation.Create("FrameworkOracle", references: references);
            var names = new HashSet<string>(references.Select(reference => ((IAssemblySymbol)frameworkProbe.GetAssemblyOrModuleSymbol(reference)).Identity.Name), StringComparer.OrdinalIgnoreCase);
            var packages = ((JArray)request["packages"]).Values<string>().Select(path => MetadataReference.CreateFromFile(path)).ToList();
            var packageProbe = CSharpCompilation.Create("PackageOracleIdentity", references: packages);
            foreach (var reference in packages)
                if (names.Add(((IAssemblySymbol)packageProbe.GetAssemblyOrModuleSymbol(reference)).Identity.Name)) references.Add(reference);
            var compilation = CSharpCompilation.Create("IndependentOracle", trees, references, new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            var projectModels = new Dictionary<SyntaxTree, CSharpCompilation>();
            if (request["graph"] is JObject graph)
            {
                var specs = ((JArray)graph["projects"]).OfType<JObject>().ToDictionary(spec => (string)spec["project"]);
                var built = new Dictionary<string, CSharpCompilation>();
                Func<string, CSharpCompilation> build = null;
                build = id =>
                {
                    if (built.TryGetValue(id, out var prior)) return prior;
                    var spec = specs[id];
                    var refs = references.Take(((JArray)request["framework"]).Count).ToList();
                    var ownPackages = ((JArray)spec["references"]).OfType<JObject>().Select(item => MetadataReference.CreateFromFile((string)item["path"])).ToList();
                    var probe = CSharpCompilation.Create("OwnPackages", references: ownPackages);
                    foreach (var reference in ownPackages)
                        if (!names.Contains(((IAssemblySymbol)probe.GetAssemblyOrModuleSymbol(reference)).Identity.Name)) refs.Add(reference);
                    foreach (var dependency in ((JArray)spec["projectReferences"]).Values<string>()) refs.Add(build(dependency).ToMetadataReference());
                    var files = new HashSet<string>(((JArray)spec["files"]).Values<string>());
                    var parse = spec["parseOptions"] as JObject;
                    if (parse == null) throw new Exception("ORACLE_PARSE_CONTEXT_REQUIRED");
                    LanguageVersion language;
                    if (!LanguageVersionFacts.TryParse((string)parse["languageVersion"], out language)) throw new Exception("ORACLE_LANGUAGE_UNSUPPORTED");
                    var options = new CSharpParseOptions(language, preprocessorSymbols: ((JArray)parse["preprocessorSymbols"]).Values<string>());
                    var ownTrees = trees.Where(tree => files.Contains(tree.FilePath)).Select(tree => CSharpSyntaxTree.ParseText(tree.GetText(), options, tree.FilePath)).ToList();
                    foreach (var tree in ownTrees) trees[trees.FindIndex(prior => prior.FilePath == tree.FilePath)] = tree;
                    // Independent Roslyn reconstruction: generated inputs are
                    // validated against their bytes, and remain project scoped.
                    foreach (var file in (spec["globalUsings"] as JArray ?? new JArray()).OfType<JObject>())
                    {
                        string content = (string)file["content"], digest;
                        using (var sha = System.Security.Cryptography.SHA256.Create())
                            digest = string.Concat(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(content)).Select(b => b.ToString("x2")));
                        if (digest != (string)file["sha256"]) throw new Exception("ORACLE_GLOBAL_USINGS_HASH_MISMATCH");
                        ownTrees.Add(CSharpSyntaxTree.ParseText(content, options, path: (string)file["path"]));
                    }
                    var result = CSharpCompilation.Create((string)spec["assemblyName"], ownTrees, refs, new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
                    built[id] = result; foreach (var tree in ownTrees) projectModels[tree] = result;
                    return result;
                };
                compilation = build((string)graph["root"]);
            }
            Func<SyntaxTree, SemanticModel> semanticFor = tree => projectModels.TryGetValue(tree, out var owner) ? owner.GetSemanticModel(tree) : compilation.GetSemanticModel(tree);
            int checkedCount = 0, wrong = 0;
            foreach (JObject sample in (JArray)request["samples"])
            {
                checkedCount++;
                var tree = trees.Single(item => item.FilePath == (string)sample["call"]["file"]);
                var invocations = tree.GetRoot().DescendantNodes().OfType<InvocationExpressionSyntax>().Where(node => At(node, (JObject)sample["call"], false)).ToList();
                var semantic = semanticFor(tree);
                var targetTree = trees.Single(item => item.FilePath == (string)sample["to"]["file"]);
                var target = targetTree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>().SingleOrDefault(node => At(node, (JObject)sample["to"], true));
                var declared = target == null ? null : semanticFor(targetTree).GetDeclaredSymbol(target);
                // Chained/nested invocations can share the same start. Require one
                // exact declaration-bound invocation, never select the first node.
                int matches = invocations.Count(invocation =>
                {
                    var bound = semantic.GetSymbolInfo(invocation);
                    var method = bound.Symbol as IMethodSymbol;
                    var caller = invocation.Ancestors().OfType<MethodDeclarationSyntax>().FirstOrDefault();
                    var definition = method == null ? null : (method.ReducedFrom ?? method).OriginalDefinition;
                    return bound.CandidateReason == CandidateReason.None && caller != null && At(caller, (JObject)sample["from"], true) &&
                        definition != null && declared != null && SymbolEqualityComparer.Default.Equals(definition, declared.OriginalDefinition);
                });
                if (matches != 1) wrong++;
            }
            var missing = new JArray();
            if (request["missingTypeNames"] is JArray typeNames)
            {
                var allowed = new HashSet<string>(typeNames.Values<string>());
                foreach (var diagnostic in compilation.GetDiagnostics().Where(item => item.Id == "CS0246" && item.Location.IsInSource))
                {
                    var syntax = diagnostic.Location.SourceTree.GetRoot().FindNode(diagnostic.Location.SourceSpan);
                    string name = syntax.GetFirstToken().ValueText;
                    if (!allowed.Contains(name)) continue;
                    var span = diagnostic.Location.GetLineSpan();
                    missing.Add(new JObject { ["type"] = name, ["code"] = diagnostic.Id, ["file"] = diagnostic.Location.SourceTree.FilePath,
                        ["line"] = span.StartLinePosition.Line + 1, ["column"] = span.StartLinePosition.Character });
                }
            }
            var response = new JObject { ["checked"] = checkedCount, ["wrongConfirmed"] = wrong, ["missingTypes"] = missing };
            if (request["diagnosticSummary"] is JArray ownedPaths)
            {
                var owned = new HashSet<string>(ownedPaths.Values<string>());
                var errors = compilation.GetDiagnostics().Where(item => item.Severity == DiagnosticSeverity.Error &&
                    item.Location.IsInSource && owned.Contains(item.Location.SourceTree.FilePath)).ToList();
                response["diagnostics"] = new JObject(errors.GroupBy(item => item.Id).OrderBy(group => group.Key)
                    .Select(group => new JProperty(group.Key, group.Count())));
                response["missingTypeCounts"] = new JObject(errors.Where(item => item.Id == "CS0246")
                    .GroupBy(item => System.Text.RegularExpressions.Regex.Match(item.GetMessage(System.Globalization.CultureInfo.InvariantCulture), "'([^']+)'").Groups[1].Value)
                    .OrderByDescending(group => group.Count()).ThenBy(group => group.Key)
                    .Select(group => new JProperty(group.Key, group.Count())));
            }
            Console.WriteLine(response.ToString(Newtonsoft.Json.Formatting.None));
        }
    }
}
